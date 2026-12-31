/** The official Node for a download (scripts/fetch-node.mjs). Nothing is fetched here: the site is a stand-in, and so is the check of the signature. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error a script, in plain JavaScript
import { fetchNode, newest, sumFor } from "../scripts/fetch-node.mjs";

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "fetch-node-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function site(tamper = false) {
  const name = "node-v26.1.0-linux-x64";
  mkdirSync(join(dir, name, "bin"), { recursive: true });
  for (const file of ["bin/node", "LICENSE", "README.md"]) writeFileSync(join(dir, name, file), file);
  execFileSync("tar", ["-czf", join(dir, "a.tar.gz"), "-C", dir, name]);
  const archive = readFileSync(join(dir, "a.tar.gz"));
  const sum = createHash("sha256").update(archive).digest("hex");
  const asked: string[] = [];
  const fetched = async (url: string) => {
    asked.push(url);
    if (url.endsWith("index.json")) return Buffer.from(JSON.stringify([{ version: "v27.0.0", lts: false }, { version: "v26.1.0", lts: "X" }, { version: "v26.0.9", lts: "X" }]));
    if (url.endsWith("SHASUMS256.txt")) return Buffer.from(`${sum}  ${name}.tar.gz\n`);
    return url.endsWith(".tar.gz") ? (tamper ? Buffer.concat([archive, Buffer.from("x")]) : archive) : Buffer.from("k");
  };
  return { fetched, asked };
}

describe("the official Node", () => {
  it("is the newest long-term release, and only the program and its licence are kept", async () => {
    const { fetched, asked } = site();
    const out = join(dir, "out");
    const made = await fetchNode({ out, os: "linux", arch: "x64", fetched, signed: () => undefined });
    expect(made).toEqual({ node: join(out, "node-v26.1.0-linux-x64", "bin", "node"), version: "v26.1.0" });
    expect(readdirSync(join(out, "node-v26.1.0-linux-x64")).sort()).toEqual(["LICENSE", "bin"]);
    expect(readdirSync(out)).toHaveLength(1);
    expect(asked.every((url) => url.startsWith("https://nodejs.org/dist/") || url.startsWith("https://raw.githubusercontent.com/nodejs/release-keys/"))).toBe(true);
  });

  it("is refused where the signature or the checksum doesn't hold, and leaves nothing", async () => {
    const out = join(dir, "out");
    await expect(fetchNode({ out, os: "linux", arch: "x64", ...site(true), signed: () => undefined })).rejects.toThrow("isn't the file the signed list names");
    await expect(fetchNode({ out, os: "linux", arch: "x64", ...site(), signed: () => { throw new Error("not signed"); } })).rejects.toThrow("not signed");
    expect(existsSync(out) ? readdirSync(out) : []).toEqual([]);
  });

  it("is 24 or newer, by its number and not its spelling", async () => {
    expect(newest([{ version: "v24.9.0", lts: "K" }, { version: "v24.10.0", lts: "K" }])).toBe("v24.10.0");
    await expect(fetchNode({ out: dir, version: "v22.1.0", ...site() })).rejects.toThrow("24 or newer");
    expect(() => sumFor("abc  other.tar.gz\n", "x.tar.gz")).toThrow("no line for x.tar.gz");
  });
});
