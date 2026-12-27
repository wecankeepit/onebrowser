/**
 * Card PU7 (24 December 2026; design in docs/programs-current.md section 7): the one small daily line about what hangs on a hand-kept list or version. Findings 1 (a configured level whose
 * model or effort a program no longer lists), 6 (Node against `engines`), 8 (Chrome's version) and 9 (the tools outside the repository: yt-dlp, ffmpeg). It is one event, `program.stale`, said
 * **only when its words differ from the last one said** (state is the events table, as for the rest of the programs); with nothing to compare with, the first line is said. Nothing here
 * notifies the phone, starts a program for its version beyond `--version` of the two tools, or reads any file but Chrome's `Info.plist` and `package.json`. Never throws.
 */
export const DAY_MS = 24 * 3_600_000;
/** A yt-dlp release (its version is a date) older than this is said to be. Sites change under it; a stale one is the usual reason a video job fails. */
export const YT_DLP_OLD_DAYS = 90;

export interface StaleFacts {
  /** Levels the programs' own lists no longer hold: `claude-code level 2 (model)`. */
  retired: readonly string[];
  /** Surfaces whose level list could not be read (no catalog, or an empty list): their levels were not checked, which is not the same as none being left unlisted. */
  unread?: readonly string[];
  node: string;
  /** The `engines.node` range from package.json (`>=24`), or null where it could not be read. */
  nodeRange: string | null;
  chrome: string | null;
  /** `gone`: the tool's file is not there (ENOENT): said as `not there`, apart from a read that was slow or failed (version null), which keeps the last line's words. */
  tools: readonly { name: string; version: string | null; gone?: boolean }[];
  now: number;
}

/** `>=N` only (the one shape package.json has): whether a Node version meets it; null for any other shape. */
export function meetsRange(version: string, range: string | null): boolean | null {
  const m = range ? /^>=\s*(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(range.trim()) : null;
  if (!m) return null;
  const have = version.replace(/^v/, "").split(".").map((x) => Number(x));
  const want = [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)];
  for (let i = 0; i < 3; i++) {
    const a = have[i] ?? 0;
    if (a !== want[i]) return a > want[i]!;
  }
  return true;
}

/** Days since a date-shaped version (`2026.11.30`, `2026.11.30.232045`), or null where the version is not one. */
export function ageDays(version: string | null, now: number): number | null {
  const m = version ? /^(\d{4})\.(\d{1,2})\.(\d{1,2})(?:\D|$)/.exec(version) : null;
  if (!m) return null;
  const at = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isFinite(at) ? Math.floor((now - at) / DAY_MS) : null;
}

/** The line: the same facts give the same words (no age in days, only the flag), so a day passing says nothing new. */
export function staleLine(facts: StaleFacts): string {
  const parts: string[] = [];
  const unread = [...new Set(facts.unread ?? [])].sort();
  if (facts.retired.length) parts.push(`levels a program no longer lists: ${[...facts.retired].sort().join(", ")}`);
  if (unread.length) parts.push(`list not read: ${unread.join(", ")}`);
  if (!facts.retired.length && !unread.length) parts.push("no level is left unlisted");
  const fits = meetsRange(facts.node, facts.nodeRange);
  parts.push(`node ${facts.node} (engines ${facts.nodeRange ?? "unread"}${fits === false ? ": BELOW IT" : ""})`);
  parts.push(`chrome ${facts.chrome ?? "not read"}`);
  for (const tool of facts.tools) {
    const age = ageDays(tool.version, facts.now);
    parts.push(`${tool.name} ${tool.gone ? "not there" : (tool.version ?? "not read")}${age !== null && age > YT_DLP_OLD_DAYS ? ` (more than ${YT_DLP_OLD_DAYS} days old)` : ""}`);
  }
  return parts.join("; ");
}

export interface StaleDeps {
  now: () => number;
  newestEvent: (type: string) => { at: string; msg: string } | null;
  record: (event: { level: "info" | "warn" | "error"; type: string; msg: string }) => void;
  retired: () => readonly string[];
  /** Surfaces whose list was not read (see `StaleFacts.unread`). */
  unread?: () => readonly string[];
  /**
   * The memory of a first miss, which survives a restart and makes no event of its own (the store's `notice_told`, under `stale-list-unread:<surface>`): the earliest time of a miss. Without it
   * an unread list is said at once.
   */
  marks?: { read: () => ReadonlyMap<string, number>; note: (subject: string, at: number) => void; forget: (subject: string) => void };
  nodeVersion: () => string;
  nodeRange: () => string | null;
  chromeVersion: () => string | null | Promise<string | null>;
  /** Only where no profile runs and no earlier line named a version: the app's own file (macOS). */
  chromeFallback?: () => string | null;
  toolVersions: () => Promise<{ name: string; version: string | null; gone?: boolean }[]>;
}

/** One look: says the line where it differs from the last said (a warn where Node is below its range or a tool is old, else info). Returns what it did. */
export async function runStaleLine(deps: StaleDeps): Promise<"said" | "same" | "failed"> {
  try {
    const now = deps.now();
    const before = deps.newestEvent("program.stale")?.msg ?? null;
    // A read that failed is not a change: what the last line said of that thing stays (and says nothing new), until a read succeeds.
    const tools = await deps.toolVersions().catch(() => []);
    // An unread list is said as such only at the second daily look that cannot read it (a mark at least 20 hours old: the look comes ten minutes after each start, so two restarts in an hour are
    // not "the second day"). The first miss keeps the last line's words, the retired levels of that surface included. Said once, it stays said, with no mark needed; with no last line at all
    // what is true is said at once.
    const unreadNow = deps.unread?.() ?? [];
    const retired = [...deps.retired()];
    const said: string[] = [];
    if (deps.marks) {
      const marks = deps.marks.read();
      for (const surface of unreadNow) {
        const subject = `${UNREAD_MARK}${surface}`;
        const age = marks.has(subject) ? now - marks.get(subject)! : null;
        if (before === null || lastSaysUnread(before, surface) || (age !== null && age >= UNREAD_AFTER_MS)) said.push(surface);
        else {
          if (age === null) deps.marks.note(subject, now);
          retired.push(...lastRetiredOf(before, surface));
        }
      }
      // A list that is read again loses its mark.
      for (const subject of marks.keys()) if (subject.startsWith(UNREAD_MARK) && !unreadNow.includes(subject.slice(UNREAD_MARK.length))) deps.marks.forget(subject);
    } else said.push(...unreadNow);
    const line = staleLine({
      retired,
      unread: said,
      node: deps.nodeVersion(),
      nodeRange: deps.nodeRange(),
      // The running browser's own version; where none runs, the last line's stays (an app updated and waiting for the profiles' restart does not make the line go back and forth); the app's
      // `Info.plist` only where no line has named a version yet.
      chrome: (await deps.chromeVersion()) ?? lastChrome(before) ?? (deps.chromeFallback?.() ?? null),
      tools: tools.map((t) => (t.version === null && !t.gone ? { name: t.name, version: lastTool(before, t.name) } : t)),
      now,
    });
    if (before === line) return "same";
    deps.record({ level: /BELOW IT|days old/.test(line) ? "warn" : "info", type: "program.stale", msg: line });
    return "said";
  } catch {
    return "failed";
  }
}

const UNREAD_MARK = "stale-list-unread:";
/** The first miss of a surface's list must be this old before the line says `list not read` for it. */
export const UNREAD_AFTER_MS = 20 * 3_600_000;

/** Whether the last line said this surface's list was not read. */
export function lastSaysUnread(line: string | null, surface: string): boolean {
  const m = line ? /(?:^|; )list not read: ([^;]*)/.exec(line) : null;
  return m ? m[1]!.split(",").map((s) => s.trim()).includes(surface) : false;
}

/** The retired levels the last line named for one surface (`codex level 2 (model)`), to be kept while that surface's list is unread. */
export function lastRetiredOf(line: string | null, surface: string): string[] {
  const m = line ? /(?:^|; )levels a program no longer lists: ([^;]*)/.exec(line) : null;
  return m ? m[1]!.split(", ").filter((item) => item.startsWith(`${surface} level `)) : [];
}

/** What the last line said of Chrome and of a tool (null where it said "not read" or nothing). */
export function lastChrome(line: string | null): string | null {
  return line ? (/(?:^|; )chrome ([0-9][0-9.]*)(?:;|$)/.exec(line)?.[1] ?? null) : null;
}
export function lastTool(line: string | null, name: string): string | null {
  const escaped = name.replace(/[^A-Za-z0-9-]/g, "");
  return line ? (new RegExp(`(?:^|; )${escaped} ([0-9][^\\s;]*)`).exec(line)?.[1] ?? null) : null;
}

/** The version of ffmpeg from `ffmpeg -version` (the first line: `ffmpeg version 7.1 Copyright …`, `ffmpeg version n9.1`, `ffmpeg version 2026-12-01-git-abc`), or null. */
export function ffmpegVersionOfWords(text: string | null): string | null {
  const first = (text ?? "").split("\n", 1)[0] ?? "";
  return /^ffmpeg version n?(\S+)/.exec(first)?.[1]?.slice(0, 40) ?? null;
}

/** Chrome's version from its `Info.plist` text (`CFBundleShortVersionString`), or null: the fallback where no profile of the daemon runs. */
export function chromeVersionOfPlist(text: string | null): string | null {
  const m = text ? /<key>CFBundleShortVersionString<\/key>\s*<string>([0-9][0-9.]{0,30})<\/string>/.exec(text) : null;
  return m?.[1] ?? null;
}

/** Starts the daily look: the first ten minutes after a start, then every day. */
export function startStaleLine(deps: StaleDeps): { tick: () => Promise<"said" | "same" | "failed">; stop: () => void } {
  const tick = (): Promise<"said" | "same" | "failed"> => runStaleLine(deps);
  const first = setTimeout(() => void tick(), 10 * 60_000);
  const daily = setInterval(() => void tick(), DAY_MS);
  first.unref();
  daily.unref();
  return { tick, stop: () => (clearTimeout(first), clearInterval(daily)) };
}
