/**
 * Card OC1: the canary for the macOS OCR. A fake OCR command (a function) stands in for scripts/ocr; no Vision, no page, no site.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CANARY_THRESHOLD, OCR_UNRELIABLE, OcrCanary, agreement, makeOcrCanary, modelCacheDir, moveAside, newestMtime, visionBinaryName, type CanaryDeps } from "../src/ocr/canary.ts";

const BENCH = "the quick brown fox jumps over the lazy dog while seven wizards quietly box with fifty jugs of liquid ".repeat(8);
const SHORT = BENCH.slice(0, Math.floor(BENCH.length * 0.5));

type Ev = { level: string; type: string; msg: string };

function fake(reads: string[], over: Partial<CanaryDeps> = {}) {
  const events: Ev[] = [];
  const calls = { reads: 0, moved: [] as string[] };
  let newest = 100;
  let clock = 1_000;
  const deps: CanaryDeps = {
    read: async () => {
      const next = reads[Math.min(calls.reads, reads.length - 1)]!;
      calls.reads += 1;
      if (next === "THROW") throw Object.assign(new Error("boom"), { code: "bad_output" });
      return next;
    },
    bench: () => BENCH,
    cacheDir: () => "/cache/ocr-vision-x",
    newest: () => newest,
    exists: () => true,
    moveAside: (dir) => {
      calls.moved.push(dir);
      return `${dir}.bad-20261222`;
    },
    record: (event) => void events.push(event),
    now: () => clock,
    ...over,
  };
  return { canary: new OcrCanary(deps), events, calls, touch: () => { newest = clock + 500; }, tick: (ms: number) => { clock += ms; } };
}

describe("the agreement measure", () => {
  it("is 1 for the same words, falls with lost lines, and ignores case, punctuation and short words", () => {
    expect(agreement(BENCH, BENCH)).toBe(1);
    expect(agreement("Hello, WORLD of it!", "hello world")).toBe(1);
    expect(agreement(SHORT, BENCH)).toBeLessThan(CANARY_THRESHOLD);
    expect(agreement("", "")).toBe(1);
    expect(agreement("", BENCH)).toBe(0);
  });
  it("keeps the test's threshold", () => {
    expect(CANARY_THRESHOLD).toBe(0.85);
  });
});

describe("the canary", () => {
  it("passes when the page reads whole: one read, no move, a passed event that says how long the read took", async () => {
    let clock = 1_000;
    const { canary, events, calls } = fake([BENCH], { now: () => clock, read: async () => { clock += 27_000; return BENCH; } });
    expect(await canary.ensure()).toEqual({ ok: true });
    expect(calls.moved).toEqual([]);
    expect(events.map((e) => e.type)).toEqual(["ocr.canary_passed"]);
    expect(events[0]!.msg).toContain("the read took 27000 ms");
  });

  it("fails, renames the cache aside, reads once more and recovers: a failed and a recovered event, never short text let through", async () => {
    const { canary, events, calls } = fake([SHORT, BENCH]);
    expect(await canary.ensure()).toEqual({ ok: true });
    expect(calls.reads).toBe(2);
    expect(calls.moved).toEqual(["/cache/ocr-vision-x"]);
    expect(events.map((e) => e.type)).toEqual(["ocr.canary_failed", "ocr.canary_recovered"]);
    expect(events[0]!.msg).toMatch(/the read took \d+ ms/);
    expect(events[0]!.level).toBe("warn");
    expect(events[0]!.msg).toMatch(/renamed aside \(kept, not deleted\) as ocr-vision-x\.bad-20261222/);
  });

  it("fails twice: the named error, a stopped event, and no third read", async () => {
    const { canary, events, calls } = fake([SHORT, SHORT, BENCH]);
    const verdict = await canary.ensure();
    expect(verdict).toMatchObject({ ok: false, error: OCR_UNRELIABLE });
    expect(calls.reads).toBe(2);
    expect(events.map((e) => e.type)).toEqual(["ocr.canary_failed", "ocr.canary_stopped"]);
    expect(events[1]!.msg).toContain(OCR_UNRELIABLE);
    expect(events[1]!.msg).toContain("30 minutes");
  });

  it("a read that throws is a failure, not a pass, and the error's code is kept without its text", async () => {
    const { canary, events } = fake(["THROW", "THROW"]);
    expect(await canary.ensure()).toMatchObject({ ok: false, error: OCR_UNRELIABLE });
    expect(events[0]!.msg).toContain("no reading (bad_output)");
    expect(events[0]!.msg).not.toContain("boom");
  });

  it("cache unchanged: answers from memory with no re-read, pass or fail", async () => {
    const pass = fake([BENCH]);
    await pass.canary.ensure();
    pass.tick(60_000);
    await pass.canary.ensure();
    await pass.canary.ensure();
    expect(pass.calls.reads).toBe(1);

    const fail = fake([SHORT, SHORT]);
    await fail.canary.ensure();
    fail.tick(60_000);
    expect(await fail.canary.ensure()).toMatchObject({ ok: false });
    expect(fail.calls.reads).toBe(2);
    expect(fail.calls.moved.length).toBe(1);
  });

  it("a cache file newer than the last check is checked again, and a stopped node recovers when it is good", async () => {
    const { canary, calls, touch, tick, events } = fake([SHORT, SHORT, BENCH]);
    expect(await canary.ensure()).toMatchObject({ ok: false });
    tick(1_000);
    touch();
    tick(1_000);
    expect(await canary.ensure()).toEqual({ ok: true });
    expect(calls.reads).toBe(3);
    expect(events.map((e) => e.type)).toEqual(["ocr.canary_failed", "ocr.canary_stopped", "ocr.canary_passed"]);
  });

  it("after a stop, the next call at least 30 minutes later tries again with one more rename, and keeps asking only that often", async () => {
    const { canary, calls, tick, events } = fake([SHORT, SHORT, SHORT, SHORT, BENCH]);
    expect(await canary.ensure()).toMatchObject({ ok: false });
    expect(calls.reads).toBe(2);
    tick(29 * 60_000);
    expect(await canary.ensure()).toMatchObject({ ok: false });
    expect(calls.reads).toBe(2); // not yet
    tick(2 * 60_000);
    expect(await canary.ensure()).toMatchObject({ ok: false });
    expect(calls.reads).toBe(4);
    expect(calls.moved.length).toBe(2); // one rename per attempt
    tick(31 * 60_000);
    expect(await canary.ensure()).toEqual({ ok: true });
    expect(calls.moved.length).toBe(2); // it read whole at once: nothing more to rename
    tick(31 * 60_000);
    expect(await canary.ensure()).toEqual({ ok: true });
    expect(calls.reads).toBe(5); // a pass is not asked again until the cache changes
    expect(events.filter((e) => e.type === "ocr.canary_stopped").length).toBe(2);
  });

  it("never renames the cache while one of our OCR children is running: OCR is withheld from that spawn and the next one checks again", async () => {
    const { canary, calls, events } = fake([SHORT, BENCH]);
    expect(await canary.ensure(1)).toMatchObject({ ok: false, error: OCR_UNRELIABLE });
    expect(calls.moved).toEqual([]);
    expect(calls.reads).toBe(1);
    expect(events.map((e) => e.type)).toEqual(["ocr.canary_failed"]);
    expect(events[0]!.msg).toMatch(/not renamed now/);
    expect(await canary.ensure(0)).toEqual({ ok: true });
    expect(calls.moved).toEqual([]);
    expect(calls.reads).toBe(2);
  });

  it("two callers at once share one check", async () => {
    const { canary, calls } = fake([BENCH]);
    const [a, b] = await Promise.all([canary.ensure(), canary.ensure()]);
    expect(a).toEqual({ ok: true });
    expect(b).toEqual({ ok: true });
    expect(calls.reads).toBe(1);
  });

  it("a missing fixture cannot be checked: OCR is withheld, said once, no read and no rename, and looked at again at the next call", async () => {
    let there = false;
    const { canary, events, calls } = fake([BENCH], { bench: () => { if (!there) throw new Error("ENOENT"); return BENCH; } });
    expect(await canary.ensure()).toMatchObject({ ok: false, error: OCR_UNRELIABLE });
    expect(await canary.ensure()).toMatchObject({ ok: false });
    expect(calls.reads).toBe(0);
    expect(calls.moved).toEqual([]);
    expect(events.map((e) => e.type)).toEqual(["ocr.canary_unavailable"]);
    there = true;
    expect(await canary.ensure()).toEqual({ ok: true });
    expect(calls.reads).toBe(1);
  });

  it("makeOcrCanary: a missing canary page is unavailable, not a failed read, and renames nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "oc1-"));
    try {
      const events: Ev[] = [];
      const canary = makeOcrCanary({ command: join(dir, "scripts", "ocr"), record: (e) => void events.push(e), platform: "darwin", fixtures: join(dir, "none"), home: join(dir, "home") })!;
      expect(await canary.ensure()).toMatchObject({ ok: false, error: OCR_UNRELIABLE });
      expect(events.map((e) => e.type)).toEqual(["ocr.canary_unavailable"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("makeOcrCanary: the bench text there but the page missing is still unavailable: no read, no rename", async () => {
    const dir = mkdtempSync(join(tmpdir(), "oc1-"));
    try {
      const fixtures = join(dir, "fx");
      mkdirSync(fixtures);
      writeFileSync(join(fixtures, "K953175-1.vision.txt"), BENCH);
      const events: Ev[] = [];
      const canary = makeOcrCanary({ command: join(dir, "scripts", "ocr"), record: (e) => void events.push(e), platform: "darwin", fixtures, home: join(dir, "home") })!;
      expect(await canary.ensure()).toMatchObject({ ok: false });
      expect(events.map((e) => e.type)).toEqual(["ocr.canary_unavailable"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("with no cache folder to move it still reads twice and stops by name", async () => {
    const { canary, events, calls } = fake([SHORT, SHORT], { cacheDir: () => null });
    expect(await canary.ensure()).toMatchObject({ ok: false, error: OCR_UNRELIABLE });
    expect(calls.moved).toEqual([]);
    expect(events[0]!.msg).toContain("no model cache was found to move");
  });

  it("a rename that fails is said, and the second read still runs", async () => {
    const { canary, events, calls } = fake([SHORT, BENCH], { moveAside: () => { throw new Error("EPERM nope"); } });
    expect(await canary.ensure()).toEqual({ ok: true });
    expect(calls.reads).toBe(2);
    expect(events[0]!.msg).toMatch(/could not be renamed aside/);
  });

  it("never puts page text in an event", async () => {
    const { canary, events } = fake([SHORT, SHORT]);
    await canary.ensure();
    for (const e of events) expect(e.msg).not.toMatch(/quick brown fox/);
  });
});

describe("the cache folder and its rename", () => {
  it("names the cache as macOS does: ocr-vision- and 16 hex of the source's SHA-256", () => {
    expect(visionBinaryName("abc")).toBe("ocr-vision-ba7816bf8f01cfea");
    expect(modelCacheDir("ocr-vision-x", "/home/u")).toBe("/home/u/Library/Caches/ocr-vision-x");
  });

  it("moves aside by rename, to a free name, and never deletes", () => {
    const dir = mkdtempSync(join(tmpdir(), "oc1-"));
    try {
      const cache = join(dir, "ocr-vision-x");
      mkdirSync(join(cache, "sub"), { recursive: true });
      writeFileSync(join(cache, "sub", "file"), "kept");
      const when = new Date(2026, 11, 22, 18, 30, 5);
      const first = moveAside(cache, when);
      expect(first).toBe(`${cache}.bad-20261222`);
      expect(readFileSync(join(first, "sub", "file"), "utf8")).toBe("kept");
      expect(existsSync(cache)).toBe(false);
      mkdirSync(cache);
      const second = moveAside(cache, when);
      expect(second).toBe(`${cache}.bad-20261222-183005`);
      expect(readdirSync(dir).sort()).toEqual(["ocr-vision-x.bad-20261222", "ocr-vision-x.bad-20261222-183005"]);
      mkdirSync(cache);
      expect(moveAside(cache, when)).toBe(`${cache}.bad-20261222-183005-2`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads the newest modification time under a folder, and 0 for none", () => {
    const dir = mkdtempSync(join(tmpdir(), "oc1-"));
    try {
      mkdirSync(join(dir, "a", "b"), { recursive: true });
      const old = new Date(2026, 0, 1);
      const recent = new Date(2026, 11, 1);
      writeFileSync(join(dir, "a", "b", "f"), "x");
      utimesSync(join(dir, "a", "b", "f"), recent, recent);
      for (const p of [join(dir, "a", "b"), join(dir, "a"), dir]) utimesSync(p, old, old);
      expect(newestMtime(dir)).toBe(recent.getTime());
      expect(newestMtime(join(dir, "missing"))).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("making the canary for this machine", () => {
  it("is there on macOS and, since card LO1, on Linux; null on any other system", () => {
    expect(makeOcrCanary({ command: "/x/scripts/ocr", record: () => undefined, platform: "linux" })).not.toBeNull();
    expect(makeOcrCanary({ command: "/x/scripts/ocr", record: () => undefined, platform: "freebsd" })).toBeNull();
    expect(makeOcrCanary({ command: "/x/scripts/ocr", record: () => undefined, platform: "darwin" })).not.toBeNull();
  });

  it("carries the repository's fixture and its bench text", () => {
    expect(existsSync(join(process.cwd(), "test/fixtures/ocr/K953175.pdf"))).toBe(true);
    expect(existsSync(join(process.cwd(), "test/fixtures/ocr/K953175-1.vision.txt"))).toBe(true);
  });

  it("through a fake command script: a whole page passes, a short one stops by name, with the cache renamed aside in a temp home", async () => {
    const dir = mkdtempSync(join(tmpdir(), "oc1-"));
    try {
      const bench = readFileSync(join(process.cwd(), "test/fixtures/ocr/K953175-1.vision.txt"), "utf8");
      const scripts = join(dir, "scripts");
      mkdirSync(scripts);
      writeFileSync(join(scripts, "ocr-vision.swift"), "// source");
      const text = join(dir, "page.txt");
      const command = join(scripts, "ocr");
      writeFileSync(command, `#!/bin/sh\nnode -e 'console.log(JSON.stringify({engine:"vision-accurate",dpi:300,pageCount:1,truncated:false,pages:[{page:1,text:require("fs").readFileSync(process.argv[1],"utf8")}]}))' "${text}"\n`, { mode: 0o755 });
      const cache = modelCacheDir(visionBinaryName("// source"), join(dir, "home"));
      mkdirSync(cache, { recursive: true });
      writeFileSync(join(cache, "model"), "m");
      const events: Ev[] = [];
      const make = () => makeOcrCanary({ command, record: (e) => void events.push(e), platform: "darwin", home: join(dir, "home") })!;

      writeFileSync(text, bench);
      expect(await make().ensure()).toEqual({ ok: true });
      events.length = 0;
      expect(existsSync(cache)).toBe(true);

      writeFileSync(text, bench.slice(0, Math.floor(bench.length / 3)));
      expect(await make().ensure()).toMatchObject({ ok: false, error: OCR_UNRELIABLE });
      expect(existsSync(cache)).toBe(false);
      expect(readdirSync(join(dir, "home", "Library", "Caches")).some((n) => n.includes(".bad-"))).toBe(true);
      expect(events.map((e) => e.type)).toEqual(["ocr.canary_failed", "ocr.canary_stopped"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
