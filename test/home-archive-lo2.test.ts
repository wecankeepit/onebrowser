/**
 * Card LO2 (contract proposals/home-fetch.md §9.4d): what a home_job's report says of the OCR: `ocr`, `ocrCheckedAt`, `ocrEnded`.
 * A small script stands in for googlong's worker (as in ocr-canary-lo1.test.ts); no OCR engine, no site.
 */
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pino } from "pino";
import { afterEach, describe, expect, it } from "vitest";
import { makeHomeJobRoute } from "../src/home-archive/job.ts";
import { ChildSupervisor, type ChildOutcome, type SupervisorDeps } from "../src/home-archive/supervisor.ts";
import type { RequestDocument } from "../src/consumers/googlong/requests.ts";

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
});
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until(what: () => boolean, ms = 5_000): Promise<void> {
  for (const end = Date.now() + ms; !what(); await wait(10)) if (Date.now() > end) throw new Error("waited too long");
}

const GOOD_AT = Date.parse("2026-12-24T12:00:00Z");

/** A worker script that runs until `finish` appears (or at once, if it is there at the start), then ends its claim; `ocrCommand` null is a node without OCR. */
function worker(over: Partial<SupervisorDeps> = {}, ocrCommand: string | null = "/path/to/scripts/ocr", opening = false) {
  const dir = mkdtempSync(join(tmpdir(), "lo2-"));
  made.push(dir);
  mkdirSync(join(dir, "lib", "archive"), { recursive: true });
  const finish = join(dir, "finish");
  if (opening) writeFileSync(finish, "");
  const started = join(dir, "started");
  writeFileSync(started, "");
  const script = join(dir, "lib", "archive", "main.mjs");
  writeFileSync(
    script,
    `import { appendFileSync, existsSync, writeSync } from "node:fs";
appendFileSync(${JSON.stringify(started)}, (process.env.ONEBROWSER_OCR ? "ocr" : "plain") + "\\n");
setInterval(() => { if (existsSync(${JSON.stringify(finish)})) { writeSync(3, JSON.stringify({ end: "claimed", report: { parts: 1 } }) + "\\n"); process.exit(0); } }, 15);
`,
  );
  const supervisor = new ChildSupervisor({
    archive: { pausedUntil: () => 0, pauseReason: () => null, ask: async () => ({ go: true }), told: () => null } as unknown as SupervisorDeps["archive"],
    settings: () => ({ script, heapMb: 128, env: [], ocrCommand, claimTimeoutMs: 20_000 }),
    secrets: async () => ({}),
    memory: async () => ({ pressure: 1, availablePercent: 60 }),
    quietUntil: () => 0,
    record: () => undefined,
    log: pino({ level: "silent" }),
    ...over,
  });
  const starts = () => (existsSync(started) ? readFileSync(started, "utf8").split("\n").filter(Boolean) : []);
  return { supervisor, run: () => supervisor.runOne(new AbortController().signal), finish: () => appendFileSync(finish, ""), starts };
}
const doc = (body: Record<string, unknown>): RequestDocument => ({ id: "job_lo2", route: "home_job", body }) as unknown as RequestDocument;
const asRoute = (outcomes: ChildOutcome[]) => {
  let at = 0;
  return makeHomeJobRoute({ supervisor: { runOne: async () => outcomes[at++]! }, record: () => undefined, deathBackoffMs: 0, sleep: async () => undefined });
};
const base = { report: {}, requests: { replay: 0, cdx: 0, primary: {} }, durationMs: 1 };

describe("the report's account of the OCR, child by child (card LO2)", () => {
  it("everything good: ocr ok and the time of the check that said so, nothing ended", async () => {
    const w = worker({ ocrCheck: async () => ({ ok: true, checkedAt: GOOD_AT }) }, "/path/to/scripts/ocr", true);
    const outcome = await w.run();
    expect(outcome).toMatchObject({ end: "claimed", ocr: "ok", ocrCheckedAt: GOOD_AT });
    expect(outcome.ocrEnded).toBeUndefined();
    expect(w.starts()).toEqual(["ocr"]);
  }, 30_000);

  it("a check that failed before the start: the child has no OCR, ocr says failed_check, and no check time is known where none was good", async () => {
    const w = worker({ ocrCheck: async () => ({ ok: false }) }, "/path/to/scripts/ocr", true);
    const outcome = await w.run();
    expect(outcome).toMatchObject({ end: "claimed", ocr: "failed_check" });
    expect(outcome.ocrEnded).toBeUndefined();
    expect(outcome.ocrCheckedAt).toBeUndefined();
    expect(w.starts()).toEqual(["plain"]);
  }, 30_000);

  it("a yes after a no says ok again: the child is told of the OCR and the report does not keep the earlier failure (the Linux worker's finding)", async () => {
    const verdicts = [false, true];
    const w = worker({ ocrCheck: async () => ({ ok: verdicts.shift()!, checkedAt: GOOD_AT }) }, "/path/to/scripts/ocr", true);
    expect(await w.run()).toMatchObject({ end: "claimed", ocr: "failed_check" });
    expect(await w.run()).toMatchObject({ end: "claimed", ocr: "ok", ocrCheckedAt: GOOD_AT });
    expect(w.starts()).toEqual(["plain", "ocr"]);
  }, 30_000);

  it("a check that failed after a good one keeps the good one's time, and a throw counts as a failure", async () => {
    let verdict: () => Promise<{ ok: boolean; checkedAt?: number | null }> = async () => ({ ok: true, checkedAt: GOOD_AT });
    const w = worker({ ocrCheck: () => verdict() }, "/path/to/scripts/ocr", true);
    await w.run();
    verdict = async () => {
      throw new Error("canary broke");
    };
    expect(await w.run()).toMatchObject({ ocr: "failed_check", ocrCheckedAt: GOOD_AT });
  }, 30_000);

  it("a check that failed during the run: the child is ended, and its start, its end and the last good check are named", async () => {
    let ok = true;
    const w = worker({ ocrCheck: async () => ({ ok, checkedAt: GOOD_AT }) });
    const first = w.run();
    await until(() => w.starts().length === 1);
    const before = Date.now();
    ok = false;
    const second = w.run();
    const ended = await first;
    expect(ended).toMatchObject({ end: "died", signal: "SIGKILL", ocr: "failed_check", ocrCheckedAt: GOOD_AT });
    const said = ended.ocrEnded!;
    expect(Date.parse(said.startedAt)).toBeLessThanOrEqual(Date.parse(said.endedAt));
    expect(Date.parse(said.startedAt)).toBeLessThan(before);
    expect(Date.parse(said.endedAt)).toBeGreaterThanOrEqual(before);
    expect(said.lastGoodCheckAt).toBe(new Date(GOOD_AT).toISOString());
    // The one started after the failure is not "ended for it": it was started without the OCR.
    await until(() => w.starts().length === 2);
    w.finish();
    const next = await second;
    expect(next).toMatchObject({ end: "claimed", ocr: "failed_check" });
    expect(next.ocrEnded).toBeUndefined();
    expect(w.starts()).toEqual(["ocr", "plain"]);
  }, 30_000);

  it("a node with no OCR command says absent, and is never asked for a check", async () => {
    let asked = 0;
    const w = worker({ ocrCheck: async () => (asked++, { ok: true }) }, null, true);
    const outcome = await w.run();
    expect(outcome).toMatchObject({ end: "claimed", ocr: "absent" });
    expect(outcome.ocrCheckedAt).toBeUndefined();
    expect(asked).toBe(0);
    expect(w.starts()).toEqual(["plain"]);
  }, 30_000);

  it("a node with an OCR command and no check at all says ok, with no check time", async () => {
    const w = worker({}, "/path/to/scripts/ocr", true);
    const outcome = await w.run();
    expect(outcome).toMatchObject({ end: "claimed", ocr: "ok" });
    expect(outcome.ocrCheckedAt).toBeUndefined();
  }, 30_000);
});

describe("the home_job report's account of the OCR (card LO2)", () => {
  const go = async (route: ReturnType<typeof asRoute>) => route.handle(doc({ kind: "googlong-archive" }), new AbortController().signal, async () => false);

  it("every child told of the OCR: ok, with the latest check time and no ended list", async () => {
    const out = await go(asRoute([{ ...base, end: "claimed", ocr: "ok", ocrCheckedAt: GOOD_AT }, { ...base, end: "none", ocr: "ok", ocrCheckedAt: GOOD_AT + 5_000 }]));
    expect(out).toMatchObject({ ok: true, status: "done", report: { ocr: "ok", ocrCheckedAt: new Date(GOOD_AT + 5_000).toISOString() } });
    expect((out as { report: { ocrEnded?: unknown } }).report.ocrEnded).toBeUndefined();
  });

  it("two children, one ended for a failed check: failed_check, the ended one listed once, the other not, and a done is still a done", async () => {
    const ended = { startedAt: "2026-12-24T12:01:00.000Z", endedAt: "2026-12-24T12:09:00.000Z", lastGoodCheckAt: "2026-12-24T12:00:00.000Z" };
    const out = await go(
      asRoute([
        { ...base, end: "died", reason: "was ended", code: null, signal: "SIGKILL", ocr: "failed_check", ocrCheckedAt: GOOD_AT, ocrEnded: ended },
        { ...base, end: "claimed", ocr: "ok", ocrCheckedAt: GOOD_AT },
        { ...base, end: "none", ocr: "failed_check", ocrCheckedAt: GOOD_AT },
      ]),
    );
    expect(out).toMatchObject({ ok: true, status: "done", report: { ocr: "failed_check", ocrEnded: [ended], ended: { died: 1, claimed: 1, none: 1 } } });
  });

  it("a node with no OCR: absent; and the status words of a run are those it had", async () => {
    const out = await go(asRoute([{ ...base, end: "none", ocr: "absent" }]));
    expect(out).toMatchObject({ ok: true, status: "done", report: { ocr: "absent" } });
    expect((out as { report: { ocrCheckedAt?: unknown } }).report.ocrCheckedAt).toBeUndefined();
  });
});
