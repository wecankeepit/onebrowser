import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ARCHIVE_PAUSE_MS, ARCHIVE_REPEAT_PAUSE_MS, HomeArchive, LINE_CLOSE_MS, type ArchiveAnswer } from "../src/home-archive/index.ts";
import { OwnLine } from "../src/policy/own-line.ts";
import { Pacer } from "../src/policy/pacing.ts";
import { BridgeFirestore } from "../src/seats/bridge/firestore.ts";

const BASE = new Date(2026, 11, 23, 12, 0, 0).getTime();
const HOUR = ARCHIVE_PAUSE_MS;
const DAY = ARCHIVE_REPEAT_PAUSE_MS;
const at = (ms: number) => vi.setSystemTime(BASE + ms);
const lookup = () => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("getaddrinfo"), { code: "ENOTFOUND" }) });
const withCode = (code: string) => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(code), { code }) });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
});
afterEach(() => vi.useRealTimers());

function make() {
  const line = new OwnLine();
  const said: string[] = [];
  const pacers = new Map<string, Pacer>();
  let row: { until: number; reason: string } | null = null;
  const archive = new HomeArchive({
    pacer: (key: string, limits: never) => pacers.get(key) ?? (pacers.set(key, new Pacer(limits)), pacers.get(key)!),
    readPause: () => row,
    writePause: (until: number, reason: string) => void (row = { until, reason }),
    readHandStop: () => null,
    writeHandStop: () => undefined,
    readPauses: () => [],
    writeHostPause: () => undefined,
    readRobots: () => [],
    writeRobots: () => undefined,
    record: (event: { msg: string }) => said.push(event.msg),
    urgent: () => undefined,
    lineDown: (from: number, to: number) => line.downBetween(from, to),
  } as never);
  return { archive, line, said };
}

/** A stop that is over; then the first request, sent at `sent` (seconds after the stop's end) and told `told` seconds after that; `before` runs in between. */
function firstAfterStop(answer: ArchiveAnswer, options: { down?: number; error?: unknown; told?: number; unsent?: boolean } = {}) {
  at(0);
  const made = make();
  made.archive.told(429);
  const sent = HOUR + 1000;
  if (options.down !== undefined) {
    at(sent + options.down * 1000);
    made.line.failed(options.error ?? lookup());
  }
  at(sent);
  if (!options.unsent) made.archive.base().record(BASE + sent);
  const told = sent + (options.told ?? 30) * 1000;
  at(told);
  made.archive.told(answer);
  return { ...made, stop: made.archive.pausedUntil() - (BASE + told), now: BASE + told };
}

describe("our own line was down while the Archive's request was out", () => {
  it("a dropped first request after a stop: an hour, and it says why", () => {
    const { stop, said } = firstAfterStop("dropped", { down: 10 });
    expect(stop).toBe(HOUR);
    expect(said.at(-1)).toMatch(/our own line was down/);
  });

  it("the memory stays: the next first request, dropped with the line up, stops it for the day", () => {
    const { archive } = firstAfterStop("dropped", { down: 10 });
    const next = archive.pausedUntil() + 1000;
    vi.setSystemTime(next);
    archive.base().record(next);
    vi.setSystemTime(next + 30_000);
    archive.told("dropped");
    expect(archive.pausedUntil()).toBe(next + 30_000 + DAY);
  });
});

describe("in doubt, the day (as card H3)", () => {
  it("no word of our line; the line down before the request went out; more than a minute before it failed; no start known", () => {
    expect(firstAfterStop("dropped").stop).toBe(DAY);
    expect(firstAfterStop("dropped", { down: -1 }).stop).toBe(DAY);
    expect(firstAfterStop("dropped", { down: 5, told: 5 + LINE_CLOSE_MS / 1000 + 1 }).stop).toBe(DAY);
    expect(firstAfterStop("dropped", { down: 5, told: 5 + LINE_CLOSE_MS / 1000 }).stop).toBe(HOUR);
    expect(firstAfterStop("dropped", { down: 10, unsent: true }).stop).toBe(DAY);
  });

  it("a request to someone else that timed out, was reset or was refused is no proof", () => {
    for (const error of [withCode("ECONNRESET"), withCode("ECONNREFUSED"), withCode("ETIMEDOUT"), withCode("EHOSTUNREACH"), new DOMException("The operation was aborted due to timeout", "TimeoutError")]) {
      expect(firstAfterStop("dropped", { down: 10, error }).stop).toBe(DAY);
    }
    for (const code of ["ENOTFOUND", "EAI_AGAIN", "ENETUNREACH"]) expect(firstAfterStop("dropped", { down: 10, error: withCode(code) }).stop).toBe(HOUR);
  });

  it("the Archive's own word is never eased: a 429 or a refused connection, whatever our line did", () => {
    for (const answer of [429, "refused"] as const) expect(firstAfterStop(answer, { down: 10 }).stop).toBe(DAY);
  });

  it("a drop that follows no stop is the hour, as ever, and says nothing of the line", () => {
    const { archive, line, said } = make();
    archive.base().record(BASE);
    line.failed(lookup());
    archive.told("dropped");
    expect(archive.pausedUntil()).toBe(BASE + HOUR);
    expect(said.at(-1)).not.toMatch(/line/);
  });
});

describe("where the proof comes from", () => {
  it("a Firestore call that had no answer is told with fetch's own error, and still fails as before", async () => {
    const line = new OwnLine();
    const store = new BridgeFirestore({ projectId: "p", region: "r", idToken: async () => "t", fetch: (() => Promise.reject(lookup())) as never, failed: (error) => line.failed(error) });
    await expect(store.get("users/owner")).rejects.toThrow();
    expect(line.downBetween(BASE, BASE)).toBe(true);
    const up = new OwnLine();
    const answered = new BridgeFirestore({ projectId: "p", region: "r", idToken: async () => "t", fetch: (async () => new Response("{}", { status: 503 })) as never, failed: (error) => up.failed(error) });
    await expect(answered.get("users/owner")).rejects.toThrow();
    expect(up.downBetween(0, Infinity)).toBe(false);
  });
});
