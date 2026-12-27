/**
 * One request of the bridge on one fake store with real preconditions and set delays, taken by any of the three queues that use the lease. No program, no
 * network, no account.
 */
import { expect } from "vitest";
import { fileURLToPath } from "node:url";
import { ProgramRequests } from "../../src/programs/requests.ts";
import { Leases } from "../../src/seats/bridge/lease.ts";
import { SeatRequests } from "../../src/seats/bridge/requests.ts";
import { VideoRequests } from "../../src/seats/bridge/video.ts";

export const T0 = Date.parse("2026-12-26T12:26:47Z");
export const PATH = "users/o/bridge/v1/requests/r1";
export const real = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const isRenewal = (data: Record<string, unknown>) => "leaseUntil" in data && !("status" in data);

export class Store {
  doc: { data: Record<string, unknown>; updateTime: string } | null;
  answers: Record<string, unknown>[] = [];
  renewals = 0;
  #n = 1;
  /** How long a write is under way before it lands, ms. */
  delay = { renewal: 0, answer: 0 };
  /** Runs before a read is answered; what it throws, the read fails with. */
  onGet?: () => void;
  /** Runs as an answer's write arrives, before its precondition is looked at. */
  onAnswer?: () => void;
  /** Runs once an answer has landed; what it throws, the write fails with. */
  onLanded?: () => void;

  constructor(data: Record<string, unknown>) {
    this.doc = { data: { status: "open", ...data }, updateTime: "u1" };
  }
  set(patch: Record<string, unknown>): void {
    this.doc = { data: { ...this.doc!.data, ...patch }, updateTime: `u${++this.#n}` };
  }
  async where(_parent: string, _collection: string, _field: string, value: unknown) {
    return this.doc?.data["status"] === value ? [{ path: PATH, data: { ...this.doc!.data }, updateTime: this.doc!.updateTime }] : [];
  }
  async get(path: string) {
    this.onGet?.();
    return this.doc ? { path, data: { ...this.doc.data }, updateTime: this.doc.updateTime } : null;
  }
  async patch(path: string, data: Record<string, unknown>, options: { updateTime?: string } = {}) {
    const renewal = isRenewal(data);
    const answer = "finishedAt" in data;
    if (renewal) this.renewals++;
    if (answer) this.answers.push(data);
    const wait = renewal ? this.delay.renewal : answer ? this.delay.answer : 0;
    if (wait > 0) await real(wait);
    if (answer) this.onAnswer?.();
    if (options.updateTime !== undefined && this.doc?.updateTime !== options.updateTime) return null;
    this.set(Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v])));
    if (answer) this.onLanded?.();
    return { path, data: this.doc!.data, updateTime: this.doc!.updateTime };
  }
}

/** A file the turns "made": this file, read and sent nowhere. */
const FILE = fileURLToPath(import.meta.url);
export const QUEUES = ["programs", "seats", "video"] as const;

/** One queue with one request taken, its turn under way until `finish`; with `upload`, the turn made two files. */
export async function taken(queue: (typeof QUEUES)[number], upload?: (n: number) => Promise<string>) {
  const made = upload ? ["a.txt", "b.txt"].map((name) => ({ name, mime: "text/plain", bytes: 2, sha256: "0".repeat(64), file: FILE })) : [];
  const input = [{ role: "user", content: "hi" }];
  const store = new Store(queue === "video" ? { route: "video", body: { url: "https://example.test/v" } } : { route: "seat", body: queue === "seats" ? { site: "claude.ai", mode: "chat", input } : { site: "codex", input } });
  const clock = { now: T0 };
  const events: { level: string; type: string; msg: string }[] = [];
  const timers: (() => void)[] = [];
  const slept: number[] = [];
  let finish!: () => void;
  const turn = new Promise<void>((done) => (finish = done));
  const lines: string[] = [];
  const leases = new Leases({ node: "mini", record: (e) => events.push(e), now: () => clock.now });
  const common = {
    session: () => ({ store: store as never, owner: "o" }),
    taking: () => true,
    record: (e: (typeof events)[number]) => events.push(e),
    now: () => clock.now,
    setTimeout: (fn: () => void) => (timers.push(fn), {}),
    sleep: async (ms: number) => void slept.push(ms),
    leases,
    underWay: (label: string) => (lines.push(label), () => void lines.splice(lines.indexOf(label), 1)),
    ...(upload ? { upload: async (_id: string, n: number) => upload(n) } : {}),
  };
  const requests =
    queue === "programs"
      ? new ProgramRequests({ ...common, surfaces: () => ["codex"], maxInFlight: () => 1, turn: async () => (await turn, { ok: true, text: "an answer", finish: "stop", by: { surface: "codex", model: null, effort: null, tools: [], permissions: "default" }, usage: {}, trace: [], artifacts: made, cleanup: () => undefined }) as never })
      : queue === "seats"
        ? new SeatRequests({ ...common, chromeRunning: async () => true, turn: (async () => (await turn, { ok: true, turnId: 1, response: { text: "an answer", by: {}, artifacts: made.map(({ file: _file, ...a }) => a), finish: "stop", reply: { chars: 9 } }, ...(upload ? { files: made.map((a) => ({ mime: a.mime, data: Buffer.from("ok") })) } : {}), input: {}, trace: [] })) as never })
        : new VideoRequests({ ...common, route: { handle: async () => (await turn, { ok: true, video: { bytes: 9 } }) as never } });
  void requests.poll();
  await real(5);
  expect(store.doc!.data).toMatchObject({ status: "working", worker: "mini" });
  /** The 10 s re-read. */
  const reread = () => {
    for (const fn of timers.splice(0)) fn();
  };
  return { store, leases, requests, lines, clock, events, slept, finish, reread, types: () => events.map((e) => e.type) };
}
