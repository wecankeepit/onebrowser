/**
 * Program seats, commit 4 (plan 09565ab): bloomwinnow's requests for a program surface, the catalog documents and the
 * heartbeat's `surfaces`, with fakes for the program and for Firestore. No real program, no network, no account.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { buildCatalog } from "../src/programs/catalog.ts";
import { isProgramDocument } from "../src/programs/ids.ts";
import { BridgeError } from "../src/seats/bridge/auth.ts";
import { ANSWER_CEILING_BYTES, programRequestFrom, ProgramRequests, MAX_DEADLINE_MS, SKIP_LEVELS } from "../src/programs/requests.ts";
import { FOLDER_STAYS } from "../src/programs/keep.ts";
import { ProgramService } from "../src/programs/service.ts";
import type { ProgramRequest, TurnResult } from "../src/programs/types.ts";
import { Store } from "../src/store/index.ts";
import { configYaml } from "./helpers.ts";
import { makeFake } from "./programs-fake.ts";

const NOW = Date.parse("2026-12-06T16:00:00Z");
const body = (over: Record<string, unknown> = {}) => ({ site: "claude-code", model: "claude-opus-5-5", effort: "high", permissions: "plan", tools: ["web search"], input: [{ role: "user", content: "hello" }], deadline_ms: NOW + 600_000, ...over });

describe("a program request's body", () => {
  it("is read into a request, the deadline held to its ceiling", () => {
    expect(programRequestFrom(body(), "r1", NOW)).toEqual({ requestId: "r1", surface: "claude-code", model: "claude-opus-5-5", effort: "high", tools: ["web search"], permission: "plan", input: [{ role: "user", content: "hello" }], files: [], deadlineMs: NOW + 600_000 });
    expect(programRequestFrom(body({ deadline_ms: NOW + 99 * 3_600_000 }), "r1", NOW)).toMatchObject({ deadlineMs: NOW + MAX_DEADLINE_MS });
    expect(programRequestFrom({ site: "codex", input: [{ role: "user", content: "x" }] }, "r2", NOW)).toEqual({ requestId: "r2", surface: "codex", tools: [], input: [{ role: "user", content: "x" }], files: [] });
  });

  it("is refused in words when it is not one", () => {
    for (const bad of [null, [], { site: "chatgpt.com", input: [] }, body({ input: [] }), body({ input: [{ role: "bot", content: "x" }] }), body({ tools: "web search" }), body({ model: "" }), body({ deadline_ms: NOW - 1 }), body({ files: [{ n: 1 }] }), body({ files: "x" })]) {
      expect(typeof programRequestFrom(bad, "r", NOW)).toBe("string");
    }
  });

  it("is told from a web seat's by its site", () => {
    expect(isProgramDocument({ route: "seat", body: { site: "codex" } })).toBe(true);
    expect(isProgramDocument({ route: "seat", body: { site: "claude.ai" } })).toBe(false);
    expect(isProgramDocument({ route: "seat" })).toBe(false);
  });
});

/** A Firestore with the three calls a request poll makes. */
class FakeStore {
  docs = new Map<string, { data: Record<string, unknown>; updateTime: string }>();
  writes: { path: string; data: Record<string, unknown>; options: Record<string, unknown> }[] = [];
  wheres: number[] = [];
  /** A refusal to throw for a write, as Firestore's answer to it. */
  refuse?: (data: Record<string, unknown>) => Error | undefined;
  open(id: string, data: Record<string, unknown>) {
    this.docs.set(`users/o/bridge/v1/requests/${id}`, { data: { status: "open", ...data }, updateTime: "t0" });
  }
  async where(_parent: string, _collection: string, field: string, value: unknown, limit: number) {
    this.wheres.push(limit);
    return [...this.docs.entries()].filter(([, d]) => d.data[field] === value).map(([path, d]) => ({ path, data: d.data, updateTime: d.updateTime }));
  }
  async get(path: string) {
    const d = this.docs.get(path);
    return d ? { path, data: d.data, updateTime: d.updateTime } : null;
  }
  async patch(path: string, data: Record<string, unknown>, options: Record<string, unknown> = {}) {
    this.writes.push({ path, data, options });
    const refused = this.refuse?.(data);
    if (refused) throw refused;
    const d = this.docs.get(path);
    if (options["updateTime"] && d?.updateTime !== options["updateTime"]) return null;
    this.docs.set(path, { data: { ...(d?.data ?? {}), ...data }, updateTime: `u${this.writes.length}` });
    return { path, data, updateTime: `u${this.writes.length}` };
  }
}

function listening(turn: (r: ProgramRequest) => Promise<TurnResult>, over: { surfaces?: string[]; max?: number; upload?: (id: string, n: number, f: { mime: string; data: Buffer }) => Promise<string>; maySkip?: boolean; answersOnly?: boolean } = {}) {
  const store = new FakeStore();
  const events: { level: string; type: string; msg: string }[] = [];
  const timers: (() => void)[] = [];
  const asked: ProgramRequest[] = [];
  const requests = new ProgramRequests({
    session: () => ({ store: store as never, owner: "o" }),
    taking: () => true,
    surfaces: () => over.surfaces ?? ["claude-code", "codex"],
    maxInFlight: () => over.max ?? 6,
    turn: async (r) => (asked.push(r), turn(r)),
    ...(over.upload ? { upload: over.upload } : {}),
    ...(over.maySkip === undefined ? {} : { maySkipPermissions: () => over.maySkip! }),
    ...(over.answersOnly === undefined ? {} : { answersOnly: () => over.answersOnly!, lentTools: ["web search", "web fetch"] }),
    record: (e) => events.push(e),
    now: () => NOW,
    setTimeout: (fn) => (timers.push(fn), {}),
    sleep: async () => undefined,
  });
  const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  };
  return { store, events, requests, asked, settle, timers };
}
const okResult = (over: Partial<Extract<TurnResult, { ok: true }>> = {}): TurnResult => ({ ok: true, text: "an answer", finish: "stop", by: { surface: "claude-code", model: "claude-opus-5-5", effort: "high", tools: [], permissions: "plan" }, usage: { inputTokens: 1 }, trace: [{ n: 1, kind: "message", bytes: 9 }], artifacts: [], cleanup: () => undefined, ...over });
const REQ = "users/o/bridge/v1/requests";

describe("taking program requests", () => {
  it("claims a program document, runs it, and writes done with the program's own answer, leaving a web seat's document alone", async () => {
    const t = listening(async () => okResult());
    t.store.open("w1", { route: "seat", body: { site: "claude.ai", input: [] } });
    t.store.open("p1", { route: "seat", body: body() });
    await t.requests.poll();
    await t.settle();
    expect(t.asked).toHaveLength(1);
    expect(t.asked[0]).toMatchObject({ requestId: "p1", surface: "claude-code", permission: "plan", model: "claude-opus-5-5" });
    const take = t.store.writes.find((w) => w.path === `${REQ}/p1` && w.data["status"] === "working")!;
    expect(take.options["updateTime"]).toBe("t0");
    const done = t.store.docs.get(`${REQ}/p1`)!.data;
    expect(done["status"]).toBe("done");
    expect(done["response"]).toEqual({ text: "an answer", by: { surface: "claude-code", model: "claude-opus-5-5", effort: "high", tools: [], permissions: "plan" }, artifacts: [], usage: { inputTokens: 1 }, trace: [{ n: 1, kind: "message", bytes: 9 }], finish: "stop" });
    expect(t.store.docs.get(`${REQ}/w1`)!.data["status"]).toBe("open");
    expect(t.store.wheres).toEqual([20]);
  });

  it("answers an unparseable body invalid, without a turn", async () => {
    const t = listening(async () => okResult());
    t.store.open("p1", { route: "seat", body: body({ input: [] }) });
    await t.requests.poll();
    await t.settle();
    expect(t.asked).toEqual([]);
    expect(t.store.docs.get(`${REQ}/p1`)!.data).toMatchObject({ status: "error", error: { code: "invalid" } });
  });

  it("writes the plan's limit as unavailable with kind allowance and until", async () => {
    const t = listening(async () => ({ ok: false, error: "unavailable", kind: "allowance", detail: "the plan's usage limit is reached", until: "2026-12-06T21:00:00.000Z", trace: [], by: null }));
    t.store.open("p1", { route: "seat", body: body() });
    await t.requests.poll();
    await t.settle();
    expect(t.store.docs.get(`${REQ}/p1`)!.data["error"]).toEqual({ code: "unavailable", message: "the plan's usage limit is reached", detail: { kind: "allowance", until: "2026-12-06T21:00:00.000Z", line: "the plan's usage limit is reached" } });
  });

  it("writes auth_required, and busy with its retryAfter", async () => {
    const t = listening(async (r) => (r.requestId === "a" ? { ok: false, error: "auth_required", detail: "not signed in", trace: [], by: null } : { ok: false, error: "unavailable", kind: "busy", detail: "memory", retryAfterSec: 60, trace: [], by: null }));
    t.store.open("a", { route: "seat", body: body() });
    t.store.open("b", { route: "seat", body: body() });
    await t.requests.poll();
    await t.settle();
    expect(t.store.docs.get(`${REQ}/a`)!.data["error"]).toMatchObject({ code: "auth_required" });
    expect(t.store.docs.get(`${REQ}/b`)!.data["error"]).toMatchObject({ code: "unavailable", retryAfter: 60, detail: { kind: "busy" } });
  });

  it("takes only as many as it may hold, and leaves a surface that is off", async () => {
    const hold: (() => void)[] = [];
    const t = listening(() => new Promise<TurnResult>((resolve) => hold.push(() => resolve(okResult()))), { max: 2, surfaces: ["claude-code"] });
    for (const id of ["a", "b", "c"]) t.store.open(id, { route: "seat", body: body() });
    t.store.open("x", { route: "seat", body: body({ site: "codex" }) });
    await t.requests.poll();
    await t.settle();
    expect(t.asked.map((r) => r.requestId)).toEqual(["a", "b"]);
    expect(t.requests.inFlight).toBe(2);
    expect(t.store.docs.get(`${REQ}/c`)!.data["status"]).toBe("open");
    expect(t.store.docs.get(`${REQ}/x`)!.data["status"]).toBe("open");
    hold.forEach((f) => f());
    await t.settle();
    expect(t.requests.inFlight).toBe(0);
    await t.requests.poll();
    await t.settle();
    expect(t.asked.map((r) => r.requestId)).toEqual(["a", "b", "c"]);
  });

  it("uploads each artifact before done, gives it its object's name, and cleans the folder up whatever happens", async () => {
    const dir = mkdtempSync(join(tmpdir(), "prog-art-"));
    writeFileSync(join(dir, "a.md"), "# a");
    writeFileSync(join(dir, "b.md"), "# b");
    let cleaned = 0;
    const uploads: string[] = [];
    const t = listening(
      async () => okResult({ artifacts: [{ name: "a.md", mime: "text/markdown", bytes: 3, sha256: "h1", file: join(dir, "a.md") }, { name: "b.md", mime: "text/markdown", bytes: 3, sha256: "h2", file: join(dir, "b.md") }], cleanup: () => void cleaned++ }),
      { upload: async (id, n, f) => (uploads.push(`${id}/${n}/${f.data.toString()}`), n === 2 ? Promise.reject(new Error("x")) : `bridge-inbox/o/${id}/${n}`) },
    );
    t.store.open("p1", { route: "seat", body: body() });
    await t.requests.poll();
    await t.settle();
    expect(uploads).toEqual(["p1/1/# a", "p1/2/# b"]);
    expect((t.store.docs.get(`${REQ}/p1`)!.data["response"] as { artifacts: unknown[] }).artifacts).toEqual([
      { name: "a.md", mime: "text/markdown", bytes: 3, sha256: "h1", path: "bridge-inbox/o/p1/1" },
      { name: "b.md", mime: "text/markdown", bytes: 3, sha256: "h2" },
    ]);
    expect(cleaned).toBe(1);
  });

  describe("an answer too large for the request document (contract program-seats §18)", () => {
    const trace = (n: number) => Array.from({ length: n }, (_, i) => ({ n: i + 1, kind: "tool_use" as const, name: "shell", summary: "x".repeat(160) }));

    it("drops the trace, and keeps its count, when that brings the answer under the ceiling", async () => {
      const t = listening(async () => okResult({ text: "a".repeat(ANSWER_CEILING_BYTES - 2_000), trace: trace(500) }));
      t.store.open("p1", { route: "seat", body: body() });
      await t.requests.poll();
      await t.settle();
      const doc = t.store.docs.get(`${REQ}/p1`)!.data;
      expect(doc["status"]).toBe("done");
      expect(doc["response"]).toMatchObject({ trace: [], traceCount: 500 });
      expect(Buffer.byteLength(JSON.stringify(doc["response"]))).toBeLessThanOrEqual(ANSWER_CEILING_BYTES);
    });

    it("measures bytes, not characters: 400,000 three-byte characters are too large", async () => {
      const t = listening(async () => okResult({ text: "世".repeat(400_000) }));
      t.store.open("p1", { route: "seat", body: body() });
      await t.requests.poll();
      await t.settle();
      const doc = t.store.docs.get(`${REQ}/p1`)!.data;
      expect(doc["status"]).toBe("error");
      expect(doc["error"]).toMatchObject({ code: "unavailable", detail: { kind: "too_large" } });
      expect((doc["error"] as { detail: { bytes: number } }).detail.bytes).toBeGreaterThan(1_200_000);
      expect((doc["error"] as { message: string }).message).toContain("the response ceiling is 900000 bytes");
      expect(t.store.writes.filter((w) => w.data["status"] === "done")).toEqual([]);
      expect(t.events.some((e) => e.type === "bridge.request_too_large")).toBe(true);
    });

    it("never leaves the request working when the write itself is refused: a size 400 becomes too_large, at once", async () => {
      const t = listening(async () => okResult({ text: "a".repeat(600_000) }));
      t.store.open("p1", { route: "seat", body: body({ input: [{ role: "user", content: "b".repeat(480_000) }] }) });
      t.store.refuse = (data) => (data["status"] === "done" ? new BridgeError("firestore", 400, "INVALID_ARGUMENT") : undefined);
      await t.requests.poll();
      await t.settle();
      const doc = t.store.docs.get(`${REQ}/p1`)!.data;
      expect(doc["status"]).toBe("error");
      expect(doc["error"]).toMatchObject({ code: "unavailable", detail: { kind: "too_large" } });
      expect(t.store.writes.filter((w) => w.data["status"] === "done")).toHaveLength(1);
    });

    it("answers a refused write that is no size problem as unavailable/crash", async () => {
      const t = listening(async () => okResult());
      t.store.open("p1", { route: "seat", body: body() });
      t.store.refuse = (data) => (data["status"] === "done" ? new BridgeError("firestore", 400, "INVALID_ARGUMENT") : undefined);
      await t.requests.poll();
      await t.settle();
      expect(t.store.docs.get(`${REQ}/p1`)!.data).toMatchObject({ status: "error", error: { code: "unavailable", detail: { kind: "crash" } } });
    });

    it("still tries a transient refusal five times and then reports it unwritten", async () => {
      const t = listening(async () => okResult());
      t.store.open("p1", { route: "seat", body: body() });
      t.store.refuse = (data) => (data["status"] === "done" ? new BridgeError("firestore", 503, "UNAVAILABLE") : undefined);
      await t.requests.poll();
      await t.settle();
      expect(t.store.writes.filter((w) => w.data["status"] === "done")).toHaveLength(5);
      expect(t.store.docs.get(`${REQ}/p1`)!.data["status"]).toBe("working");
      expect(t.events.some((e) => e.type === "bridge.request_unwritten")).toBe(true);
    });
  });

  it("stops writing when the request was cancelled meanwhile, and still cleans up", async () => {
    let cleaned = 0;
    const t = listening(async (r) => {
      t.store.docs.get(`${REQ}/p1`)!.data["status"] = "cancelled";
      // The watch reads the document every ten seconds; the turn sees `cancelled` the way the runner polls it.
      for (const fn of t.timers.splice(0)) fn();
      await t.settle();
      expect(r.cancelled?.()).toBe(true);
      return okResult({ cleanup: () => void cleaned++ });
    });
    t.store.open("p1", { route: "seat", body: body() });
    await t.requests.poll();
    await t.settle();
    expect(cleaned).toBe(1);
    expect(t.store.docs.get(`${REQ}/p1`)!.data["status"]).toBe("cancelled");
    expect(t.events.some((e) => e.type === "bridge.request_closed")).toBe(true);
  });

  it("takes nothing when taking is off or no surface is on", async () => {
    const off = new ProgramRequests({ session: () => ({ store: new FakeStore() as never, owner: "o" }), taking: () => false, surfaces: () => ["codex"], maxInFlight: () => 1, turn: async () => okResult(), record: () => {} });
    await off.poll();
    const none = listening(async () => okResult(), { surfaces: [] });
    none.store.open("p1", { route: "seat", body: body() });
    await none.requests.poll();
    expect(none.store.wheres).toEqual([]);
  });
});

describe("the program service", () => {
  function service(programs: string | null, options: { executable?: (p: string) => boolean } = {}) {
    const home = mkdtempSync(join(tmpdir(), "prog-home-"));
    const store = new Store(":memory:");
    const events: { type: string; msg: string }[] = [];
    const fake = makeFake("fake-svc");
    const config = parseConfig(`${configYaml()}${programs ?? ""}`).programs;
    const svc = new ProgramService({ config: () => config, store, root: join(home, "program-work"), env: () => ({ PATH: process.env["PATH"], HOME: home, CODEX_HOME: join(home, ".codex") }), home, record: (e) => events.push(e), ...(options.executable ? { executable: options.executable } : {}) });
    return { svc, store, home, events, fake };
  }
  const ON = (extra = "") => `\nprograms:\n  enabled: true\n${extra}`;

  it("publishes only the levels a request from the cloud can use, and every level with the setting (card OS1)", () => {
    const listed = (extra: string) => {
      const { svc } = service(ON(extra), { executable: () => true });
      return { all: svc.catalog("codex")!.permissions, published: svc.catalogs().find((d) => d.site === "codex")!.permissions };
    };
    const held = listed("");
    expect(held.all).toEqual(["read-only", "workspace-write", "approve-for-me", "danger-full-access", "bypass"]);
    expect(held.published).toEqual(["read-only", "workspace-write", "approve-for-me"]);
    const open = listed("  cloud_may_skip_permissions: true\n");
    expect(open.published).toEqual(open.all);
  });

  it("does nothing, reads nothing and publishes nothing while programs are off", () => {
    for (const none of [null, "\nprograms:\n  enabled: false\n"]) {
      const { svc } = service(none);
      expect(svc.surfaces()).toEqual([]);
      expect(svc.catalogs()).toEqual([]);
      expect(svc.heartbeat()).toEqual({});
    }
  });

  it("publishes each surface's catalog: models, efforts, tools, permissions, parallel, and an empty levels table", () => {
    const { svc, home } = service(ON());
    mkdirSync(join(home, ".codex"));
    writeFileSync(join(home, ".codex", "models_cache.json"), JSON.stringify({ client_version: "0.179.0", models: [{ slug: "gpt-6-luna", display_name: "GPT-6 Luna", visibility: "list", supported_reasoning_levels: [{ effort: "low" }, { effort: "max" }] }, { slug: "gpt-reserve", visibility: "hide", supported_reasoning_levels: [] }] }));
    writeFileSync(join(home, ".claude.json"), JSON.stringify({ mcpServers: { notes: { command: "node", env: { TOKEN: "mcp-xxxxet-value" } }, "bad name!": {} } }));
    const claude = svc.catalog("claude-code")!;
    expect(claude).toMatchObject({ site: "claude-code", kind: "program", provider: "anthropic", levels: {}, parallel: 2, permissions: ["plan", "manual", "dontAsk", "acceptEdits", "auto", "bypassPermissions"], efforts: ["low", "medium", "high", "xhigh", "max"] });
    expect(claude.tools.map((t) => t.label)).toEqual(["shell", "file edits", "file reads", "web search", "web fetch", "message sessions", "notify phone", "remote runs", "scheduled runs", "design sync", "workflows", "monitors", "none", "mcp:notes"]);
    expect(claude.tools.filter((t) => t.default).map((t) => t.label)).toEqual(["shell", "file edits", "file reads", "web search", "web fetch", "message sessions", "notify phone", "remote runs", "scheduled runs", "design sync", "workflows", "monitors"]);
    expect(claude.tools.every((t) => t.does.length > 0)).toBe(true);
    expect(claude.models.some((m) => m.id === "claude-opus-5-5")).toBe(true);
    const codex = svc.catalog("codex")!;
    expect(codex).toMatchObject({ site: "codex", provider: "openai", models: [{ id: "gpt-6-luna", label: "GPT-6 Luna", efforts: ["low", "max"] }], permissions: ["read-only", "workspace-write", "approve-for-me", "danger-full-access", "bypass"] });
    expect(codex.tools.map((t) => t.label)).toEqual(["web search", "network access", "none"]);
    expect(claude.tools.find((t) => t.label === "none")).toMatchObject({ default: false });
    expect(codex.tools.find((t) => t.label === "none")!.does).toMatch(/read-only/);
    expect(JSON.stringify([claude, codex])).not.toContain("mcp-xxxxet-value");
  });

  it("publishes what a turn takes in as files, in the seats' shape, for the four surfaces measured, hermes audio alone (contract ed966f0, §22)", () => {
    const takes = { kinds: ["image"], count: 20, bytes: 20 * 1024 * 1024, mimes: ["image/png", "image/jpeg"] };
    const at = new Date("2026-12-07T12:00:00Z");
    for (const surface of ["claude-code", "codex", "opencode"] as const) {
      const doc = buildCatalog(surface, { parallel: 2, readAt: at, codexHome: "/x", mcpNames: [] });
      expect(doc.takes).toMatchObject(takes);
      expect(doc.takes).not.toHaveProperty("bytesByKind");
      expect(doc.takes!.note).toContain("our caps");
    }
    // Contract §20: antigravity alone also takes video and audio, 400 MB a file by kind.
    const agy = buildCatalog("antigravity", { parallel: 2, readAt: at, codexHome: "/x", mcpNames: [] });
    expect(agy.takes).toMatchObject({ kinds: ["image", "video", "audio"], bytes: 20 * 1024 * 1024, bytesByKind: { video: 419_430_400, audio: 419_430_400 } });
    expect(agy.takes!.note).toContain("our caps");
    // Cards N3 and H5: hermes publishes audio (the API route, plan 91f3c714), image and video (plan 0174c9d9), heard for audio only.
    expect(buildCatalog("hermes", { parallel: 2, readAt: at, codexHome: "/x", mcpNames: [] }).takes).toMatchObject({ kinds: ["audio", "image", "video"], bytes: 20 * 1024 * 1024, bytesByKind: { audio: 419_430_400, video: 419_430_400 }, mimes: expect.arrayContaining(["image/png", "video/mp4", "audio/mpeg"]), hears: ["audio"] });
    // Cards V4, H4 and D2 (contract §5.8 1.3.40-draft; program-seats §21 addendum, §24): `takes.hears` is antigravity's alone. Audio: program turn 101 got
    // an 11.7 s clip's words back by one read_file. Video: a 10 s mp4 with one spoken sentence and a blank picture, quoted exactly by read_file alone
    // (plan 696949aa, 16 December 2026). No other surface has one.
    expect(agy.takes).toHaveProperty("hears", ["audio", "video"]);
    expect(agy.takes!.note).toContain("a video's sound");
    for (const surface of ["claude-code", "codex", "opencode"] as const) {
      expect(buildCatalog(surface, { parallel: 2, readAt: at, codexHome: "/x", mcpNames: [] }).takes).not.toHaveProperty("hears");
    }
  });

  it("copies the configured levels that hold into the catalog, and says once which do not", () => {
    const levels = (id: string, rows: string) => `  surfaces:\n    ${id}:\n      levels:\n${rows}`;
    const claude = service(ON(levels("claude-code", `        "1": { model: claude-haiku-5-5, effort: low }\n        "5": { model: claude-opus-5-5, effort: max }\n`)));
    expect(claude.svc.catalog("claude-code")!.levels).toEqual({ "1": { model: "claude-haiku-5-5", effort: "low", provider: "anthropic" }, "5": { model: "claude-opus-5-5", effort: "max", provider: "anthropic" } });
    expect(claude.events.filter((e) => e.type === "program.level_unheld")).toEqual([]);
    const codex = service(ON(levels("codex", `        "1": { model: gpt-6-luna, effort: low }\n        "2": { model: gpt-nope, effort: low }\n        "3": { model: gpt-6-luna, effort: ultra }\n`)));
    mkdirSync(join(codex.home, ".codex"));
    writeFileSync(join(codex.home, ".codex", "models_cache.json"), JSON.stringify({ client_version: "0.179.0", models: [{ slug: "gpt-6-luna", display_name: "GPT-6 Luna", visibility: "list", supported_reasoning_levels: [{ effort: "low" }, { effort: "max" }] }] }));
    expect(codex.svc.catalog("codex")!.levels).toEqual({ "1": { model: "gpt-6-luna", effort: "low", provider: "openai" } });
    expect(codex.events.filter((e) => e.type === "program.level_unheld").map((e) => e.msg)).toEqual([expect.stringContaining("levels 2,3 of")]);
  });

  it("keeps opencode and hermes off until a config says on, and lists the models the config gives them (contract §10)", () => {
    expect(service(ON()).svc.surfaces()).toEqual(["claude-code", "codex"]);
    expect(service(ON("  surfaces:\n    opencode:\n      binary: /x/opencode\n")).svc.surfaces()).toEqual(["claude-code", "codex"]);
    const both = service(ON("  surfaces:\n    opencode:\n      enabled: true\n      models:\n        - { id: opencode-go/kimi-k2.6, efforts: [low, high] }\n      levels:\n        \"2\": { model: opencode-go/kimi-k2.6, effort: high }\n    hermes:\n      enabled: true\n      models:\n        - { id: moonshotai/kimi-k2.6, label: Kimi }\n      levels:\n        \"4\": { model: moonshotai/kimi-k2.6, effort: max }\n"), { executable: () => false });
    expect(both.svc.surfaces()).toEqual(["claude-code", "codex", "opencode", "hermes"]);
    expect(both.svc.catalog("opencode")).toMatchObject({ provider: "opencode", models: [{ id: "opencode-go/kimi-k2.6", efforts: ["low", "high"] }], levels: { "2": { model: "opencode-go/kimi-k2.6", effort: "high" } } });
    expect(both.svc.catalog("hermes")).toMatchObject({ provider: "nous", models: [{ id: "moonshotai/kimi-k2.6", label: "Kimi" }], levels: { "4": { model: "moonshotai/kimi-k2.6", effort: "max" } } });
    expect(both.svc.heartbeat()["hermes"]).toEqual({ driver: { ok: false, why: "missing" }, allowance: { out: false } });
    // Card PU6: an effort is a word; which ones a model takes is its own list's to say, so a word we do not know passes the file (the catalog leaves the level out) and a non-word does not.
    expect(() => parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    hermes:\n      levels:\n        "1": { model: moonshotai/kimi-k2.6, effort: huge }\n`)).not.toThrow();
    expect(() => parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    hermes:\n      levels:\n        "1": { model: moonshotai/kimi-k2.6, effort: "Hu ge" }\n`)).toThrow(/no effort/);
  });

  it("takes opencode's default_model only when it is one of the models listed, and for opencode only (contract §16)", () => {
    const cfg = (surface: string, body: string) => `${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    ${surface}:\n${body}`;
    const ok = parseConfig(cfg("opencode", "      enabled: true\n      default_model: opencode-go/a\n      models:\n        - { id: opencode-go/a }\n        - { id: opencode-go/b }\n")).programs;
    expect(ok?.surfaces.opencode?.default_model).toBe("opencode-go/a");
    expect(parseConfig(cfg("opencode", "      enabled: true\n      models:\n        - { id: opencode-go/a }\n")).programs?.surfaces.opencode?.default_model).toBeUndefined();
    expect(() => parseConfig(cfg("opencode", "      default_model: opencode-go/zzz\n      models:\n        - { id: opencode-go/a }\n"))).toThrow(/default_model "opencode-go\/zzz" is not one of opencode's listed models/);
    expect(() => parseConfig(cfg("opencode", "      default_model: opencode-go/a\n"))).toThrow(/is not one of opencode's listed models/);
    expect(() => parseConfig(cfg("codex", "      default_model: gpt-6-luna\n"))).toThrow(/default_model is for opencode only/);
  });

  describe("opencode's signed-out look", () => {
    type Look = NonNullable<ConstructorParameters<typeof ProgramService>[0]["look"]>;
    function opencode(answer: () => { code: number | null; stdout: string; stderr: string }, lineDown?: (from: number, to: number) => boolean) {
      const home = mkdtempSync(join(tmpdir(), "prog-home-"));
      const store = new Store(":memory:");
      const events: { type: string; msg: string }[] = [];
      const fake = makeFake("fake-oc");
      const asked: { args: string[]; env: Record<string, string> }[] = [];
      const look: Look = async (_command, args, options) => {
        asked.push({ args, env: options.env });
        return answer();
      };
      let at = 1_000_000;
      const config = parseConfig(`${configYaml()}${ON(`  surfaces:\n    opencode:\n      enabled: true\n      binary: ${fake.bin}\n      models:\n        - { id: opencode-go/hy4-flash, efforts: [none] }\n`)}`).programs;
      const svc = new ProgramService({ config: () => config, store, root: join(home, "program-work"), env: () => ({ PATH: process.env["PATH"], HOME: home, OPENCODE_API_KEY: "examplel-key-value" }), home, record: (e) => events.push(e), look, ...(lineDown ? { lineDown } : {}), now: () => at, pressure: () => 1 });
      return { svc, store, events, fake, asked, tick: (ms: number) => (at += ms) };
    }
    const request = (): ProgramRequest => ({ requestId: "r", surface: "opencode", model: "opencode-go/hy4-flash", tools: [], input: [{ role: "user", content: "x" }], files: [] });
    // v2.4.3 lists every provider; signed out, the plan's is not among them.
    const OUT = { code: 0, stdout: "opencode/big-pickle\nopencode/gpt-x\n", stderr: "" };

    const goes = (r: ReturnType<typeof opencode>) => r.fake.scenario({ lines: [{ type: "text", part: { text: "ok" } }, { type: "step_finish", part: { reason: "stop", tokens: { input: 1, output: 1 } } }] });

    it("takes signed out from two looks in a row: answers auth_required without starting the program, marks the surface, and says so in the heartbeat (card O1)", async () => {
      const r = opencode(() => OUT);
      goes(r);
      // The first "no" is not taken: the turn goes on, nothing is marked, no event.
      expect(await r.svc.turn(request())).toMatchObject({ ok: true });
      expect(r.fake.runs()).toBe(1);
      expect(r.store.programSurface("opencode")?.signedOut ?? false).toBe(false);
      expect(r.events.filter((e) => e.type === "program.signed_out")).toEqual([]);
      expect(r.svc.heartbeat()["opencode"]!.driver).toEqual({ ok: true });
      // The second, once the failed-look interval has passed, is.
      // The second, once the recheck has passed (card PS1: ten minutes), is.
      r.tick(11 * 60_000);
      const result = await r.svc.turn({ ...request(), requestId: "r2" });
      expect(result).toMatchObject({ ok: false, error: "auth_required" });
      expect(r.fake.runs()).toBe(1);
      expect(r.asked).toHaveLength(2);
      expect(r.store.programSurface("opencode")).toMatchObject({ signedOut: true });
      expect(r.svc.heartbeat()["opencode"]!.driver).toEqual({ ok: false, why: "signed_out" });
      expect(r.events.filter((e) => e.type === "program.signed_out")).toHaveLength(1);
    });

    it("card PS1: a \"signed out\" said while this machine's line was down is no look: nothing is marked and nothing is said, and the next look after the line is back is the first of two again", async () => {
      let down = true;
      const r = opencode(() => OUT, () => down);
      goes(r);
      for (let i = 0; i < 3; i++) {
        expect(await r.svc.turn({ ...request(), requestId: `l${i}` })).toMatchObject({ ok: true });
        r.tick(16_000);
      }
      expect(r.store.programSurface("opencode")?.signedOut ?? false).toBe(false);
      expect(r.events.filter((e) => e.type === "program.signed_out" || e.type === "program.look_failed")).toEqual([]);
      expect(r.svc.looks().find((l) => l.surface === "opencode")).toMatchObject({ looked: true, out: null });
      // The line is back: one "no" is not taken, a second one is.
      down = false;
      expect(await r.svc.turn({ ...request(), requestId: "b1" })).toMatchObject({ ok: true });
      r.tick(11 * 60_000);
      expect(await r.svc.turn({ ...request(), requestId: "b2" })).toMatchObject({ ok: false, error: "auth_required" });
      expect(r.store.programSurface("opencode")).toMatchObject({ signedOut: true });
      expect(r.svc.looks().find((l) => l.surface === "opencode")).toMatchObject({ looked: true, out: expect.any(Number) });
    });

    it("card TH1b: the time of the sign-in look is kept in memory only for a look that answered, not the store's time of the last change", async () => {
      let down = true;
      const r = opencode(() => (down ? OUT : { code: 0, stdout: "opencode-go/hy4-flash\n", stderr: "" }), () => down);
      goes(r);
      expect(r.svc.loginLookedAt("opencode")).toBeNull();
      // Looks that came to nothing (the line was down) are no look.
      expect(await r.svc.turn({ ...request(), requestId: "d1" })).toMatchObject({ ok: true });
      expect(r.svc.loginLookedAt("opencode")).toBeNull();
      // One that answers, with nothing to change in the store, is a look: the store has no row of change, the service has the time.
      down = false;
      r.tick(11 * 60_000);
      expect(await r.svc.turn({ ...request(), requestId: "d2" })).toMatchObject({ ok: true });
      const first = r.svc.loginLookedAt("opencode");
      expect(first).toEqual(expect.any(Number));
      expect(r.store.programSurface("opencode")?.signedOut ?? false).toBe(false);
    });

    it("does not mark a surface signed out for one empty listing between good ones (the 5 s stall of 11 to 15 December)", async () => {
      const answers = [OUT, { code: 0, stdout: "opencode-go/hy4-flash\n", stderr: "" }, { code: 0, stdout: "", stderr: "" }, { code: 0, stdout: "opencode-go/hy4-flash\n", stderr: "" }];
      let n = 0;
      const r = opencode(() => answers[Math.min(n++, answers.length - 1)]!);
      goes(r);
      for (let i = 0; i < 4; i++) {
        r.tick(61_000);
        expect(await r.svc.turn({ ...request(), requestId: `r${i}` })).toMatchObject({ ok: true });
      }
      expect(r.asked).toHaveLength(4);
      expect(r.store.programSurface("opencode")?.signedOut ?? false).toBe(false);
      expect(r.events.filter((e) => e.type === "program.signed_out")).toEqual([]);
    });

    it("marks nothing for empty listings however many in a row, and keeps the heartbeat's driver as it was (card OC1: the line was dead 20:28Z to 20:30Z)", async () => {
      const EMPTY = { code: 0, stdout: "", stderr: "" };
      const r = opencode(() => EMPTY);
      goes(r);
      for (let i = 0; i < 6; i++) {
        expect(await r.svc.turn({ ...request(), requestId: `e${i}` })).toMatchObject({ ok: true });
        expect(r.svc.heartbeat()["opencode"]!.driver).toEqual({ ok: true });
        r.tick(16_000);
      }
      expect(r.asked.length).toBeGreaterThanOrEqual(6);
      expect(r.store.programSurface("opencode")?.signedOut ?? false).toBe(false);
      expect(r.events.filter((e) => e.type === "program.signed_out" || e.type === "program.look_failed")).toEqual([]);
    });

    it("an empty listing does not count as the first of two: one \"no\" with the plan missing, then empties, then another \"no\" past the window is two firsts", async () => {
      const answers = [OUT, { code: 0, stdout: "", stderr: "" }, { code: 0, stdout: "", stderr: "" }, OUT];
      let n = 0;
      const r = opencode(() => answers[Math.min(n++, answers.length - 1)]!);
      goes(r);
      for (let i = 0; i < 4; i++) {
        expect(await r.svc.turn({ ...request(), requestId: `m${i}` })).toMatchObject({ ok: true });
        r.tick(16_000 * (i === 2 ? 3 : 1));
      }
      expect(r.store.programSurface("opencode")?.signedOut ?? false).toBe(false);
    });

    it("a marked surface stays marked through empty listings and is cleared by the first listing that has the plan's provider (the way back)", async () => {
      const answers = [OUT, OUT, { code: 0, stdout: "", stderr: "" }, { code: 0, stdout: "", stderr: "" }, { code: 0, stdout: "opencode-go/hy4-flash\n", stderr: "" }];
      let n = 0;
      const r = opencode(() => answers[Math.min(n++, answers.length - 1)]!);
      goes(r);
      await r.svc.turn(request());
      r.tick(11 * 60_000);
      expect(await r.svc.turn({ ...request(), requestId: "b" })).toMatchObject({ ok: false, error: "auth_required" });
      expect(r.svc.heartbeat()["opencode"]!.driver).toEqual({ ok: false, why: "signed_out" });
      // Two empties (a dead line), looked at by the heartbeat: the mark is neither added to nor lifted (a turn that succeeds would lift it, as it always does).
      const settle = () => new Promise((done) => setTimeout(done, 25));
      r.tick(61_000);
      r.svc.heartbeat();
      await settle();
      r.tick(16_000);
      expect(r.svc.heartbeat()["opencode"]!.driver).toEqual({ ok: false, why: "signed_out" });
      await settle();
      expect(r.asked).toHaveLength(4);
      expect(r.svc.heartbeat()["opencode"]!.driver).toEqual({ ok: false, why: "signed_out" });
      // The line is back and the plan's provider is listed: the mark is cleared.
      r.tick(16_000);
      expect(await r.svc.turn({ ...request(), requestId: "e" })).toMatchObject({ ok: true });
      expect(r.store.programSurface("opencode")).toMatchObject({ signedOut: false });
      expect(r.svc.heartbeat()["opencode"]!.driver).toEqual({ ok: true });
    });

    it("gives the Payments page its marks: the state, since when it changed, and the sign-in command; a program not installed is left out (card O1)", async () => {
      const r = opencode(() => OUT);
      goes(r);
      expect(r.svc.logins()["opencode"]).toEqual({ signedOut: false, signIn: "opencode auth login" });
      await r.svc.turn(request());
      r.tick(11 * 60_000);
      await r.svc.turn({ ...request(), requestId: "r2" });
      const state = r.svc.logins()["opencode"]!;
      expect(state).toEqual({ signedOut: true, since: r.store.programSurface("opencode")!.updatedAt, signIn: "opencode auth login" });
      // A program that is not installed is the heartbeat's to say ("missing"), not a sign-in line.
      expect(service(ON(), { executable: () => false }).svc.logins()).toEqual({});
    });

    it("lets a first \"no\" go stale: two that are far apart are two firsts", async () => {
      const r = opencode(() => OUT);
      goes(r);
      await r.svc.turn(request());
      // The second "no" an hour and a minute later is a first again (card PS1: it must come between ten minutes and an hour after the first).
      r.tick(61 * 60_000);
      expect(await r.svc.turn({ ...request(), requestId: "r2" })).toMatchObject({ ok: true });
      expect(r.store.programSurface("opencode")?.signedOut ?? false).toBe(false);
      r.tick(11 * 60_000);
      expect(await r.svc.turn({ ...request(), requestId: "r3" })).toMatchObject({ ok: false, error: "auth_required" });
    });

    it("counts a look that failed between two \"no\" as neither, and a surface already marked stays marked on a single \"no\"", async () => {
      const answers = [OUT, { code: 139, stdout: "", stderr: "crash" }, OUT, OUT];
      let n = 0;
      const r = opencode(() => answers[Math.min(n++, answers.length - 1)]!);
      goes(r);
      await r.svc.turn(request());
      r.tick(61_000);
      await r.svc.turn({ ...request(), requestId: "r2" });
      expect(r.store.programSurface("opencode")?.signedOut ?? false).toBe(false);
      r.tick(11 * 60_000);
      expect(await r.svc.turn({ ...request(), requestId: "r3" })).toMatchObject({ ok: false, error: "auth_required" });
      expect(r.events.filter((e) => e.type === "program.signed_out")).toHaveLength(1);
      // Marked now: a later single "no" keeps it, no second event; a single "yes" clears it.
      r.tick(61_000);
      expect(await r.svc.turn({ ...request(), requestId: "r4" })).toMatchObject({ ok: false, error: "auth_required" });
      expect(r.events.filter((e) => e.type === "program.signed_out")).toHaveLength(1);
    });

    it("card PS1: a \"no\" before the recheck is the first again, not the second; the second must come ten minutes to an hour after the first, and a \"yes\" between forgets the first", async () => {
      const answers = [OUT, OUT, OUT, { code: 0, stdout: "opencode-go/hy4-flash\n", stderr: "" }, OUT, OUT];
      let n = 0;
      const r = opencode(() => answers[Math.min(n++, answers.length - 1)]!);
      goes(r);
      await r.svc.turn(request());
      r.tick(61_000);
      expect(await r.svc.turn({ ...request(), requestId: "e1" })).toMatchObject({ ok: true });
      r.tick(5 * 60_000);
      expect(await r.svc.turn({ ...request(), requestId: "e2" })).toMatchObject({ ok: true });
      expect(r.store.programSurface("opencode")?.signedOut ?? false).toBe(false);
      // A "yes" in between forgets the first "no".
      r.tick(61_000);
      expect(await r.svc.turn({ ...request(), requestId: "y" })).toMatchObject({ ok: true });
      r.tick(11 * 60_000);
      expect(await r.svc.turn({ ...request(), requestId: "n1" })).toMatchObject({ ok: true });
      r.tick(11 * 60_000);
      expect(await r.svc.turn({ ...request(), requestId: "n2" })).toMatchObject({ ok: false, error: "auth_required" });
      expect(r.events.filter((e) => e.type === "program.signed_out")).toHaveLength(1);
    });

    it("card PS1: while a first \"no\" stands the look is not repeated within the normal minute; a look that came to nothing still is, after 15 seconds", async () => {
      const r = opencode(() => OUT);
      goes(r);
      await r.svc.turn(request());
      expect(r.asked).toHaveLength(1);
      for (const at of [16_000, 16_000, 16_000]) {
        r.tick(at);
        await r.svc.turn({ ...request(), requestId: `q${r.asked.length}` });
      }
      expect(r.asked).toHaveLength(1);
      r.tick(20_000);
      await r.svc.turn({ ...request(), requestId: "next" });
      expect(r.asked).toHaveLength(2);
      expect(r.store.programSurface("opencode")?.signedOut ?? false).toBe(false);
    });

    it("card PS1: the end of a stretch is written once, whether a look or a turn ended it", async () => {
      let signedIn = false;
      const r = opencode(() => (signedIn ? { code: 0, stdout: "opencode-go/hy4-flash\n", stderr: "" } : OUT));
      goes(r);
      await r.svc.turn(request());
      r.tick(11 * 60_000);
      await r.svc.turn({ ...request(), requestId: "o" });
      expect(r.store.programSurface("opencode")).toMatchObject({ signedOut: true });
      expect(r.events.filter((e) => e.type === "program.signed_in")).toEqual([]);
      signedIn = true;
      r.tick(61_000);
      await r.svc.turn({ ...request(), requestId: "i" });
      expect(r.events.filter((e) => e.type === "program.signed_in").map((e) => e.msg)).toEqual(["opencode: signed in again (its plan login is in reach)"]);
    });

    it("looks with the turn's own environment and config, and no key", async () => {
      const r = opencode(() => OUT);
      await r.svc.turn(request());
      expect(r.asked[0]!.args).toEqual(["models", "--standalone"]);
      expect(Object.keys(r.asked[0]!.env)).toEqual(expect.arrayContaining(["OPENCODE_CONFIG_CONTENT", "OPENCODE_DISABLE_SHARE"]));
      expect(Object.keys(r.asked[0]!.env)).not.toContain("OPENCODE_API_KEY");
    });

    it("keeps the look for a minute, then looks again, and clears the mark once the login is there", async () => {
      let signedIn = false;
      const r = opencode(() => (signedIn ? { code: 0, stdout: "opencode-go/hy4-flash\n", stderr: "" } : OUT));
      await r.svc.turn(request());
      await r.svc.turn(request());
      expect(r.asked).toHaveLength(1);
      signedIn = true;
      r.tick(61_000);
      r.fake.scenario({ lines: [{ type: "step_start", part: {} }, { type: "text", part: { text: "hi" } }, { type: "step_finish", part: { reason: "stop", tokens: { input: 1, output: 1 } } }] });
      expect(await r.svc.turn(request())).toMatchObject({ ok: true, text: "hi" });
      expect(r.asked).toHaveLength(2);
      expect(r.store.programSurface("opencode")).toMatchObject({ signedOut: false });
    });

    it("goes on with the turn when the look itself fails, and does not keep that answer", async () => {
      const r = opencode(() => ({ code: 139, stdout: "", stderr: "crash" }));
      r.fake.scenario({ lines: [{ type: "text", part: { text: "ok" } }, { type: "step_finish", part: { reason: "stop" } }] });
      expect(await r.svc.turn(request())).toMatchObject({ ok: true });
      await r.svc.turn({ ...request(), requestId: "r2" });
      expect(r.asked).toHaveLength(1);
      r.tick(16_000);
      await r.svc.turn({ ...request(), requestId: "r3" });
      expect(r.asked).toHaveLength(2);
      expect(r.store.programSurface("opencode")).not.toMatchObject({ signedOut: true });
    });
  });

  it("refuses levels that are not shaped like the surface's, at load", () => {
    const base = (rows: string) => `${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    claude-code:\n      levels:\n${rows}`;
    expect(() => parseConfig(base(`        "1": { model: claude-opus-5-5, effort: low }\n`))).not.toThrow();
    expect(() => parseConfig(base(`        "1": { model: claude-nope, effort: low }\n`))).toThrow(/no model/);
    // Card PU6: an effort is one word; whether the model takes it is its own list's to say (the catalog leaves the level out where it does not).
    expect(() => parseConfig(base(`        "1": { model: claude-opus-5-5, effort: ultra }\n`))).not.toThrow();
    expect(() => parseConfig(base(`        "1": { model: claude-opus-5-5, effort: "ultra high" }\n`))).toThrow(/no effort/);
    expect(() => parseConfig(base(`        "6": { model: claude-opus-5-5, effort: low }\n`))).toThrow();
  });

  it("lists a surface in the heartbeat only once it is in the catalog, with its driver and allowance", () => {
    const { svc, store } = service(ON("  surfaces:\n    codex:\n      enabled: false\n"), { executable: (p) => !p.includes("claude-missing") });
    expect(Object.keys(svc.heartbeat())).toEqual(["claude-code"]);
    expect(svc.heartbeat()["claude-code"]).toEqual({ driver: { ok: true }, allowance: { out: false } });
    store.setProgramSurface({ surface: "claude-code", allowanceOut: true, allowanceUntil: new Date(Date.now() + 3_600_000).toISOString(), signedOut: true });
    expect(svc.heartbeat()["claude-code"]).toEqual({ driver: { ok: false, why: "signed_out" }, allowance: { out: true, until: expect.any(String), untilSaid: true } });
    store.setProgramSurface({ surface: "claude-code", allowanceOut: true, allowanceUntil: new Date(Date.now() - 1000).toISOString(), signedOut: false });
    expect(svc.heartbeat()["claude-code"]!.allowance).toEqual({ out: false });
    store.setProgramSurface({ surface: "claude-code", allowanceOut: true, allowanceUntil: null, signedOut: false });
    expect(svc.heartbeat()["claude-code"]!.allowance).toEqual({ out: true, until: expect.any(String), untilSaid: false });
  });

  it("says a program that is not there is missing, and refuses its turns without starting anything", async () => {
    const { svc } = service(ON(), { executable: () => false });
    expect(svc.heartbeat()["codex"]!.driver).toEqual({ ok: false, why: "missing" });
    const result = await svc.turn({ requestId: "r", surface: "codex", tools: [], input: [{ role: "user", content: "x" }], files: [] });
    expect(result).toMatchObject({ ok: false, error: "unavailable", kind: "crash" });
  });

  it("runs a turn through the fake program, off a surface the config turned off is refused, and start sweeps and fails", async () => {
    const { fake, store, home, events } = service(null);
    fake.scenario({ lines: [{ type: "system", subtype: "init", model: "claude-opus-5-5" }, { type: "result", is_error: false, result: "fine" }] });
    const svc2 = new ProgramService({ config: () => parseConfig(`${configYaml()}${ON(`  surfaces:\n    claude-code:\n      binary: ${fake.bin}\n    codex:\n      enabled: false\n`)}`).programs, store, root: join(home, "pw"), env: () => ({ PATH: process.env["PATH"], HOME: home }), home, record: (e) => events.push(e), pressure: () => 1 });
    const run = await svc2.turn({ requestId: "r", surface: "claude-code", tools: [], input: [{ role: "user", content: "x" }], files: [] });
    expect(run).toMatchObject({ ok: true, text: "fine" });
    if (run.ok) run.cleanup();
    expect(await svc2.turn({ requestId: "r2", surface: "codex", tools: [], input: [{ role: "user", content: "x" }], files: [] })).toMatchObject({ ok: false, error: "invalid" });
    const id = store.startProgramTurn({ requestId: "dead", surface: "codex", model: null, effort: null, tools: [], permission: null, inputChars: 1, filesIn: 0 });
    mkdirSync(join(home, "pw", "turn_dead_x"), { recursive: true });
    svc2.start();
    expect(store.programTurns().find((t) => t.id === id)).toMatchObject({ outcome: "failed" });
    expect(events.some((e) => e.type === "program.swept")).toBe(true);
  });
});

describe("a level that skips permission, asked for from the cloud (card OS1)", () => {
  const asks = Object.entries(SKIP_LEVELS).flatMap(([site, levels]) => levels.map((level) => [site, level] as const));
  const sites = ["claude-code", "codex", "opencode", "hermes", "antigravity"];

  async function ask(site: string, level: string, maySkip?: boolean, extra: Record<string, unknown> = {}) {
    const t = listening(async () => okResult(), { surfaces: sites, ...(maySkip === undefined ? {} : { maySkip }) });
    t.store.open("p1", { route: "seat", body: body({ site, permissions: level, model: undefined, effort: undefined, tools: [], ...extra }) });
    await t.requests.poll();
    await t.settle();
    return { asked: t.asked, doc: t.store.docs.get(`${REQ}/p1`)!.data };
  }

  it("covers these and no others", () => {
    expect(asks).toEqual([["claude-code", "bypassPermissions"], ["codex", "danger-full-access"], ["codex", "bypass"], ["opencode", "auto"], ["hermes", "yolo"], ["antigravity", "auto"]]);
  });

  it.each(asks)("%s %s is refused without the setting, and nothing starts", async (site, level) => {
    for (const maySkip of [undefined, false]) {
      const t = await ask(site, level, maySkip);
      expect(t.asked).toHaveLength(0);
      expect(t.doc["status"]).toBe("error");
      expect(t.doc["error"]).toMatchObject({ code: "invalid", message: expect.stringContaining("programs.cloud_may_skip_permissions") });
    }
  });

  it.each(asks)("%s %s runs as before with the setting", async (site, level) => {
    const t = await ask(site, level, true);
    expect(t.asked).toHaveLength(1);
    expect(t.asked[0]).toMatchObject({ surface: site, permission: level });
  });

  it("marks every other request as held without the setting, and none with it", async () => {
    for (const [site, level] of [["antigravity", "accept-edits"], ["claude-code", "plan"]] as const) {
      expect((await ask(site, level)).asked[0]!.held).toBe(true);
      expect((await ask(site, level, true)).asked[0]!.held).toBeUndefined();
    }
  });

  async function lent(extra: Record<string, unknown>) {
    const t = listening(async () => okResult(), { answersOnly: true, maySkip: true });
    t.store.open("p1", { route: "seat", body: body({ tools: [], permissions: undefined, ...extra }) });
    await t.requests.poll();
    await t.settle();
    return { asked: t.asked, doc: t.store.docs.get(`${REQ}/p1`)!.data };
  }

  it("takes a question where only answers are lent, and marks it so", async () => {
    for (const extra of [{}, { tools: ["web search"] }, { tools: ["none"] }, { permissions: "plan" }]) {
      const t = await lent(extra);
      expect(t.asked).toHaveLength(1);
      expect(t.asked[0]).toMatchObject({ answersOnly: true, held: true });
    }
    expect((await ask("claude-code", "plan")).asked[0]!.answersOnly).toBeUndefined();
  });

  it("answers anything more than a question there with a no that names it and the setting, and starts nothing", async () => {
    const file = { n: 1, name: "a.txt", path: "users/o/a", sha256: "00", bytes: 1 };
    for (const [extra, word] of [[{ tools: ["web search", "shell"] }, '"shell"'], [{ tools: ["file reads"] }, '"file reads"'], [{ tools: ["mcp:notes"] }, '"mcp:notes"'], [{ tools: ["a tool of tomorrow"] }, '"a tool of tomorrow"'], [{ files: [file] }, "carries files"], [{ permissions: "bypassPermissions" }, '"bypassPermissions"']] as const) {
      const t = await lent(extra);
      expect(t.asked).toEqual([]);
      expect(t.doc).toMatchObject({ status: "error", error: { code: "invalid", message: expect.stringContaining(word) } });
      expect((t.doc["error"] as { message: string }).message).toContain("programs.cloud_may_use_tools: true");
    }
  });

  it("ends what is running at the owner's Disconnect, and sends nothing of it", async () => {
    let done: (r: TurnResult) => void = () => undefined;
    let cleaned = false;
    const t = listening(() => new Promise((r) => (done = r)), { answersOnly: true });
    t.store.open("p1", { route: "seat", body: body({ tools: [], permissions: undefined }) });
    await t.requests.poll();
    await t.settle();
    expect(t.asked[0]!.cancelled!()).toBe(false);
    t.requests.end();
    expect(t.asked[0]!.cancelled!()).toBe(true);
    const writes = t.store.writes.length;
    done(okResult({ cleanup: () => (cleaned = true) }));
    await t.settle();
    expect(t.store.writes).toHaveLength(writes);
    expect(cleaned).toBe(true);
  });

  it("starts nothing for a request that was just being taken at Disconnect", async () => {
    const t = listening(async () => okResult(), { answersOnly: true });
    t.store.open("p1", { route: "seat", body: body({ tools: [], permissions: undefined }) });
    let go: () => void = () => undefined;
    const patch = t.store.patch.bind(t.store);
    const held = new Promise<void>((r) => (go = r));
    t.store.patch = async (...args) => (await held, patch(...args));
    await t.requests.poll();
    t.requests.end();
    go();
    await t.settle();
    expect(t.asked).toEqual([]);
    expect(t.store.writes.map((w) => w.data["status"])).toEqual(["working"]);
    expect(t.requests.inFlight).toBe(0);
  });

  it("takes nothing it found by a look that Disconnect came into", async () => {
    const t = listening(async () => okResult(), { answersOnly: true });
    t.store.open("p1", { route: "seat", body: body({ tools: [], permissions: undefined }) });
    const looked = t.requests.poll();
    t.requests.end();
    await looked;
    await t.settle();
    expect(t.asked).toEqual([]);
    expect(t.store.writes).toEqual([]);
  });

  it("leaves the other levels alone, and a level that is another surface's skip word", async () => {
    for (const [site, level] of [["claude-code", "plan"], ["claude-code", "auto"], ["codex", "workspace-write"], ["hermes", "guarded"], ["antigravity", "accept-edits"]] as const) {
      expect((await ask(site, level)).asked).toHaveLength(1);
    }
  });

  it("refuses a list of candidates when the level skips on any one of them", async () => {
    const candidates = [{ site: "claude-code", sub: "a", model: "default" }, { site: "codex", sub: "b", model: "default" }];
    const t = await ask("claude-code", "bypass", undefined, { site: undefined, candidates });
    expect(t.asked).toHaveLength(0);
    expect(t.doc["error"]).toMatchObject({ code: "invalid" });
  });
});

describe("keep: false (contract program-seats §37)", () => {
  const LEFT = { what: "a copy", why: "it couldn't be removed" };
  const answered = async (turn: (r: ProgramRequest) => Promise<TurnResult>, over: Record<string, unknown> = { keep: false }, refuse?: FakeStore["refuse"]) => {
    const t = listening(turn);
    if (refuse) t.store.refuse = refuse;
    t.store.open("p1", { route: "seat", body: body(over) });
    await t.requests.poll();
    await t.settle();
    return { ...t, doc: t.store.docs.get(`${REQ}/p1`)!.data as { status: string; response?: Record<string, unknown>; error?: Record<string, unknown> } };
  };
  const crash: TurnResult = { ok: false, error: "unavailable", kind: "crash", detail: "it broke", trace: [], by: null };

  it("is read where it is false, left out where it is absent, and refused by name for anything else", async () => {
    expect(programRequestFrom(body({ keep: false }), "r1", NOW)).toMatchObject({ keep: false });
    expect(programRequestFrom(body(), "r1", NOW)).not.toHaveProperty("keep");
    for (const keep of [true, null, 0, "false", "", [], {}]) expect(programRequestFrom(body({ keep }), "r1", NOW), JSON.stringify(keep)).toBe("keep must be false, or left out");
    const { asked, doc } = await answered(async () => okResult(), { keep: "no" });
    expect(asked).toEqual([]);
    expect(doc.error).toEqual({ code: "invalid", message: "keep must be false, or left out" });
  });

  it("changes nothing where it is absent: the turn is asked as ever and no answer has a `kept`", async () => {
    const good = await answered(async () => okResult(), {});
    expect(good.asked[0]).not.toHaveProperty("keep");
    expect(good.asked[0]).not.toHaveProperty("kept");
    expect(good.doc.response).not.toHaveProperty("kept");
    expect((await answered(async () => crash, {})).doc.error).not.toHaveProperty("kept");
    expect((await answered(async () => crash, { input: [] })).doc.error).not.toHaveProperty("kept");
  });

  it("says in the answer what stayed, on a good turn and on a failed one, and an empty list where nothing did", async () => {
    expect((await answered(async () => okResult())).doc.response).toMatchObject({ text: "an answer", kept: [] });
    expect((await answered(async (r) => (r.kept!.add(LEFT), okResult()))).doc.response!["kept"]).toEqual([LEFT]);
    expect((await answered(async (r) => (r.kept!.add(LEFT), crash))).doc.error).toMatchObject({ code: "unavailable", kept: [LEFT] });
    // One nobody ran left nothing; without the word its sender would take this for a version that doesn't know the field.
    expect((await answered(async () => okResult(), { keep: false, input: [] })).doc.error).toMatchObject({ code: "invalid", kept: [] });
  });

  it("asks for `kept` only once the turn's files are up and its folder is gone, so that a folder that stays is in it", async () => {
    let given: ProgramRequest | undefined;
    const t = await answered(async (r) => ((given = r), okResult({ cleanup: () => given!.kept!.add(FOLDER_STAYS) })));
    expect(t.doc.response!["kept"]).toEqual([FOLDER_STAYS]);
  });

  it("says it too where the answer is too large, and where its write is refused", async () => {
    const huge = await answered(async (r) => (r.kept!.add(LEFT), okResult({ text: "x".repeat(ANSWER_CEILING_BYTES + 1) })));
    expect(huge.doc.error).toMatchObject({ detail: { kind: "too_large" }, kept: [LEFT] });
    const refused = await answered(async (r) => (r.kept!.add(LEFT), okResult()), { keep: false }, (data) => (data["status"] === "done" ? new BridgeError("refused", 400) : undefined));
    expect(refused.doc.error).toMatchObject({ code: "unavailable", kept: [LEFT] });
  });
});
