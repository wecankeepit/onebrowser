/**
 * Card NK1 (contract proposals/node-keys.md): which names this node's config refers to, and what each stands for. Names only: nothing here
 * reads a value. A node asks for the names its config uses and lacks, and it sends only names its own config uses, whatever a peer asks for
 * (ruling 5): the asks travel in the heartbeat, so a forged list must not draw out a variable that merely stands in `.env`.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { daemonSecretRefs } from "../api/secret-refs.ts";
import type { ResolvedConfig } from "../config/load.ts";
import { defaultGogConfigDir } from "../paths.ts";
import { pagesOn } from "../payments/pages-config.ts";
import { parseSecretRef } from "../secrets/index.ts";

export type KeyKind = "value" | "file";

/** Card NK3: a payment account's key travels under its account's id. */
const ACCOUNT_NAME = /^payg\.([a-z0-9][a-z0-9-]{0,58})$/;
export const accountName = (id: string): string => `payg.${id}`;
export const accountIdOf = (name: string): string | null => ACCOUNT_NAME.exec(name)?.[1] ?? null;

/** gog's OAuth client file (`credentials.json` in gog's own folder): the one file no `env:` name points at. */
export const GOG_CLIENT = "gog-client";
/**
 * The made-up name the path is proved with (ruling 3): its value is random, made by the sending daemon for that send. It answers no `env:`
 * name, never counts as a pairing, and is the only name the machine token may send or remove, only while both configs ask for it.
 */
export const TEST_NAME = "ONEBROWSER_BOX_TEST";

/** The contract's pattern for a box's name. */
export const KEY_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const NODE_NAME = /^[a-z0-9-]{1,24}$/;

export interface ConfigName {
  name: string;
  kind: KeyKind;
  /** Who uses it: a profile's id or a config block's name, or (for a name the code reads by itself, card KL1) what reads it, in words. */
  usedBy: string[];
  /** Card KL1: `needed` where this machine's config uses it (a reference, or a feature it switches on), else `optional`. */
  need: "needed" | "optional";
}

type Config = ResolvedConfig;

/**
 * Card KL1 (23 December 2026): the names the code reads from the secrets by itself, with no reference in the config to find them by. The
 * Keys page lists them with the config's own so this machine asks for them and the other offers them. One list: a test reads every source file for
 * a name the daemon reads from the environment or the secrets and fails when one is neither here nor in {@link NOT_KEYS}. Names only.
 */
export interface DirectRead {
  name: string;
  /** What reads it, in the owner's words. */
  usedBy: string;
  /** Whether this machine's config switches on what reads it; false lists it as optional. */
  needed: (config: Config) => boolean;
}

const anyRoute = (config: Config, route: string): boolean => Object.values(config.consumers ?? {}).some((consumer) => (consumer.routes ?? []).includes(route as never));

/** Card NT1: the name the address of notices to the owner's phone travels under (`daemon.notify.url: env:NOTIFY_URL` reads it where it was received). */
export const NOTIFY_URL = "NOTIFY_URL";

export const DIRECT_READS: readonly DirectRead[] = [
  { name: NOTIFY_URL, usedBy: "the address of notices to your phone (`daemon.notify.url`)", needed: (config) => config.daemon.notify.enabled },
  { name: "GEMINI_API_KEY", usedBy: "the Payments page's own-keys check; no AI is asked with it unless `front_page.api_key` names it", needed: () => false },
  { name: "NOUS_API_KEY", usedBy: "the Payments page's own-keys check and hermes's plan-credit page read (the Nous key); bmoreTGIF's routed models where they name it", needed: (config) => config.programs?.surfaces?.hermes?.enabled === true || pagesOn(config.payments?.pages) },
  { name: "MAPS_API_KEY", usedBy: "the Payments page's own-keys check; bmoreTGIF's Places lookups by default (`places_key`)", needed: (config) => config.bmoretgif != null },
  { name: "IA_ACCESS_KEY", usedBy: "the search client's `ia_save` route (Save Page Now through the archive.org account)", needed: (config) => anyRoute(config, "ia_save") },
  { name: "IA_SECRET_KEY", usedBy: "the search client's `ia_save` route (Save Page Now through the archive.org account)", needed: (config) => anyRoute(config, "ia_save") },
  { name: "ARCHIVE_CREDENTIALS", usedBy: "the Archive worker's gate check", needed: (config) => config.home_archive?.job != null },
  { name: "ARCHIVE_GATE_URL", usedBy: "the Archive worker's gate check", needed: (config) => config.home_archive?.job != null },
];

/**
 * Card KL1: every other name the code reads from the environment, none of them a key to send: where a machine's own folders are, its display, its
 * log level, a program's home. Per machine by their nature. The test asks that a new read is named here or in {@link DIRECT_READS}.
 */
export const NOT_KEYS: readonly string[] = [
  "HOME", "PATH", "LANG", "LC_ALL", "TERM", "DISPLAY", "WAYLAND_DISPLAY", "DBUS_SESSION_BUS_ADDRESS", "DARWIN_USER_TEMP_DIR",
  "XDG_RUNTIME_DIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "XDG_DOWNLOAD_DIR",
  "CLAUDE_CONFIG_DIR", "CODEX_HOME", "HERMES_HOME", "HERMES_GATEWAY_LOCK_DIR", "OPENCODE_DB", "OPENCODE_CONFIG_CONTENT", "OPENCODE_DISABLE_CLAUDE_CODE", "NO_PROXY", "ANTHROPIC_BASE_URL",
  "ONEBROWSER_PORT", "ONEBROWSER_LOG_LEVEL", "ONEBROWSER_LOG_DIR", "ONEBROWSER_DATA_DIR", "ONEBROWSER_CACHE_DIR", "ONEBROWSER_BACKUP_DIR",
  "LOCALAPPDATA", "USERPROFILE", "TMPDIR", "ONEBROWSER_RUN", "ONEBROWSER_LOOK_AT",
  "GIT_TERMINAL_PROMPT", "GIT_SSH_COMMAND", "ONEBROWSER_REPO", "ONEBROWSER_OCR_HOME", "ONEBROWSER_OCR_PAGE_SECONDS", "ONEBROWSER_ARCHIVE_FD", "ONEBROWSER_RUN_ENDS_AT",
  // Taken out of what the daemon hands Claude Code, so that nothing bills an API account (`PAID_BY`, src/browse/run.ts): never read, offered or sent.
  "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN",
  // Card TS1: where Tailscale's own program is on this machine: a place, not a key.
  "ONEBROWSER_TAILSCALE",
  // Card SG: the marks the spawn guard reads (a test run, and a run of the end-to-end Chrome): switches of a test run, not keys.
  "VITEST", "ONEBROWSER_UNDER_TEST", "ONEBROWSER_E2E_CHROME",
];

/** Names a machine should hold its own copy of (the owner's choice of a key per machine): never ticked by themselves. */
export function untickedByDefault(name: string): boolean {
  return name.startsWith("ARCHIVE_") || name === TEST_NAME;
}

/** Every name the config refers to, sorted. A disabled profile's names are left out: nothing would use them. */
export function configNames(config: ResolvedConfig): ConfigName[] {
  const found = new Map<string, { kind: KeyKind; usedBy: Set<string> }>();
  const note = (name: string, kind: KeyKind, owner: string): void => {
    if (!KEY_NAME.test(name)) return;
    const row = found.get(name) ?? { kind, usedBy: new Set<string>() };
    // A name that stands for a file anywhere is a file: its path on this machine means nothing on another.
    if (kind === "file") row.kind = "file";
    row.usedBy.add(owner);
    found.set(name, row);
  };
  const noteRef = (ref: string | undefined, kind: KeyKind, owner: string): void => {
    if (ref === undefined) return;
    try {
      const parsed = parseSecretRef(ref);
      if (parsed.kind === "env") note(parsed.name, kind, owner);
    } catch {
      // Not a reference: the config's own check says so.
    }
  };
  // Card KL1: every name found by a reference is one this machine's config uses.
  const direct = new Set<string>();
  for (const profile of config.profiles) {
    if (profile.class !== "subs" || !profile.enabled) continue;
    for (const ref of Object.values(profile.secrets)) noteRef(ref, "value", profile.id);
  }
  for (const { owner, ref } of daemonSecretRefs(config)) noteRef(ref, "value", owner);
  noteRef(config.front_page?.publish?.key_file, "file", "front_page");
  for (const name of config.home_archive?.job?.env ?? []) note(name, "value", "home_archive");
  if (config.bmoretgif?.google) note(GOG_CLIENT, "file", "bmoretgif");
  for (const name of config.node_keys.names) note(name, "value", "node_keys");
  for (const name of config.node_keys.files) note(name, "file", "node_keys");
  const referenced = new Set(found.keys());
  for (const read of DIRECT_READS) {
    note(read.name, "value", read.usedBy);
    if (read.needed(config)) direct.add(read.name);
  }
  return [...found.entries()]
    .map(([name, row]): ConfigName => ({ name, kind: row.kind, usedBy: [...row.usedBy].sort(), need: referenced.has(name) || direct.has(name) || !DIRECT_READS.some((read) => read.name === name) ? "needed" : "optional" }))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** Where gog reads its client on this machine. The receiver works this out for itself; a path is never taken from a box. */
export function gogClientPath(config: ResolvedConfig, platform: NodeJS.Platform = process.platform, home: string = homedir()): string {
  return join(config.bmoretgif?.google?.config_dir ?? defaultGogConfigDir(platform, home), "credentials.json");
}
