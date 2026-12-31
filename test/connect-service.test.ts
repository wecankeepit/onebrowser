/**
 * "Connect" and "Disconnect" (src/seats/bridge/connect.ts), and what a connected computer lends: answers alone, unless `programs.cloud_may_use_tools` says more.
 */
import Fastify from "fastify";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerBridgeRoutes, type ServiceSettings } from "../src/api/bridge.ts";
import { Presses, type Question } from "../src/api/press.ts";
import { ASK_ORDER } from "../src/ask/order.ts";
import { buildCatalog } from "../src/programs/catalog.ts";
import { claudeAdapter } from "../src/programs/claude-code.ts";
import { answersCatalog, AskService, type AskDeps } from "../src/ask/index.ts";
import { firstConfigText } from "../src/config/first.ts";
import { parseConfig } from "../src/config/load.ts";
import { withoutService, withService, writeService, writeWithoutService } from "../src/config/set-owner.ts";
import { ConfigStore } from "../src/config/store.ts";
import { Kept } from "../src/programs/keep.ts";
import type { SurfaceHeartbeat } from "../src/programs/service.ts";
import { type ProgramRequest, renderInput, type Surface, type TurnResult } from "../src/programs/types.ts";
import { PAIRED_SERVICE, readService, type ServiceConfig } from "../src/seats/bridge/connect.ts";
import type { Bridge } from "../src/seats/bridge/index.ts";
import { FROM_THE_PAGE, injectAsOnPort, ONE_ACCOUNT } from "./helpers/own-page.ts";

const KEY = "MADEUP-web-key-0123456789";
const SERVICE: ServiceConfig = { project_id: "demo-service", api_key: KEY, storage_bucket: "demo-service.example.test" };
const PUBLISHED = { projectId: SERVICE.project_id, apiKey: KEY, storageBucket: SERVICE.storage_bucket, authDomain: "x", appId: "y" };

describe("the service's own public configuration", () => {
  const answering = (body: unknown, status = 200) => {
    const asked: string[] = [];
    return { asked, fetcher: (async (url: string) => (asked.push(url), new Response(typeof body === "string" ? body : JSON.stringify(body), { status }))) as unknown as typeof fetch };
  };

  it("is read from its page, and only what the settings take", async () => {
    const { asked, fetcher } = answering(PUBLISHED);
    expect(await readService(PAIRED_SERVICE.page, fetcher)).toEqual(SERVICE);
    expect(await readService("https://own.example.test/", fetcher)).toEqual(SERVICE);
    expect(asked).toEqual(["https://bloomwinnow.com/__/firebase/init.json", "https://own.example.test/__/firebase/init.json"]);
  });

  it("is refused where it isn't one, without its key or address in the error", async () => {
    for (const [body, status] of [["<html>", 200], [null, 200], [{ ...PUBLISHED, projectId: "a/../b" }, 200], [{ ...PUBLISHED, apiKey: `${KEY}&x=` }, 200], [{ projectId: "demo" }, 200], [JSON.stringify(PUBLISHED) + " ".repeat(30_000), 200], [PUBLISHED, 404]] as const) {
      const error = await readService("https://own.example.test", answering(body, status).fetcher).then(() => null, (e: Error) => e);
      expect(error, JSON.stringify(body)?.slice(0, 40)).toBeInstanceOf(Error);
      expect(error!.message).not.toMatch(/MADEUP|example/);
    }
  });
});

describe("the settings", () => {
  const FIRST = firstConfigText("linux-1234");

  it("name the service after \"Connect\" and read no web site for it, and are as they were after \"Disconnect\"", () => {
    const connected = withService(FIRST, SERVICE);
    const config = parseConfig(connected);
    expect(config.seats).toMatchObject({ scheduled_readings: false, bridge: { ...SERVICE, take_requests: true } });
    expect(config.programs).not.toHaveProperty("cloud_may_use_tools");
    expect(connected).toContain("# this computer's name");
    expect(parseConfig(withoutService(connected))).toEqual(parseConfig(FIRST));
  });

  it("keep a `seats` block that has more in it", () => {
    const own = `${FIRST}seats:\n  timezone: Europe/Paris\n`;
    const connected = withService(own, SERVICE);
    expect(parseConfig(connected).seats).toMatchObject({ timezone: "Europe/Paris", bridge: { project_id: "demo-service" } });
    expect(parseConfig(withoutService(connected))).toEqual(parseConfig(own));
  });
});

describe("the two buttons", () => {
  let dir: string;
  let store: ConfigStore;
  let disconnected: unknown[];
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "connect-"));
    store = new ConfigStore(join(dir, "profiles.yaml"));
    // A computer without a file, as an installation from the source starts.
    await store.load(() => firstConfigText("linux-1234"));
    disconnected = [];
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const bridge = { status: () => ({ state: "unpaired" }), disconnect: async (config: unknown) => (disconnected.push(config), true) } as unknown as Bridge;
  function serve(over: { read?: () => Promise<ServiceConfig>; here?: boolean; yes?: boolean; remove?: () => Promise<void> } = {}) {
    let read = 0;
    const asked: Question[] = [];
    const service: ServiceSettings = {
      read: () => (read++, (over.read ?? (async () => SERVICE))()),
      write: (found) => writeService(store, found),
      remove: over.remove ?? (() => writeWithoutService(store)),
      current: () => store.current.config.seats?.bridge ?? null,
    };
    const presses = new Presses({ record: () => undefined, token: "MADEUP-token", owner: async () => false, farEnd: ONE_ACCOUNT, window: { able: async () => true, ask: async (question) => (asked.push(question), over.yes ?? true) } });
    const app = Fastify();
    registerBridgeRoutes(app, bridge, async () => over.here ?? true, undefined, (request, question, gone) => presses.press(request, question, gone), service);
    injectAsOnPort(app);
    const post = (path: "connect" | "disconnect", headers: object = FROM_THE_PAGE, payload = "{}", type = "application/json") =>
      app.inject({ method: "POST", url: `/api/seats/bridge/${path}`, headers: { ...headers, authorization: "Bearer MADEUP-token", "content-type": type }, payload });
    return { post, asked, reads: () => read };
  }

  it("connects and disconnects, for the person on this computer's own page", async () => {
    const { post } = serve();
    expect((await post("disconnect")).statusCode).toBe(503);
    expect((await post("connect")).json()).toEqual({ state: "unpaired" });
    expect(statSync(store.file).mode & 0o777).toBe(0o600);
    expect(store.current.config.seats?.bridge).toMatchObject(SERVICE);
    expect((await post("connect")).statusCode).toBe(409);
    expect((await post("disconnect")).json()).toEqual({ disconnected: true, told: true });
    expect(disconnected).toMatchObject([SERVICE]);
    // The file as it was before the press stays beside it, for the owner's eyes alone.
    expect(parseConfig(readFileSync(`${store.file}.before`, "utf8")).seats?.bridge).toMatchObject(SERVICE);
    expect(statSync(`${store.file}.before`).mode & 0o777).toBe(0o600);
    expect(readFileSync(store.file, "utf8")).not.toContain("seats:");
  });

  it("asks nobody and writes nothing for anyone else", async () => {
    for (const [made, args] of [[serve({ here: false }), ["connect"]], [serve(), ["connect", {}]], [serve(), ["connect", FROM_THE_PAGE, "{}", "text/plain"]]] as const) {
      const answer = await (made.post as (...a: unknown[]) => ReturnType<typeof made.post>)(...args);
      expect([403, 415]).toContain(answer.statusCode);
      expect(made.reads()).toBe(0);
    }
    expect(existsSync(store.file)).toBe(false);
  });

  it("leaves the settings alone where the service can't be read, and stays connected where they can't be changed", async () => {
    const failed = await serve({ read: () => readService("https://own.example.test", (async () => new Response("no", { status: 500 })) as unknown as typeof fetch) }).post("connect");
    expect(failed.statusCode).toBe(502);
    expect(existsSync(store.file)).toBe(false);
    await serve().post("connect");
    const kept = await serve({ remove: async () => { throw new Error(`profiles.yaml: ${KEY}`); } }).post("disconnect");
    expect(kept.statusCode).toBe(500);
    expect(kept.body).not.toContain(KEY);
    expect(disconnected).toEqual([]);
    expect(store.current.config.seats?.bridge).toMatchObject(SERVICE);
  });

  it("refuses settings that wouldn't be valid without it, as they are", async () => {
    writeFileSync(store.file, `${withService(firstConfigText("linux-1234"), SERVICE)}`);
    await store.reload();
    expect((await serve().post("disconnect")).statusCode).toBe(200);
  });
});

describe("what a connected computer lends", () => {
  const beat = (why?: string): SurfaceHeartbeat => ({ driver: why ? { ok: false, why } : { ok: true }, allowance: { out: false } }) as SurfaceHeartbeat;
  const good = { ok: true, text: "yes" } as TurnResult;
  function service(beats: Partial<Record<Surface, SurfaceHeartbeat>>, over: { search?: true; instructions?: true } = {}) {
    const programs: AskDeps["programs"] = { surfaces: () => Object.keys(beats) as Surface[], heartbeat: () => beats as Record<string, SurfaceHeartbeat>, hasModel: () => true, ownFile: () => null, turn: async () => good };
    return new AskService({ tried: () => true, proven: () => true, config: () => ({ ...(over.search ? { opencode_search: true } : {}), ...(over.instructions ? { codex_instructions: true } : {}) }), programs });
  }
  const request = (over: Partial<ProgramRequest> = {}): ProgramRequest => ({ requestId: "p1", surface: "claude-code", input: "hello", tools: ["shell", "file reads"], files: [], permission: "bypassPermissions", held: true, answersOnly: true, model: "m-1", ...over }) as unknown as ProgramRequest;
  async function run(ask: AskService, asked: ProgramRequest) {
    const ran: ProgramRequest[] = [];
    return { ran, result: await ask.fromCloud(asked, async (r) => (ran.push(r), good)) };
  }

  it("is the web and no more, whatever the request asks for", async () => {
    const { ran } = await run(service({ "claude-code": beat() }), request());
    expect(ran).toHaveLength(1);
    expect(ran[0]).toMatchObject({ tools: ["web search", "web fetch"], webOnly: {}, files: [], model: "m-1", input: "hello" });
    expect(await ran[0]!.beforeStart!()).toBeNull();
  });

  it("is asked to leave nothing where the request is, and says what stayed where the request looks for it (contract program-seats §37)", async () => {
    const kept = new Kept();
    const { ran } = await run(service({ "claude-code": beat() }), request({ keep: false, kept }));
    expect(ran[0]).toMatchObject({ keep: false });
    expect(ran[0]!.kept).toBe(kept);
  });

  it("is no tool at all where none is asked for", async () => {
    const { ran } = await run(service({ "claude-code": beat() }), request({ tools: ["none"] }));
    expect(ran[0]).toMatchObject({ tools: ["none"], sealed: true });
    expect(ran[0]).not.toHaveProperty("permission");
    expect(ran[0]).not.toHaveProperty("webOnly");
  });

  it("never carries the owner's own instructions file, which they allowed for their own questions", async () => {
    for (const tools of [["web search"], ["none"]]) {
      const { ran } = await run(service({ "claude-code": beat() }, { instructions: true }), request({ tools }));
      expect(ran).toHaveLength(1);
      expect(JSON.stringify(ran[0])).not.toContain("withOwnFile");
    }
  });

  it("is no web site, in the heartbeat or as drivable", () => {
    const main = readFileSync("src/main.ts", "utf8");
    expect(main).toMatch(/webSurfaces: \(running, at\) => \(answersOnly\(\) \? \{\} : webHeartbeat\(/);
    expect(main).toMatch(/drivable: \(stored\) => !answersOnly\(\) && seatDrivable\(stored\)/);
  });

  it("starts nothing for a file, or by a program that isn't asked here", async () => {
    const ask = service({ "claude-code": beat(), hermes: beat(), antigravity: beat(), opencode: beat() });
    expect(ask.cloudSurfaces()).toEqual(["claude-code"]);
    for (const refused of [request({ files: [{}] as never }), request({ surface: "hermes" }), request({ surface: "antigravity" }), request({ surface: "opencode" })]) {
      const { ran, result } = await run(ask, refused);
      expect(ran).toEqual([]);
      expect(result.ok).toBe(false);
    }
    expect(service({ opencode: beat() }, { search: true }).cloudSurfaces()).toEqual(["opencode"]);
  });

  it("is published so: the web or nothing, no file and no level", () => {
    const doc = { site: "claude-code" as Surface, tools: ["shell", "file reads", "web search", "web fetch", "none", "mcp:notes"].map((label) => ({ label })), permissions: ["plan", "bypassPermissions"], takes: { files: true }, models: [1] };
    expect(answersCatalog(doc)).toEqual({ site: "claude-code", tools: [{ label: "web search" }, { label: "web fetch" }, { label: "none" }], permissions: [], models: [1] });
    // Codex's own words speak of the shell an ordinary turn keeps; held as here it has none.
    const codex = answersCatalog(buildCatalog("codex", { parallel: 1, readAt: new Date(0), codexHome: "/nowhere", mcpNames: [] }));
    expect(codex.tools.map((t) => t.label)).toEqual(["web search", "none"]);
    for (const tool of codex.tools) expect(tool.does).toMatch(/no shell/);
  });

  it("is no command either: a question that is one, as it came, starts Claude Code with its commands off", async () => {
    for (const tools of [["web search"], ["none"]]) {
      const { ran } = await run(service({ "claude-code": beat() }), request({ tools, input: [{ role: "user", content: "/config a=b" }] }));
      expect(renderInput(ran[0]!.input)).toBe("/config a=b");
      expect(claudeAdapter.argv({ ...ran[0]!, folder: "/x" } as never)).toContain("--disable-slash-commands");
    }
  });

  it("has for each program a proof that a question's text alone opens no file here", () => {
    const proof: Record<string, boolean> = {
      // Its own switch against reading what an @ names, in every start.
      "claude-code": (claudeAdapter.fixedEnv?.({ webOnly: {} } as never) ?? {})["CLAUDE_CODE_DISABLE_ATTACHMENTS"] === "1",
      // The system refuses it every file but its own; without that it isn't asked at all.
      codex: ASK_ORDER.some((row) => row.surface === "codex" && row.boxed === true && row.unproven !== undefined),
      // Each version is tried with an @ in the question first (test/opencode-look-nu11.test.ts), and isn't asked until it passed.
      opencode: ASK_ORDER.some((row) => row.surface === "opencode" && row.looked === true && row.unproven !== undefined),
    };
    for (const row of ASK_ORDER) expect(proof[row.surface], row.surface).toBe(true);
  });
});
