/**
 * Three trial days of reading the owner's own prompts: once a day, by
 * code and never by an AI model, in the owner's own Chrome, Google's activity pages for the home speaker and for Gemini, and on chatgpt.com the chat list
 * and only the chats that are new or changed since the last read. claude.ai is not part of it.
 *
 * The prompts go into one folder that the owner's account alone can open (`promptFolder`), one file a read, written under another name and renamed when
 * whole. They are in no event, log line, answer, store row or backup of the daemon; what is said of a read elsewhere is counts (`report`).
 *
 * The bounds are in the code and not in a setting. Nothing is read until the owner's computer is told to start (`POST /api/prompt-reads`), once ever. Each
 * site is read once a calendar day, on three days, and a day counts as soon as its tab was opened, whatever came of it. After three days, or a week, it ends;
 * going on needs the owner's new word and new code.
 *
 * What the list can't show: a chat that was the newest at the last read and got another message has the same place, so nothing says that it changed. It is
 * not opened, and `unsure` counts it.
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { FastifyReply, FastifyRequest } from "fastify";
import { defaultDirs } from "../paths.ts";
import type { PageLine, PageOrder, PageSaid } from "./page-line.ts";
import { LOOKS, ORDER_MS, settle, TAKE_MS } from "./prompt-look.ts";
import { canon, fnv1a } from "./snippets.ts";

export const READ_SITES = ["speaker", "gemini", "chatgpt"] as const;
export type ReadSite = (typeof READ_SITES)[number];

export const TRIAL_DAYS = 3;
/** The trial's end, whether or not each site had its three days. */
export const TRIAL_ENDS_MS = 7 * 24 * 3_600_000;
/** The extension's own list of what it opens for a read; a test holds it to `LOOKS`. An extension before 0.5.0 doesn't know the order and opens nothing. */
export const READ_PAGES = READ_SITES.map((site) => LOOKS[site]);
/** From this hour of the owner's day (the first read is made at once): after their evening, before the daemon's own jobs at 4. */
export const READ_FROM_HOUR = 2;
/** After a try that opened nothing. */
export const AGAIN_MS = 10 * 60_000;
/** The most chats opened in one read; the list shows about eleven. */
export const MOST_CHATS = 12;
/** A turn of the daemon's own and the entry it left, on Google's pages, whose times are to the minute. */
const NEAR_MS = 3 * 60_000;

/** Where the prompts are kept: beside the daemon's usual data folder in the owner's home, never in the daemon's own (which is copied, and may be on a drive others read). */
export const promptFolder = (platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, home = homedir()): string => `${defaultDirs(platform, env, home).data}-prompts`;

/** What a prompt is known by from one read to the next, without its words. */
interface Key {
  id: string | null;
  /** Google: date and time. ChatGPT: chat and position. */
  at: string;
  fnv: number;
}

/** What a site's last good read left for the next one. */
interface Kept {
  at: string;
  keys: Key[];
  /** ChatGPT: the list's order. */
  order?: string[];
}

interface Trial {
  startedAt: string;
  reads: { site: ReadSite; day: string; at: string }[];
  kept: Partial<Record<ReadSite, Kept>>;
}

export interface Prompt {
  id: string | null;
  chat: string | null;
  position: number | null;
  text: string;
  /** Cut short on the page (it ends in "…", or a control offers more), or longer than is read. */
  cut: boolean;
  /** As shown, by the page's own clock: Google to the minute; ChatGPT shows none, and `between` stands alone. */
  date: string | null;
  time: string | null;
  /** The last read of the site that finished, and this one. */
  between: [string | null, string];
  /** Whether this prompt was there at the last read. */
  seen: boolean;
  /** False where the page's word before a prompt wasn't known, and this is its entry's first text. */
  sure: boolean;
  /** Pictures or files beside the message; their names are not read. */
  beside: number;
  /** The daemon's own turn that left it: `exact` by the text's checksum, `likely` by time and length. */
  turn: { id: number; match: "exact" | "likely" } | null;
}

/** A read as it may be told: counts, no words. */
export interface ReadReport {
  site: ReadSite;
  day: string;
  started: string;
  ended: string;
  finished: boolean;
  why: string | null;
  counts: Record<string, number>;
  /** Whether the newest prompt of the last read was found again; null where there was none. False is a gap. */
  reachedLast: boolean | null;
}

export interface OwnTurn {
  id: number;
  site: string;
  startedAt: string;
  inputChars: number;
  inputFnv: number;
}

export interface ReadsDeps {
  line: PageLine;
  exclusive: <T>(job: () => Promise<T>) => Promise<T> | null;
  folder: string;
  /** The daemon's own turns since a moment. */
  ownTurns: (since: Date) => OwnTurn[];
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  now?: () => Date;
  hurry?: number;
}

const two = (n: number) => String(n).padStart(2, "0");
const dayOf = (at: Date) => `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;

/** Which chats changed: those that stand above a chat they stood below, or are new above a known one. `reached` is false where no chat kept its place. */
export function changedChats(before: readonly string[], now: readonly string[]): { changed: string[]; reached: boolean } {
  // From the end up, as long as the old order holds; a chat not known before counts as older than the list while nothing known stands below it.
  let from = now.length;
  let last = Infinity;
  let known = false;
  for (let i = now.length - 1; i >= 0; i--) {
    const was = before.indexOf(now[i]!);
    if (was < 0 ? known : was > last) break;
    if (was >= 0) (known = true), (last = was);
    from = i;
  }
  return known ? { changed: now.slice(0, from), reached: true } : { changed: [...now], reached: false };
}

const text = (v: unknown): string => (typeof v === "string" ? v : "");
const some = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const count = (v: unknown): number => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : 0);
const rows = (v: unknown): PageSaid[] => (Array.isArray(v) ? v.filter((x): x is PageSaid => typeof x === "object" && x !== null) : []);
const uuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(v);

/** An entry's shown date and time as a moment, by this computer's clock, which is the page's (the same Chrome). */
export function momentOf(date: string | null, time: string | null): number | null {
  const d = /^(\d{4})(\d\d)(\d\d)$/.exec(date ?? "");
  const t = /^(\d{1,2}):(\d\d)(?: ([AP])M)?$/.exec(time ?? "");
  if (!d || !t) return null;
  const hour = t[3] ? (Number(t[1]) % 12) + (t[3] === "P" ? 12 : 0) : Number(t[1]);
  return new Date(Number(d[1]), Number(d[2]) - 1, Number(d[3]), hour, Number(t[2])).getTime();
}

export class PromptReads {
  readonly #deps: ReadsDeps;
  #busy = false;
  #tried = 0;

  constructor(deps: ReadsDeps) {
    this.#deps = deps;
  }

  #now(): Date {
    return this.#deps.now?.() ?? new Date();
  }

  get #file(): string {
    return join(this.#deps.folder, "trial.json");
  }

  /** The folder, made for this account alone; an error where another could read it. */
  #private(): void {
    mkdirSync(this.#deps.folder, { recursive: true, mode: 0o700 });
    const is = lstatSync(this.#deps.folder);
    if (!is.isDirectory()) throw new Error("the prompts' folder is not a folder");
    if (process.platform !== "win32" && ((is.mode & 0o077) !== 0 || is.uid !== process.getuid?.())) throw new Error("the prompts' folder can be opened by another account");
  }

  #write(name: string, value: unknown): void {
    this.#private();
    const to = join(this.#deps.folder, name);
    writeFileSync(`${to}.part`, JSON.stringify(value), { mode: 0o600 });
    renameSync(`${to}.part`, to);
  }

  #trial(): Trial | null {
    return existsSync(this.#file) ? (JSON.parse(readFileSync(this.#file, "utf8")) as Trial) : null;
  }

  /** The owner's start, once ever. */
  start(): boolean {
    if (this.#trial()) return false;
    this.#write("trial.json", { startedAt: this.#now().toISOString(), reads: [], kept: {} } satisfies Trial);
    return true;
  }

  /** What may be told: when it started, whether it is over, and each read's counts. */
  status(): { startedAt: string | null; over: boolean; reports: ReadReport[] } {
    const trial = this.#trial();
    const file = join(this.#deps.folder, "reports.json");
    return { startedAt: trial?.startedAt ?? null, over: trial !== null && this.#over(trial), reports: existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as ReadReport[]) : [] };
  }

  #over(trial: Trial): boolean {
    return this.#now().getTime() - Date.parse(trial.startedAt) > TRIAL_ENDS_MS || READ_SITES.every((site) => trial.reads.filter((r) => r.site === site).length >= TRIAL_DAYS);
  }

  /** The site due now, or null. */
  due(): ReadSite | null {
    const trial = this.#trial();
    const now = this.#now();
    if (!trial || this.#over(trial)) return null;
    const today = dayOf(now);
    // The first day is read at once; every other after the hour, however late.
    if (today !== dayOf(new Date(trial.startedAt)) && now.getHours() < READ_FROM_HOUR) return null;
    return READ_SITES.find((site) => {
      const had = trial.reads.filter((r) => r.site === site);
      return had.length < TRIAL_DAYS && !had.some((r) => r.day === today);
    }) ?? null;
  }

  /** Once a minute: the site that is due, if any. */
  async tick(): Promise<void> {
    if (this.#busy || this.#now().getTime() - this.#tried < AGAIN_MS) return;
    this.#busy = true;
    try {
      for (let site = this.due(); site; site = this.due()) {
        if (await this.#read(site)) continue;
        this.#tried = this.#now().getTime();
        return;
      }
    } finally {
      this.#busy = false;
    }
  }

  /** One read. False where no tab was opened, and the day still stands open. */
  async #read(site: ReadSite): Promise<boolean> {
    const { line } = this.#deps;
    if (!line.present) return false;
    const job = this.#deps.exclusive(async () => {
      this.#private();
      const quick = (ms: number) => Math.max(1, ms / (this.#deps.hurry ?? 1));
      const tab = line.offer();
      const ask = async (order: PageOrder, ms = ORDER_MS) => (await tab.ask(order, quick(ms))).said;
      const started = this.#now();
      try {
        const first = await tab.ask({ do: "openPrompts", url: LOOKS[site] }, quick(TAKE_MS));
        if (first.said ? first.said["opened"] !== true : !first.handed) return false;
        // Written before anything is read: this day has had its read of this site.
        const trial = this.#trial()!;
        trial.reads.push({ site, day: dayOf(started), at: started.toISOString() });
        this.#write("trial.json", trial);
        const found: Found = { prompts: [], counts: {}, reachedLast: null, why: null };
        try {
          const settled = (good: (said: PageSaid) => boolean) => settle(() => ask({ do: "history", what: "look" }), good, quick);
          if (site === "chatgpt") await this.#chatgpt(found, trial.kept.chatgpt ?? null, ask, settled, started);
          else await this.#google(found, trial.kept[site] ?? null, ask, settled, started);
        } catch (error) {
          found.why = `the read broke off (${(error as Error).name})`;
        }
        this.#keep(site, found, trial, started);
        return true;
      } finally {
        await line.end(tab, quick(10_000));
      }
    });
    return job ? await job : false;
  }

  async #google(found: Found, last: Kept | null, ask: Ask, settled: Settled, started: Date): Promise<void> {
    found.why = await settled(() => true);
    if (found.why) return;
    const said = await ask({ do: "prompts", what: "entries" });
    if (!Array.isArray(said?.["entries"])) return void (found.why = "the page's entries could not be read");
    found.zone = some(said["zone"]);
    const entries = rows(said["entries"]);
    const own = entries.filter((e) => e["kind"] === "prompt" || e["kind"] === "unsure");
    for (const e of own) {
      const prompt = { id: some(e["id"]), chat: null, position: null, text: text(e["text"]), cut: e["cut"] === true, date: some(e["date"]), time: some(e["time"]), beside: 0, sure: e["kind"] === "prompt" };
      found.prompts.push({ ...prompt, between: [last?.at ?? null, started.toISOString()], seen: false, turn: null });
    }
    found.counts = {
      entries: entries.length,
      other: entries.filter((e) => e["kind"] === "other").length,
      unsure: own.filter((e) => e["kind"] === "unsure").length,
      unknown: entries.filter((e) => e["kind"] === "unknown").length,
      labelLonger: own.filter((e) => e["labelLonger"] === true).length,
      withoutWordsBeside: own.filter((e) => count(e["rest"]) < 12).length,
    };
    if (!entries.length) found.why = "the page showed no entry";
    else if (!own.length) found.why = "no entry was known as a prompt";
  }

  async #chatgpt(found: Found, last: Kept | null, ask: Ask, settled: Settled, started: Date): Promise<void> {
    found.why = await settled((said) => count(said["chats"]) > 0);
    if (found.why) return;
    const said = await ask({ do: "prompts", what: "list" });
    if (!Array.isArray(said?.["ids"])) return void (found.why = "the chat list could not be read");
    found.zone = some(said["zone"]);
    const order = (said["ids"] as unknown[]).filter(uuid);
    if (!order.length) return void (found.why = "the chat list showed no chat");
    found.order = order;
    found.counts = { listed: order.length, pinned: count(said["pinned"]), opened: 0, turnsNotDrawn: 0, unsure: last ? 1 : 0 };
    // The first read only learns the list: nothing is "changed since the last read" yet.
    if (!last?.order) return;
    const { changed, reached } = changedChats(last.order, order);
    found.reachedLast = reached;
    if (changed.includes(last.order[0]!)) found.counts["unsure"] = 0;
    found.counts["changed"] = changed.length;
    // Oldest first, so that where the read breaks off, what is missing is the newest and is found by the next one.
    const open = changed.reverse().slice(0, MOST_CHATS);
    let before = new Set<string>();
    for (const id of open) {
      if ((await ask({ do: "prompts", what: "open", id }))?.["clicked"] !== true) return void (found.why = "a chat could not be opened");
      found.counts["opened"]!++;
      found.why = await settled((s) => s["at"] === "chat");
      if (found.why) return;
      const chat = await ask({ do: "prompts", what: "chat" });
      const messages = rows(chat?.["messages"]);
      if (chat?.["chat"] !== id || !messages.length || messages.some((m) => before.has(text(m["id"])))) return void (found.why = "a chat's messages could not be read");
      before = new Set(messages.map((m) => m["id"]).filter(uuid));
      found.counts["turnsNotDrawn"]! += count(chat["empty"]);
      for (const m of messages) {
        const prompt = { id: uuid(m["id"]) ? m["id"] : null, chat: id, position: count(m["position"]) || null, text: text(m["text"]), cut: m["cut"] === true, date: null, time: null, beside: count(m["beside"]), sure: true };
        found.prompts.push({ ...prompt, between: [last.at, started.toISOString()], seen: false, turn: null });
      }
    }
  }

  /** The daemon's own turn behind a prompt. */
  #turnOf(site: ReadSite, prompt: Prompt, turns: readonly OwnTurn[]): Prompt["turn"] {
    const at = momentOf(prompt.date, prompt.time);
    const form = canon(prompt.text);
    const near = turns.filter((t) => site === "chatgpt" || (at !== null && Math.abs(Date.parse(t.startedAt) - at) <= NEAR_MS));
    const exact = near.find((t) => t.inputFnv === fnv1a(form));
    if (exact) return { id: exact.id, match: "exact" };
    const chars = form.length;
    const likely = site === "chatgpt" ? undefined : near.find((t) => (prompt.cut ? chars > 20 && t.inputChars >= chars : Math.abs(t.inputChars - chars) <= Math.max(2, t.inputChars * 0.02)));
    return likely ? { id: likely.id, match: "likely" } : null;
  }

  /** The read's file, its report, and what the next read needs of it. */
  #keep(site: ReadSite, found: Found, trial: Trial, started: Date): void {
    const last = trial.kept[site] ?? null;
    const keyOf = (p: Prompt): Key => ({ id: p.id, at: p.chat ? `${p.chat} ${p.position}` : `${p.date} ${p.time}`, fnv: fnv1a(p.text) });
    const same = (a: Key, b: Key) => a.at === b.at && a.fnv === b.fnv;
    const keys = found.prompts.map(keyOf);
    const before = last?.keys ?? [];
    const turns = this.#deps.ownTurns(new Date(started.getTime() - 40 * 24 * 3_600_000)).filter((t) => t.site === (site === "chatgpt" ? "chatgpt.com" : "gemini.google.com"));
    found.prompts.forEach((p, n) => {
      p.seen = before.some((b) => same(b, keys[n]!) || (p.chat !== null && b.id !== null && b.id === p.id));
      p.turn = site === "speaker" ? null : this.#turnOf(site, p, turns);
    });
    const both = before.flatMap((b) => { const k = keys.find((x) => same(x, b)); return k ? [[b, k] as const] : []; });
    if (site !== "chatgpt" && last && !found.why) found.reachedLast = before.slice(0, 3).some((b) => keys.some((k) => same(k, b)));
    const report: ReadReport = {
      site,
      day: dayOf(started),
      started: started.toISOString(),
      ended: this.#now().toISOString(),
      finished: found.why === null,
      why: found.why,
      counts: {
        ...found.counts,
        prompts: found.prompts.length,
        new: found.prompts.filter((p) => !p.seen).length,
        cut: found.prompts.filter((p) => p.cut).length,
        empty: found.prompts.filter((p) => !p.text).length,
        withId: found.prompts.filter((p) => p.id).length,
        withTime: found.prompts.filter((p) => momentOf(p.date, p.time) !== null).length,
        beside: found.prompts.filter((p) => p.beside).length,
        longest: Math.max(0, ...found.prompts.map((p) => p.text.length)),
        ownTurns: found.prompts.filter((p) => p.turn).length,
        // Of the prompts both this read and the last one hold: how many kept the page's id.
        both: both.length,
        sameId: both.filter(([b, k]) => b.id !== null && b.id === k.id).length,
      },
      reachedLast: found.reachedLast,
    };
    const stamp = started.toISOString().replace(/[-:]|\.\d+/g, "");
    this.#write(`read-${site}-${stamp}.json`, { version: 1, trial: true, account: "own", zone: found.zone ?? null, ...report, prompts: found.prompts });
    this.#write("reports.json", [...this.status().reports, report]);
    if (found.why === null) {
      // ChatGPT: the keys of chats not opened this time stay known.
      const opened = new Set(found.prompts.map((p) => p.chat));
      trial.kept[site] = { at: started.toISOString(), keys: site === "chatgpt" ? [...keys, ...before.filter((b) => !opened.has(b.at.split(" ")[0]!))] : keys, ...(found.order ? { order: found.order } : {}) };
      this.#write("trial.json", trial);
    }
    this.#deps.record({ level: found.why ? "warn" : "info", type: "seat.prompt_read", msg: `${site}: ${found.why ?? "read"}; ${report.counts["prompts"]} prompts, ${report.counts["new"]} new${report.reachedLast === false ? ", a gap since the last read" : ""}` });
  }
}

type Ask = (order: PageOrder, ms?: number) => Promise<PageSaid | null>;
type Settled = (good: (said: PageSaid) => boolean) => Promise<string | null>;
interface Found {
  prompts: Prompt[];
  counts: Record<string, number>;
  reachedLast: boolean | null;
  why: string | null;
  zone?: string | null;
  order?: string[];
}

/** `POST /api/prompt-reads {start: true}` and `GET /api/prompt-reads`: the owner's computer alone; counts, never a prompt. */
export function registerReadsRoutes(
  app: Record<"get" | "post", (path: string, handler: (request: FastifyRequest, reply: FastifyReply) => unknown) => unknown>,
  reads: PromptReads,
  operatorHere: (request: FastifyRequest) => Promise<boolean>,
): void {
  app.get("/api/prompt-reads", async (request, reply) => ((await operatorHere(request)) ? reply.header("cache-control", "no-store").send(reads.status()) : reply.code(403).send({ error: "forbidden" })));
  app.post("/api/prompt-reads", async (request, reply) => {
    if (!(await operatorHere(request))) return reply.code(403).send({ error: "forbidden" });
    if ((request.body as { start?: unknown } | null)?.start !== true) return reply.code(400).send({ error: "bad_request", message: 'send {"start": true}' });
    if (!reads.start()) return reply.code(409).send({ error: "already_started", message: "the trial was started before; it runs once" });
    return reply.send(reads.status());
  });
}
