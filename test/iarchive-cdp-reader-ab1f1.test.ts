/**
 * Card AB1f1: the `CdpReader` against a fake page (no browser, no socket, no archive.org page), and driven by the loan lifecycle's runner. Nothing here
 * is wired in the daemon; the route stays `not_enabled`.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Store } from "../src/store/index.ts";
import { IArchiveStopped, type IaBorrowRequest } from "../src/iarchive/index.ts";
import { storeLoanLedger } from "../src/iarchive/ledger.ts";
import { IaBorrowRunner, type BudgetLike, type IdentityRefusal } from "../src/iarchive/lifecycle.ts";
import { CdpReader, derivePrevScript, DOCUMENT_SCRIPT, identityHostOf, PREV_POINT_SCRIPT, ReaderAstray, registryPageOpener, queryOf, readerFactory, ReaderChallenge, refusalOf, safeToTurnBack, viewBusyFor, type ReaderPage, type ReaderResponse } from "../src/iarchive/cdp-reader.ts";
import { clickTargetScript, FACTS_SCRIPT, MARK_INPUTS_SCRIPT, NEW_INPUT_SCRIPT, NEXT_POINT_SCRIPT, READER_STATE_SCRIPT, SEARCH_POINT_SCRIPT } from "../src/iarchive/probe.ts";
import { LOAN_CONTROLS_SCRIPT, LOAN_TIMER_SCRIPT } from "../src/iarchive/loan.ts";
import { PAGE_TEXT_SCRIPT } from "../src/iarchive/reader.ts";

const PLANT = "ZEBRAFISH-7731 the lantern keeper counted nine stairs before the tide";
const START = new Date(2026, 11, 22, 12, 0, 0).getTime();

interface Point {
  x: number;
  y: number;
  label: string;
}
const BORROW: Point = { x: 11, y: 20, label: "Borrow" };
const RETURN: Point = { x: 12, y: 20, label: "Return now" };
const FLIP_RIGHT: Point = { x: 50, y: 60, label: "Flip right" };
const FLIP_LEFT: Point = { x: 5, y: 60, label: "Flip left" };
const SEARCH_FIELD: Point = { x: 70, y: 5, label: "search" };
const SEARCH_CONTROL: Point = { x: 71, y: 5, label: "Search inside" };

/** A scripted archive.org page: the loan, the reader's place, the controls, and what is at each point. */
class FakePage implements ReaderPage {
  loaned = false;
  signedIn = true;
  pos = 2;
  leaves = 40;
  clicks: Point[] = [];
  typed: string[] = [];
  enters = 0;
  closed = 0;
  gotos: string[] = [];
  reloads = 0;
  /** What is at each point, overriding the honest answer (an overlay, nothing there, an element outside a control). */
  atPoint: Map<string, unknown> = new Map();
  textOf: (leaf: number) => string[][] | null = (leaf) => [[`${PLANT} (leaf ${leaf})`]];
  throwOn: string | null = null;
  responseHandlers = new Set<(r: ReaderResponse) => void>();
  failureHandlers = new Set<(f: { url: string; error: string }) => void>();
  /** The answer the Archive gives to a search, emitted on Enter. */
  // Measured, probe 9: an inside call's body has the keys error, ia, indexed, matches, q (with the traceback in `error`). A body with REAL matches has never
  // been seen: this one, with `matches[].text` and `par[].page`, is `parseSearchInside`'s own fixture shape and stays unmeasured.
  insideAnswer: { status: number; body: string } | null = { status: 200, body: JSON.stringify({ q: "x", indexed: true, matches: [{ text: `a {{{lantern}}} keeper`, par: [{ page: 7 }] }] }) };
  staleBefore = false;
  /** The reader's clock (the fake sleeps advance it), and when things render: facts and the lending section, leaf text, the search field. */
  clock: () => number = () => 0;
  /** When the sign-in markers appear, and when the lending section (loan controls inside ia-book-actions) does; the menu's "My loans" is there from the start. */
  readyAt = 0;
  lendingAt = 0;
  filledAt = 0;
  fieldAt = 0;
  searchKind: "input" | "control" = "input";
  /** Where the tab is now; a navigation sets it to its item unless a redirect is scripted. */
  currentUrl = "https://archive.org/details/bwb_ITEM";
  redirectTo: string | null = null;
  reloadRedirectTo: string | null = null;
  documentHtml = "<html><head><title>Item</title></head><body><ia-book-actions></ia-book-actions><div id=\"BookReader\"></div></body></html>";
  /** The page the next reload shows (a challenge served as a 200). */
  reloadHtml: string | null = null;
  /** A response the navigation brings (emitted on goto / reload), for the document's own status. */
  gotoEmits: (Partial<ReaderResponse> & { url: string; status: number }) | null = null;
  reloadEmits: (Partial<ReaderResponse> & { url: string; status: number }) | null = null;

  emit(response: Partial<ReaderResponse> & { url: string; status: number }): void {
    const full: ReaderResponse = { type: "xhr", headers: {}, body: async () => "", ...response };
    for (const handler of this.responseHandlers) handler(full);
  }
  fail(url: string, error: string): void {
    for (const handler of this.failureHandlers) handler({ url, error });
  }

  async goto(url: string): Promise<void> {
    this.gotos.push(url);
    this.currentUrl = this.redirectTo ?? url;
    if (this.gotoEmits) this.emit(this.gotoEmits);
  }
  async reload(): Promise<void> {
    this.reloads += 1;
    if (this.reloadRedirectTo) this.currentUrl = this.reloadRedirectTo;
    if (this.reloadHtml) this.documentHtml = this.reloadHtml;
    if (this.reloadEmits) this.emit(this.reloadEmits);
  }
  #controls() {
    // The live shape (probes 5, 6, 7): the site's menu "My loans" is outside the section (`where: "other"`, no centre); the section's own control is `actions`.
    const menu = { label: "My loans", where: "other", x: null, y: null, disabled: false };
    if (this.clock() < this.lendingAt) return [menu];
    const shown = this.loaned ? RETURN : BORROW;
    return [menu, { label: shown.label, where: "actions", x: shown.x, y: shown.y, disabled: false }];
  }
  url(): string {
    return this.currentUrl;
  }
  async evaluate(script: string): Promise<unknown> {
    if (this.throwOn && script === this.throwOn) throw new Error(`evaluate failed: ${PLANT}`);
    const at = /\}\)\((-?\d+), (-?\d+)\)$/.exec(script);
    if (script.includes("elementFromPoint") && at) {
      const key = `${at[1]},${at[2]}`;
      if (this.atPoint.has(key)) return this.atPoint.get(key);
      const view = { width: 1100, height: 733 };
      for (const point of [BORROW, RETURN, FLIP_RIGHT, FLIP_LEFT, SEARCH_CONTROL]) if (`${point.x},${point.y}` === key) return { viewport: view, tag: "div", insideControl: true, controlLabel: point.label };
      if (key === `${SEARCH_FIELD.x},${SEARCH_FIELD.y}`) return { viewport: view, tag: "input", insideControl: false, controlLabel: null };
      return { none: true, viewport: view };
    }
    if (script === DOCUMENT_SCRIPT) return { title: /<title>([^<]*)/.exec(this.documentHtml)?.[1] ?? "", html: this.documentHtml };
    if (script === FACTS_SCRIPT) {
      const ready = this.clock() >= this.readyAt;
      const none = { loginLinkPresent: false, logOutLinkPresent: false, myLoansLinkPresent: false };
      // The live shape (probes 5 and 6, rendered in full): `actions.labels` is [] and the lending labels come in `lendingLabels`, "My loans" among them.
      return { signIn: ready ? { loginLinkPresent: !this.signedIn, logOutLinkPresent: this.signedIn, myLoansLinkPresent: this.signedIn } : none, actions: { hosts: 1, shadowRoots: 1, labels: [], lendingLabels: ["My loans", "Borrow", "Get more info…"] } };
    }
    if (script === LOAN_CONTROLS_SCRIPT) return this.#controls();
    // Measured, run 7: button id `timer-counter`, class `hide`, text "0:59 - 3518 0:59 minutes left" (the timer-countdown element itself had empty text).
    if (script === LOAN_TIMER_SCRIPT) return this.loaned ? [{ tag: "button", id: "timer-counter", class: "hide", text: "0:59 - 3518 0:59 minutes left" }] : [];
    // Measured, probe 9: the reader holds six leaves, place - 2 to place + 3 (n7: 5..10; n9: 7..12).
    if (script === READER_STATE_SCRIPT) {
      const held = [this.pos - 2, this.pos - 1, this.pos, this.pos + 1, this.pos + 2, this.pos + 3].filter((n) => n >= 0 && n < this.leaves);
      return { visibility: "visible", hasFocus: true, path: `n${this.pos}`, index: this.pos, containers: held.join(",") };
    }
    if (script === NEXT_POINT_SCRIPT) return { ...FLIP_RIGHT, matching: 1, scrolled: false };
    if (script === PREV_POINT_SCRIPT) return { ...FLIP_LEFT, matching: 1, scrolled: false };
    if (script === SEARCH_POINT_SCRIPT) return this.searchKind === "input" ? { kind: "input", ...SEARCH_FIELD } : { kind: "control", ...SEARCH_CONTROL };
    if (script === MARK_INPUTS_SCRIPT) return 1;
    if (script === NEW_INPUT_SCRIPT) return this.clock() >= this.fieldAt ? { found: true, ...SEARCH_FIELD } : { none: true, inputs: [] };
    if (script === PAGE_TEXT_SCRIPT) {
      const held = [this.pos - 2, this.pos - 1, this.pos, this.pos + 1, this.pos + 2, this.pos + 3].filter((n) => n >= 0 && n < this.leaves);
      return held.map((n) => ({ index: String(n), pageNum: `n${n}`, paragraphs: this.clock() < this.filledAt ? [[""]] : (this.textOf(n) ?? []) }));
    }
    throw new Error("an unscripted evaluate");
  }
  async mouseClick(x: number, y: number): Promise<void> {
    const point = [BORROW, RETURN, FLIP_RIGHT, FLIP_LEFT, SEARCH_FIELD, SEARCH_CONTROL].find((p) => p.x === x && p.y === y);
    this.clicks.push(point ?? { x, y, label: "?" });
    if (point === BORROW) this.loaned = true;
    else if (point === RETURN) this.loaned = false;
    else if (point === FLIP_RIGHT) this.pos = Math.min(this.leaves - 1, this.pos + 2);
    else if (point === FLIP_LEFT) this.pos = Math.max(0, this.pos - 2);
  }
  async insertText(text: string): Promise<void> {
    this.typed.push(text);
  }
  async pressEnter(): Promise<void> {
    this.enters += 1;
    const phrase = this.typed.at(-1) ?? "";
    if (this.staleBefore) this.emit({ url: `https://ia800000.us.archive.org/fulltext/inside.php?item_id=bwb_ITEM&q=${encodeURIComponent("an older phrase")}`, status: 200, body: async () => JSON.stringify({ q: "older", matches: [{ text: "OLD", par: [{ page: 1 }] }], indexed: true }) });
    if (this.insideAnswer) {
      const answer = this.insideAnswer;
      this.emit({ url: `https://ia800000.us.archive.org/fulltext/inside.php?item_id=bwb_ITEM&q=${encodeURIComponent(phrase)}`, status: answer.status, body: async () => answer.body });
    }
  }
  onResponse(handler: (r: ReaderResponse) => void): () => void {
    this.responseHandlers.add(handler);
    return () => void this.responseHandlers.delete(handler);
  }
  onFailure(handler: (f: { url: string; error: string }) => void): () => void {
    this.failureHandlers.add(handler);
    return () => void this.failureHandlers.delete(handler);
  }
  async close(): Promise<void> {
    this.closed += 1;
  }
}

function readerRig(page = new FakePage()) {
  const clock = { now: START };
  const told: Array<[unknown, number | null | undefined]> = [];
  const stop = { until: 0 };
  const events: Array<{ level: string; type: string; msg: string }> = [];
  page.clock = () => clock.now;
  const reader = new CdpReader({
    page,
    told: (answer, _kind, asked) => {
      told.push([answer, asked]);
      if (answer === 429 || answer === "refused" || answer === "dropped") {
        stop.until = clock.now + Math.max(3_600_000, asked ?? 0);
        return `stopped on ${String(answer)}`;
      }
      return null;
    },
    stoppedUntil: () => (stop.until > clock.now ? stop.until : 0),
    now: () => clock.now,
    sleep: async (ms) => void (clock.now += ms),
    record: (event) => void events.push(event),
  });
  return { page, reader, clock, told, stop, events };
}

const ARCHIVE = "https://archive.org/details/bwb_ITEM";

describe("one press", () => {
  const source = readFileSync(new URL("../src/iarchive/cdp-reader.ts", import.meta.url), "utf8");
  const code = source
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join("\n");

  it("the page is clicked in exactly one place, after reachVerdict, and nothing else dispatches a mouse event", () => {
    expect(code.match(/\.mouseClick\(/g)).toHaveLength(1);
    // the Playwright adapter's own single click, the thin end of `mouseClick`, and no other
    expect(code.match(/\.mouse\.click\(/g)).toHaveLength(1);
    const press = code.slice(code.indexOf("async #press("));
    expect(press.indexOf("reachVerdict(")).toBeGreaterThan(-1);
    expect(press.indexOf("reachVerdict(")).toBeLessThan(press.indexOf(".mouseClick("));
    expect(code).not.toMatch(/dispatchMouseEvent|(?<!mouse)\.click\(|\.dblclick\(|\.tap\(|\.dispatchEvent\(|\.mouse\.(down|up|dblclick)\(/);
    // the loan step's clicks need the control's own label
    expect(code).toMatch(/this\.#press\(point, \{ label: point\.label, exact: true \}\)/);
  });

  it("a click is made only where the control is: nothing there, an overlay, outside the viewport, a field that is not the field", async () => {
    const { page, reader } = readerRig();
    const overlay = { viewport: { width: 1100, height: 733 }, tag: "div", insideControl: true, controlLabel: "Borrow for 14 days" };
    page.atPoint.set(`${BORROW.x},${BORROW.y}`, overlay);
    expect(await reader.click({ ...BORROW, label: "Borrow" })).toBe(false);
    page.atPoint.set(`${BORROW.x},${BORROW.y}`, { none: true, viewport: { width: 1100, height: 733 } });
    expect(await reader.click(BORROW)).toBe(false);
    page.atPoint.set(`${BORROW.x},${BORROW.y}`, { viewport: { width: 10, height: 10 }, tag: "div", insideControl: true, controlLabel: BORROW.label });
    expect(await reader.click(BORROW)).toBe(false);
    page.atPoint.delete(`${BORROW.x},${BORROW.y}`);
    expect(page.clicks).toEqual([]);
    expect(await reader.click(BORROW)).toBe(true);
    expect(page.clicks).toEqual([{ ...BORROW }]);
    // exact: "Return" at the point does not pass for "Borrow"
    page.atPoint.set(`${RETURN.x},${RETURN.y}`, { viewport: { width: 1100, height: 733 }, tag: "div", insideControl: true, controlLabel: "Return now for later" });
    expect(await reader.click(RETURN)).toBe(false);
  });

  it("flips right and left by the reader's own controls, reads the place, and refuses a control whose label is not a page turn", async () => {
    const { page, reader } = readerRig();
    expect(await reader.place()).toEqual({ index: 2, held: [0, 1, 2, 3, 4, 5] });
    expect(await reader.flip("next")).toBe(true);
    expect(await reader.place()).toMatchObject({ index: 4 });
    expect(await reader.flip("prev")).toBe(true);
    expect(await reader.place()).toMatchObject({ index: 2 });
    expect(page.clicks.map((c) => c.label)).toEqual(["Flip right", "Flip left"]);
    // a control that is not at its point
    page.atPoint.set(`${FLIP_RIGHT.x},${FLIP_RIGHT.y}`, { none: true, viewport: { width: 1100, height: 733 } });
    expect(await reader.flip("next")).toBe(false);
    expect(page.clicks).toHaveLength(2);
    expect(safeToTurnBack("Flip left")).toBe(true);
    expect(safeToTurnBack("Return book")).toBe(false);
    expect(safeToTurnBack("Flip right")).toBe(false);
    expect(PREV_POINT_SCRIPT).not.toBe(NEXT_POINT_SCRIPT);
    expect(PREV_POINT_SCRIPT).toContain("flip left");
    expect(PREV_POINT_SCRIPT).toContain("book_left");
  });
});

describe("a 429 on any archive.org response stops the work, with its Retry-After", () => {
  const cases: Array<[string, Partial<ReaderResponse> & { url: string }]> = [
    ["an image", { url: "https://ia800000.us.archive.org/BookReader/BookReaderImages.php?id=x&page=3", type: "image" }],
    ["a script", { url: "https://archive.org/includes/build/js/ia-topnav.min.js", type: "script" }],
    ["the document", { url: ARCHIVE, type: "document" }],
    ["an XHR", { url: "https://ia800000.us.archive.org/fulltext/inside.php?q=a", type: "xhr" }],
  ];

  it.each(cases)("%s: the stop is told with the Retry-After in seconds, and every call of the work then throws before it does anything", async (_name, response) => {
    const { page, reader, told, stop, clock } = readerRig();
    page.emit({ ...response, status: 429, headers: { "Retry-After": "7200" } });
    expect(told).toEqual([[429, 7_200_000]]);
    expect(stop.until).toBe(clock.now + 7_200_000);
    const before = { gotos: page.gotos.length, clicks: page.clicks.length };
    await expect(reader.open("bwb_ITEM")).rejects.toBeInstanceOf(IArchiveStopped);
    await expect(reader.place()).rejects.toBeInstanceOf(IArchiveStopped);
    await expect(reader.flip("next")).rejects.toBeInstanceOf(IArchiveStopped);
    await expect(reader.read(0)).rejects.toBeInstanceOf(IArchiveStopped);
    await expect(reader.search("bwb_ITEM", "lantern")).rejects.toBeInstanceOf(IArchiveStopped);
    expect({ gotos: page.gotos.length, clicks: page.clicks.length }).toEqual(before);
  });

  it("a Retry-After as an HTTP date, and none at all (the hour is the runner's and HomeArchive's)", () => {
    const { page, told, clock } = readerRig();
    page.emit({ url: ARCHIVE, status: 429, type: "document", headers: { "retry-after": new Date(clock.now + 5_400_000).toUTCString() } });
    page.emit({ url: ARCHIVE, status: 429, type: "document", headers: {} });
    expect(told[0]![1]).toBeGreaterThan(5_300_000);
    expect(told[0]![1]).toBeLessThanOrEqual(5_400_000);
    expect(told[1]![1] ?? null).toBeNull();
  });

  it("the loan step's own calls (controls, click, timer, reload) are left to the runner's budget, so a request's own return can pass a stop", async () => {
    const { page, reader } = readerRig();
    page.loaned = true;
    page.emit({ url: "https://archive.org/x.png", status: 429, type: "image", headers: {} });
    expect((await reader.controls()).filter((c) => c.where === "actions")).toHaveLength(1);
    expect(await reader.timer()).toHaveLength(1);
    expect(await reader.click(RETURN)).toBe(true);
    await reader.reload();
    expect(page.loaned).toBe(false);
  });

  it("another host's 429 is not the Archive's; a refused or dropped connection and 5xx answers are told; a plain answer is not a stop", async () => {
    const { page, reader, told } = readerRig();
    page.emit({ url: "https://example.com/a", status: 429, type: "document" });
    page.fail("https://example.com/a", "net::ERR_CONNECTION_REFUSED");
    expect(told).toEqual([]);
    page.emit({ url: "https://archive.org/a", status: 200, type: "document" });
    page.emit({ url: "https://archive.org/a.png", status: 200, type: "image" });
    expect(told).toEqual([[200, null]]);
    await expect(reader.place()).resolves.toBeTruthy();
    page.emit({ url: "https://archive.org/a", status: 502, type: "xhr" });
    expect(told.at(-1)).toEqual([502, null]);
    page.fail("https://ia800000.us.archive.org/b", "net::ERR_CONNECTION_RESET");
    await expect(reader.place()).rejects.toBeInstanceOf(IArchiveStopped);
    const refused = readerRig();
    refused.page.fail("https://archive.org/c", "net::ERR_CONNECTION_REFUSED");
    expect(refused.told).toEqual([["refused", null]]);
    await expect(refused.reader.open("bwb_ITEM")).rejects.toBeInstanceOf(IArchiveStopped);
  });
});

describe("closing", () => {
  it("close is idempotent, closes the page once, stops listening, and a closed reader does nothing", async () => {
    const { page, reader } = readerRig();
    await reader.close();
    await reader.close();
    expect(page.closed).toBe(1);
    expect(page.responseHandlers.size).toBe(0);
    expect(page.failureHandlers.size).toBe(0);
    await expect(reader.open("bwb_ITEM")).rejects.toMatchObject({ step: "closed page" });
    expect(page.gotos).toEqual([]);
  });
});

describe("a challenge ends everything, a return included", () => {
  const everyCall = (reader: CdpReader) => [() => reader.open("bwb_ITEM"), () => reader.controls(), () => reader.timer(), () => reader.reload(), () => reader.place(), () => reader.flip("next"), () => reader.read(0), () => reader.click(RETURN), () => reader.search("bwb_ITEM", "x")];
  const WALL = "<html><head><title>Just a moment...</title></head><body><div id=\"cf-chl-widget\"></div></body></html>";

  it("a 403 document is a refusal: ReaderChallenge on every call, and nothing is pressed after it", async () => {
    const { page, reader, events } = readerRig();
    page.loaned = true;
    page.emit({ url: ARCHIVE, status: 403, type: "document" });
    for (const call of everyCall(reader)) await expect(call()).rejects.toBeInstanceOf(ReaderChallenge);
    expect(page.clicks).toEqual([]);
    expect(page.loaned).toBe(true);
    expect(events.map((e) => e.type)).toEqual(["ia_borrow.reader_challenge"]);
  });

  it("a 503 document that carries a challenge page (the ladder's own classify) is a challenge too", async () => {
    const { page, reader, events, told } = readerRig();
    page.loaned = true;
    page.emit({ url: ARCHIVE, status: 503, type: "document", body: async () => WALL });
    for (const call of everyCall(reader)) await expect(call()).rejects.toBeInstanceOf(ReaderChallenge);
    expect(page.clicks).toEqual([]);
    expect(events.map((e) => e.type)).toEqual(["ia_borrow.reader_challenge"]);
    expect(told).toEqual([]);
  });

  it("a challenge page whose body arrives late is still caught: the next call waits for the classification before it does anything", async () => {
    const { page, reader } = readerRig();
    page.loaned = true;
    page.emit({ url: ARCHIVE, status: 503, type: "document", body: () => new Promise((resolve) => setTimeout(() => resolve(WALL), 20)) });
    await expect(reader.click(RETURN)).rejects.toBeInstanceOf(ReaderChallenge);
    expect(page.clicks).toEqual([]);
  });

  it("a plain 503 document is the Archive overloaded: told once, not a challenge, the navigation fails as upstream, and the return is still allowed", async () => {
    const { page, reader, events, told } = readerRig();
    page.loaned = true;
    // the navigation that brought it
    page.gotoEmits = { url: ARCHIVE, status: 503, type: "document", body: async () => "<html><head><title>Service Unavailable</title></head><body>try again</body></html>" };
    await expect(reader.open("bwb_ITEM")).rejects.toMatchObject({ step: "upstream" });
    expect(told).toEqual([[503, null]]);
    expect(events).toEqual([]);
    // nothing is stopped or refused: the loan step goes on, and a return click is made
    expect((await reader.controls()).filter((c) => c.where === "actions")).toHaveLength(1);
    expect(await reader.click(RETURN)).toBe(true);
    expect(page.loaned).toBe(false);
    await expect(reader.place()).resolves.toBeTruthy();
    // a 503 on a reload is told too, and does not throw: the runner's own look at the loan decides
    page.reloadEmits = { url: ARCHIVE, status: 503, type: "document", body: async () => "down" };
    await reader.reload();
    expect(told.map((entry) => entry[0])).toEqual([503, 503]);
  });

  it("a 403 that is not a document (an image, an API) is not a challenge", async () => {
    const { page, reader } = readerRig();
    page.emit({ url: "https://archive.org/x.png", status: 403, type: "image" });
    await expect(reader.place()).resolves.toBeTruthy();
  });
});

describe("a search answer is ours", () => {
  it("the field is clicked, the phrase typed, Enter pressed, and the inside call for that phrase is read", async () => {
    const { page, reader } = readerRig();
    const answer = await reader.search("bwb_ITEM", "lantern");
    expect(page.typed).toEqual(["lantern"]);
    expect(page.enters).toBe(1);
    expect(page.clicks.map((c) => c.label)).toEqual(["search"]);
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.body).matches[0].par[0].page).toBe(7);
  });

  it("an older response (another search's, or one from before this search) is never taken for it", async () => {
    const { page, reader } = readerRig();
    // a previous search's answer, already in the page's history
    page.emit({ url: `https://ia800000.us.archive.org/fulltext/inside.php?item_id=bwb_ITEM&q=${encodeURIComponent("lantern")}`, status: 200, body: async () => JSON.stringify({ matches: [{ text: "OLD", par: [{ page: 99 }] }] }) });
    page.staleBefore = true;
    page.insideAnswer = null; // and this search gets no answer at all
    const answer = await reader.search("bwb_ITEM", "lantern");
    expect(answer).toEqual({ status: 0, body: "" });
    // a stale answer for another phrase arriving during this search, then ours
    const second = readerRig();
    second.page.staleBefore = true;
    const ours = await second.reader.search("bwb_ITEM", "lantern");
    expect(ours.body).not.toContain("OLD");
    expect(JSON.parse(ours.body).matches[0].text).toContain("lantern");
    expect(queryOf("https://x.archive.org/fulltext/inside.php?q=a+b%20c")).toBe("a b c");
  });

  it("a 429 on the inside call is told and answered as its status; no search field is a named failure, not a guess", async () => {
    const { page, reader, told } = readerRig();
    page.insideAnswer = { status: 429, body: "" };
    expect((await reader.search("bwb_ITEM", "lantern").catch((e) => e)) instanceof IArchiveStopped).toBe(true);
    expect(told[0]![0]).toBe(429);
    const none = readerRig();
    none.page.atPoint.set(`${SEARCH_FIELD.x},${SEARCH_FIELD.y}`, { none: true, viewport: { width: 1100, height: 733 } });
    await expect(none.reader.search("bwb_ITEM", "x")).rejects.toMatchObject({ step: "search field press" });
    expect(none.page.typed).toEqual([]);
  });
});

describe("the reader driven by the loan lifecycle", () => {
  interface Rig {
    runner: IaBorrowRunner;
    page: FakePage;
    store: Store;
    events: Array<{ level: string; type: string; msg: string }>;
    clock: { now: number };
    stop: { until: number };
    refusal: { now: IdentityRefusal | null };
    told: Array<[unknown, number | null | undefined]>;
    pages: FakePage[];
    counts: { opens: number; steps: number };
  }
  function rig(make: (page: FakePage) => void = () => {}): Rig {
    const page = new FakePage();
    make(page);
    const pages: FakePage[] = [page];
    const { reader: _unused, ...inner } = readerRig(page);
    const store = new Store(":memory:");
    const events = inner.events;
    const clock = inner.clock;
    const stop = inner.stop;
    const refusal = { now: null as IdentityRefusal | null };
    const view = { seconds: 0 };
    const counts = { opens: 0, steps: 0 };
    const budget: BudgetLike = {
      async step(_kind, _max, options = {}) {
        counts.steps += 1;
        if (stop.until > clock.now && !options.ignoreStop) throw new IArchiveStopped(stop.until, "stop");
        return 0;
      },
    };
    const runner = new IaBorrowRunner({
      reader: readerFactory({ openPage: async () => (counts.opens += 1, page), told: (answer, _kind, asked) => {
          inner.told.push([answer, asked]);
          if (answer === 429) {
            stop.until = clock.now + Math.max(3_600_000, asked ?? 0);
            return "stopped on 429";
          }
          return null;
        }, stoppedUntil: () => (stop.until > clock.now ? stop.until : 0), now: () => clock.now, sleep: async (ms) => void (clock.now += ms), record: (e) => void events.push(e) }),
      budget,
      ledger: storeLoanLedger(store),
      metadata: async () => ({ verdict: "restricted", imagecount: 40 }),
      identityRefusal: () => refusal.now,
      viewBusySeconds: () => view.seconds,
      stoppedUntil: () => (stop.until > clock.now ? stop.until : 0),
      onRateLimited: () => void (stop.until = clock.now + 3_600_000),
      record: (e) => void events.push(e),
      now: () => clock.now,
      sleep: async (ms) => void (clock.now += ms),
    });
    return { runner, page, store, events, clock, stop, refusal, told: inner.told, pages, counts };
  }
  const ask = (over: Partial<IaBorrowRequest> = {}): IaBorrowRequest => ({ item: "bwb_ITEM", pages: [0, 1], why: "a test", ...over });
  const ok = (a: unknown) => a as { ok: true; pages: Array<{ n: number; text: string; empty?: true }>; loan: { returned: string | false }; hits: unknown[]; next?: number };
  const err = (a: unknown) => (a as { ok: false; error: { code: string; detail?: string; message: string } }).error;

  it("borrows, reads two held leaves, returns, and closes the tab once", async () => {
    const r = rig();
    const answer = ok(await r.runner.run(ask(), "req"));
    expect(answer.pages.map((p) => p.text)).toEqual([`${PLANT} (leaf 0)`, `${PLANT} (leaf 1)`]);
    expect(typeof answer.loan.returned).toBe("string");
    expect(r.page.clicks.map((c) => c.label)).toEqual(["Borrow", "Return now"]);
    expect(r.page.loaned).toBe(false);
    expect(r.page.gotos).toEqual(["https://archive.org/details/bwb_ITEM"]);
    expect(r.page.closed).toBe(1);
    expect(r.store.iaLoans()).toMatchObject([{ state: "returned" }]);
  });

  it("an empty container is a marked empty leaf; flips reach a far leaf", async () => {
    const r = rig((page) => void (page.textOf = (leaf) => (leaf === 1 ? [[""]] : [[`leaf ${leaf}`]])));
    const answer = ok(await r.runner.run(ask({ pages: [1, 9] }), "req"));
    expect(answer.pages[0]).toMatchObject({ n: 1, text: "", empty: true });
    expect(answer.pages[1]).toMatchObject({ n: 9, text: "leaf 9" });
    expect(r.page.clicks.filter((c) => c.label === "Flip right").length).toBeGreaterThan(0);
  });

  it("the tab is closed on every exit, a throw included", async () => {
    const exits: Array<[string, (page: FakePage) => void, (r: Rig) => void]> = [
      ["not signed in", (p) => void (p.signedIn = false), () => {}],
      ["the page script throws mid-body", (p) => void (p.throwOn = PAGE_TEXT_SCRIPT), () => {}],
      ["a 429 on an image during the body", (p) => void (p.textOf = (leaf) => { p.emit({ url: "https://archive.org/i.png", status: 429, type: "image", headers: {} }); return [[`x ${leaf}`]]; }), () => {}],
      ["the timer cannot be read", (p) => void (p.evaluate = async (script) => (script === LOAN_TIMER_SCRIPT ? [] : FakePage.prototype.evaluate.call(p, script))), () => {}],
    ];
    for (const [name, make] of exits) {
      const r = rig(make);
      await r.runner.run(ask(), "req");
      expect(r.page.closed, name).toBe(1);
      expect(r.page.loaned, name).toBe(false);
    }
  });

  it("a 429 during the body ends the request as home_archive_stopped and the return still goes out (one round, past the stop)", async () => {
    const r = rig((p) => void (p.textOf = (leaf) => { if (leaf === 1) p.emit({ url: "https://archive.org/i.png", status: 429, type: "image", headers: { "retry-after": "7200" } }); return [[`x ${leaf}`]]; }));
    const answer = await r.runner.run(ask(), "req");
    expect(r.told[0]).toEqual([429, 7_200_000]);
    expect(r.page.loaned).toBe(false);
    expect(r.page.closed).toBe(1);
    expect(r.page.clicks.map((c) => c.label)).toEqual(["Borrow", "Return now"]);
    expect(err(answer).code).toBe("home_archive_stopped");
    expect(r.store.iaLoans()).toMatchObject([{ state: "returned" }]);
  });

  it("a challenge met by the tab ends the work and nothing presses anything after it, the return included: the row is unconfirmed, loud", async () => {
    const r = rig((p) => void (p.textOf = (leaf) => { if (leaf === 1) p.emit({ url: ARCHIVE, status: 403, type: "document" }); return [[`x ${leaf}`]]; }));
    const answer = await r.runner.run(ask(), "req");
    expect((answer as { ok: boolean }).ok).toBe(false);
    expect(r.page.clicks.map((c) => c.label)).toEqual(["Borrow"]);
    expect(r.page.loaned).toBe(true);
    expect(r.store.iaLoans()).toMatchObject([{ state: "unconfirmed", loud: true }]);
    expect(r.page.closed).toBe(1);
  });

  it("the sweep at start-up with no ledger rows opens nothing, wakes nothing, counts nothing, says nothing", async () => {
    const r = rig();
    await r.runner.sweep();
    await r.runner.sweep();
    expect(r.counts).toEqual({ opens: 0, steps: 0 });
    expect(r.page.gotos).toEqual([]);
    expect(r.page.clicks).toEqual([]);
    expect(r.events).toEqual([]);
    expect(r.told).toEqual([]);
    expect(r.store.iaLoans()).toEqual([]);
  });

  it("through the runner: the return's reload lands on another item's page: the answer is ok with returned false (the pages were read), the row is unconfirmed and loud for the sweep, and nothing is pressed after the reload", async () => {
    const r = rig((p) => void (p.reloadRedirectTo = "https://archive.org/details/other_ITEM"));
    const answer = ok(await r.runner.run(ask(), "req"));
    expect(answer.loan.returned).toBe(false);
    expect(answer.pages).toHaveLength(2);
    // the return click came before the reload (the click is what the reload would confirm); after it, nothing
    expect(r.page.clicks.map((c) => c.label)).toEqual(["Borrow", "Return now"]);
    expect(r.page.reloads).toBe(1);
    expect(r.store.iaLoans()).toMatchObject([{ state: "unconfirmed", loud: true }]);
    expect(r.events.map((e) => e.type)).toContain("ia_borrow.reader_astray");
    expect(r.page.closed).toBe(1);
  });

  it("through the runner: signed out and no lending section is not_signed_in, never page_not_ready", async () => {
    const r = rig((p) => void ((p.signedIn = false), (p.lendingAt = Number.POSITIVE_INFINITY)));
    const answer = await r.runner.run(ask(), "req");
    expect(err(answer).code).toBe("not_signed_in");
    expect(r.page.clicks).toEqual([]);
    expect(r.page.closed).toBe(1);
  });

  it("a page that never gets ready answers upstream / page_not_ready (never not_signed_in or no_copy), takes no loan, and closes the tab", async () => {
    const r = rig((p) => void (p.lendingAt = Number.POSITIVE_INFINITY));
    const answer = await r.runner.run(ask(), "req");
    expect(err(answer)).toMatchObject({ code: "upstream", detail: "page_not_ready" });
    expect(r.page.clicks).toEqual([]);
    expect(r.page.closed).toBe(1);
    expect(r.page.loaned).toBe(false);
  });

  it("a wall served as a 200 on open ends the request with nothing pressed", async () => {
    const r = rig((p) => void (p.documentHtml = "<html><head><title>Just a moment...</title></head><body></body></html>"));
    const answer = await r.runner.run(ask(), "req");
    expect((answer as { ok: boolean }).ok).toBe(false);
    expect(r.page.clicks).toEqual([]);
    expect(r.page.closed).toBe(1);
  });

  it("search through the reader answers hits matched to our phrase", async () => {
    const r = rig();
    const answer = ok(await r.runner.run({ item: "bwb_ITEM", search: "lantern", why: "w" }, "req"));
    expect(answer.hits).toHaveLength(1);
    expect(r.page.closed).toBe(1);
    expect(r.page.loaned).toBe(false);
  });

  it("no page text is in any error, event or log: the planted sentence appears in the answer only", async () => {
    const outputs: string[] = [];
    const out = process.stdout.write.bind(process.stdout);
    const errw = process.stderr.write.bind(process.stderr);
    process.stdout.write = ((chunk: unknown) => (outputs.push(String(chunk)), true)) as typeof process.stdout.write;
    process.stderr.write = ((chunk: unknown) => (outputs.push(String(chunk)), true)) as typeof process.stderr.write;
    try {
      const scenarios: Array<(page: FakePage) => void> = [
        () => {},
        (p) => void (p.throwOn = PAGE_TEXT_SCRIPT),
        (p) => void (p.insideAnswer = { status: 200, body: JSON.stringify({ error: PLANT, matches: [] }) }),
        (p) => void (p.textOf = (leaf) => { if (leaf === 1) p.emit({ url: ARCHIVE, status: 403, type: "document", body: async () => PLANT }); return [[PLANT]]; }),
        (p) => void (p.textOf = (leaf) => { if (leaf === 1) p.emit({ url: ARCHIVE, status: 503, type: "document", body: async () => PLANT }); return [[PLANT]]; }),
        (p) => void (p.gotoEmits = { url: ARCHIVE, status: 503, type: "document", body: async () => PLANT }),
      ];
      const answers: unknown[] = [];
      const kept: string[] = [];
      for (const make of scenarios) {
        const r = rig(make);
        answers.push(await r.runner.run(ask(), "req"));
        answers.push(await r.runner.run({ item: "bwb_ITEM", search: PLANT, why: "w" }, "req-2"));
        kept.push(JSON.stringify(r.store.recentEvents(10_000)), JSON.stringify(r.events), JSON.stringify(r.store.iaLoans()));
      }
      expect(JSON.stringify(answers)).toContain("ZEBRAFISH");
      for (const text of [...kept, ...outputs]) expect(text).not.toContain("ZEBRAFISH");
      for (const answer of answers) if ((answer as { ok: boolean }).ok === false) expect(JSON.stringify(answer)).not.toContain("ZEBRAFISH");
    } finally {
      process.stdout.write = out;
      process.stderr.write = errw;
    }
  });
});

describe("AB1f2: a page that fills late, an item that is not ours, a wall served as 200", () => {
  const WALL = "<html><head><title>Just a moment...</title></head><body><div id=\"cf-chl-widget\"></div></body></html>";

  describe("1: a held leaf with no words is read again for up to 6 s before it is called empty", () => {
    it("a leaf whose text layer fills 4 s after the flip is returned with its text", async () => {
      const { page, reader, clock } = readerRig();
      page.filledAt = START + 4_000;
      const got = await reader.read(2);
      expect(got).toEqual({ text: `${PLANT} (leaf 2)`, via: "layer" });
      expect(clock.now - START).toBeGreaterThanOrEqual(4_000);
      expect(clock.now - START).toBeLessThan(5_000);
    });
    it("a leaf that never fills is empty after about 6 s, not before", async () => {
      const { page, reader, clock } = readerRig();
      page.filledAt = Number.POSITIVE_INFINITY;
      const got = await reader.read(2);
      expect(got).toEqual({ text: "", via: "layer" });
      expect(clock.now - START).toBeGreaterThanOrEqual(6_000);
      expect(clock.now - START).toBeLessThan(7_000);
    });
    it("a leaf the reader does not hold is null at once (no wait), and a leaf with words costs no wait", async () => {
      const { page, reader, clock } = readerRig();
      expect(await reader.read(99)).toBeNull();
      expect(await reader.read(2)).toMatchObject({ text: expect.stringContaining("ZEBRAFISH") });
      expect(clock.now).toBe(START);
      expect(page.filledAt).toBe(0);
    });
    it("a stop that arrives while it waits ends the wait", async () => {
      const { page, reader } = readerRig();
      page.filledAt = Number.POSITIVE_INFINITY;
      let polls = 0;
      const original = page.evaluate.bind(page);
      page.evaluate = async (script) => {
        if (script === PAGE_TEXT_SCRIPT && (polls += 1) === 3) page.emit({ url: "https://archive.org/x.png", status: 429, type: "image", headers: {} });
        return original(script);
      };
      await expect(reader.read(2)).rejects.toBeInstanceOf(IArchiveStopped);
    });
  });

  describe("2: open waits up to 12 s for a definite sign-in state and the lending section", () => {
    it("a page that renders 8 s late is read once it has (the facts' actions.labels stay [], as on the live page)", async () => {
      const { page, reader, clock } = readerRig();
      page.readyAt = START + 8_000;
      page.lendingAt = START + 8_000;
      expect(await reader.open("bwb_ITEM")).toEqual({ signedIn: "signed_in" });
      expect(clock.now - START).toBeGreaterThanOrEqual(8_000);
      expect(clock.now - START).toBeLessThan(10_000);
    });
    it("signed out, once definite, is signed out (the runner's not_signed_in)", async () => {
      const { page, reader } = readerRig();
      page.signedIn = false;
      expect(await reader.open("bwb_ITEM")).toEqual({ signedIn: "signed_out" });
    });
    it("the menu's 'My loans' is not the lending section: signed in at once but no loan control inside ia-book-actions until 5 s, and the wait is until then", async () => {
      const { page, reader, clock } = readerRig();
      page.lendingAt = START + 5_000;
      expect(await reader.open("bwb_ITEM")).toEqual({ signedIn: "signed_in" });
      expect(clock.now - START).toBeGreaterThanOrEqual(5_000);
    });
    it("signed out and no lending section: signed_out, but only after the full 12 s (the page may show signed out before it settles); and a signed-out page that settles into its lending section is read as soon as it has", async () => {
      const never = readerRig();
      never.page.signedIn = false;
      never.page.lendingAt = Number.POSITIVE_INFINITY;
      expect(await never.reader.open("bwb_ITEM")).toEqual({ signedIn: "signed_out" });
      expect(never.clock.now - START).toBeGreaterThanOrEqual(12_000);
      expect(never.clock.now - START).toBeLessThan(14_000);
      const settles = readerRig();
      settles.page.signedIn = false;
      settles.page.lendingAt = START + 3_000;
      expect(await settles.reader.open("bwb_ITEM")).toEqual({ signedIn: "signed_out" });
      expect(settles.clock.now - START).toBeLessThan(5_000);
    });
    it("a page that never gets a definite state, or signed in with no lending section, is page_not_ready after about 12 s, never signed_out", async () => {
      for (const make of [(p: FakePage) => void (p.readyAt = Number.POSITIVE_INFINITY), (p: FakePage) => void (p.lendingAt = Number.POSITIVE_INFINITY)]) {
        const { page, reader, clock } = readerRig();
        make(page);
        await expect(reader.open("bwb_ITEM")).rejects.toMatchObject({ reason: "page_not_ready", code: "upstream" });
        expect(clock.now - START).toBeGreaterThanOrEqual(12_000);
        expect(clock.now - START).toBeLessThan(14_000);
      }
    });
  });

  it("3: the search field is polled for up to 4 s after its control is pressed", async () => {
    const late = readerRig();
    late.page.searchKind = "control";
    late.page.fieldAt = START + 3_000;
    const answer = await late.reader.search("bwb_ITEM", "lantern");
    expect(answer.status).toBe(200);
    expect(late.page.clicks.map((c) => c.label)).toEqual(["Search inside", "search"]);
    expect(late.clock.now - START).toBeGreaterThanOrEqual(3_000);
    const never = readerRig();
    never.page.searchKind = "control";
    never.page.fieldAt = Number.POSITIVE_INFINITY;
    await expect(never.reader.search("bwb_ITEM", "lantern")).rejects.toMatchObject({ step: "search field" });
    expect(never.clock.now - START).toBeGreaterThanOrEqual(4_000);
    expect(never.clock.now - START).toBeLessThan(5_000);
    expect(never.page.typed).toEqual([]);
  });

  describe("4: after open and every reload the tab is still on /details/<our item>", () => {
    it("a redirect to another item on open stops everything before anything is pressed, a return included", async () => {
      const { page, reader, events } = readerRig();
      page.loaned = true;
      page.redirectTo = "https://archive.org/details/other_ITEM";
      await expect(reader.open("bwb_ITEM")).rejects.toBeInstanceOf(ReaderAstray);
      for (const call of [() => reader.controls(), () => reader.timer(), () => reader.click(RETURN), () => reader.reload(), () => reader.place(), () => reader.flip("next"), () => reader.read(0), () => reader.search("bwb_ITEM", "x")]) {
        await expect(call()).rejects.toBeInstanceOf(ReaderAstray);
      }
      expect(page.clicks).toEqual([]);
      expect(events.map((e) => e.type)).toEqual(["ia_borrow.reader_astray"]);
    });
    it("a redirect on a reload does the same", async () => {
      const { page, reader } = readerRig();
      page.loaned = true;
      await reader.open("bwb_ITEM");
      page.reloadRedirectTo = "https://archive.org/details/other_ITEM/page/n3";
      await expect(reader.reload()).rejects.toBeInstanceOf(ReaderAstray);
      await expect(reader.click(RETURN)).rejects.toBeInstanceOf(ReaderAstray);
      expect(page.clicks).toEqual([]);
    });
    it("our own item's address in the reader's forms is ours: /page/n7, a query, an encoded name; another host or path, or a longer name, is not", async () => {
      const ours = ["https://archive.org/details/bwb_ITEM", "https://archive.org/details/bwb_ITEM/page/n7/mode/2up", "https://archive.org/details/bwb_ITEM?view=theater", "https://www.archive.org/details/bwb_ITEM"];
      for (const url of ours) {
        const { page, reader } = readerRig();
        page.redirectTo = url;
        await expect(reader.open("bwb_ITEM"), url).resolves.toBeTruthy();
      }
      const notOurs = ["https://archive.org/details/bwb_ITEM2", "https://archive.org/details/", "https://archive.org/search?query=x", "https://example.com/details/bwb_ITEM", "https://archive.org/account/login", "not a url"];
      for (const url of notOurs) {
        const { page, reader } = readerRig();
        page.redirectTo = url;
        await expect(reader.open("bwb_ITEM"), url).rejects.toBeInstanceOf(ReaderAstray);
      }
    });
  });

  describe("7: a challenge served as a 200 document", () => {
    it("on open: the ladder names it and every call throws ReaderChallenge, nothing pressed", async () => {
      const { page, reader, events } = readerRig();
      page.loaned = true;
      page.documentHtml = WALL;
      await expect(reader.open("bwb_ITEM")).rejects.toBeInstanceOf(ReaderChallenge);
      await expect(reader.click(RETURN)).rejects.toBeInstanceOf(ReaderChallenge);
      await expect(reader.reload()).rejects.toBeInstanceOf(ReaderChallenge);
      expect(page.clicks).toEqual([]);
      expect(events.map((e) => e.type)).toEqual(["ia_borrow.reader_challenge"]);
    });
    it("on a reload: the return click that follows is refused", async () => {
      const { page, reader } = readerRig();
      page.loaned = true;
      await reader.open("bwb_ITEM");
      page.reloadHtml = WALL;
      await expect(reader.reload()).rejects.toBeInstanceOf(ReaderChallenge);
      await expect(reader.click(RETURN)).rejects.toBeInstanceOf(ReaderChallenge);
      expect(page.clicks).toEqual([]);
    });
    it("a signed-out page that carries a password field is signed_out (the sign-in state first), while a signed-in one, or any other kind, is still a challenge", async () => {
      const PASSWORD_PAGE = "<html><head><title>Item</title></head><body><form><input type=\"password\" name=\"p\"></form></body></html>";
      const out = readerRig();
      out.page.signedIn = false;
      out.page.documentHtml = PASSWORD_PAGE;
      expect(await out.reader.open("bwb_ITEM")).toEqual({ signedIn: "signed_out" });
      const inn = readerRig();
      inn.page.documentHtml = PASSWORD_PAGE;
      await expect(inn.reader.open("bwb_ITEM")).rejects.toBeInstanceOf(ReaderChallenge);
      const wall = readerRig();
      wall.page.signedIn = false;
      wall.page.documentHtml = WALL;
      await expect(wall.reader.open("bwb_ITEM")).rejects.toBeInstanceOf(ReaderChallenge);
    });
    it("the ladder is asked with the profile facts the probes used (a subs profile with no login URLs: classification null on the real lent page in probes 5 and 6), and an ordinary page is not a challenge; the page's words reach no event", async () => {
      expect(readFileSync(new URL("../src/iarchive/cdp-reader.ts", import.meta.url), "utf8")).toMatch(/const LADDER_PROFILE = \{ class: "subs", login_urls: \[\] \} as const;/);
      const { page, reader, events } = readerRig();
      page.documentHtml = `<html><head><title>${PLANT}</title></head><body>${PLANT}</body></html>`;
      await expect(reader.open("bwb_ITEM")).resolves.toBeTruthy();
      expect(JSON.stringify(events)).not.toContain("ZEBRAFISH");
    });
  });

  describe("5 and 6: no new context, and the previous-page script is derived or the module does not load", () => {
    const browser = (contexts: unknown[]) => ({ contexts: () => contexts }) as never;
    it("no existing context is an error, and a background page is never opened; an existing one is used as it is", async () => {
      const opened: unknown[] = [];
      const open = async (_browser: unknown, context: unknown) => (opened.push(context), new FakePage() as never);
      const none = registryPageOpener({ ensureAwake: async () => undefined, supervisor: () => ({ browser: browser([]) }) }, "iarchive", open as never);
      await expect(none()).rejects.toMatchObject({ step: "profile context" });
      const absent = registryPageOpener({ ensureAwake: async () => undefined, supervisor: () => undefined }, "iarchive", open as never);
      await expect(absent()).rejects.toMatchObject({ step: "profile not running" });
      expect(opened).toEqual([]);
      const context = { name: "the profile's own" };
      const some = registryPageOpener({ ensureAwake: async () => undefined, supervisor: () => ({ browser: browser([context, {}]) }) }, "iarchive", open as never);
      await expect(some()).resolves.toBeTruthy();
      expect(opened).toEqual([context]);
      expect(readFileSync(new URL("../src/iarchive/cdp-reader.ts", import.meta.url), "utf8")).not.toMatch(/newContext/);
    });
    it("derivePrevScript throws when either replacement does nothing, and the shipped script differs from the next one", () => {
      expect(() => derivePrevScript("a script that is not the next-page one")).toThrow(/cannot be derived/);
      expect(() => derivePrevScript(NEXT_POINT_SCRIPT.replace('(/book_right\\b/.test(el.className) ? "flip right" : "")', '""'))).toThrow(/cannot be derived/);
      expect(() => derivePrevScript(NEXT_POINT_SCRIPT.replace("rightmost", "farright"))).toThrow(/cannot be derived/);
      expect(derivePrevScript(NEXT_POINT_SCRIPT)).toBe(PREV_POINT_SCRIPT);
      expect(PREV_POINT_SCRIPT).not.toBe(NEXT_POINT_SCRIPT);
    });
  });
});

describe("the identity and the view", () => {
  it("the challenge is archive.org's, not the profile's: an open google.com login row does not refuse, an archive.org one does, a row with no address does", () => {
    const rows: Array<{ url: string | null }> = [{ url: "https://accounts.google.com/signin/v2/identifier" }];
    const fake = { store: { openChallenges: () => rows }, breakerState: () => ({ state: "closed" }), holds: null } as never;
    const refusal = refusalOf(identityHostOf(fake), () => 0);
    expect(refusal()).toBeNull();
    rows.push({ url: "https://archive.org/account/login" });
    expect(refusal()).toBe("challenge");
    rows.splice(1, 1);
    expect(refusal()).toBeNull();
    rows.push({ url: "https://web.archive.org/web/2020/x" });
    expect(refusal()).toBe("challenge");
    rows.splice(1, 1);
    // raised about the profile, not a page: blocks everything (the existing rule of pendingChallengeFor)
    rows.push({ url: null });
    expect(refusal()).toBe("challenge");
  });

  it("an open breaker and a hold this node cannot use read through the registry", () => {
    const state = { breaker: "closed", blocked: null as number | null };
    const fake = { store: { openChallenges: () => [] }, breakerState: () => ({ state: state.breaker }), holds: { governs: () => true, blockedUntil: () => state.blocked } } as never;
    const refusal = refusalOf(identityHostOf(fake), () => 0);
    expect(refusal()).toBeNull();
    state.breaker = "open";
    expect(refusal()).toBe("breaker");
    state.breaker = "closed";
    state.blocked = 5;
    expect(refusal()).toBe("held");
  });

  it("refusalOf reads a challenge, a breaker and a hold each time it is asked, in that order", () => {
    const state = { challenge: false, breaker: false, hold: false };
    const refusal = refusalOf({ hasOpenChallenge: () => state.challenge, breakerOpen: () => state.breaker, holdBlocked: () => state.hold }, () => 0);
    expect(refusal()).toBeNull();
    state.hold = true;
    expect(refusal()).toBe("held");
    state.breaker = true;
    expect(refusal()).toBe("breaker");
    state.challenge = true;
    expect(refusal()).toBe("challenge");
    state.challenge = state.breaker = state.hold = false;
    expect(refusal()).toBeNull();
  });

  it("his live view with recent input makes a new request wait; an open view with no input, or none, does not", () => {
    const host = { open: true, input: true };
    const view = { hasLiveView: () => host.open, liveInputWithin: () => host.input };
    expect(viewBusyFor(view, 0)).toBeGreaterThan(0);
    host.input = false;
    expect(viewBusyFor(view, 0)).toBe(0);
    host.open = false;
    host.input = true;
    expect(viewBusyFor(view, 0)).toBe(0);
  });
});
