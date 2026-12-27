/**
 * Card NU1: the config of a computer that has none yet.
 *
 * Somebody who has just installed onebrowser writes no file. Until one is there the daemon runs on `firstConfigText`, and the installers write the same text, so
 * what runs before and after the file exists is one thing: reachable from this computer only, nothing sent to a phone, one browser profile that is switched
 * off (so no window opens and Chrome isn't needed yet), no search of the daemon's own, and the question box with every program it knows.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { CODEX_OWN_FILE_NOTE, OPENCODE_NOTE } from "../ask/order.ts";

/** The profile a config without a `profiles:` line has. Off: a page that needs it says so; nothing opens on somebody's screen because a daemon started. */
export const FIRST_PROFILE = { id: "anon", class: "anon", cdp_port: 7710, enabled: false } as const;

/**
 * A name for this computer that says what it is and not whose: a host name often holds its owner's, and `node:` is written where the other computers read it.
 * The four characters keep two Macs of one person apart, since a pairing takes the place of an earlier one under the same name. They come from the host name, so
 * that a computer whose file isn't written yet has the same name at every start.
 */
export function nodeNameFrom(host: string = hostname(), platform: NodeJS.Platform = process.platform): string {
  const kind = platform === "darwin" ? "mac" : platform === "win32" ? "windows" : platform === "linux" ? "linux" : "computer";
  return `${kind}-${createHash("sha256").update(`onebrowser ${host}`).digest("hex").slice(0, 4)}`;
}

/** Why a name somebody chose can't be `node:`, or null. `mini` is one particular machine: a new computer under that name would write its documents. */
export function nodeNameRefused(name: string): string | null {
  if (name === "mini") return "the name mini is kept for one particular computer; choose another";
  return /^[a-z0-9-]{1,24}$/.test(name) ? null : "a computer's name is 1 to 24 of a-z, 0-9 and -";
}

/** `laptop`: found by whoever writes the file (scripts/first-config.mjs, src/laptop.ts). A daemon that runs without a file has no other computers, so it needs no such line. */
export function firstConfigText(node: string = nodeNameFrom(), laptop = false): string {
  return [
    "# onebrowser's settings on this computer. Everything left out has a default; config/profiles.example.yaml shows them all.",
    "version: 1",
    `node: ${node}            # this computer's name`,
    "only_computer: true  # set this to false if onebrowser already runs on another computer with the same accounts",
    "daemon:",
    "  bind: 127.0.0.1      # reachable from this computer only",
    "  port: 7700",
    "maintenance:",
    "  engine_probes: false # no search of its own",
    "programs:             # who answers questions: the first of these that is installed and signed in",
    "  enabled: true",
    "  find: true",
    ...(laptop ? ["  take_last: true      # this computer has a battery, so its lid may be closed while it works: your other computers, if you have any, are asked first"] : []),
    "  surfaces:",
    "    claude-code: { enabled: true }",
    "    codex: { enabled: true }",
    "    opencode: { enabled: true }",
    "    antigravity: { enabled: true } # not asked yet: it can't be limited to the web",
    "ask:",
    `  opencode_search: false # true: ${OPENCODE_NOTE}`,
    `  codex_instructions: false # true: ${CODEX_OWN_FILE_NOTE}`,
    "profiles:",
    `  - { id: ${FIRST_PROFILE.id}, class: ${FIRST_PROFILE.class}, cdp_port: ${FIRST_PROFILE.cdp_port}, enabled: ${FIRST_PROFILE.enabled} }`,
    "",
  ].join("\n");
}

/**
 * What shows that this computer has had a config before, or null. A machine that is in use and has lost its file must not come up as a new one: it would drop
 * its accounts, its limits and its place beside another machine without a word. The signs are what only a config can have made: a pairing, or a browser
 * profile other than the first one's (`e2e…` are the tests' own).
 */
export function lostConfig(at: { bridgeFile: string; profileRoot: string }): string | null {
  if (existsSync(at.bridgeFile)) return "this computer has been paired";
  let names: string[];
  try {
    names = readdirSync(at.profileRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch (error) {
    // No folder is a new computer. A folder that can't be read says nothing, so it is not taken for one.
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : `${at.profileRoot} can't be read`;
  }
  const others = names.filter((name) => name !== FIRST_PROFILE.id && !name.startsWith("e2e"));
  return others.length > 0 ? `${join(at.profileRoot)} holds ${others.length} other browser profile${others.length === 1 ? "" : "s"}` : null;
}

/** The blocks that a hand-written config has and a half-saved one loses first. Since card NU1 each has a default, so losing one no longer stops the file by itself. */
const BLOCKS = ["daemon", "defaults", "profiles"] as const;

/** The blocks the running config was written with and the new text lacks. A reload that loses one is refused (store.ts); a restart takes the file as it is. */
export function lostBlocks(before: unknown, after: unknown): string[] {
  const has = (document: unknown, key: string): boolean => typeof document === "object" && document !== null && Object.hasOwn(document, key);
  return BLOCKS.filter((key) => has(before, key) && !has(after, key));
}
