/**
 * Card QF1 (23 December 2026): what has had no good result for longer than its own rhythm allows is on the dashboard while it lasts, and is said to the owner once.
 *
 * The look reads rows (`watch.ts`) and keeps `last_good` (migration 090). Only the machine that holds a thing calls it failing, shows it or speaks of it; a machine that takes the hold
 * over is told what the last one knew (`exported`, `take`), so a hold that moves says nothing twice and a good result on either machine ends it for both.
 */
import type { ResolvedConfig } from "../config/load.ts";
import type { NotWorking } from "../api/status.ts";
import type { Notification } from "../notify/index.ts";
import type { JobAdapter } from "../holds/job-state.ts";
import { jobIdentity } from "../holds/jobs.ts";
import type { Registry } from "../registry/index.ts";
import type { LastGoodRow } from "../store/index.ts";
import { decodeFailing, FAILING_KEY, FAILING_MAX, KINDS, type FailingDoc } from "./carried.ts";
import { providerName } from "../payments/providers.ts";
import { DAY_MS, hostOf, NO_GOOD_ANSWER, SIGNED_OUT, watched, type FailingKind, type WatchDeps, type Watched } from "./watch.ts";
import { dayWords } from "./names.ts";

const HOUR_MS = 3_600_000;
/** 14:00Z is 9:00 AM in Baltimore, after both pages and the night's readings. A notice that waited (quiet, a failed send) goes within these hours, else at the next day's look. */
const NOTICE_HOUR_UTC = 14;
const NOTICE_WINDOW_MS = 12 * HOUR_MS;
/** A daemon just started doesn't yet know what it holds: the look is made again after this. */
const SETTLE_MS = 10 * 60_000;
/** Named in one notice; the rest are counted. */
const NAMED = 5;
/** Tries at one day's notice. A machine that can't send says so once that day; the dashboard has it anyway. */
const TRIES = 3;
/** What the owner uses first, first; within a kind what stopped last. */
const FIRST: readonly FailingKind[] = ["seat", "level", "program", "page-model", "page-source", "refresh", "sign-in", "account", "account-page", "backup", "seat-reading", "engine"];
const order = (a: NotWorking, b: NotWorking): number =>
  FIRST.indexOf(a.kind as FailingKind) - FIRST.indexOf(b.kind as FailingKind) || (b.good_at ?? b.first_at ?? "").localeCompare(a.good_at ?? a.first_at ?? "") || a.label.localeCompare(b.label);
const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());
const ms = (value: string | null): number | null => (value === null ? null : Date.parse(value));
const max = (a: string | null, b: string | null): string | null => (a === null ? b : b === null || a >= b ? a : b);
const min = (a: string | null, b: string | null): string | null => (a === null ? b : b === null || a <= b ? a : b);

/** The thing's line without its name: when it was last good, and why it isn't. */
export function standing(item: Pick<NotWorking, "kind" | "good_at" | "first_at" | "why" | "unconfirmed">): string {
  const since = item.good_at ?? item.first_at;
  // Card PA1: its words name the day themselves.
  if (item.kind === "page-model") return item.why;
  if (item.kind === "level") return `can't be used since ${since ? dayWords(since) : "it was set up"}; ${item.why}`;
  const when = item.unconfirmed
    ? `not confirmed since ${since ? dayWords(since) : "it was set up"}`
    : item.good_at
      ? `last good ${dayWords(item.good_at)}`
      : // An engine's row keeps no more than when its check broke: it was good before.
        `${item.kind === "engine" ? "broken" : "never good"} since ${since ? dayWords(since) : "it was set up"}`;
  return `${when}, ${item.why}`;
}

/**
 * A program's, by plain names and the day its trouble began (card PS1): "Codex on this machine has been signed out since 20 December", "Hermes: asked since 20 December, no good answer".
 */
function programLine(label: string, item: NotWorking): string {
  const since = item.first_at ?? item.good_at;
  const day = since ? dayWords(since) : "it was set up";
  return item.why === SIGNED_OUT ? `${label} on this machine has been signed out since ${day}` : `${label}: asked since ${day}, no good answer`;
}

/** The whole line. A level's reads on from its name ("Gemini: levels 3 and 4 can't be used since ..."). */
const line = (label: string, item: NotWorking): string => item.kind === "chrome" ? `${label} has lost its sign-ins to ${item.why}, since ${dayWords(item.began_at ?? item.first_at ?? "")}. Signing in again there fixes it` : (item.kind === "program" && [SIGNED_OUT, NO_GOOD_ANSWER].includes(item.why) ? programLine(label, item) : `${label}${item.kind === "level" ? "" : ":"} ${standing(item)}`);

const LEVEL = /^(.+):(\d+)$/;
const levelWords = (numbers: readonly string[]): string => (numbers.length === 1 ? `level ${numbers[0]}` : `levels ${numbers.slice(0, -1).join(", ")} and ${numbers.at(-1)}`);

/** The levels of one site or program are one line, where its first stands; one that stopped on another day or for another cause says so in it. */
export function linesOf(items: readonly NotWorking[]): NotWorking[] {
  const of = (item: NotWorking): string | null => (item.kind === "level" ? (LEVEL.exec(item.name)?.[1] ?? null) : null);
  return items.flatMap((item, i) => {
    const site = of(item);
    if (site === null) return [item];
    if (items.findIndex((other) => of(other) === site) !== i) return [];
    const levels = items.filter((other) => of(other) === site).sort((a, b) => a.name.localeCompare(b.name));
    const number = (one: NotWorking): string => LEVEL.exec(one.name)![2]!;
    const day = (one: NotWorking): string => dayWords(one.first_at!);
    const first = levels.reduce((a, b) => (b.first_at! < a.first_at! ? b : a));
    const others = new Map<string, NotWorking[]>();
    for (const one of levels) if (day(one) !== day(first) || one.why !== first.why) others.set(`${day(one)} ${one.why}`, [...(others.get(`${day(one)} ${one.why}`) ?? []), one]);
    const aside = [...others.values()].map((group) => `${levelWords(group.map(number))}${day(group[0]!) === day(first) ? "" : ` since ${day(group[0]!)}`}${group[0]!.why === first.why ? "" : `: ${group[0]!.why}`}`);
    return [{
      ...first, name: site, label: `${first.label.slice(0, first.label.lastIndexOf(":"))}: ${levelWords(levels.map(number))}`, why: `${first.why}${aside.length > 0 ? ` (${aside.join("; ")})` : ""}`,
      began_at: levels.map((one) => one.began_at).sort()[0]!, said_at: levels.every((one) => one.said_at !== null) ? levels.map((one) => one.said_at).sort().at(-1)! : null,
    }];
  });
}

const NOTICE_TITLE = { one: "1 thing stopped working", many: "things stopped working" } as const;

export function failingNotice(items: readonly NotWorking[], url: string): Notification {
  // The pages of one provider are one thing: they stand behind one sign-in.
  const pages = (item: NotWorking): string | null => (item.kind === "account-page" ? providerName(item.name.slice(0, item.name.indexOf(":"))) : null);
  const things = linesOf(items).filter((item, i, all) => pages(item) === null || all.findIndex((other) => pages(other) === pages(item)) === i);
  const labelOf = (item: NotWorking): string => (pages(item) !== null && items.filter((other) => pages(other) === pages(item)).length > 1 ? `The pages of ${pages(item)}` : item.label);
  const named = things.slice(0, NAMED).map((item) => `${line(labelOf(item), item)}.`);
  const rest = things.length - named.length;
  return {
    title: things.length === 1 ? NOTICE_TITLE.one : `${things.length} ${NOTICE_TITLE.many}`,
    body: [...named, ...(rest > 0 ? [`And ${rest} more, on the dashboard.`] : [])].join("\n"),
    url,
  };
}

/** A machine's own, never told to another: its copy of the store, and a sign-in, which is that of its own browser. The other's says nothing of this one. */
const OWN: ReadonlySet<string> = new Set(["backup", "sign-in", "program"]);

export interface FailingDeps {
  registry: Registry;
  config: () => ResolvedConfig;
  /** Whether this machine may speak for the hold (it holds it, and has read what the last holder left). */
  mine: (identity: string, now: number) => boolean;
  startedAt?: number;
  programLevels?: WatchDeps["programLevels"];
  programs?: WatchDeps["programs"];
  lineDown?: WatchDeps["lineDown"];
  /** Card SO1: whether a web seat's site is signed out in Chrome here and confirmed: its own row and notice say so, and this does not say it again. */
  signedOut?: (site: string) => boolean;
  /** Card SO2: Chrome's lost sign-ins to several accounts at once (`ChromeSignIns`): the things it stands for give way to its one line. */
  chromeLost?: { covers: (kind: string, name: string) => boolean; item: () => NotWorking | null; markSaid: (now: number) => void };
}

export class Failing {
  readonly #deps: FailingDeps;
  readonly #startedAt: number;
  #found: { item: NotWorking; key: string }[] = [];
  #lookedAt: number | null = null;
  #triedAt = -Infinity;
  /** The tries at the notice of the day that began at `at`. */
  #tries = { at: 0, count: 0 };
  /** When each engine last answered a client well, and how far the events have been read for it. */
  readonly #answers = new Map<string, string>();
  #answersTo: string | null = null;

  constructor(deps: FailingDeps) {
    this.#deps = deps;
    this.#startedAt = deps.startedAt ?? Date.now();
  }

  /** What this machine shows, in the notice's order, a line each. */
  get items(): readonly NotWorking[] {
    return linesOf(this.#shown().map(({ item }) => item));
  }

  /** What is found, but for what a signed-out site's own row already says: the site's answers and the list of its models. */
  #shown(): { item: NotWorking; key: string }[] {
    const lost = this.#deps.chromeLost;
    const group = lost?.item() ?? null;
    const rest = this.#found.filter(({ item }) => !((item.kind === "seat" || item.kind === "seat-reading") && this.#deps.signedOut?.(item.name) === true) && !(lost?.covers(item.kind, item.name) === true));
    return group ? [{ item: group, key: `chrome ${group.name}` }, ...rest] : rest;
  }

  /** Whether the dashboard's block names it, so that no other row says the same thing. */
  names(kind: FailingKind, name: string): boolean {
    return this.#found.some(({ key }) => key === `${kind} ${name}`);
  }

  /** From the maintenance tick: a look an hour (rows only), and the day's notice. */
  async tick(now: number = Date.now()): Promise<void> {
    const settled = this.#startedAt + SETTLE_MS;
    const due = this.#lookedAt === null || now - this.#lookedAt >= HOUR_MS || (this.#lookedAt < settled && now >= settled) || (this.#lookedAt < noticeTime(now) && now >= noticeTime(now));
    if (due) this.look(now);
    if (now >= settled) await this.#say(now);
  }

  look(now: number = Date.now()): readonly NotWorking[] {
    const { registry } = this.#deps;
    const { store } = registry;
    const kept = new Map(store.lastGood().map((row) => [`${row.kind} ${row.name}`, row]));
    const rowOf = (kind: string, name: string): LastGoodRow | undefined => kept.get(`${kind} ${name}`);
    const stamp = new Date(now).toISOString();
    let read = false;
    // Read once a look at most, and only what is new since the last one.
    const answered = (engine: string): string | null => {
      if (!read) {
        const rows = store.answeredOkSince(this.#answersTo ?? new Date(now - KINDS.engine * DAY_MS).toISOString());
        for (const row of rows) {
          const id = / (\S+) on \S+ \S+: ok in /.exec(row.msg)?.[1];
          if (id) this.#answers.set(id, row.at);
        }
        this.#answersTo = stamp;
        read = true;
      }
      return this.#answers.get(engine) ?? null;
    };
    const list = watched({ registry, config: this.#deps.config(), now, known: (kind, name) => rowOf(kind, name)?.good_at ?? null, kept: (kind, name) => rowOf(kind, name) !== undefined, answered, ...(this.#deps.programLevels ? { programLevels: this.#deps.programLevels } : {}), ...(this.#deps.programs ? { programs: this.#deps.programs } : {}), ...(this.#deps.lineDown ? { lineDown: this.#deps.lineDown } : {}) });
    const found: { item: NotWorking; key: string }[] = [];
    // Off for more than 12 hours (card KB1): nothing could be good meanwhile, so the days count from the return, unless it was failing already.
    const back = store.newestEvent("keepalive.back", { since: new Date(now - 30 * DAY_MS).toISOString() })?.at ?? null;
    for (const thing of list) {
      const was = rowOf(thing.kind, thing.name);
      kept.delete(`${thing.kind} ${thing.name}`);
      if (thing.unknown) continue;
      const row: LastGoodRow = {
        kind: thing.kind, name: thing.name, identity: thing.identity,
        good_at: max(was?.good_at ?? null, thing.good), first_at: min(was?.first_at ?? null, thing.first), began_at: was?.began_at ?? null, said_at: was?.said_at ?? null,
      };
      if (thing.trouble) row.first_at = thing.bad ? min(was?.first_at && was.first_at > (row.good_at ?? "") ? was.first_at : null, thing.first) : null;
      // Another machine's thing: its last good time is kept, for the day this one takes it over; whether it is failing is the holder's to say.
      if (thing.identity === null || this.#deps.mine(thing.identity, now)) {
        const bad = thing.bad && (row.good_at === null || thing.bad.at > row.good_at) ? thing.bad : null;
        const since = max(thing.trouble ? row.first_at : (row.good_at ?? row.first_at), thing.neutral ?? null);
        // A thing that is given no days fails with its first failure.
        const failing = since !== null && (thing.limitDays === 0 || now - Date.parse(row.began_at === null ? max(since, back)! : since) > thing.limitDays * DAY_MS) && (bad !== null || !thing.needsBad);
        if (failing) {
          if (row.began_at === null) this.#record("warn", "failing.began", thing, line(thing.label, this.#item(thing, row, bad)));
          row.began_at ??= stamp;
          found.push({ item: this.#item(thing, row, bad), key: `${thing.kind} ${thing.name}` });
        } else {
          if (row.began_at !== null) this.#record("info", "failing.over", thing, `${thing.label}: good again`);
          row.began_at = null;
          row.said_at = null;
        }
      }
      if (!was || (Object.keys(row) as (keyof LastGoodRow)[]).some((key) => row[key] !== was[key])) store.putLastGood(row);
    }
    // Switched off, or no longer in the config: forgotten, so that it counts afresh if it comes back.
    for (const gone of kept.values()) store.dropLastGood(gone.kind, gone.name);
    this.#found = found.sort((a, b) => order(a.item, b.item));
    this.#lookedAt = now;
    return this.items;
  }

  #record(level: "info" | "warn", type: "failing.began" | "failing.over", thing: Watched, msg: string): void {
    const event = { level, ...(thing.profile ? { profile: thing.profile } : {}), msg };
    this.#deps.registry.record(type === "failing.began" ? { ...event, type: "failing.began" } : { ...event, type: "failing.over" });
  }

  #item(thing: Watched, row: LastGoodRow, bad: { at: string; why: string } | null): NotWorking {
    const cards = thing.profile ? this.#deps.registry.store.openChallenges(thing.profile) : [];
    const card = cards.find((row) => row.kind === "login" || thing.host === undefined || (thing.host !== "" && hostOf(row.url) === thing.host));
    return {
      kind: thing.kind, name: thing.shown ?? thing.name, label: thing.label, good_at: thing.trouble ? null : row.good_at, first_at: row.first_at, began_at: row.began_at, said_at: row.said_at,
      why: bad?.why ?? "not tried since", unconfirmed: thing.unconfirmed === true, challenge: card?.id ?? null,
    };
  }

  /** The day's one notice: what was already failing at the day's look and hasn't been said. */
  async #say(now: number): Promise<void> {
    const { registry } = this.#deps;
    const at = noticeTime(now);
    if (now < at || now >= at + NOTICE_WINDOW_MS || now - this.#triedAt < HOUR_MS || registry.store.quietUntil()) return;
    const by = new Date(at + SETTLE_MS).toISOString();
    const saidToday = this.#found.some(({ item }) => item.said_at !== null && Date.parse(item.said_at) >= at);
    // Card PA1: the pages' AI doesn't wait for the next day's look, whatever was said today: until it is repaired every run is for nothing.
    const due = this.#shown().filter(({ item }) => item.said_at === null && item.began_at !== null && (item.kind === "page-model" || (!saidToday && item.began_at <= by)));
    if (due.length === 0) return;
    // The first try of the day that fails leaves its event; a daemon started after it finds that, and leaves the day be.
    if (this.#tries.at !== at) this.#tries = { at, count: this.#triedBefore(at) ? TRIES : 0 };
    if (this.#tries.count >= TRIES) return;
    // Card QM1: quiet pressed on another machine a moment ago.
    if (await registry.quietBeforeNotice()) return;
    this.#tries.count += 1;
    this.#triedAt = now;
    if ((await registry.notify(null, failingNotice(due.map(({ item }) => item), registry.dashboardUrl), { failureSaid: this.#tries.count > 1 })) !== "sent") return;
    const said = new Date(now).toISOString();
    for (const row of registry.store.lastGood()) if (due.some(({ key }) => key === `${row.kind} ${row.name}`)) registry.store.putLastGood({ ...row, said_at: said });
    if (due.some(({ item }) => item.kind === "chrome")) this.#deps.chromeLost?.markSaid(now);
    const told = new Set(due.map(({ key }) => key));
    this.#found = this.#found.map(({ item, key }) => ({ item: told.has(key) ? { ...item, said_at: said } : item, key }));
  }

  #triedBefore(at: number): boolean {
    const since = new Date(at).toISOString();
    return ["notify.failed", "notify.suppressed"].some((type) => [NOTICE_TITLE.one, NOTICE_TITLE.many].some((words) => this.#deps.registry.store.newestEvent(type, { since, like: `%${words}%` }) !== null));
  }

  /* ---------- between the machines ---------- */

  /** What the next holder of `identity` is told. */
  exported(identity: string): FailingDoc[] {
    return this.#deps.registry.store
      .lastGood()
      .filter((row) => row.identity === identity && !OWN.has(row.kind))
      .slice(0, FAILING_MAX)
      .map((row) => ({ kind: row.kind, name: row.name, good: ms(row.good_at), first: ms(row.first_at), began: ms(row.began_at), said: ms(row.said_at) }));
  }

  /**
   * What the last holder of `identity` left. The later good result wins, and what was begun and said goes with it: a good result here that is later than theirs has ended theirs, and the
   * other way round. A time in the future is not believed. Answers how many rows moved.
   */
  take(identity: string, docs: readonly FailingDoc[], now: number = Date.now()): number {
    const { store } = this.#deps.registry;
    const kept = new Map(store.lastGood().map((row) => [`${row.kind} ${row.name}`, row]));
    const past = (value: number | null): string | null => iso(value !== null && value <= now + 5 * 60_000 ? value : null);
    let moved = 0;
    for (const doc of docs) {
      const was = kept.get(`${doc.kind} ${doc.name}`);
      // A thing goes with one hold: another hold's document says nothing of it, and none of what is a machine's own.
      if (OWN.has(doc.kind) || (was && was.identity !== identity)) continue;
      const theirs = { good_at: past(doc.good), began_at: past(doc.began), said_at: past(doc.said) };
      const good = max(was?.good_at ?? null, theirs.good_at);
      const same = (was?.good_at ?? null) === theirs.good_at;
      const from = !was || same ? null : good === theirs.good_at ? theirs : was;
      const row: LastGoodRow = {
        kind: doc.kind, name: doc.name, identity, good_at: good, first_at: min(was?.first_at ?? null, past(doc.first)),
        began_at: from ? from.began_at : min(was?.began_at ?? null, theirs.began_at),
        said_at: from ? from.said_at : max(was?.said_at ?? null, theirs.said_at),
      };
      if (was && (Object.keys(row) as (keyof LastGoodRow)[]).every((key) => row[key] === was[key])) continue;
      store.putLastGood(row);
      moved += 1;
    }
    if (moved > 0) this.#lookedAt = null;
    return moved;
  }

  /** A job's state with this machine's memory of its things beside it, under the one key `failing`; an older build passes the key over. */
  carriedBy(adapter: JobAdapter): JobAdapter {
    const identity = jobIdentity(adapter.name);
    // Every field of the adapter goes on as it is (card TS1, third round: this once named three of them, and the page never went on unread in the daemon); only `export` and `import` are
    // replaced. `goesOn` is called through the adapter, so a method that uses `this` still has it.
    return {
      ...adapter,
      ...(adapter.goesOn ? { goesOn: () => adapter.goesOn!() } : {}),
      export: () => {
        const own = this.exported(identity);
        return { ...adapter.export(), ...(own.length > 0 ? { [FAILING_KEY]: own } : {}) };
      },
      import: (state, from) => {
        const taken = adapter.import(state, from);
        const moved = this.take(identity, decodeFailing(state[FAILING_KEY]));
        return { applied: taken.applied + moved, words: taken.words };
      },
    };
  }
}

/** 14:00Z of the day whose notice hours `now` is in or before. */
function noticeTime(now: number): number {
  const day = new Date(now);
  const today = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), NOTICE_HOUR_UTC);
  return now < today && now < today - DAY_MS + NOTICE_WINDOW_MS ? today - DAY_MS : today;
}
