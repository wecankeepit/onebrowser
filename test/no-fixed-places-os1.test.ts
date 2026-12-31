/**
 * Card OS1: every copy has the same functions, so what is one person's (a drive, a home folder, a time zone, a domain) is a setting, never written
 * in the source. This reads the code a copy runs, comment lines aside.
 *
 * The names to look for are the owner's own, so they stand in a file that no public copy carries (docs/public-copy/own-names.json). Where it is
 * absent, only the general shapes are looked for.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..");
const SHIPPED = ["src", "scripts", "launchd", "systemd", "config", "hosting", "hosting-app", "extension", "tools"];
/** Other people's code, and built output that is never committed. */
const SKIPPED = /(^|\/)(vendor|node_modules|dist|tgif-dist)(\/|$)|\.(png|jpg|ico|woff2?|icns)$/;

const OWN = join(ROOT, "docs/public-copy/own-names.json");
const own: readonly string[] = existsSync(OWN) ? (JSON.parse(readFileSync(OWN, "utf8")) as { "no-fixed-places": string[] })["no-fixed-places"] : [];

// A home folder is a path's own start: `../home/x.ts` and the route `/api/home/code` are not one.
const FIXED: readonly [string, RegExp][] = [
  ["a drive's folder", /\/Volumes\/[A-Za-z0-9]/],
  ["a home folder", /(?<![\w.])\/(Users|home)\/(?!(you|x|a|b|someone|me|name)\b)[a-z][a-z0-9._-]*/],
  ["a time zone", /\b(Africa|America|Asia|Australia|Europe|Pacific)\/[A-Z][A-Za-z_]+/],
  // One machine's, so neither a range (100.64.0.0) nor the example's name.
  ["a machine's own address", /\b100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.(?!0\.0\b)\d+\.\d+\b|(?<![a-z0-9.-])(?!([a-z0-9-]+\.)*example\.ts\.net)([a-z0-9-]+\.)+ts\.net\b/i],
  ...own.map((name): [string, RegExp] => ["a domain of one person's", new RegExp(name, "i")]),
];

/** A line that stays, with why. */
const ALLOWED: readonly { file: string; has: string; why: string }[] = [
  { file: "scripts/joining-rehearsal.mjs", has: 'const DOMAIN = "made-up-tailnet.ts.net"', why: "a made-up tailnet between throwaway installations in a container" },
  { file: "scripts/joining-rehearsal.mjs", has: 'const phone = { name: "phone"', why: "a made-up device of that tailnet" },
  { file: "scripts/joining-rehearsal.mjs", has: '"nodekey:friend"', why: "made-up devices of that tailnet that must not be asked" },
  { file: "src/recipes/expiry.ts", has: 'SITE_TIME_ZONE = "America/New_York"', why: "the zone of the Maryland libraries' sites whose pages give the date, not of whoever runs the copy" },
  { file: "src/programs/codex-box.ts", has: '"/System/Volumes', why: "macOS's own system volume, at the same place on every Mac" },
];

const comment = (line: string): boolean => /^\s*(\/\/|\/\*|\*|#|--|<!--)/.test(line);

function files(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const path = join(dir, name);
    if (SKIPPED.test(relative(ROOT, path))) return [];
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

describe("no fixed places in the source (card OS1)", () => {
  const found = SHIPPED.flatMap((top) => files(join(ROOT, top))).flatMap((path) => {
    const file = relative(ROOT, path);
    return readFileSync(path, "utf8")
      .split("\n")
      .flatMap((line, at) => (comment(line) ? [] : FIXED.filter(([, pattern]) => pattern.test(line)).map(([what]) => ({ file, line: at + 1, what, text: line.trim().slice(0, 120) }))));
  });

  it("names no drive, home folder, time zone, machine address or person's domain in a line a copy runs", () => {
    expect(found.filter((hit) => !ALLOWED.some((a) => a.file === hit.file && hit.text.includes(a.has)))).toEqual([]);
  });

  it("keeps no allowance for a line that has gone", () => {
    for (const a of ALLOWED) expect(found.some((hit) => hit.file === a.file && hit.text.includes(a.has)), `${a.file}: ${a.has}`).toBe(true);
  });
});
