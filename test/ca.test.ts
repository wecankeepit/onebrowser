/**
 * The CA that can only ever vouch for a few sites.
 *
 * Split DNS means the phone resolves a subscription site to the mini and is
 * served a page under that name, so the mini needs a certificate for a name it
 * does not own. That requires a root the owner installs on their own phone —
 * and a root on a phone can vouch for anything, including a bank, unless it
 * carries name constraints saying otherwise.
 *
 * These tests are about the constraints, because they are the part that has to
 * be right the first time: a root that has been installed cannot be quietly
 * corrected.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { caConfig, caPaths, ensureCa, leafConfig, mintLeaf, permittedDomains, withinConstraints } from "../src/tls/ca.ts";

const root = mkdtempSync(join(tmpdir(), "onebrowser-ca-"));
const paths = caPaths(root);
const DOMAINS = ["nytimes.com", "pgcmls.info"];

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("which domains a CA may vouch for", () => {
  it("takes them from the profiles that claim them, sorted and deduplicated", () => {
    expect(
      permittedDomains([
        { domains: ["nytimes.com", "PGCMLS.info"] },
        { domains: ["nytimes.com"] },
        { domains: [] },
        {},
      ]),
    ).toEqual(["nytimes.com", "pgcmls.info"]);
  });

  /** The RFC 5280 rule: the domain, and anything under it, and nothing else. */
  it("covers subdomains and refuses everything else", () => {
    expect(withinConstraints("nytimes.com", DOMAINS)).toBe(true);
    expect(withinConstraints("www.nytimes.com", DOMAINS)).toBe(true);
    expect(withinConstraints("a.b.nytimes.com", DOMAINS)).toBe(true);
    expect(withinConstraints("NYTIMES.COM.", DOMAINS)).toBe(true);

    expect(withinConstraints("bank.example", DOMAINS)).toBe(false);
    expect(withinConstraints("", DOMAINS)).toBe(false);
  });

  /**
   * The one that would be a hole: a name that merely *ends with* the domain
   * text is not inside it. `evilnytimes.com` is somebody else's site.
   */
  it("does not treat a suffix of the text as a subdomain", () => {
    expect(withinConstraints("evilnytimes.com", DOMAINS)).toBe(false);
    expect(withinConstraints("nytimes.com.attacker.example", DOMAINS)).toBe(false);
  });
});

describe("what goes into the root", () => {
  it("permits each domain and excludes every address", () => {
    const config = caConfig(DOMAINS);
    expect(config).toContain("permitted;DNS:nytimes.com");
    expect(config).toContain("permitted;DNS:pgcmls.info");
    expect(config).toContain("excluded;IP:0.0.0.0/0.0.0.0");
    expect(config).toContain("excluded;IP:::/::");
  });

  /**
   * `excluded;email:` with an empty value is what openssl 3.6 rejects outright
   * — it will not build the CA — and RFC 5280 already excludes every DNS name
   * outside a permitted subtree, so the two permitted lines are the whole rule
   * for names. Pinned because the empty form looks harmless and is not.
   */
  it("does not carry an empty exclusion, which openssl refuses to build", () => {
    const config = caConfig(DOMAINS);
    expect(config).not.toContain("excluded;email:,");
    expect(config).not.toMatch(/excluded;\w+:\s*$/m);
  });

  /** Critical, or a client is free to ignore the whole point of it. */
  it("marks the constraints critical", () => {
    expect(caConfig(DOMAINS)).toContain("nameConstraints = critical,");
  });

  it("cannot issue another CA", () => {
    expect(caConfig(DOMAINS)).toContain("basicConstraints = critical,CA:TRUE,pathlen:0");
  });

  it("mints server certificates and nothing else", () => {
    const leaf = leafConfig("www.nytimes.com");
    expect(leaf).toContain("basicConstraints = critical,CA:FALSE");
    expect(leaf).toContain("extendedKeyUsage = serverAuth");
    expect(leaf).toContain("subjectAltName = DNS:www.nytimes.com");
  });
});

describe("the CA on disk", () => {
  it("makes one on first use, and the key is not readable by anyone else", async () => {
    const ca = await ensureCa(DOMAINS, paths);
    expect(ca.cert).toContain("BEGIN CERTIFICATE");
    expect(ca.outgrown).toBe(false);
    expect(statSync(paths.key).mode & 0o777).toBe(0o600);
  }, 60_000);

  /** The constraints have to be in the certificate, not only in the config. */
  it("carries the constraints openssl was asked for", async () => {
    await ensureCa(DOMAINS, paths);
    const text = execFileSync("openssl", ["x509", "-in", paths.cert, "-noout", "-text"], { encoding: "utf8" });
    expect(text).toContain("X509v3 Name Constraints: critical");
    expect(text).toContain("DNS:nytimes.com");
    expect(text).toContain("DNS:pgcmls.info");
    expect(text).toMatch(/Excluded:[\s\S]*IP:0\.0\.0\.0/);
  }, 60_000);

  /**
   * A new root means the owner reinstalling it on every device, so a
   * configuration that has outgrown the CA is reported rather than silently
   * fixed. A daemon that quietly replaced a root somebody had trusted would be
   * doing the exact thing this design exists to prevent.
   */
  it("says it has been outgrown rather than regenerating", async () => {
    const ca = await ensureCa([...DOMAINS, "example.org"], paths);
    expect(ca.outgrown).toBe(true);
    expect(ca.permitted).toEqual(DOMAINS);
  }, 60_000);
});

describe("minting a leaf", () => {
  it("signs a host inside the constraints", async () => {
    await ensureCa(DOMAINS, paths);
    const leaf = await mintLeaf("www.nytimes.com", DOMAINS, paths);
    expect(leaf.cert).toContain("BEGIN CERTIFICATE");
    expect(leaf.key).toContain("PRIVATE KEY");
    const text = execFileSync("openssl", ["x509", "-in", join(paths.leaves, "www.nytimes.com.crt"), "-noout", "-text"], {
      encoding: "utf8",
    });
    expect(text).toContain("DNS:www.nytimes.com");
  }, 60_000);

  it("keeps it, so the second request is not a second signature", async () => {
    await ensureCa(DOMAINS, paths);
    const first = await mintLeaf("www.nytimes.com", DOMAINS, paths);
    const second = await mintLeaf("www.nytimes.com", DOMAINS, paths);
    expect(second.cert).toBe(first.cert);
  }, 60_000);

  /**
   * The certificate would be rejected by the phone regardless — that is what
   * the constraint is for — but a refusal here names the host, where a TLS
   * failure on a phone says nothing anyone can act on.
   */
  it("refuses a host outside the constraints, by name", async () => {
    await ensureCa(DOMAINS, paths);
    await expect(mintLeaf("bank.example", DOMAINS, paths)).rejects.toThrow(/outside this CA/);
    expect(existsSync(join(paths.leaves, "bank.example.crt"))).toBe(false);
  }, 60_000);

  it("refuses anything that is not a hostname", async () => {
    await ensureCa(DOMAINS, paths);
    await expect(mintLeaf("../../etc/passwd", DOMAINS, paths)).rejects.toThrow();
  }, 60_000);
});
