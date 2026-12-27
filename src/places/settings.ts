/**
 * A place added from the page (docs/first-place.md): one subscription profile with one site, written into the settings file on the owner's press.
 *
 * A place is known by its shape (`shape.ts`), which is how one is told apart from a profile somebody wrote by hand: the settings need no new key, so an
 * older build still reads the file. No error from here quotes the file.
 */
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { getDomain } from "tldts";
import { Document, isMap, isSeq, parse, parseDocument, type YAMLMap } from "yaml";
import { FIRST_PROFILE } from "../config/first.ts";
import { ConfigError } from "../config/errors.ts";
import { domainsClaimedBy, parseConfig } from "../config/load.ts";
import type { ConfigStore } from "../config/store.ts";
import { CDP_PORT_MAX, CDP_PORT_MIN } from "../paths.ts";
import { isGoogleCookieDomain, isGoogleDomain } from "../policy/google-domains.ts";
import { registrableOf } from "../policy/resolve.ts";
import type { Look } from "./look.ts";
import { isPlaceEntry, PLACE_EVERY, PLACE_IDLE, PLACE_TURNS, placeId } from "./shape.ts";

export { PLACE_PREFIX, placeId } from "./shape.ts";

export class PlaceRefused extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface PlaceAddress {
  /** https, with no user name, query or fragment: a query can carry a one-time sign-in link. */
  url: string;
  domain: string;
}

const LOCAL = /(^|\.)(localhost|local|internal|lan|home|localdomain|home\.arpa|test|invalid)$/;

export function readAddress(given: unknown): PlaceAddress {
  const bad = (message: string): PlaceRefused => new PlaceRefused("bad_address", message);
  const text = typeof given === "string" ? given.trim() : "";
  if (text === "" || text.length > 2000 || /[\s\u0000-\u001f\u007f\\]/.test(text)) throw bad("paste the address of a page, such as https://example.com/account");
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
  } catch {
    throw bad("that isn't an address onebrowser can read");
  }
  if (url.protocol !== "https:") throw bad("only https addresses can be added");
  if (url.username !== "" || url.password !== "") throw bad("leave the user name and password out of the address");
  const host = url.hostname.replace(/\.+$/, "");
  if (host.startsWith("[") || isIP(host) !== 0) throw bad("an address made of numbers can't be added; use the site's name");
  if (!host.includes(".") || LOCAL.test(host)) throw bad("that address is on this computer or its own network");
  if (host === "ts.net" || host.endsWith(".ts.net")) throw bad("that address is on your Tailscale network");
  const domain = registrableOf(`https://${host}/`);
  if (!domain || !/^(?!-)[a-z0-9-]+(\.(?!-)[a-z0-9-]+)+$/.test(domain)) throw bad("that isn't a site's address");
  if (isGoogleDomain(domain) || isGoogleCookieDomain(domain)) throw new PlaceRefused("google", "Google's own sites can't be added yet");
  // A name under which anybody gets their own site (github.io) or a whole ending (co.uk): the sign-in's browser would take everybody's pages there.
  if (getDomain(host) === null || getDomain(host) !== getDomain(host, { allowPrivateDomains: true })) {
    throw bad("that site shares its name with other people's sites, so it can't be added yet");
  }
  return { url: `https://${host}${url.port ? `:${url.port}` : ""}${url.pathname}`, domain };
}

const overlaps = (a: string, b: string): boolean => a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);

const UNREADABLE = "the settings file can't be read as it is; nothing was changed";

/*
 * The file is edited as text: a list entry is put in, rewritten or taken out, and every other byte stays as the owner wrote it. Writing the whole document
 * out again would move their comments about.
 */
function documentOf(source: string): Document.Parsed {
  const doc = parseDocument(source);
  if (doc.errors.length > 0 || !isMap(doc.contents)) throw new PlaceRefused("settings", UNREADABLE);
  return doc;
}

interface Entry {
  doc: Document.Parsed;
  node: YAMLMap.Parsed;
}

function entryOf(source: string, id: string): Entry {
  const doc = documentOf(source);
  const profiles = doc.get("profiles");
  const node = isSeq(profiles) ? profiles.items.find((item) => isMap(item) && item.get("id") === id) : undefined;
  if (!node || !isMap(node)) throw new PlaceRefused("no_such_place", "the settings no longer hold that place");
  return { doc, node: node as YAMLMap.Parsed };
}

const lineStart = (source: string, at: number): number => source.lastIndexOf("\n", at - 1) + 1;

/** Just past the newline that ends what stops at `at`. */
function lineEnd(source: string, at: number): number {
  if (source[at - 1] === "\n") return at;
  const newline = source.indexOf("\n", at);
  return newline === -1 ? source.length : newline + 1;
}

const ended = (source: string): string => (source === "" || source.endsWith("\n") ? source : `${source}\n`);

/** One list entry's lines, at this indent. */
const entryText = (lines: readonly string[], indent: string): string => lines.map((line, at) => `${indent}${at === 0 ? "- " : "  "}${line}\n`).join("");

function addEntry(source: string, lines: readonly string[]): string {
  const doc = documentOf(source);
  const unsupported = new PlaceRefused("settings", "the list of profiles in your settings is written in a way onebrowser can't add to; nothing was changed");
  if (!doc.has("profiles")) {
    // A file with no list has the first browser by default, and a list that is written has to say so.
    const first = `{ id: ${FIRST_PROFILE.id}, class: ${FIRST_PROFILE.class}, cdp_port: ${FIRST_PROFILE.cdp_port}, enabled: ${FIRST_PROFILE.enabled} }`;
    return `${ended(source)}profiles:\n${entryText([first], "  ")}${entryText(lines, "  ")}`;
  }
  const profiles = doc.get("profiles");
  // In brackets on a line or more: nothing is put into those.
  if (!isSeq(profiles) || profiles.flow) throw unsupported;
  const last = profiles.items.at(-1) as YAMLMap.Parsed | undefined;
  if (!last?.range) throw unsupported;
  const indent = /(?:^|\n)([ \t]*)-[ \t]*$/.exec(source.slice(0, last.range[0]))?.[1];
  if (indent === undefined) throw unsupported;
  const at = lineEnd(source, last.range[1]);
  return ended(source.slice(0, at)) + entryText(lines, indent) + source.slice(at);
}

/** The entry written again in its place, after a change to its node. */
function rewritten(source: string, { doc, node }: Entry): string {
  const [from, to] = node.range;
  const indent = " ".repeat(from - lineStart(source, from));
  const one = new Document();
  one.contents = node;
  const body = one.toString({ lineWidth: 0 }).replace(/\n+$/, "").split("\n").join(`\n${indent}`);
  return source.slice(0, from) + body + (/\s*$/.exec(source.slice(from, to))?.[0] ?? "") + source.slice(to);
}

const quoted = (value: string): string => JSON.stringify(value);

/**
 * The settings with this site added, and the id it has. The id comes from the site; a site added before and taken away gets the next one, so that its
 * browser starts with no data: old data would make the signed-out look a signed-in one. `taken` says whether something else listens on a port, and
 * `used` whether a browser's data is on disk under an id.
 */
export function withPlace(before: string, address: PlaceAddress, taken: (port: number) => boolean = () => false, used: (id: string) => boolean = () => false): Change {
  documentOf(before);
  const config = parseConfig(before, "settings");
  const holder = config.profiles.find((profile) => profile.class === "subs" && domainsClaimedBy(profile).some((claimed) => overlaps(claimed, address.domain)));
  if (holder) {
    if (holder.class === "subs" && holder.place && holder.domains[0] === address.domain) throw new PlaceRefused("added", "this site has been added already");
    throw new PlaceRefused("held", holder.enabled ? "your settings already have a sign-in for this site" : "your settings already hold this site, in a sign-in that is switched off");
  }
  const id = Array.from({ length: PLACE_TURNS }, (_, at) => placeId(address.domain, at + 1)).find((made) => !used(made) && !config.profiles.some((profile) => profile.id === made));
  if (!id) throw new PlaceRefused("full", "this site has been added and taken away too often; nothing was changed");
  const ports = new Set<number>([config.daemon.port, ...config.profiles.map((profile) => profile.cdp_port)]);
  let port = CDP_PORT_MIN;
  while (port <= CDP_PORT_MAX && (ports.has(port) || taken(port))) port += 1;
  if (port > CDP_PORT_MAX) throw new PlaceRefused("full", "there is no room for another browser on this computer");

  return {
    id,
    how: "add",
    text: addEntry(before, [
      `id: ${id}`,
      "class: subs",
      `cdp_port: ${port}`,
      `domains: [${address.domain}]`,
      `signin_url: ${quoted(address.url)}`,
      `keepalive: { every: ${PLACE_EVERY}, url: ${quoted(address.url)}, calibrated: false }`,
      "grant_sessions: false",
      `idle_after: ${PLACE_IDLE}`,
    ]),
  };
}

/** What the first look found: where the site sends somebody signed out, or the form it shows them. */
export function withLook(before: string, id: string, look: Look): string {
  if (!look.calibrated) return before;
  const entry = entryOf(before, id);
  if (!isPlaceEntry(entry.node.toJSON())) throw new PlaceRefused("no_such_place", "that isn't a place added here");
  if (look.loginUrl) (entry.node as YAMLMap).set("login_urls", entry.doc.createNode([look.loginUrl], { flow: true }));
  const keepalive = entry.node.get("keepalive");
  if (isMap(keepalive)) {
    keepalive.delete("calibrated");
    if (look.signedOutWhen) (keepalive as YAMLMap).set("signed_out_when", look.signedOutWhen);
  }
  return rewritten(before, entry);
}

/**
 * The person's word over the look after Done: what misread goes, so no later visit answers from it. With nothing left to know signed out by, the place
 * isn't calibrated.
 */
export function withoutMisread(before: string, id: string, misread: { form: boolean; address: boolean }): string {
  const entry = entryOf(before, id);
  if (!isPlaceEntry(entry.node.toJSON())) throw new PlaceRefused("no_such_place", "that isn't a place added here");
  const node = entry.node as YAMLMap;
  if (misread.address) node.delete("login_urls");
  const keepalive = node.get("keepalive");
  if (isMap(keepalive)) {
    if (misread.form) keepalive.delete("signed_out_when");
    if (!node.has("login_urls") && !keepalive.has("signed_out_when")) (keepalive as YAMLMap).set("calibrated", false);
  }
  return rewritten(before, entry);
}

/**
 * Taken away: the entry leaves the settings, so the site goes back to the browser that is signed in to nothing. A switched-off entry would still hold the
 * site. The browser's own data stays on disk.
 */
export function withoutPlace(before: string, id: string): string {
  const { node } = entryOf(before, id);
  if (!isPlaceEntry(node.toJSON())) throw new PlaceRefused("no_such_place", "that isn't a place added here");
  const [from, to] = node.range;
  return before.slice(0, lineStart(before, from)) + before.slice(lineEnd(before, to));
}

export interface Change {
  text: string;
  /** The one profile this change is about, and what it does to it. */
  id: string;
  how: "add" | "remove" | "rewrite";
}

/** What a settings text says, with the first browser where it has no list, as the loader takes it. */
function said(text: string): Record<string, unknown> {
  const value = (parse(text, { logLevel: "error" }) ?? {}) as Record<string, unknown>;
  return Object.hasOwn(value, "profiles") || value["role"] !== undefined ? value : { ...value, profiles: [{ ...FIRST_PROFILE }] };
}

/**
 * Whether the new text differs from the old in that one profile and nothing else. A text edit that took more with it (a list written on one line, say)
 * can still be a file the loader accepts.
 */
function onlyThis(before: string, { text, id, how }: Change): boolean {
  const [old, made] = [said(before), said(text)];
  const split = (value: Record<string, unknown>): { rest: unknown; own: number; others: unknown[] } => {
    const profiles = Array.isArray(value["profiles"]) ? (value["profiles"] as { id?: unknown }[]) : [];
    const { profiles: _, ...rest } = value;
    return { rest, own: profiles.filter((profile) => profile?.id === id).length, others: profiles.filter((profile) => profile?.id !== id) };
  };
  const [a, b] = [split(old), split(made)];
  const expected = { add: [0, 1], remove: [1, 0], rewrite: [1, 1] }[how];
  return a.own === expected[0] && b.own === expected[1] && isDeepStrictEqual(a.rest, b.rest) && isDeepStrictEqual(a.others, b.others);
}

/** Why the loader would not have the new text, by the block it named and never by what it quoted. */
function notAccepted(error: unknown): PlaceRefused {
  const paths = error instanceof ConfigError ? error.problems.map((problem) => problem.path) : [];
  if (paths.some((path) => /^(front_page|bmoretgif)/.test(path))) {
    return new PlaceRefused("settings", "something in your settings already reads this site without a sign-in (the front page or the events list); nothing was changed");
  }
  return new PlaceRefused("settings", "your settings wouldn't accept this; nothing was changed");
}

/**
 * Change the settings file: the new text is checked by the loader and against the old one, written beside the file and renamed over it, and only if the
 * file is still what was read. A copy of the old file stays beside it, with the time in its name. The files stay their owner's alone.
 */
export async function changeSettings<T extends Change>(store: ConfigStore, change: (before: string) => T, between: () => Promise<void> = async () => {}): Promise<T> {
  const target = await realpath(store.file).catch(() => store.file);
  const read = (): Promise<string | null> => readFile(target, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw new PlaceRefused("settings", UNREADABLE);
  });
  const before = await read();
  // No file yet: the settings it started with are the ones to keep.
  const base = before ?? store.current.text;
  let made: T;
  try {
    made = change(base);
    if (before !== null && made.text === before) return made;
    parseConfig(made.text, target);
    if (!onlyThis(base, made)) throw new PlaceRefused("settings", "onebrowser can't make that change to your settings file without changing something else in it; nothing was changed");
  } catch (error) {
    throw error instanceof PlaceRefused ? error : notAccepted(error);
  }

  const mode = before === null ? 0o600 : await stat(target).then((s) => s.mode & 0o700);
  const next = `${target}.${randomBytes(6).toString("hex")}.new`;
  try {
    await mkdir(dirname(target), { recursive: true });
    await writeFile(next, made.text, { mode, flag: "wx" });
    await chmod(next, mode);
    await between();
    if ((await read()) !== before) throw new PlaceRefused("changed", "the settings file changed while this was being written; nothing was changed. Try again");
    if (before !== null) {
      const stamp = new Date().toISOString().replace(/[-:.]/g, "");
      const copy = `${target}.before-place-${stamp}-${randomBytes(2).toString("hex")}`;
      await writeFile(copy, before, { mode, flag: "wx" });
      await chmod(copy, mode);
    }
    await rename(next, target);
  } catch (error) {
    if (error instanceof PlaceRefused) throw error;
    throw new PlaceRefused("settings", "the settings file couldn't be written; nothing was changed");
  } finally {
    await rm(next, { force: true });
  }
  if (!(await store.reload())) throw new PlaceRefused("settings", "the settings were written but onebrowser wouldn't take them; look at the message on the page");
  return made;
}
