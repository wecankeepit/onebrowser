/**
 * A text read aloud on Google AI Studio's speech page, on the owner's plan, by onebrowser's own extension and no AI model (contract
 * proposals/aistudio-by-code.md; extension/studio.js and tap.js). There is no other driver behind it: what the code can't do is refused.
 *
 * It must never cost money. The page makes speech on the plan only while no API key is selected on it; with one, the same Run button is a paid call. So Run is
 * ordered only after a look at which the page itself says that no key is selected, and studio.js reads that again as it presses. Run is ordered once.
 *
 * What it keeps to: `seats.speech` in the config (absent: off), one at a time in the owner's Chrome's own queue, `gap_s` between starts and `daily` a day. A
 * check or a limit stops it until the day ends, over a restart too (the store's counters); a sign-in page for an hour. Nothing here logs a text.
 */
import { createHash } from "node:crypto";
import type { EventLevel } from "../api/status.ts";
import { dayKey, type Store } from "../store/index.ts";
import { CLOSE_WAIT_MS, type PageLine, type PageOrder, type PageSaid } from "./page-line.ts";

export const SPEECH_URL = "https://aistudio.google.com/generate-speech";
/** The counters' row: `sessions_today` the texts begun, `denials_today` a limit the page showed, `interstitials_today` a check. */
export const SPEECH_KEY = "speech:aistudio";
/** How long a sign-in page keeps the next text off. */
export const SIGNED_OUT_REST_MS = 60 * 60_000;

export interface SpeechConfig {
  daily: number;
  gap_s: number;
  max_chars: number;
}

export type SpeechErrorCode = "invalid" | "too_large" | "unavailable" | "rate_limited" | "auth_required" | "challenge" | "timeout" | "answer_unread";
export interface SpeechFailure {
  ok: false;
  error: SpeechErrorCode;
  message: string;
  /** Run was pressed: the plan may have been used. */
  ran: boolean;
  retryAfterSec?: number;
}
export interface Spoken {
  ok: true;
  wav: Buffer;
  sha256: string;
  seconds: number;
  /** As the page showed them. */
  model: string | null;
  voice: string | null;
}
export type SpeechAnswer = Spoken | SpeechFailure;

const TAKE_MS = 45_000;
const ORDER_MS = 15_000;
const READY_WITHIN_MS = 45_000;
const EVERY_MS = 1_000;
/** Looks in a row, a second apart, with the same audio before it is whole. */
const STILL = 3;
/** Looks in a row without one more sound, the page not working, before it is let go. */
const NOTHING = 25;
const CHECKED = 5;
/** The page's player names whole seconds; the pieces must add up to them. */
const SLACK_S = 1.5;
const MOST_BYTES = 45 * 1024 * 1024;

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
const word = (v: unknown): string | null => (typeof v === "string" && /^[\w .-]{1,60}$/.test(v) ? v : null);

/** 16-bit mono samples with a WAV header. */
export function wavOf(pcm: Buffer, rate: number): Buffer {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0, "ascii");
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write("WAVEfmt ", 8, "ascii");
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36, "ascii");
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

/** Which of the two lists of pieces is the whole audio: the one as long as the player says, or, where it says nothing, the one both agree on. */
export function wholeOf(said: PageSaid): "played" | "made" | null {
  const made = num(said["made"]);
  const played = num(said["played"]);
  if (typeof said["lasts"] === "number" && said["lasts"] > 0) {
    const near = (s: number) => s > 0 && Math.abs(s - (said["lasts"] as number)) <= SLACK_S;
    return near(played) ? "played" : near(made) ? "made" : null;
  }
  return made > 0 && (played === 0 || Math.abs(made - played) < 0.05) ? "made" : null;
}

/** One text on the page, from an open tab to its audio. `hurry` shortens every wait, for tests. */
export async function speakByCode(line: PageLine, text: string, opts: { signal: AbortSignal; hurry?: number; begun?: () => void }): Promise<SpeechAnswer> {
  const quick = (ms: number) => Math.max(1, ms / (opts.hurry ?? 1));
  const pause = () => new Promise((done) => setTimeout(done, quick(EVERY_MS)));
  let ran = false;
  const fail = (error: SpeechErrorCode, message: string): SpeechFailure => ({ ok: false, error, message, ran });
  if (!line.present) return fail("unavailable", "the owner's Chrome is not open, or onebrowser's extension is not loaded in it");
  const tab = line.offer();
  const ask = async (order: PageOrder, ms = ORDER_MS): Promise<PageSaid | null> => (await tab.ask(order, quick(ms))).said;
  const stop = () => (opts.signal.aborted ? fail("timeout", "the request was closed, or its time ran out") : null);
  /** What stands in the way on a look, or null. */
  let checks = 0;
  let away = 0;
  const wall = (said: PageSaid | null): SpeechFailure | null => {
    if (!said) return fail("unavailable", "the extension stopped answering");
    if (said["gone"] === "closed") return fail("unavailable", "the tab was closed");
    away = said["gone"] === "away" ? away + 1 : 0;
    if (away >= CHECKED) return fail("auth_required", "the page went to another address, most likely Google's sign-in");
    checks = said["chk"] === true ? checks + 1 : 0;
    if (checks >= CHECKED) return fail("challenge", "the page showed a check");
    if (said["ask"] === true) return fail("auth_required", "the page asks for a sign-in");
    if (said["limit"] === true) return fail("rate_limited", "the page showed a limit");
    return null;
  };
  try {
    const opened = await ask({ do: "open", url: SPEECH_URL }, TAKE_MS);
    if (opened?.["opened"] !== true) return fail("unavailable", "the extension opened no tab: Chrome has no window, or the extension is an older one and has to be reloaded once");
    opts.begun?.();
    const ready = Date.now() + quick(READY_WITHIN_MS);
    let started = false;
    let put = false;
    /** What the last look saw, in counts and never in the page's words, so that a failure tells what was missing. */
    const saw = (s: PageSaid) => {
      if (s["gone"] !== undefined) return `the page was still loading${s["gone"] === "away" ? ", or at another address" : ""}`;
      if (s["broke"] !== undefined) return "the page's script failed";
      return `"Create new dialog" ${num(s["starts"])}, text boxes ${num(s["boxes"])}, text ${put ? "put in" : "not put in"}, Run ${s["run"] === true ? "ready" : "not ready"}, "No API key selected" ${s["noKey"] === true ? "yes" : "no"}`;
    };
    // The dialog, the text, and a Run button that can be pressed, all with no key selected.
    for (;;) {
      await pause();
      const said = await ask({ do: "speech", what: "look" });
      const why = stop() ?? wall(said);
      if (why) return why;
      // Nothing is touched while a check stands there or the page is still on its way.
      const quiet = checks > 0 || said!["gone"] !== undefined || said!["broke"] !== undefined;
      if (quiet) {
        if (Date.now() < ready) continue;
        return fail("unavailable", `the page did not get ready for a text: ${saw(said!)}`);
      }
      if (put && said!["noKey"] === true && said!["run"] === true && said!["chars"] === text.length) break;
      if (!put && said!["boxes"] === 1) {
        if ((await ask({ do: "speech", what: "put", text }))?.["put"] !== true) return fail("unavailable", "the text could not be put in the page's box");
        put = true;
      } else if (!started && said!["boxes"] === 0 && said!["starts"] === 1) {
        started = (await ask({ do: "speech", what: "start" }))?.["did"] === true;
      }
      if (Date.now() >= ready) {
        return fail("unavailable", put && said!["noKey"] !== true ? "the page does not say that no API key is selected, so Run was not pressed: it could cost money" : `the page did not get ready for a text: ${saw(said!)}`);
      }
    }
    const pressed = await ask({ do: "speech", what: "run", text });
    // No answer: it may have been pressed. It is not ordered again either way.
    ran = pressed?.["ran"] !== false;
    if (pressed?.["ran"] !== true) return fail("unavailable", ran ? "the page did not say whether Run was pressed" : "the page was not as it stood a moment before, so Run was not pressed");
    let before = "";
    let still = 0;
    let last: PageSaid;
    for (;;) {
      await pause();
      const said = await ask({ do: "speech", what: "look" });
      const why = stop() ?? wall(said);
      if (why) return why;
      last = said!;
      const now = `${String(last["made"])}:${String(last["played"])}:${String(last["lasts"])}`;
      still = last["busy"] === false && now === before ? still + 1 : 0;
      before = now;
      if (still >= STILL && wholeOf(last)) break;
      if (still >= NOTHING) return fail("answer_unread", num(last["made"]) > 0 ? "the audio taken is not as long as the page's player says" : "the page made no audio");
    }
    const from = wholeOf(last)!;
    const parts: Buffer[] = [];
    let got = 0;
    let total = 1;
    let rate = 0;
    while (got < total) {
      const said = await ask({ do: "speech", what: "audio", from, at: got }, ORDER_MS * 2);
      const b64 = said?.["b64"];
      if (stop()) return stop()!;
      if (typeof b64 !== "string" || said!["at"] !== got || !Number.isSafeInteger(said!["total"]) || !Number.isSafeInteger(said!["rate"])) return fail("answer_unread", "the audio could not be taken from the page");
      total = said!["total"] as number;
      rate = said!["rate"] as number;
      const piece = Buffer.from(b64, "base64");
      if (!piece.length || total % 2 || total > MOST_BYTES || got + piece.length > total || rate < 8_000 || rate > 96_000) return fail("answer_unread", "the audio could not be taken whole from the page");
      parts.push(piece);
      got += piece.length;
    }
    const pcm = Buffer.concat(parts);
    if (!pcm.some((b) => b !== 0)) return fail("answer_unread", "the audio taken is silent");
    const wav = wavOf(pcm, rate);
    return { ok: true, wav, sha256: createHash("sha256").update(wav).digest("hex"), seconds: Math.round((pcm.length / 2 / rate) * 100) / 100, model: word(last["model"]), voice: word(last["voice"]) };
  } finally {
    await line.end(tab, quick(CLOSE_WAIT_MS));
  }
}

export interface SpeechDeps {
  line: PageLine;
  store: Pick<Store, "counters" | "increment">;
  config: () => SpeechConfig | null;
  /** The owner's Chrome, one job at a time (BrowseRunner.exclusive); null when browsing is not configured. */
  exclusive: <T>(job: () => Promise<T>) => Promise<T> | null;
  chromeRunning: () => Promise<boolean>;
  record: (event: { level: EventLevel; type: string; msg: string }) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  hurry?: number;
}

export class SpeechRunner {
  readonly #deps: SpeechDeps;
  #lastStart = -Infinity;
  #restUntil = 0;

  constructor(deps: SpeechDeps) {
    this.#deps = deps;
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }

  /** Why no text is taken now, or null. */
  shut(): SpeechFailure | null {
    const config = this.#deps.config();
    const fail = (error: SpeechErrorCode, message: string, retryAfterSec?: number): SpeechFailure => ({ ok: false, error, message, ran: false, ...(retryAfterSec ? { retryAfterSec } : {}) });
    if (!config) return fail("unavailable", "speech is not switched on on this computer");
    if (!this.#deps.line.present) return fail("unavailable", "the owner's Chrome is not open, or onebrowser's extension is not loaded in it");
    const day = this.#deps.store.counters(SPEECH_KEY, dayKey(this.#now()));
    if (day.interstitials_today > 0) return fail("challenge", "the page showed a check today; it is left alone until tomorrow");
    if (day.denials_today > 0) return fail("rate_limited", "the page showed a limit today; it is left alone until tomorrow");
    if (day.sessions_today >= config.daily) return fail("rate_limited", `the day's ${config.daily} texts are used`);
    const rest = this.#restUntil - this.#now();
    return rest > 0 ? fail("auth_required", "the page asked for a sign-in", Math.ceil(rest / 1000)) : null;
  }

  /** The heartbeat's `speech`; null while it is not switched on here. */
  heartbeat(running: boolean): { ok: boolean; maxChars: number; left: number } | null {
    const config = this.#deps.config();
    if (!config) return null;
    return { ok: running && this.shut() === null, maxChars: config.max_chars, left: Math.max(0, config.daily - this.#deps.store.counters(SPEECH_KEY, dayKey(this.#now())).sessions_today) };
  }

  async speak(body: unknown, signal: AbortSignal): Promise<SpeechAnswer> {
    const refused = (error: SpeechErrorCode, message: string): SpeechFailure => ({ ok: false, error, message, ran: false });
    const b = typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
    const text = b?.["text"];
    if (!b || typeof text !== "string" || !text.trim()) return refused("invalid", "a speech request's body is { text }");
    const extra = Object.keys(b).find((k) => k !== "text");
    if (extra) return refused("invalid", `"${extra.slice(0, 40)}" is not known here: the page's own voice reads the text`);
    const shut = this.shut();
    if (shut) return shut;
    const { max_chars: most, gap_s: gap } = this.#deps.config()!;
    // A text box turns \r\n into \n, and what stands in it is compared with what was given.
    const clean = text.replace(/\r\n?/g, "\n");
    if (clean.length > most) return refused("too_large", `the text has ${clean.length} characters; ${most} is the most here`);
    const sleep = this.#deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
    // The gap is waited out before Chrome is taken, so a waiting text holds nobody up.
    for (let wait; (wait = this.#lastStart + gap * 1000 - this.#now()) > 0 && !signal.aborted; ) await sleep(Math.min(wait, 1_000));
    const turn = this.#deps.exclusive(async (): Promise<SpeechAnswer> => {
      if (signal.aborted) return refused("timeout", "the request was closed, or its time ran out, before it began");
      const now = this.shut();
      if (now) return now;
      if (!(await this.#deps.chromeRunning().catch(() => false))) return refused("unavailable", "the owner's Chrome is not open");
      const said = await speakByCode(this.#deps.line, clean, {
        signal,
        ...(this.#deps.hurry ? { hurry: this.#deps.hurry } : {}),
        begun: () => {
          this.#lastStart = this.#now();
          this.#deps.store.increment(SPEECH_KEY, "sessions_today", 1, dayKey(this.#now()));
        },
      });
      if (!said.ok && said.error === "challenge") this.#deps.store.increment(SPEECH_KEY, "interstitials_today", 1, dayKey(this.#now()));
      if (!said.ok && said.error === "rate_limited") this.#deps.store.increment(SPEECH_KEY, "denials_today", 1, dayKey(this.#now()));
      if (!said.ok && said.error === "auth_required") this.#restUntil = this.#now() + SIGNED_OUT_REST_MS;
      return said;
    });
    if (!turn) return refused("unavailable", "browsing is not configured on this computer");
    const answer = await turn;
    this.#deps.record(answer.ok ? { level: "info", type: "seat.speech_read", msg: `a text of ${clean.length} characters was read aloud (${answer.seconds} s of audio)` } : { level: "warn", type: "seat.speech_failed", msg: `a text was not read aloud: ${answer.error}: ${answer.message}${answer.ran ? " (Run was pressed)" : ""}` });
    return answer;
  }
}
