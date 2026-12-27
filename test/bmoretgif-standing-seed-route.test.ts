/**
 * The standing seed's route (plan 4cb5e7e): the manager's dry run and write of worker two's seedStandingRecord, behind
 * the token, for a PDF the archive holds, never while a make runs. The seed here is a fake that records its calls.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pino } from "pino";
import { ConfigStore } from "../src/config/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { buildApp } from "../src/api/server.ts";
import { archivePdf, keptTitles } from "../src/api/bmoretgif.ts";
import { BmoretgifRunner } from "../src/bmoretgif/runner.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const TOKEN = "test-token-examplesssssssssssssssss";
const bearer = { authorization: `Bearer ${TOKEN}` };

let dir: string;
let outside: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bmoretgif-seed-"));
  outside = mkdtempSync(join(tmpdir(), "bmoretgif-seed-out-"));
  mkdirSync(join(dir, "archive"), { recursive: true });
  writeFileSync(join(dir, "archive", "20260327.pdf"), "%PDF-1.7 record");
  writeFileSync(join(dir, "archive", "20260327.txt"), "the text export");
  writeFileSync(join(outside, "elsewhere.pdf"), "%PDF-1.7 elsewhere");
  symlinkSync(join(outside, "elsewhere.pdf"), join(dir, "archive", "linked.pdf"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

async function harness(options: { seed?: boolean; fail?: boolean } = {}) {
  const store = new Store(":memory:");
  const configFile = join(dir, "profiles.yaml");
  writeFileSync(configFile, configYaml());
  const configStore = new ConfigStore(configFile);
  await configStore.load();
  const registry = new Registry({ config: configStore.current.config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const schedule = () => ({ enabled: false, hour: 4, timezone: "America/New_York" });
  let release!: () => void;
  const making = new Promise<void>((resolve) => (release = resolve));
  const runner = new BmoretgifRunner({ registry, schedule, now: () => new Date("2026-11-03T20:00:00-05:00"), assemble: async () => (await making, { counts: {} }) });
  const calls: { pdf: string; write: boolean }[] = [];
  let finish: (() => void) | null = null;
  const app = buildApp({
    logger: pino({ level: "silent" }),
    configStore,
    registry,
    token: TOKEN,
    version: "0.1.0",
    build: "test",
    startedAt: new Date(),
    whois: async () => null,
    bmoretgif: {
      registry,
      runner,
      schedule,
      dir,
      ...(options.seed === false
        ? {}
        : {
            seedStanding: async (pdf: string, { write }: { write: boolean }) => {
              calls.push({ pdf, write });
              if (options.fail) throw new Error("pdftohtml: Syntax Error");
              if (finish === null) await new Promise<void>((resolve) => (finish = resolve));
              return { rows: 56, unread: 0, titlesRead: 55, titlesFailed: 1, linksChecked: 45, alive: 43, dead: 2, placed: 50, inCity: 47, outside: 3, unplaced: 4, written: write ? 47 : 0, found: 0 };
            },
          }),
    },
  });
  await app.ready();
  const seed = (payload: unknown, headers: Record<string, string> = { ...bearer, "content-type": "application/json" }) =>
    app.inject({ method: "POST", url: "/api/bmoretgif/standing-seed", headers, payload: typeof payload === "string" ? payload : JSON.stringify(payload) });
  return { app, store, runner, release, calls, seed, done: () => (finish ? finish() : (finish = () => undefined)) };
}

describe("archivePdf", () => {
  it("is a PDF the archive holds, by its name or its path, and nothing else", () => {
    const real = archivePdf(dir, "20260327.pdf");
    expect(real).toMatch(/archive\/20260327\.pdf$/);
    expect(archivePdf(dir, join(dir, "archive", "20260327.pdf"))).toBe(real);
    expect(archivePdf(dir, "20260327.txt")).toBeNull();
    expect(archivePdf(dir, "missing.pdf")).toBeNull();
    expect(archivePdf(dir, "../archive/../profiles.yaml")).toBeNull();
    expect(archivePdf(dir, join(outside, "elsewhere.pdf"))).toBeNull();
    // A link in the archive pointing out of it.
    expect(archivePdf(dir, "linked.pdf")).toBeNull();
    expect(archivePdf(dir, ".")).toBeNull();
  });
});

describe("keptTitles", () => {
  it("keeps the titles by page in a file of the owner's only, and reads none from a missing or broken one", () => {
    const file = join(dir, "standing", "titles.json");
    const titles = keptTitles(file);
    expect(titles.read()).toEqual(new Map());
    titles.write(new Map([[103, "Sunday Bird Walk"], [83, "Charles Village Chess Club"], [136, null]]));
    expect(titles.read()).toEqual(new Map([[83, "Charles Village Chess Club"], [103, "Sunday Bird Walk"], [136, null]]));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(dir, "standing"))).toEqual(["titles.json"]);
    writeFileSync(file, "{ not json");
    expect(titles.read()).toEqual(new Map());
    writeFileSync(file, JSON.stringify({ "83": "kept", page: "no", "90": 7 }));
    expect(titles.read()).toEqual(new Map([[83, "kept"]]));
  });
});

describe("POST /api/bmoretgif/standing-seed", () => {
  it("runs the dry run and the write, answering the seed's counts and recording each", async () => {
    const h = await harness();
    h.done();
    try {
      const dry = await h.seed({ pdf: "20260327.pdf", write: false });
      expect(dry.statusCode).toBe(200);
      expect(dry.json()).toEqual({ write: false, rows: 56, unread: 0, titlesRead: 55, titlesFailed: 1, linksChecked: 45, alive: 43, dead: 2, placed: 50, inCity: 47, outside: 3, unplaced: 4, written: 0, found: 0 });
      const wrote = await h.seed({ pdf: join(dir, "archive", "20260327.pdf"), write: true });
      expect(wrote.json()).toMatchObject({ write: true, written: 47 });
      expect(h.calls.map((c) => c.write)).toEqual([false, true]);
      expect(h.calls[0]!.pdf).toBe(archivePdf(dir, "20260327.pdf"));
      const events = h.store.recentEvents(10).filter((e) => e.type === "bmoretgif.standing_seeded").map((e) => e.msg);
      expect(events).toEqual(expect.arrayContaining([expect.stringMatching(/^dry run from 20260327\.pdf: 56 rows, .*47 inCity/), expect.stringMatching(/^written from 20260327\.pdf: .*47 written/)]));
    } finally {
      await h.app.close();
    }
  });

  it("is behind the token", async () => {
    const h = await harness();
    try {
      expect((await h.seed({ pdf: "20260327.pdf", write: false }, { "content-type": "application/json" })).statusCode).toBe(401);
      expect(h.calls).toEqual([]);
    } finally {
      await h.app.close();
    }
  });

  it("refuses a body it cannot take and a PDF outside the archive, seeding nothing", async () => {
    const h = await harness();
    try {
      expect((await h.seed("pdf=20260327.pdf", { ...bearer, "content-type": "application/x-www-form-urlencoded" })).statusCode).toBe(415);
      expect((await h.seed({ write: false })).json()).toMatchObject({ error: "bad_request" });
      expect((await h.seed({ pdf: "20260327.pdf" })).json()).toMatchObject({ error: "bad_request", message: expect.stringContaining("dry run") });
      expect((await h.seed({ pdf: "20260327.pdf", write: "yes" })).statusCode).toBe(400);
      for (const pdf of ["linked.pdf", join(outside, "elsewhere.pdf"), "../profiles.yaml", "20260327.txt", "missing.pdf"]) {
        const refused = await h.seed({ pdf, write: false });
        expect(refused.statusCode).toBe(400);
        expect(refused.json()).toMatchObject({ error: "outside_archive" });
      }
      expect(h.calls).toEqual([]);
    } finally {
      await h.app.close();
    }
  });

  it("refuses while a make runs, and a second seed while one runs", async () => {
    const h = await harness();
    try {
      void h.runner.run("assemble", {});
      expect(h.runner.status.running).toBe(true);
      const refused = await h.seed({ pdf: "20260327.pdf", write: true });
      expect(refused.statusCode).toBe(409);
      expect(refused.json()).toMatchObject({ error: "running" });
      h.release();
      while (h.runner.status.running) await new Promise((resolve) => setTimeout(resolve, 5));

      const first = h.seed({ pdf: "20260327.pdf", write: false });
      while (h.calls.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
      const second = await h.seed({ pdf: "20260327.pdf", write: true });
      expect(second.statusCode).toBe(409);
      expect(second.json()).toMatchObject({ error: "seeding" });
      h.done();
      expect((await first).statusCode).toBe(200);
      expect(h.calls.map((c) => c.write)).toEqual([false]);
      // Free again once it answered.
      expect((await h.seed({ pdf: "20260327.pdf", write: false })).statusCode).toBe(200);
    } finally {
      await h.app.close();
    }
  });

  it("answers 502 with the seed's failure, recorded, and 503 when no seed is wired", async () => {
    const failing = await harness({ fail: true });
    try {
      const failed = await failing.seed({ pdf: "20260327.pdf", write: false });
      expect(failed.statusCode).toBe(502);
      expect(failed.json()).toEqual({ error: "seed_failed", message: "pdftohtml: Syntax Error" });
      expect(failing.store.recentEvents(10).some((e) => e.type === "bmoretgif.failed" && e.msg === "standing seed (dry run): pdftohtml: Syntax Error")).toBe(true);
      // The failure freed it.
      expect((await failing.seed({ pdf: "20260327.pdf", write: false })).statusCode).toBe(502);
    } finally {
      await failing.app.close();
    }
    const bare = await harness({ seed: false });
    try {
      expect((await bare.seed({ pdf: "20260327.pdf", write: false })).json()).toMatchObject({ error: "no_seed" });
    } finally {
      await bare.app.close();
    }
  });
});
