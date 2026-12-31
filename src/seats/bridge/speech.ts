/**
 * bloomwinnow's `speech` requests over the bridge (contract proposals/aistudio-by-code.md §4): the same `requests` documents as a seat's, with `route: "speech"`
 * and a body of `{ text }`, worked by SpeechRunner (src/seats/speech.ts). The seat poll and the program poll leave these documents alone.
 *
 *   take:   open → working on the document's update time, with a lease where nodes have them; one at a time.
 *   run:    until the document's own `deadlineAt`, or SPEECH_BUDGET_MS from the claim. Read every CANCEL_CHECK_MS: a request closed by its sender, or a lost
 *           lease, ends the text and nothing more is written.
 *   answer: done { response: { speech: { path, mime, bytes, sha256, seconds, model, voice } } }, the WAV put in bloomwinnow's inbox first as a seat's
 *           picture is; or error { error: { code, message, detail: { ran }, retryAfterSec? } }.
 *
 * Nothing here logs a text.
 */
import type { EventLevel } from "../../api/status.ts";
import type { SpeechAnswer } from "../speech.ts";
import { BridgeError } from "./auth.ts";
import type { BridgeFirestore, FirestoreDocument } from "./firestore.ts";
import { ERROR_QUIET_MS, POLL_HOT_FOR_MS, POLL_HOT_MS, POLL_IDLE_MS } from "./index.ts";
import type { Lease, Leases } from "./lease.ts";
import { ANSWER_WRITE_WAITS_MS, CANCEL_CHECK_MS, POLL_LOOK } from "./requests.ts";

export const SPEECH_ROUTE = "speech";
/** Taken by the look, 45 s to be ready, some 40 s for 4,000 characters, and what stands before it in the owner's Chrome. */
export const SPEECH_BUDGET_MS = 10 * 60_000;

export interface SpeechRequestDeps {
  underWay?: (label: string) => () => void;
  session: () => { store: BridgeFirestore; owner: string } | null;
  /** Requests are taken here, and a text can be read aloud now. False: no query at all. */
  taking: () => boolean;
  speak: (body: unknown, signal: AbortSignal) => Promise<SpeechAnswer>;
  refresh?: () => Promise<unknown>;
  upload: (requestId: string, n: number, file: { mime: string; data: Buffer }) => Promise<string>;
  record: (event: { level: EventLevel; type: string; msg: string }) => void;
  now?: () => number;
  setTimeout?: (fn: () => void, ms: number) => { unref?: () => void };
  sleep?: (ms: number) => Promise<void>;
  leases?: Leases;
}

export class SpeechRequests {
  readonly #deps: SpeechRequestDeps;
  #hotUntil = 0;
  #started = false;
  #running = false;
  readonly #saidAt = new Map<string, number>();

  constructor(deps: SpeechRequestDeps) {
    this.#deps = deps;
  }

  start(): void {
    if (this.#started) return;
    this.#started = true;
    const loop = async () => {
      await this.poll();
      this.#schedule(() => void loop(), this.#now() < this.#hotUntil ? POLL_HOT_MS : POLL_IDLE_MS);
    };
    this.#schedule(() => void loop(), POLL_IDLE_MS);
  }

  async poll(): Promise<void> {
    if (this.#running || !this.#deps.taking()) return;
    const session = this.#deps.session();
    if (!session) return;
    let open: FirestoreDocument[];
    try {
      open = (await session.store.where(`users/${session.owner}/bridge/v1`, "requests", "status", "open", POLL_LOOK)).filter((d) => d.data["route"] === SPEECH_ROUTE && (this.#deps.leases?.mine(d.data) ?? true));
    } catch (error) {
      this.#error(error instanceof BridgeError ? error.message : "the speech request query failed");
      return;
    }
    if (!open.length) return;
    this.#running = true;
    const ended = this.#deps.underWay?.("speech request");
    try {
      await this.#run(session.store, open[0]!);
    } catch (error) {
      this.#error(`a speech request failed${error instanceof Error ? `: ${error.name}` : ""}`);
    } finally {
      ended?.();
      this.#running = false;
    }
  }

  async #run(store: BridgeFirestore, doc: FirestoreDocument): Promise<void> {
    const id = doc.path.split("/").at(-1) ?? "";
    const startedAt = new Date(this.#now());
    let taken: FirestoreDocument | null;
    let lease: Lease | null = null;
    try {
      if (this.#deps.leases) ({ taken, lease } = await this.#deps.leases.take(store, doc));
      else taken = await store.patch(doc.path, { status: "working", startedAt, updatedAt: startedAt }, { mask: ["status", "startedAt", "updatedAt"], updateTime: doc.updateTime });
    } catch (error) {
      this.#error(error instanceof BridgeError ? error.message : "a request could not be taken");
      return;
    }
    if (!taken) return;
    this.#hotUntil = this.#now() + POLL_HOT_FOR_MS;
    this.#deps.record({ level: "info", type: "bridge.request_taken", msg: `a speech request was taken (${id.slice(0, 80)})` });

    const abort = new AbortController();
    let closed = false;
    let watching = true;
    const watch = async () => {
      if (!watching) return;
      const read = await store.get(doc.path).catch(() => undefined);
      const status = read?.data["status"];
      if (status === "cancelled" || status === "expired") closed = true;
      else if (lease) await lease.onRead(store, read);
      if (closed || lease?.lost()) return abort.abort();
      if (watching) this.#schedule(() => void watch(), CANCEL_CHECK_MS);
    };
    this.#schedule(() => void watch(), CANCEL_CHECK_MS);
    const named = typeof doc.data["deadlineAt"] === "string" ? Date.parse(doc.data["deadlineAt"]) : NaN;
    const budget = this.#schedule(() => abort.abort(), Math.min(SPEECH_BUDGET_MS, Math.max(0, (Number.isNaN(named) ? Infinity : named) - this.#now())));
    try {
      const answer = await this.#deps.speak(doc.data["body"], abort.signal);
      if (closed || lease?.lost()) return;
      let error: Record<string, unknown> | null = null;
      if (answer.ok) {
        try {
          await this.#deps.refresh?.();
          const path = await this.#deps.upload(id, 1, { mime: "audio/wav", data: answer.wav });
          if (closed || lease?.lost()) return;
          await this.#finish(store, doc.path, "done", { response: { speech: { path, mime: "audio/wav", bytes: answer.wav.length, sha256: answer.sha256, seconds: answer.seconds, model: answer.model, voice: answer.voice } } }, lease);
          return;
        } catch (failed) {
          this.#error(failed instanceof BridgeError ? `an audio file could not be uploaded: ${failed.message}` : "an audio file could not be uploaded");
          error = { code: "upload_failed", message: "the audio was made, and could not be handed over", detail: { ran: true } };
        }
      } else {
        error = { code: answer.error, message: answer.message, detail: { ran: answer.ran }, ...(answer.retryAfterSec ? { retryAfterSec: answer.retryAfterSec } : {}) };
      }
      if (closed || lease?.lost()) return;
      await this.#finish(store, doc.path, "error", { error }, lease);
    } finally {
      watching = false;
      budget.cancel();
    }
  }

  /** working → done or error, naming only the fields a seat's answer names; tried again after each wait on a failure. */
  async #finish(store: BridgeFirestore, path: string, status: "done" | "error", fields: { response?: unknown; error?: unknown }, lease: Lease | null): Promise<void> {
    const sleep = this.#deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
    for (let tries = 0; ; tries++) {
      const at = new Date(this.#now());
      const data = { status, ...fields, finishedAt: at, updatedAt: at };
      try {
        if (!lease) await store.patch(path, data, { mask: Object.keys(data) });
        else if ((await lease.answer(store, data)) === null) return;
        this.#deps.record({ level: status === "done" ? "info" : "warn", type: status === "done" ? "bridge.request_done" : "bridge.request_failed", msg: `a speech request was answered ${status}` });
        return;
      } catch (error) {
        if (tries >= ANSWER_WRITE_WAITS_MS.length) {
          this.#deps.record({ level: "warn", type: "bridge.request_unwritten", msg: `a speech request's ${status} answer could not be written (${error instanceof BridgeError ? error.message : "unknown"}); its caller has not got it` });
          return;
        }
      }
      await sleep(ANSWER_WRITE_WAITS_MS[tries]!);
    }
  }

  #error(msg: string): void {
    if (this.#now() - (this.#saidAt.get(msg) ?? -Infinity) < ERROR_QUIET_MS) return;
    this.#saidAt.set(msg, this.#now());
    this.#deps.record({ level: "warn", type: "bridge.error", msg });
  }

  #schedule(fn: () => void, ms: number): { cancel: () => void } {
    const timer = (this.#deps.setTimeout ?? setTimeout)(fn, ms);
    timer.unref?.();
    return { cancel: () => clearTimeout(timer as unknown as NodeJS.Timeout) };
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }
}
