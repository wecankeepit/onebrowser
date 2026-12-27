/**
 * Who may press (src/api/press.ts, docs/press-here.md). Every case that isn't plainly the person is a no. What this file starts: nothing; requests, the
 * accounts, /proc and the window are stand-ins. The token and the login are made up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FarEndDeps } from "../src/api/far-end.ts";
import { PRESS_NO, PRESS_WAIT_MS, Presses, type PressDeps, type PressRequest, type PressWindow, type Question } from "../src/api/press.ts";

const TOKEN = "MADEUP-token";
const ME = 1000;
const QUESTION: Question = { what: "sending keys to linux-4b1c", text: "Send 3 keys to linux-4b1c?", yes: "Send" };

const hex = (n: number): string => n.toString(16).toUpperCase().padStart(4, "0");
const row = (uid: number, { from = 40_000, to = 7700, state = "01", inode = 77 } = {}): string =>
  `   1: 0100007F:${hex(from)} 0100007F:${hex(to)} ${state} 00000000:00000000 00:00000000 00000000 ${uid}        0 ${inode} 1`;
/** A computer that has other accounts, whose /proc lists these connections. */
const shared = (...rows: string[]): FarEndDeps => ({ platform: "linux", uid: ME, others: async () => true, read: async (file) => (file === "/proc/net/tcp" ? ["  sl  local", ...rows].join("\n") : "") });
const alone: FarEndDeps = { platform: "linux", uid: ME, others: async () => false };

type Over = { ip?: string; headers?: Record<string, string | undefined>; localPort?: number | undefined };
/** What the browser sends when the person presses on this computer's own page. */
const from = ({ ip = "127.0.0.1", headers = {}, ...rest }: Over = {}): PressRequest => {
  const sent = { host: "127.0.0.1:7700", origin: "http://127.0.0.1:7700", "sec-fetch-site": "same-origin", authorization: `Bearer ${TOKEN}`, ...headers };
  const kept = Object.fromEntries(Object.entries(sent).filter(([, value]) => value !== undefined));
  return { ip, headers: kept, raw: { socket: { localPort: "localPort" in rest ? rest.localPort : 7700, remotePort: 40_000 } } } as PressRequest;
};

let asked: { question: Question; signal: AbortSignal }[];
beforeEach(() => void (asked = []));
const window = (answer: () => Promise<boolean> = async () => true, able: () => Promise<boolean> = async () => true): PressWindow => ({
  able,
  ask: (question, signal) => (asked.push({ question, signal }), answer()),
});
const presses = (over: Partial<PressDeps> = {}) => new Presses({ token: TOKEN, owner: async () => false, window: window(), farEnd: alone, platform: "linux", ...over });
const never = () => new Promise<boolean>(() => undefined);

describe("a press on the computer's own page", () => {
  it("counts once the person agrees in the window, which says what the daemon wrote and is taken away afterwards", async () => {
    const said: string[] = [];
    expect(await presses({ record: (event) => said.push(`${event.type} ${event.msg}`) }).press(from(), QUESTION)).toEqual({ ok: true, by: "here" });
    expect(asked.map((one) => one.question)).toEqual([QUESTION]);
    expect(asked[0]!.signal.aborted).toBe(true);
    // What is kept says what it was about, not the window's own words, which may name an account or a code.
    expect(said).toEqual(["press.window asked on this computer's screen about sending keys to linux-4b1c: agreed"]);
  });

  it("makes the question only where it will be asked, and asks nothing where it can't be made", async () => {
    let made = 0;
    const late = async () => (made++, QUESTION);
    expect(await presses().press(from({ ip: "100.64.0.9" }), late)).toEqual({ ok: false, why: "elsewhere" });
    expect(made).toBe(0);
    const rule = presses();
    await expect(rule.press(from(), () => Promise.reject(new Error("no such computer")))).rejects.toThrow("no such computer");
    expect(asked).toEqual([]);
    expect(await rule.press(from(), late)).toEqual({ ok: true, by: "here" });
  });

  it("shows no window for the few that need none", async () => {
    expect(await presses().press(from(), null)).toEqual({ ok: true, by: "here" });
    expect(asked).toEqual([]);
  });

  it.each<[string, Over]>([
    ["no key", { headers: { authorization: undefined } }],
    ["another key", { headers: { authorization: "Bearer MADEUP-other" } }],
    ["another device", { ip: "192.168.1.20" }],
    ["another device of the same Tailscale network", { ip: "100.64.0.9" }],
    ["something here that passes on for somebody else", { headers: { "x-forwarded-for": "100.64.0.9" } }],
    ["Tailscale's serve", { headers: { "tailscale-user-login": "person@example.com" } }],
  ])("is none from %s", async (_who, over) => {
    expect(await presses().press(from(over), QUESTION)).toEqual({ ok: false, why: "elsewhere" });
    expect(await presses().press(from(over), null)).toEqual({ ok: false, why: "elsewhere" });
    expect(asked).toEqual([]);
  });

  it.each<[string, Over]>([
    ["a stranger's page", { headers: { origin: "https://example.org", "sec-fetch-site": "cross-site" } }],
    ["a page on another port of this computer", { headers: { origin: "http://127.0.0.1:3000", "sec-fetch-site": "same-site" } }],
    ["a stranger's name that leads here", { headers: { host: "example.org:7700", origin: "http://example.org:7700" } }],
    ["a tunnel on another port", { headers: { host: "127.0.0.1:8080", origin: "http://127.0.0.1:8080" } }],
    ["a program that names no page", { headers: { origin: undefined, "sec-fetch-site": undefined } }],
    ["a stranger's page in a browser that leaves the third header out", { headers: { origin: "https://example.org", "sec-fetch-site": undefined } }],
    ["a page on another port in such a browser", { headers: { origin: "http://127.0.0.1:3000", "sec-fetch-site": undefined } }],
    ["one that hides where it is from in such a browser", { headers: { origin: "null", "sec-fetch-site": undefined } }],
    ["a link typed or opened from elsewhere", { headers: { "sec-fetch-site": "none" } }],
    ["a request that came over no connection", { localPort: undefined }],
  ])("is none from %s, though the key is there", async (_who, over) => {
    expect(await presses().press(from(over), QUESTION)).toEqual({ ok: false, why: "page" });
    expect(asked).toEqual([]);
  });

  it("counts from a browser that leaves `Sec-Fetch-Site` out, by the page's own address alone", async () => {
    expect(await presses().press(from({ headers: { "sec-fetch-site": undefined } }), QUESTION)).toEqual({ ok: true, by: "here" });
    // Whether one may press is asked with a GET, which names no origin: the exact host is enough there, and a header that says otherwise is a no.
    const reading = { origin: undefined, "sec-fetch-site": undefined };
    expect((await presses().may(from({ headers: reading }))).ok).toBe(true);
    expect(await presses().may(from({ headers: { ...reading, "sec-fetch-site": "cross-site" } }))).toMatchObject({ ok: false, why: "page" });
    expect(await presses().may(from({ headers: { ...reading, host: "example.org:7700" } }))).toMatchObject({ ok: false, why: "page" });
  });
});

describe("where the computer has other accounts", () => {
  const who = (farEnd: FarEndDeps, platform: NodeJS.Platform = "linux") => presses({ farEnd, platform }).press(from(), QUESTION);

  it("counts where the browser's end belongs to this account", async () => {
    expect(await who(shared(row(ME)))).toEqual({ ok: true, by: "here" });
  });

  it.each<[string, FarEndDeps]>([
    ["another account", shared(row(1001))],
    ["the system", shared(row(0))],
    ["nobody the list names", shared()],
    ["a connection that is closing", shared(row(ME, { state: "06" }))],
    ["a connection with nothing behind it", shared(row(ME, { inode: 0 }))],
    ["two at once", shared(row(ME), row(1001))],
    ["another connection of this account's", shared(row(ME, { from: 40_001 }))],
    ["a list that can't be read", { ...shared(), read: () => Promise.reject(new Error("no")) }],
    ["a system nobody asked about", { ...shared(row(ME)), platform: "freebsd" }],
  ])("is none from %s", async (_who, farEnd) => {
    expect(await who(farEnd)).toEqual({ ok: false, why: "account" });
    expect(asked).toEqual([]);
  });

  it("is none where the count of the accounts fails", async () => {
    expect(await who({ ...shared(row(ME)), others: () => Promise.reject(new Error("no")) })).toEqual({ ok: false, why: "silent" });
  });

  it("asks once more after the yes, of the same connection: one that is another's or gone by then is none", async () => {
    let rows = [row(ME)];
    const farEnd: FarEndDeps = { ...shared(), read: async (file) => (file === "/proc/net/tcp" ? rows.join("\n") : "") };
    const press = (change: () => void) => presses({ farEnd, window: window(async () => (change(), true)) }).press(request, QUESTION);
    let request = from();
    expect(await press(() => (rows = [row(1001)]))).toEqual({ ok: false, why: "account" });
    rows = [row(ME)];
    request = from();
    expect(await press(() => Object.assign(request.raw.socket!, { destroyed: true }))).toEqual({ ok: false, why: "gone" });
  });

  it("is none on a shared Windows computer, until it has been seen there; on one person's own it counts", async () => {
    expect(await who({ ...shared(row(ME)), platform: "win32" }, "win32")).toEqual({ ok: false, why: "system" });
    expect(await who({ ...alone, platform: "win32" }, "win32")).toEqual({ ok: true, by: "here" });
  });
});

describe("on a Mac that has other accounts", () => {
  /** What lsof prints for a program of this account's: its number, the file, the two ends. */
  const line = (a: number, b: number) => `p4321\nf31\nn127.0.0.1:${a}->127.0.0.1:${b}\n`;
  const BROWSER = line(40_000, 7700);
  const mac = (...answers: (() => Promise<string>)[]) => {
    const ran: { file: string; args: string[]; limitMs: number | undefined }[] = [];
    const farEnd: FarEndDeps = { platform: "darwin", uid: 501, others: async () => true, run: (file, args, limitMs) => (ran.push({ file, args, limitMs }), (answers[ran.length - 1] ?? answers.at(-1)!)()) };
    return { ran, farEnd };
  };
  const stuck = () => Promise.reject(Object.assign(new Error("did not answer"), { killed: true, stdout: "" }));
  const press = (farEnd: FarEndDeps, shown = window()) => presses({ platform: "darwin", farEnd, window: shown }).press(from(), QUESTION);

  it("counts where lsof lists the browser's end among this account's programs, before the window and after it", async () => {
    const { ran, farEnd } = mac(async () => BROWSER);
    expect(await press(farEnd)).toEqual({ ok: true, by: "here" });
    expect(ran).toEqual(Array(2).fill({ file: "/usr/sbin/lsof", args: ["-w", "-nP", "-a", "-u", "501", "-iTCP@127.0.0.1:40000", "-Fpn"], limitMs: 3_000 }));
  });

  it.each<[string, () => Promise<string>]>([
    ["only this daemon's own end", async () => line(7700, 40_000)],
    ["a connection to another port", async () => line(40_000, 7701)],
    ["nothing", async () => ""],
    ["nothing, and ends with 1", () => Promise.reject(Object.assign(new Error("failed"), { code: 1, stdout: "" }))],
  ])("is none where lsof lists %s", async (_what, answer) => {
    expect(await press(mac(answer).farEnd)).toEqual({ ok: false, why: "account" });
    expect(asked).toEqual([]);
  });

  it("is none where lsof stands still, says so for what it is, and shows no window", async () => {
    expect(await press(mac(stuck).farEnd)).toEqual({ ok: false, why: "silent" });
    expect(asked).toEqual([]);
    expect(PRESS_NO.silent).toContain("didn't answer just now. Try again in a minute.");
  });

  it("is none where it stands still in the middle of a press, after the person's yes; the next one counts again", async () => {
    const { ran, farEnd } = mac(async () => BROWSER, stuck, async () => BROWSER);
    expect(await press(farEnd)).toEqual({ ok: false, why: "silent" });
    expect([asked.length, ran.length]).toEqual([1, 2]);
    expect(await press(farEnd)).toEqual({ ok: true, by: "here" });
  });

  it("starts none while one that was let go hasn't really ended, and says at once that it's silent", async () => {
    let over = () => {};
    const ended = new Promise<void>((done) => (over = done));
    const { ran, farEnd } = mac(() => Promise.reject(Object.assign(new Error("did not answer"), { killed: true, stdout: "", ended })), async () => BROWSER);
    // One that waits behind it isn't started either.
    const both = await Promise.all([1, 2].map(() => presses({ platform: "darwin", farEnd }).may(from())));
    expect(both).toMatchObject([{ ok: false, why: "silent" }, { ok: false, why: "silent" }]);
    expect(await press(farEnd)).toEqual({ ok: false, why: "silent" });
    expect(ran).toHaveLength(1);
    over();
    await ended;
    await Promise.resolve();
    expect(await press(farEnd)).toEqual({ ok: true, by: "here" });
  });

  it("runs one lsof at a time, and begins no more behind a few that wait", async () => {
    let running = 0;
    let most = 0;
    const slow = async () => {
      most = Math.max(most, (running += 1));
      await new Promise((done) => setTimeout(done, 5));
      running -= 1;
      return BROWSER;
    };
    const { ran, farEnd } = mac(slow);
    const got = await Promise.all(Array.from({ length: 6 }, () => presses({ platform: "darwin", farEnd }).may(from())));
    expect([most, ran.length]).toEqual([1, 3]);
    expect(got.map((one) => (one.ok ? "yes" : one.why)).sort()).toEqual(["silent", "silent", "silent", "yes", "yes", "yes"]);
  });
});

describe("the window", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it.each<[string, PressWindow, string]>([
    ["none can be shown", window(async () => true, async () => false), "window"],
    ["it can't be told whether one can", window(async () => true, () => Promise.reject(new Error("no"))), "window"],
    ["it fails", window(() => Promise.reject(new Error("no"))), "window"],
    ["the person presses Cancel or closes it", window(async () => false), "declined"],
    ["it answers anything but a plain yes", window(async () => "yes" as unknown as boolean), "declined"],
  ])("is a no where %s", async (_what, shown, why) => {
    expect(await presses({ window: shown }).press(from(), QUESTION)).toEqual({ ok: false, why });
  });

  it("is no part of a press that says it may go without, and only where none can be shown at all", async () => {
    const without = { ...QUESTION, orWithout: true as const };
    expect(await presses({ window: window(async () => false, async () => false) }).press(from(), without)).toEqual({ ok: true, by: "here" });
    expect(asked).toEqual([]);
    expect(await presses({ window: window(async () => false) }).press(from(), without)).toEqual({ ok: false, why: "declined" });
    expect(await presses({ window: window(() => Promise.reject(new Error("no"))) }).press(from(), without)).toEqual({ ok: false, why: "window" });
  });

  it("is a no once a minute has gone by, and is taken away; a yes after that changes nothing", async () => {
    let late: (yes: boolean) => void = () => undefined;
    const press = presses({ window: window(() => new Promise((done) => (late = done))) }).press(from(), QUESTION);
    await vi.advanceTimersByTimeAsync(PRESS_WAIT_MS - 1);
    expect(asked[0]!.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    late(true);
    expect(await press).toEqual({ ok: false, why: "late" });
    expect(asked[0]!.signal.aborted).toBe(true);
  });

  it("is a no where the page that pressed is closed meanwhile, or before", async () => {
    const page = new AbortController();
    const press = presses({ window: window(never) }).press(from(), QUESTION, page.signal);
    await vi.advanceTimersByTimeAsync(10);
    page.abort();
    expect(await press).toEqual({ ok: false, why: "gone" });
    expect(asked[0]!.signal.aborted).toBe(true);
    expect(await presses().press(from(), QUESTION, page.signal)).toEqual({ ok: false, why: "gone" });
    expect(asked).toHaveLength(1);
  });

  it("is one at a time: a second press is a no while the first waits, and may come after it", async () => {
    let answer: (yes: boolean) => void = () => undefined;
    const rule = presses({ window: window(() => new Promise((done) => (answer = done))) });
    const first = rule.press(from(), QUESTION);
    await vi.advanceTimersByTimeAsync(1);
    expect(await rule.press(from(), QUESTION)).toEqual({ ok: false, why: "busy" });
    answer(true);
    expect(await first).toEqual({ ok: true, by: "here" });
    const again = rule.press(from(), QUESTION);
    await vi.advanceTimersByTimeAsync(1);
    answer(false);
    expect(await again).toEqual({ ok: false, why: "declined" });
  });
});

describe("whoever has Tailscale", () => {
  it("presses as before: no window, and none of the other points is asked", async () => {
    const rule = presses({ owner: async () => true, window: window(never, async () => false), farEnd: shared() });
    const phone = from({ ip: "100.64.0.9", headers: { authorization: undefined } });
    expect([await rule.press(phone, QUESTION), await rule.may(phone)]).toEqual([{ ok: true, by: "tailscale" }, { ok: true, by: "tailscale" }]);
    expect(asked).toEqual([]);
  });

  it("presses on this machine's own page only", async () => {
    const elsewhere = from({ ip: "100.64.0.9", headers: { origin: "https://elsewhere.example", "sec-fetch-site": "cross-site" } });
    expect(await presses({ owner: async () => true }).press(elsewhere, QUESTION)).toEqual({ ok: false, why: "page" });
  });

  it("is nobody where that look fails", async () => {
    expect(await presses({ owner: () => Promise.reject(new Error("no")) }).press(from({ ip: "100.64.0.9" }), QUESTION)).toEqual({ ok: false, why: "elsewhere" });
  });
});

describe("what the page is told before anybody presses", () => {
  const reading = (over: Over = {}) => from({ ...over, headers: { origin: undefined, ...over.headers } });

  it("is that a press could count, without a window being shown", async () => {
    expect(await presses().may(reading())).toEqual({ ok: true, by: "here" });
    expect(asked).toEqual([]);
  });

  it.each<[string, Partial<PressDeps>, Over, string]>([
    ["no window can open here", { window: window(async () => true, async () => false) }, {}, "window"],
    ["the browser isn't this account's", { farEnd: shared(row(1001)) }, {}, "account"],
    ["the page is open on another device", {}, { ip: "100.64.0.9" }, "elsewhere"],
    ["another page asks", {}, { headers: { "sec-fetch-site": "cross-site" } }, "page"],
  ])("is why not where %s", async (_what, over, request, why) => {
    expect(await presses(over).may(reading(request))).toEqual({ ok: false, why });
  });

  it("has a sentence for each no", () => {
    for (const words of Object.values(PRESS_NO)) expect(words.length).toBeGreaterThan(20);
    // On Linux the missing program is named; elsewhere it would mean nothing.
    expect(/zenity or kdialog/.test(PRESS_NO.window)).toBe(process.platform === "linux");
  });
});
