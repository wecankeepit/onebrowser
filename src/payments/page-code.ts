/**
 * An account page read by onebrowser's own extension, with no AI model (extension/account.js; the line to it is src/seats/page-line.ts). It opens the page in a
 * tab in the background, waits until it stands still, and takes its text behind the key scan. It never clicks, scrolls, types or signs in.
 *
 * What the text may be used for ends here: the figures are taken from it (figures.ts) and it is let go. It is never stored, logged or given to a model.
 *
 * `PageTrust` is what is remembered of a page: how often in a row the code's figures were the same as Claude's. At `AGREE` the code reads the page alone, and
 * Claude never opens it again. Its file holds counts, times, figures' names and the page's shape (`shapeOf`), never a figure or a word of the page.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { CLOSE_WAIT_MS, type PageLine, type PageAnswer, type PageOrder } from "../seats/page-line.ts";
import { redact } from "./redact.ts";

/** Visits in a row on which the code's figures must be Claude's before the code reads the page alone. */
export const AGREE = 2;
const TAKE_MS = 45_000;
const ORDER_MS = 15_000;
const SETTLE_WITHIN_MS = 40_000;
const EVERY_MS = 1_000;
/** Looks in a row with the same text; one more than that where the page says it still loads. */
const STILL = 4;
const STILL_BUSY = 15;
/** Looks in a row that show a check before it is one: some pages show it for a moment and go on by themselves. Nothing is done about it either way. */
const CHECKED = 10;

export type CodeVisit =
  | { code: "text"; text: string; ms: number }
  /** `absent`: the extension wasn't there, or opened nothing (Chrome closed, or an older version of it). */
  | { code: "absent" | "key_on_page" | "challenge" | "signed_out" | "redirected" | "failed"; why: string; ms: number };

export async function visitByCode(line: PageLine, url: string, hurry = 1): Promise<CodeVisit> {
  const started = Date.now();
  const quick = (ms: number) => Math.max(1, ms / hurry);
  const end = (code: Exclude<CodeVisit["code"], "text">, why: string): CodeVisit => ({ code, why, ms: Date.now() - started });
  if (!line.present) return end("absent", "the extension isn't there");
  const tab = line.offer();
  const ask = (order: PageOrder, ms = ORDER_MS): Promise<PageAnswer> => tab.ask(order, quick(ms));
  try {
    const opened = await ask({ do: "open", url }, TAKE_MS);
    if (opened.said?.["opened"] !== true) return end("absent", "the extension opened no tab");
    const until = Date.now() + quick(SETTLE_WITHIN_MS);
    let still = 0;
    let before = "";
    let away = 0;
    let asks = 0;
    let checks = 0;
    for (;;) {
      await new Promise((done) => setTimeout(done, quick(EVERY_MS)));
      const { said } = await ask({ do: "account", what: "look" });
      if (!said) return end("failed", "the extension stopped answering");
      if (said["gone"] === "closed") return end("failed", "the tab was closed");
      away = said["gone"] === "away" ? away + 1 : 0;
      if (away >= STILL) return end("redirected", "the page went to another address");
      if (said["gone"] === undefined && said["broke"] === undefined) {
        checks = said["chk"] === true ? checks + 1 : 0;
        if (checks >= CHECKED) return end("challenge", "the page showed a check");
        const now = `${String(said["len"])}:${String(said["sum"])}`;
        const same = typeof said["len"] === "number" && said["len"] > 0 && now === before && checks === 0;
        still = same ? still + 1 : 0;
        asks = said["ask"] === true && same ? asks + 1 : 0;
        before = now;
        if (asks >= STILL) return end("signed_out", "the page asks for a sign-in");
        if (still >= (said["busy"] === true ? STILL_BUSY : STILL)) break;
      }
      // A page that never rests (a clock, a chart) is read as it stands.
      if (Date.now() >= until) {
        if (before) break;
        return end("failed", "the page showed nothing in time");
      }
    }
    const { said } = await ask({ do: "account", what: "text" });
    if (!said || !Number.isSafeInteger(said["keys"])) return end("failed", "the page's text could not be taken");
    if (said["keys"] !== 0) return end("key_on_page", "the key scan found a key-shaped word");
    const text = said["text"];
    if (typeof text !== "string") return end("failed", "the page was too long");
    // The scan is meant to be the stricter of the two; asked again all the same.
    if (redact(text).keys.length) return end("key_on_page", "the daemon's own scan found a key-shaped word");
    return { code: "text", text, ms: Date.now() - started };
  } finally {
    await line.end(tab, quick(CLOSE_WAIT_MS));
  }
}

interface Kept {
  agreed: number;
  at: string;
  /** Who read the page last. */
  by: "code" | "claude";
  /** The figures both read alike, and those the page only spoke of while the two agreed that it states none. */
  proven?: string[];
  silent?: string[];
  differs?: string[];
  shape?: string[];
}

/** What the code made of a page: the figures it read, and those the page speaks of without one. */
export interface Made {
  held: readonly string[];
  unread: readonly string[];
}
/** These come and go on a page; any other figure once proven has to be there. */
const COMES_AND_GOES = ["extras", "promo"];

export class PageTrust {
  readonly #file: string | null;
  #pages: Record<string, Kept> = {};

  constructor(file: string | null) {
    this.#file = file;
    if (!file) return;
    try {
      const read = JSON.parse(readFileSync(file, "utf8")) as { pages?: Record<string, Kept> };
      if (read.pages && typeof read.pages === "object") this.#pages = read.pages;
    } catch {
      // None yet, or unreadable: every page is Claude's to confirm again.
    }
  }

  /** Whether the code reads this page alone. */
  sure(id: string): boolean {
    return (this.#pages[id]?.agreed ?? 0) >= AGREE;
  }

  /** Why a page that is the code's alone is Claude's to confirm again: a figure the code was never seen to read right, or one it no longer reads. Null for none. */
  doubt(id: string, made: Made): string | null {
    const { proven = [], silent = [] } = this.#pages[id] ?? {};
    const odd = [
      ...made.held.filter((n) => !proven.includes(n)).map((n) => `${n} is new`),
      ...proven.filter((n) => !made.held.includes(n) && !COMES_AND_GOES.includes(n)).map((n) => `${n} is gone`),
      ...made.unread.filter((n) => !silent.includes(n) && (!proven.includes(n) || COMES_AND_GOES.includes(n))).map((n) => `${n} is spoken of and not read`),
    ];
    return odd.length ? odd.join(", ") : null;
  }

  /** The page is Claude's to confirm again; what was proven stands. */
  again(id: string, at: Date): void {
    const kept = this.#pages[id];
    if (kept) this.#keep(id, { ...kept, agreed: 0, at: at.toISOString() });
  }

  by(id: string): "code" | "claude" | null {
    return this.#pages[id]?.by ?? null;
  }

  /** A visit both made: the figures in which they differed, and the page's shape where there were any. */
  compared(id: string, differs: string[], made: Made, shape: string[], at: Date): void {
    const { agreed: before = 0, proven = [], silent = [] } = this.#pages[id] ?? {};
    const agreed = differs.length ? 0 : before + 1;
    const known = differs.length ? { proven, silent } : { proven: [...new Set([...proven, ...made.held])], silent: [...new Set([...silent, ...made.unread])] };
    this.#keep(id, { agreed, at: at.toISOString(), by: "claude", ...known, ...(differs.length ? { differs, shape } : {}) });
  }

  read(id: string, by: "code" | "claude", at: Date, shape?: string[]): void {
    const { differs, shape: before, agreed = 0, proven = [], silent = [] } = this.#pages[id] ?? {};
    this.#keep(id, { agreed, at: at.toISOString(), by, proven, silent, ...(differs ? { differs } : {}), ...((shape ?? before) ? { shape: shape ?? before } : {}) });
  }

  #keep(id: string, kept: Kept): void {
    this.#pages = { ...this.#pages, [id]: kept };
    if (!this.#file) return;
    try {
      mkdirSync(dirname(this.#file), { recursive: true });
      writeFileSync(`${this.#file}.new`, `${JSON.stringify({ pages: this.#pages }, null, 1)}\n`, { mode: 0o600 });
      renameSync(`${this.#file}.new`, this.#file);
    } catch {
      // Not kept: the next visit is compared again.
    }
  }
}
