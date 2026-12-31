/**
 * A text read aloud on Google AI Studio's speech page: studio.js and tap.js on a page of our own in jsdom, the daemon's turn against a stand-in for the
 * extension, the runner's limits, and bloomwinnow's `speech` requests against a fake Firestore. No real site and no browser.
 */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { PageLine, type PageOrder, type PageSaid } from "../src/seats/page-line.ts";
import { SeatRequests } from "../src/seats/bridge/requests.ts";
import { SpeechRequests, type SpeechRequestDeps } from "../src/seats/bridge/speech.ts";
import { SPEECH_KEY, SPEECH_URL, SpeechRunner, speakByCode, wavOf, wholeOf, type SpeechAnswer, type SpeechDeps } from "../src/seats/speech.ts";
import { dayKey, Store } from "../src/store/index.ts";

const file = (name: string) => readFileSync(new URL(`../extension/${name}`, import.meta.url), "utf8");
const TEXT = "A harbor at dawn.";

/** The page as it was read on 31 December 2026, in its few parts that count. */
const KEY = `<ms-paid-api-key-button><button aria-label="No API key selected">key_off</button></ms-paid-api-key-button>`;
const BODY = `<button aria-label="Get API key">key</button>${KEY}<div>Gemini 3.8 Flash TTS gemini-3.8-flash-tts</div>
  <div>Speaker 1 - Fola</div>
  <textarea aria-label="Speech block text"></textarea>${KEY}<button id="run">Run Ctrl</button>`;
/** The page before a dialog is open: the card has a button's role and is no button. */
const FIRST = `${KEY}<mat-card role="button" tabindex="0">add Create new dialog</mat-card><button aria-label="Preview dialog audio">play</button>`;

function studio(body = BODY) {
  const { window } = new JSDOM(`<!doctype html><body>${body}</body>`, { url: SPEECH_URL, runScripts: "outside-only", pretendToBeVisual: true });
  window.HTMLElement.prototype.getClientRects = () => [{}] as unknown as DOMRectList;
  // jsdom has neither message channels nor an audio player: stand-ins with the parts the two files use.
  class Buffer1 {
    sampleRate = 24_000;
    #d: Float32Array;
    readonly length: number;
    constructor(length: number) { this.length = length; this.#d = new (window as unknown as { Float32Array: typeof Float32Array }).Float32Array(length); }
    get duration() { return this.length / this.sampleRate; }
    getChannelData() { return this.#d; }
  }
  class BaseAudioContext { createBuffer(_c: number, n: number) { return new Buffer1(n); } }
  class AudioBufferSourceNode { buffer: Buffer1 | null = null; begun = 0; start() { this.begun++; } }
  class Channel {
    port1: { onmessage: ((e: object) => void) | null; postMessage: (d: unknown) => void } = { onmessage: null, postMessage: (data) => this.port2.onmessage?.({ data }) };
    port2: typeof this.port1 = { onmessage: null, postMessage: (data) => this.port1.onmessage?.({ data }) };
  }
  const listeners: ((order: unknown, sender: object, answer: (said: PageSaid) => void) => unknown)[] = [];
  Object.assign(window, { BaseAudioContext, AudioBufferSourceNode, MessageChannel: Channel, chrome: { runtime: { id: "own", onMessage: { addListener: (f: (typeof listeners)[0]) => listeners.push(f) }, sendMessage: async () => undefined } } });
  window.postMessage = ((data: unknown, _o: string, ports: unknown[]) => {
    const event = new window.Event("message");
    Object.assign(event, { data, ports });
    Object.defineProperty(event, "source", { value: window });
    window.dispatchEvent(event);
  }) as typeof window.postMessage;
  window.eval(file("tap.js"));
  window.eval(file("studio.js"));
  const tell = (order: object, sender: object = { id: "own" }) =>
    new Promise<PageSaid | undefined>((done) => {
      if (listeners.map((l) => l(order, sender, (a) => done(JSON.parse(JSON.stringify(a)) as PageSaid))).every((r) => r === undefined)) done(undefined);
    });
  return { window, tell, say: (what: string, more: object = {}) => tell({ do: "speech", what, ...more }), context: new BaseAudioContext(), Source: AudioBufferSourceNode };
}

describe("studio.js and tap.js", () => {
  it("hears its own worker alone, and only what it knows", async () => {
    const p = studio();
    expect(await p.tell({ do: "speech", what: "look" }, { id: "another" })).toBeUndefined();
    expect(await p.tell({ do: "speech", what: "look" }, { id: "own", tab: { id: 1 } })).toBeUndefined();
    expect(await p.say("toString")).toBeUndefined();
    expect(await p.tell({ do: "read" })).toBeUndefined();
    for (const name of ["studio.js", "tap.js"]) expect(file(name).replace(/^\s*\/\/.*$/gm, "")).not.toMatch(/fetch\(|XMLHttpRequest|console\.|localStorage|cookie|userAgent|webdriver/);
  });

  it("looks, puts the text in and presses Run once", async () => {
    const p = studio();
    let presses = 0;
    p.window.document.querySelector("#run")!.addEventListener("click", () => presses++);
    expect(await p.say("look")).toMatchObject({ noKey: true, boxes: 1, chars: 0, run: true, busy: false, ran: false, model: "gemini-3.8-flash-tts", voice: "Fola", limit: false, ask: false, chk: false, made: 0, played: 0, lasts: null });
    expect(await p.say("run", { text: TEXT })).toEqual({ ran: false });
    expect(await p.say("put", { text: TEXT })).toEqual({ put: true });
    expect(await p.say("run", { text: "another text" })).toEqual({ ran: false });
    expect(await p.say("run", { text: TEXT })).toEqual({ ran: true });
    expect(await p.say("run", { text: TEXT })).toEqual({ ran: false });
    expect(presses).toBe(1);
  });

  it.each([
    ["a key is selected", BODY.replaceAll("No API key selected", "API key: project one")],
    ["one of the two places names a key", BODY.replace("No API key selected", "API key: project one")],
    ["nothing is said about a key", BODY.replaceAll('aria-label="No API key selected"', "")],
    ["the key button is not on the page", BODY.replaceAll(KEY, "")],
    ["one of the two places names a key in plain words, without a button", BODY.replace(KEY, "<ms-paid-api-key-button><span>project one</span></ms-paid-api-key-button>")],
    ["a place holds a second button that names a key", BODY.replace(KEY, KEY.replace("</ms-paid", "<button>project one</button></ms-paid"))],
  ])("never presses Run where %s", async (_what, body) => {
    const p = studio(body);
    let presses = 0;
    p.window.document.querySelector("#run")!.addEventListener("click", () => presses++);
    await p.say("put", { text: TEXT });
    expect(await p.say("look")).toMatchObject({ noKey: false });
    expect(await p.say("run", { text: TEXT })).toEqual({ ran: false });
    expect(presses).toBe(0);
  });

  it("opens a new dialog, and tells a limit by its place on the page, never by the page's own words", async () => {
    const p = studio(`${FIRST}<p>Learn about rate limits and quota</p>`);
    let clicks = 0;
    p.window.document.querySelector("mat-card")!.addEventListener("click", () => clicks++);
    expect(await p.say("look")).toMatchObject({ starts: 1, boxes: 0, run: false, noKey: true, limit: false });
    expect(await p.say("start")).toEqual({ did: true });
    expect(clicks).toBe(1);
    expect(await studio(`<div role="alert">You have reached your quota</div>`).say("look")).toMatchObject({ limit: true });
  });

  it("takes the pieces in order and whole, a replay left out", async () => {
    const p = studio(`${BODY}<ms-music-player>0:00 / 0:01</ms-music-player>`);
    // Before the worker's first order the page's calls go through and nothing is kept.
    p.context.createBuffer(1, 24_000);
    await p.say("look");
    const play = (values: number[]) => {
      const b = p.context.createBuffer(1, 12_000);
      b.getChannelData().set(values);
      const s = new p.Source();
      s.buffer = b;
      s.start();
      expect(s.begun).toBe(1);
      return s;
    };
    const first = play([0.5, -1]);
    play([0.25, 2]);
    first.start();
    expect(await p.say("look")).toMatchObject({ made: 1, played: 1, lasts: 1 });
    const said = (await p.say("audio", { from: "played", at: 0 }))!;
    expect(said).toMatchObject({ at: 0, total: 48_000, rate: 24_000 });
    const pcm = Buffer.from(said["b64"] as string, "base64");
    expect([pcm.length, pcm.readInt16LE(0), pcm.readInt16LE(2), pcm.readInt16LE(24_000), pcm.readInt16LE(24_002)]).toEqual([48_000, 16_384, -32_768, 8_192, 32_767]);
    expect((await p.say("audio", { from: "played", at: 47_998 }))!["b64"]).toBe("AAA=");
  });

  it("is opened by the worker at the one address the daemon names, with the tab muted", () => {
    expect(file("worker.js")).toContain(`const SPEECH = "${SPEECH_URL}"`);
    expect(file("worker.js")).toContain("if (order.url === SPEECH) await chrome.tabs.update(turn.tab, { muted: true })");
  });
});

/** A stand-in for the extension on a page that behaves: `over` changes what an order gives; null: it goes silent. */
function extension(line: PageLine, over: (order: PageOrder & { what?: string }, did: string[]) => PageSaid | null | undefined = () => undefined) {
  const did: string[] = [];
  const pcm = Buffer.alloc(96_000, 7);
  let box = 0;
  let open = false;
  const answer = (o: PageOrder): PageSaid => {
    if (o.do === "open") return { opened: true };
    if (o.do === "close") return { closed: true };
    if (o.do !== "speech") return {};
    if (o.what === "start") return ((open = true), { did: true });
    if (o.what === "put") return ((box = o.text.length), { put: true });
    if (o.what === "run") return { ran: true };
    if (o.what === "audio") return { b64: pcm.subarray(o.at, o.at + 60_000).toString("base64"), at: o.at, total: pcm.length, rate: 24_000 };
    const ran = did.includes("run");
    return { noKey: true, starts: open ? 0 : 1, boxes: open ? 1 : 0, chars: box, run: box > 0, busy: false, ran, model: "gemini-3.8-flash-tts", voice: "Fola", made: ran ? 2 : 0, played: ran ? 2 : 0, lasts: ran ? 2 : null, limit: false, ask: false, chk: false };
  };
  void (async () => {
    let ref: string | undefined;
    for (let i = 0; i < 1000 && !ref; i++) if (!({ ref } = line.look()).ref) await new Promise((r) => setTimeout(r, 2));
    let n = 0;
    let said: PageSaid = {};
    while (ref) {
      const order = await line.next(ref, n, said);
      if (!order || (order.do === "close" && order.n === 0)) return;
      if (order.do !== "wait") did.push(order.do === "speech" ? order.what : order.do);
      const got = over(order as PageOrder & { what?: string }, did);
      if (got === null) return;
      ({ n } = order);
      const plain = answer(order);
      said = got ? { ...plain, ...got } : plain;
    }
  })();
  return did;
}
const lineOn = () => {
  const line = new PageLine(() => true);
  line.look();
  return line;
};

describe("a text on the page", () => {
  const speak = async (over?: Parameters<typeof extension>[1], signal = new AbortController().signal) => {
    const line = lineOn();
    const did = extension(line, over);
    return { got: await speakByCode(line, TEXT, { signal, hurry: 200 }), did };
  };

  it("comes back as a WAV of the page's length, in order, and the tab is closed", async () => {
    const { got, did } = await speak();
    expect(got).toMatchObject({ ok: true, seconds: 2, model: "gemini-3.8-flash-tts", voice: "Fola" });
    if (!got.ok) return;
    expect(got.wav.length).toBe(96_044);
    expect([got.wav.toString("ascii", 0, 4), got.wav.toString("ascii", 8, 16), got.wav.readUInt32LE(24), got.wav.readUInt32LE(40)]).toEqual(["RIFF", "WAVEfmt ", 24_000, 96_000]);
    expect(did.filter((d) => d !== "look")).toEqual(["open", "start", "put", "run", "audio", "audio", "close"]);
  });

  it.each<[string, Parameters<typeof extension>[1], string, boolean]>([
    ["a key is selected", (o) => (o.what === "look" ? { noKey: false } : undefined), "unavailable", false],
    ["the extension is an older one", (o) => (o.do === "open" ? { opened: false } : undefined), "unavailable", false],
    ["a sign-in page", (o) => (o.what === "look" ? { ask: true } : undefined), "auth_required", false],
    ["another address", (o) => (o.what === "look" ? { gone: "away" } : undefined), "auth_required", false],
    ["a check", (o) => (o.what === "look" ? { chk: true } : undefined), "challenge", false],
    ["Run not pressed", (o) => (o.what === "run" ? { ran: false } : undefined), "unavailable", false],
    ["silence at Run", (o) => (o.what === "run" ? null : undefined), "unavailable", true],
    ["a limit after Run", (o, did) => (o.what === "look" && did.includes("run") ? { limit: true } : undefined), "rate_limited", true],
    ["audio shorter than the player says", (o, did) => (o.what === "look" && did.includes("run") ? { lasts: 30 } : undefined), "answer_unread", true],
    ["silent audio", (o) => (o.what === "audio" ? { b64: Buffer.alloc(96_000).toString("base64") } : undefined), "answer_unread", true],
  ])("ends at %s, Run ordered at most once", async (_what, over, error, ran) => {
    const { got, did } = await speak(over);
    expect(got).toMatchObject({ ok: false, error, ran });
    expect(did.filter((d) => d === "run").length).toBeLessThanOrEqual(1);
    if (!ran && _what !== "Run not pressed") expect(did).not.toContain("run");
  });

  it("says in counts what was missing when the page did not get ready", async () => {
    const { got } = await speak((o) => (o.what === "look" ? { starts: 0, boxes: 0 } : undefined));
    expect(got).toMatchObject({ ok: false, message: 'the page did not get ready for a text: "Create new dialog" 0, text boxes 0, text not put in, Run not ready, "No API key selected" yes' });
  });

  it("stops when the request is closed, before Run", async () => {
    const abort = new AbortController();
    const { got, did } = await speak((o) => (o.what === "put" ? (abort.abort(), undefined) : undefined), abort.signal);
    expect(got).toMatchObject({ ok: false, error: "timeout", ran: false });
    expect(did).not.toContain("run");
    expect(did.at(-1)).toBe("close");
  });

  it("knows the whole audio by the player's length, or by both lists agreeing", () => {
    expect(wholeOf({ made: 34.2, played: 34.2, lasts: 34 })).toBe("played");
    expect(wholeOf({ made: 34.2, played: 0, lasts: 34 })).toBe("made");
    expect(wholeOf({ made: 68, played: 20, lasts: 34 })).toBeNull();
    expect(wholeOf({ made: 34, played: 34, lasts: null })).toBe("made");
    expect(wholeOf({ made: 34, played: 20, lasts: null })).toBeNull();
    expect(wholeOf({ made: 0, played: 0, lasts: 0 })).toBeNull();
    expect(wavOf(Buffer.alloc(4), 24_000).length).toBe(48);
  });
});

describe("the runner", () => {
  const T0 = Date.parse("2026-12-31T17:00:00Z");
  function runner(over: Partial<SpeechDeps> = {}, config = { daily: 2, gap_s: 20, max_chars: 40 }) {
    const store = new Store(join(mkdtempSync(join(tmpdir(), "speech-")), "t.db"));
    const line = lineOn();
    const events: string[] = [];
    let now = T0;
    const waits: number[] = [];
    const deps: SpeechDeps = { line, store, config: () => config, exclusive: (job) => job(), chromeRunning: async () => true, record: (e) => void events.push(`${e.type}: ${e.msg}`), now: () => now, sleep: async (ms) => void (waits.push(ms), (now += ms)), hurry: 200, ...over };
    return { r: new SpeechRunner(deps), line, store, events, waits, at: (ms: number) => (now = ms) };
  }
  const go = new AbortController().signal;

  it("is off without its config, and says so", async () => {
    const { r } = runner({ config: () => null });
    expect(r.heartbeat(true)).toBeNull();
    expect(await r.speak({ text: TEXT }, go)).toMatchObject({ error: "unavailable", ran: false });
  });

  it("counts a day's texts, keeps the gap, and never logs a text", async () => {
    const { r, line, waits, events } = runner();
    expect(r.heartbeat(true)).toEqual({ ok: true, maxChars: 40, left: 2 });
    expect(r.heartbeat(false)).toMatchObject({ ok: false });
    extension(line);
    expect(await r.speak({ text: TEXT }, go)).toMatchObject({ ok: true });
    extension(line);
    expect(await r.speak({ text: TEXT }, go)).toMatchObject({ ok: true });
    expect(waits.reduce((a, b) => a + b, 0)).toBe(20_000);
    expect(r.heartbeat(true)).toEqual({ ok: false, maxChars: 40, left: 0 });
    expect(await r.speak({ text: TEXT }, go)).toMatchObject({ error: "rate_limited", ran: false });
    expect(events.join()).not.toContain("harbor");
  });

  it.each([
    [{ text: "" }, "invalid"],
    [{ text: "x".repeat(41) }, "too_large"],
    [{ text: TEXT, voice: "Fola" }, "invalid"],
    [null, "invalid"],
  ])("refuses %j before anything opens", async (body, error) => {
    const { r, store } = runner();
    expect(await r.speak(body, go)).toMatchObject({ ok: false, error, ran: false });
    expect(store.counters(SPEECH_KEY, dayKey(T0)).sessions_today).toBe(0);
  });

  it.each([
    ["chk", "challenge"],
    ["limit", "rate_limited"],
  ])("is left alone for the day after the page showed %s, and open the next day", async (what, error) => {
    const { r, line, at } = runner({}, { daily: 9, gap_s: 20, max_chars: 40 });
    extension(line, (o) => (o.what === "look" ? { [what]: true } : undefined));
    expect(await r.speak({ text: TEXT }, go)).toMatchObject({ error });
    expect(r.shut()).toMatchObject({ error, ran: false });
    at(T0 + 24 * 3_600_000);
    line.look();
    expect(r.shut()?.error).not.toBe(error);
  });
});

/** The three calls a request poll makes. */
class FakeStore {
  docs = new Map<string, { data: Record<string, unknown>; updateTime: string }>();
  add(id: string, data: Record<string, unknown>) {
    this.docs.set(`users/o/bridge/v1/requests/${id}`, { data: { status: "open", ...data }, updateTime: "t0" });
  }
  async where(_p: string, _c: string, field: string, value: unknown) {
    return [...this.docs].filter(([, d]) => d.data[field] === value).map(([path, d]) => ({ path, data: d.data, updateTime: d.updateTime }));
  }
  async get(path: string) {
    const d = this.docs.get(path);
    return d ? { path, data: d.data, updateTime: d.updateTime } : null;
  }
  async patch(path: string, data: Record<string, unknown>, options: Record<string, unknown> = {}) {
    const d = this.docs.get(path);
    if (options["updateTime"] && d?.updateTime !== options["updateTime"]) return null;
    this.docs.set(path, { data: { ...d?.data, ...data }, updateTime: `${d?.updateTime}+` });
    return { path, data, updateTime: `${d?.updateTime}+` };
  }
  of = (id: string) => this.docs.get(`users/o/bridge/v1/requests/${id}`)!.data;
}

describe("bloomwinnow's speech requests", () => {
  const SPOKEN: SpeechAnswer = { ok: true, wav: Buffer.from("wave"), sha256: "ab", seconds: 2, model: "m", voice: "v" };
  function listening(over: Partial<SpeechRequestDeps> = {}) {
    const store = new FakeStore();
    const events: string[] = [];
    const uploads: unknown[] = [];
    const timers: { fn: () => void; ms: number }[] = [];
    const requests = new SpeechRequests({
      session: () => ({ store: store as never, owner: "o" }),
      taking: () => true,
      speak: async () => SPOKEN,
      upload: async (id, n, f) => (uploads.push([id, n, f.mime]), `bridge-inbox/o/${id}/${n}`),
      record: (e) => void events.push(e.msg),
      setTimeout: (fn, ms) => (timers.push({ fn, ms }), { unref() {} }),
      sleep: async () => undefined,
      ...over,
    });
    return { store, requests, events, uploads, timers };
  }

  it("answers with the audio's place in the inbox, and nothing of the text in the log", async () => {
    const l = listening();
    l.store.add("a", { route: "speech", body: { text: TEXT } });
    await l.requests.poll();
    expect(l.store.of("a")).toMatchObject({ status: "done", response: { speech: { path: "bridge-inbox/o/a/1", mime: "audio/wav", bytes: 4, sha256: "ab", seconds: 2, model: "m", voice: "v" } } });
    expect(l.uploads).toEqual([["a", 1, "audio/wav"]]);
    expect(l.events.join()).not.toContain("harbor");
  });

  it("gives a failure's code, and whether Run was pressed", async () => {
    const l = listening({ speak: async () => ({ ok: false, error: "rate_limited", message: "the page showed a limit", ran: true }) });
    l.store.add("a", { route: "speech", body: { text: TEXT } });
    await l.requests.poll();
    expect(l.store.of("a")).toMatchObject({ status: "error", error: { code: "rate_limited", detail: { ran: true } } });
  });

  it("says that an upload failed", async () => {
    const l = listening({ upload: async () => Promise.reject(new Error("x")) });
    l.store.add("a", { route: "speech", body: { text: TEXT } });
    await l.requests.poll();
    expect(l.store.of("a")).toMatchObject({ status: "error", error: { code: "upload_failed" } });
  });

  it("writes nothing more to a request its sender closed", async () => {
    const l = listening({
      speak: async (_b, signal) => {
        await l.store.patch("users/o/bridge/v1/requests/a", { status: "cancelled" });
        l.timers.find((t) => t.ms === 10_000)!.fn();
        await new Promise((r) => setTimeout(r, 5));
        expect(signal.aborted).toBe(true);
        return SPOKEN;
      },
    });
    l.store.add("a", { route: "speech", body: { text: TEXT } });
    await l.requests.poll();
    expect(l.store.of("a")["status"]).toBe("cancelled");
    expect(l.uploads).toEqual([]);
  });

  it("asks for nothing while no text can be read here, and leaves other routes alone, as the seat poll leaves these", async () => {
    const shut = listening({ taking: () => false });
    shut.store.add("a", { route: "speech", body: { text: TEXT } });
    await shut.requests.poll();
    expect(shut.store.of("a")["status"]).toBe("open");
    const l = listening();
    l.store.add("v", { route: "video", body: {} });
    await l.requests.poll();
    expect(l.store.of("v")["status"]).toBe("open");
    l.store.add("a", { route: "speech", body: { text: TEXT } });
    let turns = 0;
    const seats = new SeatRequests({ session: () => ({ store: l.store as never, owner: "o" }), taking: () => true, chromeRunning: async () => true, turn: async () => (turns++, {} as never), record: () => undefined } as never);
    await seats.poll();
    expect([turns, l.store.of("a")["status"]]).toEqual([0, "open"]);
  });
});
