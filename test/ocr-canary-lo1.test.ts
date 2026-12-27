/**
 * Card LO1: the OCR canary on Linux, and what a failed check does to a job already running. A fake command stands in for scripts/ocr and a small script for googlong's worker; no engine, no site.
 */
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pino } from "pino";
import { afterEach, describe, expect, it } from "vitest";
import { ChildSupervisor, type SupervisorDeps } from "../src/home-archive/supervisor.ts";
import { linuxOcrStamp, makeOcrCanary, modelCacheDir, OCR_UNRELIABLE, RETRY_AFTER_STOPPED_MS, visionBinaryName } from "../src/ocr/canary.ts";

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
});
const folder = () => {
  const d = mkdtempSync(join(tmpdir(), "lo1-"));
  made.push(d);
  return d;
};
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until(what: () => boolean, ms = 5_000): Promise<void> {
  for (const end = Date.now() + ms; !what(); await wait(10)) if (Date.now() > end) throw new Error("waited too long");
}

/** A Linux OCR's files, and a command that prints what `page.txt` holds and counts its calls. */
function linux() {
  const dir = folder();
  const home = join(dir, "ocr");
  const scripts = join(dir, "scripts");
  const packages = join(home, "lib", "python3.13", "site-packages");
  for (const d of [scripts, join(home, "bin"), join(home, "models"), join(packages, "rapidocr-3.4.dist-info")]) mkdirSync(d, { recursive: true });
  for (const f of [join(home, "ocr-setup.json"), join(home, "bin", "python"), join(home, "models", "rec.onnx"), join(scripts, "ocr_rapid.py")]) writeFileSync(f, "x");
  const command = join(scripts, "ocr");
  const calls = join(dir, "calls");
  writeFileSync(calls, "");
  writeFileSync(command, `#!/bin/sh\necho call >> "${calls}"\n[ -f "${join(dir, "broken")}" ] && { echo '{"error":"render_failed","message":"the page words"}'; exit 1; }\n"${process.execPath}" -e 'console.log(JSON.stringify({engine:"rapidocr-ppocrv5-mobile",pageCount:1,truncated:false,pages:[{page:1,text:require("fs").readFileSync(process.argv[1],"utf8")}]}))' "${join(dir, "page.txt")}"\n`, { mode: 0o755 });
  const bench = readFileSync(join(process.cwd(), "test/fixtures/ocr/K953175-1.vision.txt"), "utf8");
  const events: { level: string; type: string; msg: string }[] = [];
  let clock = Date.parse("2026-12-24T12:00:00Z");
  const canary = makeOcrCanary({ command, record: (e) => void events.push(e), platform: "linux", home, now: () => clock })!;
  return {
    dir, home, packages, scripts, command, events, canary,
    whole: () => writeFileSync(join(dir, "page.txt"), bench),
    short: () => writeFileSync(join(dir, "page.txt"), bench.slice(0, Math.floor(bench.length / 2))),
    calls: () => readFileSync(calls, "utf8").split("\n").length - 1,
    tick: (ms: number) => void (clock += ms),
  };
}

describe("the canary on Linux (card LO1)", () => {
  it("passes on a whole page and is not made again while the engine's files are the same", async () => {
    const l = linux();
    l.whole();
    expect(await l.canary.ensure()).toEqual({ ok: true });
    expect(await l.canary.ensure()).toEqual({ ok: true });
    expect(l.calls()).toBe(1);
    expect(l.events.map((e) => [e.level, e.type])).toEqual([["info", "ocr.canary_passed"]]);
    expect(l.events[0]!.msg).toMatch(/^the Linux OCR read the canary page whole: 1\.00 agreement/);
  });

  it("a short page is withheld by name after a second try, and nothing is renamed; asked again after 30 minutes, not before", async () => {
    const l = linux();
    l.short();
    // A folder by the name the Mac's cache would have: not ours to touch here.
    writeFileSync(join(l.scripts, "ocr-vision.swift"), "// source");
    const cache = modelCacheDir(visionBinaryName("// source"), l.home);
    mkdirSync(cache, { recursive: true });
    const before = linuxOcrStamp(l.command, l.home);
    // Also with another of our jobs running: nothing is renamed here, so there is nothing to wait for.
    expect(await l.canary.ensure(1)).toMatchObject({ ok: false, error: OCR_UNRELIABLE });
    expect(l.calls()).toBe(2);
    expect(l.events.map((e) => [e.level, e.type])).toEqual([["warn", "ocr.canary_failed"], ["warn", "ocr.canary_stopped"]]);
    expect(l.events.map((e) => e.msg).join(" ")).not.toMatch(/macOS|cache/);
    expect(linuxOcrStamp(l.command, l.home)).toBe(before);
    expect(existsSync(cache)).toBe(true);
    l.whole();
    expect((await l.canary.ensure()).ok).toBe(false);
    expect(l.calls()).toBe(2);
    l.tick(RETRY_AFTER_STOPPED_MS);
    expect((await l.canary.ensure()).ok).toBe(true);
  });

  it("an engine that gives an error is withheld too, without its words", async () => {
    const l = linux();
    writeFileSync(join(l.dir, "broken"), "");
    expect((await l.canary.ensure()).ok).toBe(false);
    expect(l.events[0]!.msg).toContain("no reading (render_failed)");
    expect(l.events.map((e) => e.msg).join(" ")).not.toContain("the page words");
  });

  it("is made again when any file the engine rests on is another, also one with an older time", async () => {
    const l = linux();
    l.whole();
    await l.canary.ensure();
    let n = 1;
    const old = new Date("2020-01-01T00:00:00Z");
    for (const change of [
      () => writeFileSync(join(l.home, "ocr-setup.json"), "other pins"),
      () => writeFileSync(join(l.home, "models", "rec.onnx"), "another model"),
      () => (writeFileSync(join(l.home, "bin", "python"), "y"), utimesSync(join(l.home, "bin", "python"), old, old)),
      () => mkdirSync(join(l.packages, "numpy-9.dist-info")),
      () => writeFileSync(join(l.scripts, "ocr_rapid.py"), "other script"),
    ]) {
      change();
      await l.canary.ensure();
      expect(l.calls(), `change ${n}`).toBe((n += 1));
    }
    l.short();
    writeFileSync(join(l.home, "models", "det.onnx"), "one more");
    expect((await l.canary.ensure()).ok).toBe(false);
  });
});

/**
 * A worker as googlong's behaves where it matters here: it reads scan after scan with the OCR it was told of, and at SIGTERM uploads the part it is filling. `log` holds what it did.
 */
function worker(over: Partial<SupervisorDeps>, ocrCommand: string | null = "/path/to/scripts/ocr") {
  const dir = folder();
  const log = join(dir, "log");
  writeFileSync(log, "");
  // The supervisor takes the folder above `lib/archive/` as the child's working folder.
  mkdirSync(join(dir, "lib", "archive"), { recursive: true });
  const script = join(dir, "lib", "archive", "main.mjs");
  writeFileSync(
    script,
    `import { appendFileSync, existsSync, writeSync } from "node:fs";
const say = (w) => appendFileSync(${JSON.stringify(log)}, w + "\\n");
const ocr = process.env.ONEBROWSER_OCR;
say(ocr ? "started with ocr" : "started without");
const end = (w) => { say(w); writeSync(3, JSON.stringify({ end: "claimed", report: { parts: 1 } }) + "\\n"); process.exit(0); };
process.on("SIGTERM", () => end("uploaded the part being filled"));
setInterval(() => { if (ocr) say("read a scan"); if (existsSync(${JSON.stringify(join(dir, "finish"))})) end("uploaded the last part"); }, 15);
`,
  );
  const events: { type: string; msg: string }[] = [];
  const supervisor = new ChildSupervisor({
    archive: { pausedUntil: () => 0, pauseReason: () => null, ask: async () => ({ go: true }), told: () => null } as unknown as SupervisorDeps["archive"],
    settings: () => ({ script, heapMb: 128, env: [], ocrCommand, claimTimeoutMs: 20_000 }),
    secrets: async () => ({}),
    memory: async () => ({ pressure: 1, availablePercent: 60 }),
    quietUntil: () => 0,
    record: (event) => void events.push(event),
    log: pino({ level: "silent" }),
    ...over,
  });
  const did = () => readFileSync(log, "utf8").split("\n").filter(Boolean);
  return { run: () => supervisor.runOne(new AbortController().signal), did, events, finish: () => appendFileSync(join(dir, "finish"), "") };
}

describe("a job that is running when the check fails (card LO1)", () => {
  it("sends none of the text it still had: it is ended at once, not asked to finish; the new child has no OCR", async () => {
    let ok = true;
    const w = worker({ ocrCheck: async () => ({ ok }) });
    const first = w.run();
    await until(() => w.did().includes("read a scan"));
    ok = false;
    const second = w.run();
    expect(await first).toMatchObject({ end: "died", signal: "SIGKILL", reason: expect.stringContaining("the OCR check failed while it was running") });
    await until(() => w.did().includes("started without"));
    const after = w.did().slice(w.did().indexOf("started without"));
    await wait(80);
    expect(w.did().join(" ")).not.toContain("uploaded");
    expect(after).not.toContain("read a scan");
    expect(w.did().at(-1)).toBe("started without");
    w.finish();
    expect(await second).toMatchObject({ end: "claimed" });
    expect(w.did().filter((d) => d.startsWith("uploaded"))).toEqual(["uploaded the last part"]);
    expect(w.events.map((e) => e.type)).toEqual(["home_archive.child_died"]);
  }, 30_000);

  it("a job that was not told of the OCR goes on", async () => {
    let ok = false;
    const w = worker({ ocrCheck: async () => ({ ok }) });
    const first = w.run();
    await until(() => w.did().includes("started without"));
    const second = w.run();
    await until(() => w.did().length === 2);
    ok = true;
    w.finish();
    expect([(await first).end, (await second).end]).toEqual(["claimed", "claimed"]);
    expect(w.events).toEqual([]);
  }, 30_000);

  it("one whose own check passed but which has not started yet is not told of the OCR either", async () => {
    let checks = 0;
    let release!: () => void;
    const held = new Promise<void>((done) => (release = done));
    let secrets = 0;
    const w = worker({
      ocrCheck: async () => ({ ok: (checks += 1) === 1 }),
      secrets: async () => {
        if ((secrets += 1) === 1) await held;
        return {};
      },
    });
    const first = w.run();
    await until(() => secrets === 1);
    const second = w.run();
    await until(() => w.did().length === 1);
    release();
    await until(() => w.did().length === 2);
    expect(w.did()).toEqual(["started without", "started without"]);
    w.finish();
    await Promise.all([first, second]);
  }, 30_000);
});
