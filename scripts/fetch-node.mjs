#!/usr/bin/env node
/**
 * The official Node for a download (docs/download.md, "The official Node"), fetched and proved:
 *
 *   node scripts/fetch-node.mjs --out <folder> [--version vX.Y.Z] [--os darwin] [--arch arm64]
 *
 * From nodejs.org: the archive and the list of checksums with its signature. The signature is checked with gpgv against the release keys the Node project keeps on
 * GitHub, then the archive against its line of the list; only then is it unpacked. Without `--version`, the newest long-term release. It prints the path to give to
 * `pack.mjs --node`, and the version for its `--node-version`. Nothing else on this computer is changed: no Node is installed.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DIST = "https://nodejs.org/dist";
export const KEYS = "https://raw.githubusercontent.com/nodejs/release-keys/HEAD/gpg/pubring.kbx";
export const OLDEST = 24;

/** The newest long-term release in the site's own list. */
export function newest(index) {
  const found = index.filter((r) => r.lts && /^v\d+\.\d+\.\d+$/.test(r.version)).sort((a, b) => b.version.localeCompare(a.version, "en", { numeric: true }))[0];
  if (!found) throw new Error("nodejs.org lists no long-term release");
  return found.version;
}

/** The archive's checksum in the signed list. */
export function sumFor(list, file) {
  const line = list.split("\n").map((l) => /^([0-9a-f]{64}) {2}(\S+)$/.exec(l)).find((m) => m?.[2] === file);
  if (!line) throw new Error(`the signed list has no line for ${file}`);
  return line[1];
}

const get = async (url) => {
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${url} answered ${answer.status}`);
  return Buffer.from(await answer.arrayBuffer());
};

/** Throws unless a release key made the signature. */
function signedBy(dir) {
  try {
    execFileSync("gpgv", ["--keyring", join(dir, "keys.kbx"), join(dir, "sums.sig"), join(dir, "sums.txt")], { stdio: ["ignore", "ignore", "pipe"], encoding: "utf8" });
  } catch (error) {
    if (error.code === "ENOENT") throw new Error("gpgv isn't on this computer, so the signature can't be checked (it comes with GnuPG)");
    throw new Error(`the list of checksums isn't signed by a Node release key: ${String(error.stderr).trim().split("\n").at(-1)}`);
  }
}

export async function fetchNode({ out, version, os = "darwin", arch = "arm64", fetched = get, signed = signedBy }) {
  if (!out) throw new Error("--out <folder> is required");
  if (!["darwin", "linux"].includes(os) || !["arm64", "x64"].includes(arch)) throw new Error(`no download for ${os} ${arch}`);
  const v = version ?? newest(JSON.parse((await fetched(`${DIST}/index.json`)).toString("utf8")));
  if (!/^v\d+\.\d+\.\d+$/.test(v) || Number(v.slice(1).split(".")[0]) < OLDEST) throw new Error(`${v} isn't a release of Node ${OLDEST} or newer`);
  const name = `node-${v}-${os}-${arch}`;
  mkdirSync(out, { recursive: true });
  const dir = mkdtempSync(join(resolve(out), ".node-"));
  try {
    const [sums, sig, keys, archive] = await Promise.all([fetched(`${DIST}/${v}/SHASUMS256.txt`), fetched(`${DIST}/${v}/SHASUMS256.txt.sig`), fetched(KEYS), fetched(`${DIST}/${v}/${name}.tar.gz`)]);
    for (const [file, bytes] of [["sums.txt", sums], ["sums.sig", sig], ["keys.kbx", keys], ["node.tar.gz", archive]]) writeFileSync(join(dir, file), bytes);
    signed(dir);
    if (createHash("sha256").update(archive).digest("hex") !== sumFor(sums.toString("utf8"), `${name}.tar.gz`)) throw new Error(`${name}.tar.gz isn't the file the signed list names`);
    execFileSync("tar", ["-xzf", join(dir, "node.tar.gz"), "-C", dir, `${name}/bin/node`, `${name}/LICENSE`]);
    const at = join(resolve(out), name);
    if (existsSync(at)) rmSync(at, { recursive: true });
    renameSync(join(dir, name), at);
    return { node: join(at, "bin", "node"), version: v };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const named = { "--out": "out", "--version": "version", "--os": "os", "--arch": "arch" };
  try {
    const options = {};
    const args = process.argv.slice(2);
    for (let i = 0; i < args.length; i += 2) {
      if (!named[args[i]] || args[i + 1] === undefined) throw new Error(`unknown argument: ${args[i]}`);
      options[named[args[i]]] = args[i + 1];
    }
    const made = await fetchNode(options);
    process.stdout.write(`${made.node}\n`);
    process.stderr.write(`${made.version}, signed by a Node release key\n`);
  } catch (error) {
    process.stderr.write(`fetch-node: ${error.message}\n`);
    process.exit(1);
  }
}
