/**
 * A private certificate authority that can only ever vouch for a few sites.
 *
 * Split DNS means the owner's phone resolves `www.nytimes.com` to the mini
 * and gets a page served under that name, so the mini needs a certificate for
 * a name it does not own. The honest way to do that is a private CA the
 * owner installs on their own devices — and the dangerous way is the same
 * thing without limits, because a root installed on a phone can vouch for
 * anything, including a bank.
 *
 * So the CA carries **X.509 name constraints**, critical, permitting only the
 * domains the profiles actually claim and excluding every IP address. A
 * certificate this CA signs for `bank.example` is not merely against policy: a
 * conforming client rejects it, without consulting anything the daemon says.
 * The constraint is in the root the owner installs, so it holds even if this
 * code is wrong, which is the point of putting it there rather than in a check.
 *
 * The key never leaves `~/.config/onebrowser/ca/`, never enters the repository,
 * the logs or the API, and is written 0600 before anything is written into it.
 *
 * openssl does the signing. Node can generate keys but not sign X.509, and the
 * alternative was a dependency that would have to be trusted with exactly this.
 */
import { domainsClaimedBy } from "../config/load.ts";
import { isSearchProfile } from "../policy/google-domains.ts";
import { guardedExecFile as execFile } from "../spawn-guard.ts";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** A year. Long enough not to be a chore, short enough to be a rotation. */
export const CA_DAYS = 365;
/** Leaves are cheap and re-minted; a month keeps the cache from being a museum. */
export const LEAF_DAYS = 30;

export interface CaPaths {
  dir: string;
  key: string;
  cert: string;
  /** What the CA was constrained to when it was made, so drift is visible. */
  manifest: string;
  leaves: string;
}

export function caPaths(root = join(homedir(), ".config", "onebrowser", "ca")): CaPaths {
  return {
    dir: root,
    key: join(root, "ca.key"),
    cert: join(root, "ca.crt"),
    manifest: join(root, "constrained-to.json"),
    leaves: join(root, "leaves"),
  };
}

/**
 * The domains a CA may vouch for, from the profiles that claim them.
 *
 * Sorted and deduplicated so the manifest is comparable: the question "has the
 * configuration outgrown this CA" has to have a stable answer, and a list that
 * reorders itself would answer it differently on every start.
 */
export function permittedDomains(
  profiles: readonly {
    class?: string;
    /** Card G2d: the search profile's host is never fronted or answered by split DNS. */
    google_product?: string;
    domains?: readonly string[];
    /** M22: a shared-session profile's sites claim domains too, and the CA's
     *  name constraints have to cover every host the daemon will front. */
    sites?: readonly { domains: readonly string[] }[];
  }[],
): string[] {
  const seen = new Set<string>();
  for (const profile of profiles) {
    if (isSearchProfile(profile)) continue;
    // `domainsClaimedBy` and nothing else: this union used to be written out
    // here as well, and a third time in M28's gate, which is how the gate came
    // to omit every domain a site claims. One predicate, three callers.
    for (const domain of domainsClaimedBy(profile)) {
      const clean = domain.trim().toLowerCase();
      if (clean.length > 0) seen.add(clean);
    }
  }
  return [...seen].sort();
}

/**
 * Does this host fall inside the permitted set?
 *
 * The same rule RFC 5280 gives a name constraint: a permitted `nytimes.com`
 * covers `nytimes.com` and anything ending in `.nytimes.com`, and nothing else.
 * Checked here as well as in the certificate because the daemon should not mint
 * what a client would refuse — an error at minting time is legible, and a TLS
 * failure on a phone is not.
 */
export function withinConstraints(host: string, permitted: readonly string[]): boolean {
  const name = host.trim().toLowerCase().replace(/\.$/, "");
  if (name.length === 0) return false;
  return permitted.some((domain) => name === domain || name.endsWith(`.${domain}`));
}

/** The openssl config for the root: constraints, and nothing that can sign servers. */
export function caConfig(permitted: readonly string[]): string {
  const constraints = [
    ...permitted.map((domain) => `permitted;DNS:${domain}`),
    /**
     * Every IP address excluded. A root that can vouch for a bare address can
     * be pointed at anything the phone reaches by number, which is exactly what
     * split DNS makes easy.
     *
     * DNS needs no exclusion clause: RFC 5280 says a permitted subtree for a
     * name type excludes every name of that type outside it, so the two
     * `permitted;DNS:` lines are already the whole rule for names.
     *
     * email and URI are deliberately absent. `excluded;email:` with an empty
     * value is what openssl 3.6 rejects with "invalid null value" — it refuses
     * to build the CA at all — and neither name type is used for server
     * identity by any TLS client. A constraint that stops the CA existing is
     * worse than a constraint that was never needed.
     */
    "excluded;IP:0.0.0.0/0.0.0.0",
    "excluded;IP:::/::",
  ].join(",");

  return [
    "[req]",
    "distinguished_name = dn",
    "x509_extensions = v3_ca",
    "prompt = no",
    "",
    "[dn]",
    "CN = onebrowser private CA",
    "O = onebrowser",
    "OU = split DNS, name constrained",
    "",
    "[v3_ca]",
    "basicConstraints = critical,CA:TRUE,pathlen:0",
    "keyUsage = critical,keyCertSign,cRLSign",
    "subjectKeyIdentifier = hash",
    `nameConstraints = critical,${constraints}`,
    "",
  ].join("\n");
}

/** The openssl extensions for one leaf. A server certificate and nothing more. */
export function leafConfig(host: string): string {
  return [
    "[v3_leaf]",
    "basicConstraints = critical,CA:FALSE",
    "keyUsage = critical,digitalSignature,keyEncipherment",
    "extendedKeyUsage = serverAuth",
    "subjectKeyIdentifier = hash",
    "authorityKeyIdentifier = keyid,issuer",
    `subjectAltName = DNS:${host}`,
    "",
  ].join("\n");
}

export interface Ca {
  cert: string;
  permitted: readonly string[];
  /** True when the config claims domains this CA was not built to cover. */
  outgrown: boolean;
}

/**
 * Load the CA, making one on first use.
 *
 * Never regenerates on its own. A new root means the owner reinstalling it
 * on every device, so outgrowing the constraints is *reported* rather than
 * silently fixed — a daemon that quietly replaced a root the owner had
 * trusted would be doing the one thing this design exists to make impossible.
 */
export async function ensureCa(permitted: readonly string[], paths = caPaths()): Promise<Ca> {
  mkdirSync(paths.dir, { recursive: true, mode: 0o700 });
  mkdirSync(paths.leaves, { recursive: true, mode: 0o700 });

  if (!existsSync(paths.key) || !existsSync(paths.cert)) {
    const config = join(paths.dir, "ca.cnf");
    writeFileSync(config, caConfig(permitted), { mode: 0o600 });
    await run("openssl", [
      "req", "-x509", "-newkey", "rsa:4096",
      "-keyout", paths.key, "-out", paths.cert,
      "-days", String(CA_DAYS), "-nodes",
      "-config", config,
    ]);
    rmSync(config, { force: true });
    chmodSync(paths.key, 0o600);
    chmodSync(paths.cert, 0o644);
    writeFileSync(
      paths.manifest,
      JSON.stringify({ permitted: [...permitted], created: new Date().toISOString(), days: CA_DAYS }, null, 2),
      { mode: 0o600 },
    );
  }

  const manifest = JSON.parse(readFileSync(paths.manifest, "utf8")) as { permitted: string[] };
  const outgrown = permitted.some((domain) => !manifest.permitted.includes(domain));
  return { cert: readFileSync(paths.cert, "utf8"), permitted: manifest.permitted, outgrown };
}

export interface Leaf {
  key: string;
  cert: string;
}

export async function mintLeaf(
  host: string,
  permitted: readonly string[],
  paths = caPaths(),
): Promise<Leaf> {
  if (!withinConstraints(host, permitted)) {
    throw new Error(`${host} is outside this CA's name constraints (${permitted.join(", ")})`);
  }
  // A host is a DNS name; anything else has no business in a file path.
  if (!/^[a-z0-9.-]+$/i.test(host)) throw new Error(`${host} is not a hostname`);

  const keyPath = join(paths.leaves, `${host}.key`);
  const certPath = join(paths.leaves, `${host}.crt`);
  if (existsSync(keyPath) && existsSync(certPath)) {
    return { key: readFileSync(keyPath, "utf8"), cert: readFileSync(certPath, "utf8") };
  }

  const ext = join(paths.leaves, `${host}.cnf`);
  const csr = join(paths.leaves, `${host}.csr`);
  writeFileSync(ext, leafConfig(host), { mode: 0o600 });
  try {
    await run("openssl", ["req", "-newkey", "rsa:2048", "-nodes", "-keyout", keyPath, "-out", csr, "-subj", `/CN=${host}`]);
    await run("openssl", [
      "x509", "-req", "-in", csr,
      "-CA", paths.cert, "-CAkey", paths.key, "-CAcreateserial",
      "-out", certPath, "-days", String(LEAF_DAYS),
      "-extfile", ext, "-extensions", "v3_leaf",
    ]);
    chmodSync(keyPath, 0o600);
  } finally {
    rmSync(ext, { force: true });
    rmSync(csr, { force: true });
  }
  return { key: readFileSync(keyPath, "utf8"), cert: readFileSync(certPath, "utf8") };
}
