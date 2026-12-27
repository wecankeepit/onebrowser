/**
 * Card SO2 (24 December 2026): Chrome on a machine that has lost its sign-ins to three or more accounts at once is said once, as one thing, in place of the single notices of the same sites.
 * The rows are the real day: the seats at 09:16:42Z and 09:19:04Z, the Payments pages from 10:31:27Z to 10:40:32Z, the pages that were `ok` again from 14:04Z.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Failing, failingNotice } from "../src/failing/index.ts";
import type { Notification } from "../src/notify/index.ts";
import { Registry } from "../src/registry/index.ts";
import type { SeatSite } from "../src/seats/catalog.ts";
import { ChromeSignIns, lostSubject } from "../src/seats/chrome-lost.ts";
import { SignedOutWatch, signedOutSubject } from "../src/seats/signed-out.ts";
import { Store } from "../src/store/index.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const MIN = 60_000;
const HOUR = 3_600_000;
const utc = (day: number, h: number, m: number, s = 0): number => Date.UTC(2026, 11, day, h, m, s);
let clock = utc(24, 9, 0);
beforeEach(() => {
  clock = utc(24, 9, 0);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(clock);
});
afterEach(() => vi.useRealTimers());

interface State {
  pagesMine: boolean;
  seatMine: boolean;
  slotEnd: number | null;
  quiet: boolean;
  send: "sent" | "failed";
  /** While set, `quiet()` waits for it (a tick that is waiting for the answer). */
  hold: Promise<void> | null;
}

function rig(options: { store?: Store; state?: Partial<State>; node?: string } = {}) {
  const store = options.store ?? new Store(":memory:");
  const state: State = { pagesMine: true, seatMine: true, slotEnd: utc(24, 12, 30), quiet: false, send: "sent", hold: null, ...options.state };
  const events: { level: string; type: string; msg: string }[] = [];
  const rows: ({ since: string; detail: string } | null)[] = [];
  const sent: Notification[] = [];
  const group = new ChromeSignIns({
    node: options.node ?? "mini",
    store,
    record: (event) => {
      events.push(event);
      store.appendEvent({ ...event, at: new Date(clock).toISOString() } as never);
    },
    note: (row) => rows.push(row),
    pagesMine: () => state.pagesMine,
    seatMine: () => state.seatMine,
    slotEnd: () => state.slotEnd,
    quiet: async () => {
      if (state.hold) await state.hold;
      return state.quiet;
    },
    send: async (notice) => {
      if (state.send === "sent") sent.push(notice);
      return state.send;
    },
    url: () => "<dashboard>",
    now: () => clock,
  });
  const at = (ms: number) => {
    clock = ms;
    vi.setSystemTime(ms);
  };
  /** A page visit: the event the page reader writes, and the hook it calls. */
  const page = (id: string, code: string, ms: number) => {
    at(ms);
    store.appendEvent({ level: code === "ok" ? "info" : "warn", type: "payments.page", msg: `${id}: ${code}; 8 steps, 30000 ms`, at: new Date(ms).toISOString() });
    group.sawPage(id, code, ms);
  };
  const seat = (site: SeatSite, sight: "signed_out" | "good", ms: number) => {
    at(ms);
    if (sight === "good") store.appendEvent({ level: "info", type: "seat.read", msg: `${site}: 2 mode(s), 28 model(s)`, at: new Date(ms).toISOString() });
    else store.appendEvent({ level: "warn", type: "seat.read_failed", msg: `${site}: the reading did not reach ${site}'s home (sign-in)`, at: new Date(ms).toISOString() });
    group.sawSeat(site, sight, ms);
  };
  const tickAt = async (ms: number) => (at(ms), group.tick());
  const lost = () => events.filter((e) => e.type === "chrome.signins_lost");
  return { store, state, events, rows, sent, group, at, page, seat, tickAt, lost };
}

/** Every page the day before: `ok`, as on 22 and 23 December at 10:30Z (Google One never; Fireworks until 15 December). */
const GOOD_PAGES = [
  "openai:chatgpt-usage", "openai:chatgpt-billing", "openai:platform-billing", "openai:platform-analytics", "anthropic:console-billing", "anthropic:console-cost", "google:gemini-usage",
  "nous:subscription", "nous:billing", "opencode:console", "mistral:billing", "mistral:usage", "fal:billing", "fal:usage", "exa:billing",
];
type R = ReturnType<typeof rig>;
function theDayBefore(r: R) {
  r.page("fireworks:billing", "ok", utc(15, 10, 37));
  r.page("fireworks:usage", "ok", utc(15, 10, 38));
  // Signed out since 16 December 10:36Z, and read signed out every day since.
  for (let d = 16; d <= 23; d++) {
    r.page("fireworks:billing", "signed_out", utc(d, 10, 36));
    r.page("fireworks:usage", "signed_out", utc(d, 10, 37));
  }
  GOOD_PAGES.forEach((id, i) => r.page(id, "ok", utc(23, 10, 31 + Math.floor(i / 2), (i % 2) * 30)));
  r.seat("chatgpt.com", "good", utc(23, 9, 18));
  r.seat("claude.ai", "good", utc(23, 19, 18));
  r.seat("gemini.google.com", "good", utc(23, 9, 20));
}
/** The 24th as the store has it. */
function theSigningOut(r: R) {
  r.seat("chatgpt.com", "signed_out", utc(24, 9, 16, 42));
  r.seat("claude.ai", "signed_out", utc(24, 9, 19, 4));
  const rows: [string, string, number, number, number][] = [
    ["openai:chatgpt-usage", "signed_out", 10, 31, 27], ["openai:chatgpt-billing", "signed_out", 10, 31, 53], ["openai:platform-billing", "signed_out", 10, 32, 21],
    ["openai:platform-analytics", "signed_out", 10, 32, 47], ["anthropic:console-billing", "signed_out", 10, 33, 18], ["anthropic:console-cost", "signed_out", 10, 33, 48],
    ["google:one-membership", "redirected", 10, 34, 13], ["google:gemini-usage", "signed_out", 10, 34, 43], ["nous:subscription", "not_on_page", 10, 35, 51],
    ["nous:billing", "signed_out", 10, 36, 17], ["opencode:console", "ok", 10, 37, 24], ["fireworks:billing", "signed_out", 10, 37, 50], ["fireworks:usage", "signed_out", 10, 38, 15],
    ["mistral:billing", "redirected", 10, 38, 39], ["mistral:usage", "redirected", 10, 39, 2], ["fal:billing", "signed_out", 10, 39, 32], ["fal:usage", "signed_out", 10, 40, 4],
    ["exa:billing", "redirected", 10, 40, 32],
  ];
  return rows.map(([id, code, h, m, s]) => () => r.page(id, code, utc(24, h, m, s)));
}

async function theDay(r: R) {
  theDayBefore(r);
  for (const visit of theSigningOut(r)) {
    visit();
    await r.group.tick();
  }
  await r.tickAt(utc(24, 10, 51));
  expect(r.sent).toHaveLength(1);
}

describe("the rules of one episode", () => {
  it("S1: 24 December in its real order: one notice for seven accounts, not Fireworks, not Google One, after the pages have been read, and none from the seats", async () => {
    const r = rig();
    theDayBefore(r);
    const steps = theSigningOut(r);
    // Before any page was read: the seats' two accounts only. Nothing is an episode.
    await r.tickAt(utc(24, 9, 20));
    expect(r.lost()).toEqual([]);
    const visits = [...steps];
    // The pages one after another, a tick a minute in between.
    let notices = 0;
    for (const visit of visits) {
      visit();
      await r.group.tick();
      notices = r.sent.length;
      expect(notices).toBe(0);
    }
    expect(r.lost()).toHaveLength(1);
    // The third account was Google, at 10:34:43Z: the episode opened then; it is said when the group has stopped growing, not at once.
    expect(r.lost()[0]!.msg).toContain("since 2026-12-24T09:16:42.000Z");
    await r.tickAt(utc(24, 10, 45));
    expect(r.sent).toEqual([]);
    await r.tickAt(utc(24, 10, 51));
    expect(r.sent).toHaveLength(1);
    const notice = r.sent[0]!;
    expect(notice.title).toBe("Chrome on mini has lost its sign-ins to 7 accounts at once");
    for (const word of ["ChatGPT", "OpenAI platform", "Claude", "Anthropic Console", "Gemini", "Nous", "Mistral", "fal", "Exa"]) expect(notice.body).toContain(word);
    for (const word of ["Fireworks", "Google One", "OpenCode"]) expect(notice.body).not.toContain(word);
    expect(notice.body).toContain("Signing in again there fixes it");
    expect(r.store.noticesTold().has(lostSubject("mini", utc(24, 9, 16, 42)))).toBe(true);
    // Once: the next hours say nothing more and open nothing else.
    for (let m = 52; m < 59; m++) await r.tickAt(utc(24, 10, m));
    await r.tickAt(utc(24, 12, 0));
    expect(r.sent).toHaveLength(1);
    expect(r.lost()).toHaveLength(1);
    expect(r.rows.at(-1)).toMatchObject({ detail: expect.stringContaining("7 accounts at once") });
  });

  it("S2: Fireworks had `ok`s (the last on 15 December) and is signed out since 16 December: its run began a week before the others, so it is not of the group; and with it the group would be eight", async () => {
    const r = rig();
    theDayBefore(r);
    for (const visit of theSigningOut(r)) visit();
    await r.tickAt(utc(24, 10, 41));
    expect(r.group.accounts).not.toContain("fireworks");
    expect(r.group.accounts).toHaveLength(7);
  });

  it("S3: `not_on_page` starts and ends nothing: Nous's subscription page said it 26 seconds before its billing page said signed_out, and the billing page's out stands through a later one", async () => {
    const r = rig();
    theDayBefore(r);
    r.page("nous:subscription", "not_on_page", utc(24, 10, 35, 51));
    r.page("nous:billing", "signed_out", utc(24, 10, 36, 17));
    r.page("nous:subscription", "not_on_page", utc(24, 10, 40));
    r.page("mistral:billing", "signed_out", utc(24, 10, 41));
    r.page("fal:billing", "signed_out", utc(24, 10, 42));
    await r.tickAt(utc(24, 10, 43));
    expect([...r.group.accounts].sort()).toEqual(["fal", "mistral", "nous"]);
    // A `not_on_page` alone, with nothing out before it, is nothing.
    const q = rig();
    theDayBefore(q);
    q.page("nous:subscription", "not_on_page", utc(24, 10, 35));
    q.page("mistral:billing", "signed_out", utc(24, 10, 41));
    q.page("fal:billing", "signed_out", utc(24, 10, 42));
    await q.tickAt(utc(24, 10, 43));
    expect(q.group.open).toBe(false);
  });

  it("S4: two accounts are nothing, and three that only redirect are nothing (one must be a plain sign-out or a seat's sign-in page: three redirects alone could be a network page)", async () => {
    const two = rig();
    theDayBefore(two);
    two.page("nous:billing", "signed_out", utc(24, 10, 36));
    two.page("fal:billing", "signed_out", utc(24, 10, 37));
    await two.tickAt(utc(24, 10, 50));
    expect(two.group.open).toBe(false);
    expect(two.lost()).toEqual([]);
    const redirects = rig();
    theDayBefore(redirects);
    redirects.page("mistral:billing", "redirected", utc(24, 10, 38));
    redirects.page("exa:billing", "redirected", utc(24, 10, 40));
    redirects.page("google:gemini-usage", "redirected", utc(24, 10, 41));
    await redirects.tickAt(utc(24, 10, 50));
    expect(redirects.group.open).toBe(false);
    // The same three with one plain sign-out are an episode.
    redirects.page("fal:billing", "signed_out", utc(24, 10, 42));
    await redirects.tickAt(utc(24, 10, 43));
    expect(redirects.group.open).toBe(true);
  });

  it("S5: Google alone, all its pages and the seat out, is one account and nothing", async () => {
    const r = rig();
    theDayBefore(r);
    r.page("google:one-membership", "ok", utc(23, 10, 45));
    r.page("google:cloud-billing", "ok", utc(23, 10, 46));
    r.seat("gemini.google.com", "signed_out", utc(24, 9, 18));
    r.page("google:one-membership", "redirected", utc(24, 10, 34));
    r.page("google:cloud-billing", "signed_out", utc(24, 10, 35));
    r.page("google:gemini-usage", "signed_out", utc(24, 10, 36));
    await r.tickAt(utc(24, 11, 30));
    expect(r.group.open).toBe(false);
    expect(r.lost()).toEqual([]);
    expect(r.sent).toEqual([]);
    expect(r.group.groupHolds("gemini.google.com", utc(24, 9, 35), utc(24, 11, 30))).toBeNull();
  });

  it("S6: a host that was never `ok` does not count, and nor does one whose last sighting is over 48 hours old", async () => {
    const r = rig();
    // Google One, never ok; Mistral and fal out on the 21st and not seen since.
    theDayBefore(r);
    r.page("mistral:billing", "signed_out", utc(21, 10, 30));
    r.page("fal:billing", "signed_out", utc(21, 10, 31));
    r.page("google:one-membership", "redirected", utc(24, 10, 34));
    r.page("nous:billing", "signed_out", utc(24, 10, 36));
    r.page("exa:billing", "signed_out", utc(24, 10, 40));
    await r.tickAt(utc(24, 10, 45));
    expect(r.group.open).toBe(false);
  });
});

describe("the end, and what is left over", () => {
  it("E1: the real order of the afternoon: ChatGPT's usage, Gemini and Nous `ok` at 14:04 to 14:05Z leave five accounts, and the episode stands; fal's billing page was `ok` at 16:22:16Z (the real figure) and only Anthropic is out (Mistral's usage page unread, but its billing page `ok` is the same host): it ends", async () => {
    const r = rig();
    await theDay(r);
    r.page("openai:chatgpt-usage", "ok", utc(24, 14, 4, 42));
    r.page("google:gemini-usage", "ok", utc(24, 14, 5, 9));
    r.page("nous:billing", "ok", utc(24, 14, 5, 44));
    await r.tickAt(utc(24, 14, 6));
    // OpenAI (its platform pages), Anthropic, Mistral, fal and Exa: five.
    expect(r.group.open).toBe(true);
    expect([...r.group.accounts].sort()).toEqual(["anthropic", "exa", "fal", "mistral", "openai"]);
    expect(r.sent).toHaveLength(1);
    r.seat("claude.ai", "good", utc(24, 14, 9, 28));
    // Claude's seat is fine now; what is really out of Anthropic is the Console, and the row says that.
    await r.tickAt(utc(24, 14, 10));
    expect(r.rows.at(-1)!.detail).toContain("Anthropic Console");
    expect(r.rows.at(-1)!.detail).not.toContain("Claude +");
    r.page("openai:platform-billing", "ok", utc(24, 16, 10));
    r.page("exa:billing", "ok", utc(24, 16, 12));
    r.page("mistral:billing", "ok", utc(24, 16, 15));
    await r.tickAt(utc(24, 16, 20));
    // Anthropic and fal are the two left: still an episode of two? No: fewer than three is the end, but fal's own billing page was `ok` at 16:22:16Z, the real figure, so only Anthropic is left.
    r.page("fal:billing", "ok", utc(24, 16, 22, 16));
    await r.tickAt(utc(24, 16, 23));
    expect(r.group.open).toBe(false);
    expect(r.rows.at(-1)).toBeNull();
    expect(r.events.filter((e) => e.type === "chrome.signins_lost_over")).toHaveLength(1);
    expect(r.sent).toHaveLength(1);
  });

  it("E2: Anthropic, still out when it ended, does not count towards a new one until it has been `ok`; three fresh ones are a new episode and are said again", async () => {
    const r = rig();
    await theDay(r);
    for (const id of ["openai:chatgpt-usage", "openai:platform-billing", "openai:platform-analytics", "google:gemini-usage", "nous:billing", "exa:billing", "mistral:billing", "fal:billing", "fal:usage"]) r.page(id, "ok", utc(24, 14, 5));
    await r.tickAt(utc(24, 14, 6));
    expect(r.group.open).toBe(false);
    // Exa and Mistral out again beside Anthropic, which is left over: two fresh, not three.
    r.page("exa:billing", "signed_out", utc(24, 17, 0));
    r.page("mistral:billing", "signed_out", utc(24, 17, 5));
    await r.tickAt(utc(24, 17, 20));
    expect(r.group.open).toBe(false);
    expect(r.sent).toHaveLength(1);
    // fal is the third: a new episode, said again.
    r.page("fal:billing", "signed_out", utc(24, 17, 25));
    await r.tickAt(utc(24, 17, 26));
    expect(r.group.open).toBe(true);
    expect([...r.group.accounts].sort()).toEqual(["exa", "fal", "mistral"]);
    await r.tickAt(utc(24, 17, 40));
    expect(r.sent).toHaveLength(2);
    expect(r.sent[1]!.title).toContain("3 accounts");
  });

  it("E3: a restart in the middle: the episode is found again from the machine's own events, said once, and a restart after its end does not open it again or forget what was left over", async () => {
    const r = rig();
    await theDay(r);
    const again = rig({ store: r.store });
    await again.tickAt(utc(24, 11, 30));
    expect(again.group.open).toBe(true);
    expect(again.sent).toEqual([]);
    expect(again.lost()).toEqual([]);
    for (const id of ["openai:chatgpt-usage", "openai:platform-billing", "openai:platform-analytics", "google:gemini-usage", "nous:billing", "exa:billing", "mistral:billing"]) again.page(id, "ok", utc(24, 14, 5));
    await again.tickAt(utc(24, 14, 6));
    expect(again.group.open).toBe(false);
    const third = rig({ store: r.store });
    await third.tickAt(utc(24, 14, 30));
    expect(third.group.open).toBe(false);
    third.page("exa:billing", "signed_out", utc(24, 17, 0));
    third.page("mistral:billing", "signed_out", utc(24, 17, 5));
    await third.tickAt(utc(24, 17, 20));
    expect(third.group.open).toBe(false);
    expect(third.sent).toEqual([]);
  });

  it("E4: a hand-over in the middle: losing the hold says nothing about Chrome: the episode stands, the row stays, nothing more is sent; the machine that takes the pages over starts with none of the other's sightings", async () => {
    const r = rig();
    await theDay(r);
    r.state.pagesMine = false;
    r.state.seatMine = false;
    await r.tickAt(utc(24, 11, 0));
    expect(r.group.open).toBe(true);
    expect(r.rows.at(-1)).not.toBeNull();
    expect(r.events.filter((e) => e.type === "chrome.signins_lost_over")).toEqual([]);
    expect(r.sent).toHaveLength(1);
    // The other machine (its own store: no event of the mini's) takes the pages over and has seen nothing.
    const other = rig({ node: "linuxbox" });
    await other.tickAt(utc(24, 11, 0));
    expect(other.group.open).toBe(false);
    expect(other.sent).toEqual([]);
    // It reads two signed-out pages itself: its own count starts there, from its own `ok`s; two accounts are nothing.
    theDayBefore(other);
    other.page("nous:billing", "signed_out", utc(24, 12, 0));
    other.page("fal:billing", "signed_out", utc(24, 12, 1));
    await other.tickAt(utc(24, 12, 30));
    expect(other.group.open).toBe(false);
  });

  it("E5: where pages are not read any more (`payments.pages: []`) an old sighting is dropped after 48 hours and the episode ends, instead of standing for ever", async () => {
    const r = rig();
    await theDay(r);
    await r.tickAt(utc(24, 12, 0));
    expect(r.group.open).toBe(true);
    await r.tickAt(utc(26, 11, 0));
    expect(r.group.open).toBe(false);
  });
});

describe("after the Linux worker's second reading (24 December, 17:30Z): an episode that only went stale", () => {
  const overEvents = (r: R) => r.events.filter((e) => e.type === "chrome.signins_lost_over");
  const readOutAgain = (r: R, day: number) => {
    r.page("openai:chatgpt-usage", "signed_out", utc(day, 12, 0));
    r.page("anthropic:console-billing", "signed_out", utc(day, 12, 1));
    r.page("nous:billing", "signed_out", utc(day, 12, 2));
  };

  it("G1: 48 hours without a reading is not an end: the event says 'not seen for 48 hours', the row goes, and the same episode comes back when a reading finds them still out, with no second event and no second notice", async () => {
    const r = rig();
    await theDay(r);
    await r.tickAt(utc(24, 12, 0));
    expect(r.group.open).toBe(true);
    await r.tickAt(utc(26, 11, 0));
    expect(r.group.open).toBe(false);
    expect(r.rows.at(-1)).toBeNull();
    expect(overEvents(r).at(-1)?.msg).toContain("not seen for 48 hours");
    expect(overEvents(r).at(-1)?.msg).not.toContain("fewer than three");
    readOutAgain(r, 26);
    await r.tickAt(utc(26, 12, 30));
    expect(r.group.open).toBe(true);
    expect(r.rows.at(-1)).not.toBeNull();
    expect(r.group.item()?.first_at).toBe(new Date(utc(24, 9, 16, 42)).toISOString());
    expect(r.lost()).toHaveLength(1);
    expect(r.sent).toHaveLength(1);
    await r.tickAt(utc(26, 13, 30));
    expect(r.sent).toHaveLength(1);
  });

  it("G2: the same across a restart in between: the set-aside episode is not read back as ended, comes back with its start when they are found out again, and the owner is not told a second time", async () => {
    const r = rig();
    await theDay(r);
    await r.tickAt(utc(26, 11, 0));
    expect(r.group.open).toBe(false);
    const again = rig({ store: r.store });
    await again.tickAt(utc(26, 11, 30));
    expect(again.group.open).toBe(false);
    readOutAgain(again, 26);
    await again.tickAt(utc(26, 12, 30));
    expect(again.group.open).toBe(true);
    expect(again.group.item()?.first_at).toBe(new Date(utc(24, 9, 16, 42)).toISOString());
    expect(again.lost()).toEqual([]);
    expect(again.sent).toEqual([]);
    await again.tickAt(utc(26, 14, 0));
    expect(again.sent).toEqual([]);
    // And a restart while it is open again finds it again, still said.
    const third = rig({ store: r.store });
    await third.tickAt(utc(26, 14, 30));
    expect(third.group.open).toBe(true);
    expect(third.sent).toEqual([]);
    expect(third.lost()).toEqual([]);
  });

  it("G3: an end that is known is still an end: one of the accounts `ok` leaves two, the event says 'fewer than three', and a later reading does not bring it back", async () => {
    const r = rig();
    await theDay(r);
    for (const id of ["openai:chatgpt-usage", "openai:platform-billing", "openai:platform-analytics", "google:gemini-usage", "nous:billing", "exa:billing", "mistral:billing"]) r.page(id, "ok", utc(24, 14, 5));
    await r.tickAt(utc(24, 14, 6));
    expect(r.group.open).toBe(false);
    expect(overEvents(r).at(-1)?.msg).toContain("fewer than three");
    readOutAgain(r, 26);
    await r.tickAt(utc(26, 12, 30));
    expect(r.group.open).toBe(false);
  });
});

describe("in place of the seats' own notice (SO1), never on top of it", () => {
  function both(options: { slotEnd?: number | null } = {}) {
    const r = rig({ state: { slotEnd: options.slotEnd === undefined ? utc(24, 12, 30) : options.slotEnd } });
    const sentSeats: Notification[] = [];
    const rowsSeats = new Map<string, string>();
    const so1 = new SignedOutWatch({
      node: "mini",
      store: r.store,
      record: (event) => r.store.appendEvent({ ...event, at: new Date(clock).toISOString() } as never),
      note: (site, row) => (row ? rowsSeats.set(site, row.detail) : rowsSeats.delete(site)),
      askReading: () => true,
      mine: () => true,
      quiet: async () => false,
      send: async (notice) => (sentSeats.push(notice), "sent"),
      url: () => "<dashboard>",
      now: () => clock,
      groupHolds: (site, confirmedAt, now) => r.group.groupHolds(site, confirmedAt, now),
    });
    /** The reading's own sight, to both: what `sawSignIn` does in main.ts. */
    const sight = (site: SeatSite, kind: "signed_out" | "good", source: "reading" | "turn", ms: number) => {
      r.at(ms);
      r.store.appendEvent({ level: kind === "good" ? "info" : "warn", type: kind === "good" ? "seat.read" : "seat.read_failed", msg: kind === "good" ? `${site}: 2 mode(s)` : `${site}: the reading did not reach ${site}'s home (sign-in)`, at: new Date(ms).toISOString() });
      so1.sight(site, kind, source);
      r.group.sawSeat(site, kind, ms);
    };
    const tick = async (ms: number) => (r.at(ms), void (await so1.tick()), void (await r.group.tick()));
    return { ...r, so1, sentSeats, sight, tick };
  }

  it("P1: 24 December with SO1's real second look: the seats' notice would have gone at 09:50Z, 41 minutes before the first page; with two accounts out it waits for the pages, and the group's notice is the only one", async () => {
    const h = both();
    theDayBefore(h);
    h.sight("chatgpt.com", "signed_out", "reading", utc(24, 9, 16, 42));
    h.sight("claude.ai", "signed_out", "reading", utc(24, 9, 19, 4));
    // The second looks, 15 minutes or more after: confirmed.
    h.sight("chatgpt.com", "signed_out", "reading", utc(24, 9, 33));
    h.sight("claude.ai", "signed_out", "reading", utc(24, 9, 36));
    for (let m = 37; m < 59; m++) await h.tick(utc(24, 9, m));
    await h.tick(utc(24, 10, 10));
    // SO1 alone would have sent by now: its round is over. The group holds it back.
    expect(h.sentSeats).toEqual([]);
    for (const visit of theSigningOut(h).slice(2)) {
      visit();
      await h.tick(clock);
    }
    for (let m = 41; m < 56; m++) await h.tick(utc(24, 10, m));
    expect(h.sentSeats).toEqual([]);
    expect(h.sent).toHaveLength(1);
    // The seats' own marks are told: they do not come back when the day goes on.
    expect(h.store.noticesTold().has(signedOutSubject("chatgpt.com", "mini", utc(24, 9, 16, 42)))).toBe(true);
    expect(h.store.noticesTold().has(signedOutSubject("claude.ai", "mini", utc(24, 9, 19, 4)))).toBe(true);
    await h.tick(utc(24, 13, 0));
    expect(h.sentSeats).toEqual([]);
    expect(h.sent).toHaveLength(1);
  });

  it("P2: two accounts, no third: SO1's notice waits until the Payments slot has ended (12:30Z) and goes then, as it always did; 3 hours from its confirmation at the most; and with no slot on the machine there is no wait", async () => {
    const h = both();
    theDayBefore(h);
    h.sight("chatgpt.com", "signed_out", "reading", utc(24, 9, 16, 42));
    h.sight("claude.ai", "signed_out", "reading", utc(24, 9, 19, 4));
    h.sight("chatgpt.com", "signed_out", "reading", utc(24, 9, 33));
    h.sight("claude.ai", "signed_out", "reading", utc(24, 9, 36));
    await h.tick(utc(24, 10, 20));
    expect(h.sentSeats).toEqual([]);
    await h.tick(utc(24, 12, 29));
    expect(h.sentSeats).toEqual([]);
    await h.tick(utc(24, 12, 31));
    expect(h.sentSeats).toHaveLength(1);
    expect(h.sentSeats[0]!.title).toBe("ChatGPT and Claude are signed out");
    expect(h.sent).toEqual([]);
    const none = both({ slotEnd: null });
    theDayBefore(none);
    none.sight("chatgpt.com", "signed_out", "reading", utc(24, 9, 16, 42));
    none.sight("claude.ai", "signed_out", "reading", utc(24, 9, 19, 4));
    none.sight("chatgpt.com", "signed_out", "reading", utc(24, 9, 33));
    none.sight("claude.ai", "signed_out", "reading", utc(24, 9, 36));
    await none.tick(utc(24, 10, 10));
    expect(none.sentSeats).toHaveLength(1);
  });

  it("P3: one or two sites, nothing more than today: ChatGPT alone is said by SO1 as before, with no wait and no group", async () => {
    const h = both();
    theDayBefore(h);
    h.sight("chatgpt.com", "signed_out", "reading", utc(24, 9, 16, 42));
    h.sight("chatgpt.com", "signed_out", "reading", utc(24, 9, 33));
    await h.tick(utc(24, 10, 5));
    expect(h.sentSeats).toHaveLength(1);
    expect(h.sentSeats[0]!.title).toBe("ChatGPT is signed out");
    expect(h.sent).toEqual([]);
    expect(h.group.open).toBe(false);
  });
});

describe("after the review of 24 December (16:37Z): what the manager's script found", () => {
  const ACCOUNTS_14 = [["openai:chatgpt-usage", 4, 42], ["google:gemini-usage", 5, 9], ["nous:billing", 5, 44]] as const;

  it("M1: a restart does not say it again: ChatGPT, Gemini and Nous `ok` at 14:04 to 14:05Z, a restart at 15:00Z, and at 15:10Z there is no second notice and no new episode (the open one is found again from its own event: its start and its accounts)", async () => {
    const r = rig();
    for (const visit of (theDayBefore(r), theSigningOut(r))) {
      visit();
      await r.group.tick();
    }
    await r.tickAt(utc(24, 10, 51));
    expect(r.sent).toHaveLength(1);
    for (const [id, m, sec] of ACCOUNTS_14) r.page(id, "ok", utc(24, 14, m, sec));
    await r.tickAt(utc(24, 14, 6));
    expect(r.group.accounts).toHaveLength(5);
    const again = rig({ store: r.store });
    for (let m = 0; m <= 70; m += 5) await again.tickAt(utc(24, 15, 0) + m * 60_000);
    expect(again.sent).toEqual([]);
    expect(again.lost()).toEqual([]);
    expect(again.group.open).toBe(true);
    expect(r.store.noticesTold().size).toBe(1);
  });

  it("M2: the hold away for three minutes (a line down, the first minute after a start) does not end the episode and does not bring it back later as a new one", async () => {
    const r = rig();
    await (async () => {
      theDayBefore(r);
      for (const visit of theSigningOut(r)) {
        visit();
        await r.group.tick();
      }
    })();
    r.state.pagesMine = false;
    r.state.seatMine = false;
    for (let m = 0; m < 3; m++) await r.tickAt(utc(24, 10, 41 + m));
    // Away, and before the notice: nothing is sent.
    await r.tickAt(utc(24, 10, 52));
    expect(r.sent).toEqual([]);
    expect(r.group.open).toBe(true);
    expect(r.events.filter((e) => e.type === "chrome.signins_lost_over")).toEqual([]);
    expect(r.rows.at(-1)).not.toBeNull();
    r.state.pagesMine = true;
    r.state.seatMine = true;
    await r.tickAt(utc(24, 10, 53));
    expect(r.sent).toHaveLength(1);
    expect(r.lost()).toHaveLength(1);
  });

  it("M3: two sites out at 15:20Z with the next slot tomorrow's: no wait at all (a slot more than three hours after the confirmation is no reason to wait)", async () => {
    const r = rig({ state: { slotEnd: utc(25, 12, 30) } });
    theDayBefore(r);
    r.seat("chatgpt.com", "signed_out", utc(24, 15, 0));
    r.seat("claude.ai", "signed_out", utc(24, 15, 1));
    expect(r.group.groupHolds("chatgpt.com", utc(24, 15, 20), utc(24, 15, 20))).toBeNull();
    expect(r.group.groupHolds("claude.ai", utc(24, 15, 20), utc(24, 15, 21))).toBeNull();
    // And with a slot that ends within the three hours after the confirmation, it waits, until it has ended.
    r.state.slotEnd = utc(24, 17, 30);
    expect(r.group.groupHolds("chatgpt.com", utc(24, 15, 20), utc(24, 15, 30))).toBe("wait");
    expect(r.group.groupHolds("chatgpt.com", utc(24, 15, 20), utc(24, 17, 31))).toBeNull();
  });

  it("M4: a site that joins after the notice went out was not named in it: it is not 'told', and SO1's own notice goes; the ones that were named are told, and a restart knows which", async () => {
    const r = rig();
    theDayBefore(r);
    r.page("nous:billing", "signed_out", utc(24, 10, 36));
    r.page("mistral:billing", "signed_out", utc(24, 10, 38));
    r.page("fal:billing", "signed_out", utc(24, 10, 39));
    await r.tickAt(utc(24, 10, 40));
    await r.tickAt(utc(24, 10, 51));
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]!.body).not.toContain("Gemini");
    // Gemini's seat is out an hour later, within the day of the first run: it joins the episode.
    r.seat("gemini.google.com", "signed_out", utc(24, 11, 40));
    await r.tickAt(utc(24, 11, 41));
    expect([...r.group.accounts].sort()).toEqual(["fal", "google", "mistral", "nous"]);
    expect(r.group.groupHolds("gemini.google.com", utc(24, 11, 56), utc(24, 11, 57))).toBeNull();
    expect(r.group.groupHolds("fal" as never, utc(24, 11, 56), utc(24, 11, 57))).toBeNull();
    // After a restart the same answers.
    const again = rig({ store: r.store });
    await again.tickAt(utc(24, 12, 0));
    expect(again.group.groupHolds("gemini.google.com", utc(24, 11, 56), utc(24, 12, 1))).toBeNull();
    // A seat of an account that was in the notice: told.
    const w = rig();
    theDayBefore(w);
    w.seat("claude.ai", "signed_out", utc(24, 10, 30));
    w.page("nous:billing", "signed_out", utc(24, 10, 36));
    w.page("fal:billing", "signed_out", utc(24, 10, 39));
    await w.tickAt(utc(24, 10, 40));
    await w.tickAt(utc(24, 10, 51));
    expect(w.sent).toHaveLength(1);
    expect(w.group.groupHolds("claude.ai", utc(24, 10, 45), utc(24, 10, 52))).toBe("told");
    const w2 = rig({ store: w.store });
    await w2.tickAt(utc(24, 11, 0));
    expect(w2.group.groupHolds("claude.ai", utc(24, 10, 45), utc(24, 11, 1))).toBe("told");
  });

  it("M8: a site named in the notice, `ok` later and out again while the episode still stands, is a new loss: not 'told' (its run began after the notice), and so also after a restart", async () => {
    const r = rig();
    theDayBefore(r);
    r.seat("chatgpt.com", "signed_out", utc(24, 9, 16, 42));
    for (const visit of theSigningOut(r)) {
      visit();
      await r.group.tick();
    }
    await r.tickAt(utc(24, 10, 51));
    expect(r.sent).toHaveLength(1);
    expect(r.group.groupHolds("chatgpt.com", utc(24, 9, 33), utc(24, 11, 0))).toBe("told");
    // ChatGPT is `ok` at 14:04Z (its seat reads well), the others still out, and it goes out again at 18:00Z.
    r.seat("chatgpt.com", "good", utc(24, 14, 4));
    r.page("openai:chatgpt-usage", "ok", utc(24, 14, 4, 42));
    await r.tickAt(utc(24, 14, 6));
    expect(r.group.open).toBe(true);
    r.seat("chatgpt.com", "signed_out", utc(24, 18, 0));
    r.page("openai:chatgpt-usage", "signed_out", utc(24, 18, 1));
    await r.tickAt(utc(24, 18, 2));
    expect(r.group.open).toBe(true);
    expect(r.group.groupHolds("chatgpt.com", utc(24, 18, 17), utc(24, 18, 18))).toBeNull();
    const again = rig({ store: r.store });
    await again.tickAt(utc(24, 18, 30));
    expect(again.group.groupHolds("chatgpt.com", utc(24, 18, 17), utc(24, 18, 31))).toBeNull();
    // A seat that has been out since before the notice is still told.
    expect(again.group.groupHolds("claude.ai", utc(24, 9, 36), utc(24, 18, 31))).toBe("told");
  });

  it("M5: one old host does not hide a new loss: the Anthropic Console out for days, then claude.ai lost with the others on the 24th: Anthropic is in, and the episode starts with the new runs", async () => {
    const r = rig();
    theDayBefore(r);
    // The Console was `ok` on the 19th and has been signed out since the 20th, read every day.
    r.page("anthropic:console-billing", "ok", utc(19, 10, 31));
    for (let d = 20; d <= 24; d++) r.page("anthropic:console-billing", "signed_out", utc(d, 10, 33));
    r.seat("claude.ai", "good", utc(23, 19, 18));
    r.seat("claude.ai", "signed_out", utc(24, 9, 19, 4));
    r.page("nous:billing", "signed_out", utc(24, 10, 36));
    r.page("fal:billing", "signed_out", utc(24, 10, 39));
    await r.tickAt(utc(24, 10, 40));
    expect(r.group.open).toBe(true);
    expect([...r.group.accounts].sort()).toEqual(["anthropic", "fal", "nous"]);
    expect(r.lost()[0]!.msg).toContain("since 2026-12-24T09:19:04.000Z");
  });

  it("M7: one tick at a time: a tick still waiting for quiet or for the send is not overtaken by the next, which would send the same notice a second time", async () => {
    const r = rig();
    theDayBefore(r);
    for (const visit of theSigningOut(r)) visit();
    await r.tickAt(utc(24, 10, 41));
    let release!: () => void;
    r.state.hold = new Promise<void>((done) => (release = done));
    r.at(utc(24, 10, 52));
    const first = r.group.tick();
    const second = r.group.tick();
    release();
    await Promise.all([first, second]);
    expect(r.sent).toHaveLength(1);
  });
});

describe("QF1's one line and the row", () => {
  it("Q1: while the episode stands the things it stands for give way to one line in QF1's notice; the line is told once, and not told again the next day", async () => {
    const doc = baseConfig() as any;
    const config = { ...parseConfig(yaml(doc)), seats: { levels: {}, scheduled_readings: false, read_every_days: 7, daily_test: true } as never };
    const store = new Store(":memory:");
    const registry = new Registry({ config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const sent: Notification[] = [];
    vi.spyOn(registry, "notify").mockImplementation(async (_p, n) => (sent.push(n), "sent"));
    const r = rig({ store });
    // The groups's own notice is not wanted here: quiet, so that QF1's is the one that is told.
    r.state.quiet = true;
    theDayBefore(r);
    for (const visit of theSigningOut(r)) visit();
    await r.tickAt(utc(24, 10, 51));
    expect(r.group.open).toBe(true);
    expect(r.sent).toEqual([]);
    expect(r.group.item()).toMatchObject({ kind: "chrome", label: "Chrome on mini", said_at: null });
    expect(r.group.covers("account-page", "nous:billing")).toBe(true);
    expect(r.group.covers("seat", "claude.ai")).toBe(true);
    expect(r.group.covers("account-page", "fireworks:billing")).toBe(false);
    const notice = failingNotice([r.group.item()!], "<dashboard>");
    expect(notice.body).toMatch(/^Chrome on mini has lost its sign-ins to 7 accounts \(.*\), since 24 December\. Signing in again there fixes it\.$/);
    const failing = new Failing({ registry, config: () => config, mine: () => true, startedAt: utc(24, 0, 0), chromeLost: { covers: (k, n) => r.group.covers(k, n), item: () => r.group.item(), markSaid: (now) => r.group.markSaid(now) } });
    registry.failing = failing;
    vi.setSystemTime(utc(24, 14, 0));
    failing.look(utc(24, 14, 0));
    expect(failing.items.map((item) => item.kind)).toContain("chrome");
    await failing.tick(utc(24, 14, 1));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toContain("Chrome on mini has lost its sign-ins to 7 accounts");
    // The things it stands for are not in the notice as lines of their own (no Nous page line, no Claude line).
    expect(sent[0]!.body).not.toContain("The page");
    expect(r.store.noticesTold().has(lostSubject("mini", utc(24, 9, 16, 42)))).toBe(true);
    // The next day's look says nothing more of it.
    vi.setSystemTime(utc(25, 14, 0));
    failing.look(utc(25, 14, 0));
    await failing.tick(utc(25, 14, 1));
    expect(sent).toHaveLength(1);
  });

  it("Q3: a machine that holds neither the pages nor a seat sends no notice of its own, and QF1's 14:00Z notice still carries the line (the only way he hears of an episode whose hold left before)", async () => {
    const config = { ...parseConfig(yaml(baseConfig() as any)), seats: { levels: {}, scheduled_readings: false, read_every_days: 7, daily_test: true } as never };
    const store = new Store(":memory:");
    const registry = new Registry({ config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const sent: Notification[] = [];
    vi.spyOn(registry, "notify").mockImplementation(async (_p, n) => (sent.push(n), "sent"));
    const r = rig({ store, state: { pagesMine: false, seatMine: false } });
    theDayBefore(r);
    for (const visit of theSigningOut(r)) visit();
    await r.tickAt(utc(24, 10, 51));
    expect(r.group.open).toBe(true);
    expect(r.sent).toEqual([]);
    const failing = new Failing({ registry, config: () => config, mine: () => true, startedAt: utc(24, 0, 0), chromeLost: { covers: (k, n) => r.group.covers(k, n), item: () => r.group.item(), markSaid: (now) => r.group.markSaid(now) } });
    registry.failing = failing;
    vi.setSystemTime(utc(24, 14, 0));
    failing.look(utc(24, 14, 0));
    await failing.tick(utc(24, 14, 1));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toContain("Chrome on mini has lost its sign-ins to 7 accounts");
    expect(r.store.noticesTold().has(lostSubject("mini", utc(24, 9, 16, 42)))).toBe(true);
  });

  it("Q2: the dashboard row is one under needs-you, with the machine's name, and it goes with the episode", async () => {
    const config = parseConfig(yaml(baseConfig() as any));
    const registry = new Registry({ config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    registry.noteChromeLost({ since: "2026-12-24T09:16:42.000Z", detail: "Chrome on mini has lost its sign-ins to 7 accounts at once (...)." });
    const item = registry.status().attention.find((row) => row.id === "chrome:lost");
    expect(item).toMatchObject({ id: "chrome:lost", detail: expect.stringContaining("Chrome on mini") });
    registry.noteChromeLost(null);
    expect(registry.status().attention.find((row) => row.id === "chrome:lost")).toBeUndefined();
  });
});
