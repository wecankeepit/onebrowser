/**
 * Card N2 (contract proposals/multi-node.md §9): `role: programs`, the config that allows it and refuses what it cannot run, the deny-by-default
 * route list, and that with the role absent nothing is as it was. The program-only Bridge's own writes are in bridge-pair.test.ts.
 */
import { pino } from "pino";
import { describe, expect, it } from "vitest";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildApp } from "../src/api/server.ts";
import { PROGRAM_ONLY_ROUTES } from "../src/api/program-only.ts";
import { parseConfig } from "../src/config/load.ts";
import { ConfigStore } from "../src/config/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { Bridge } from "../src/seats/bridge/index.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";
import { scriptEnv } from "./script-env.ts";

const TOKEN = "t".repeat(40);
const BRIDGE = { project_id: "bloomwinnow", api_key: "AIzaXXXX-not-a-real-key-0123456789", storage_bucket: "bloomwinnow.appspot.com" };

/** A role: programs document: no profiles, its own node name, programs on, the bridge configured. */
function programsDoc(mutate: (doc: any) => void = () => {}): string {
  const doc: any = baseConfig();
  delete doc.profiles;
  doc.defaults = { ...(doc.defaults as object) };
  doc.role = "programs";
  doc.node = "box-1";
  doc.programs = { enabled: true, surfaces: { codex: {} } };
  doc.seats = { bridge: BRIDGE };
  mutate(doc);
  return yaml(doc);
}
const problems = (text: string): string[] => {
  try {
    parseConfig(text);
    return [];
  } catch (error) {
    return ((error as { problems?: { path: string; message: string }[] }).problems ?? []).map((p) => `${p.path}: ${p.message}`);
  }
};

describe("role: programs in config (card N2)", () => {
  it("loads with no profile and no anon, a node of its own, and says so in the resolved config", () => {
    const config = parseConfig(programsDoc());
    expect(config.role).toBe("programs");
    expect(config.node).toBe("box-1");
    expect(config.profiles).toEqual([]);
    expect(config.google_search_profile).toBe("");
    expect(problems(programsDoc())).toEqual([]);
  });

  it("refuses what a program-only node cannot run, each by name", () => {
    expect(problems(programsDoc((d) => delete d.node))).toEqual([expect.stringMatching(/^node: the line `node: <this machine's name>` is missing/)]);
    expect(problems(programsDoc((d) => (d.node = "mini")))).toEqual([expect.stringContaining("needs its own node name")]);
    expect(problems(programsDoc((d) => (d.programs = { enabled: false })))).toEqual([expect.stringContaining("programs.enabled")]);
    expect(problems(programsDoc((d) => delete d.programs))).toEqual([expect.stringContaining("programs.enabled")]);
    expect(problems(programsDoc((d) => delete d.seats))).toEqual([expect.stringContaining("seats.bridge")]);
    expect(problems(programsDoc((d) => (d.programs.surfaces.hermes = { enabled: true })))).toEqual([expect.stringContaining("hermes runs only on plan credit")]);
    expect(problems(programsDoc((d) => (d.profiles = baseConfig()["profiles"])))).toEqual([expect.stringContaining("runs no browser")]);
    expect(problems(programsDoc((d) => (d.browse = { enabled: true })))).not.toEqual([]);
    expect(problems(programsDoc((d) => (d.payments = { seal: true })))).toEqual([expect.stringContaining("payments.seal")]);
    expect(problems(programsDoc((d) => (d.payments = { program_limits: true })))).toEqual([]);
    // Card NB1: a list of pages is the pages switch on; an empty one is off.
    expect(problems(programsDoc((d) => (d.payments = { pages: ["nous:billing"] })))).toEqual([expect.stringContaining("payments.pages")]);
    expect(problems(programsDoc((d) => (d.payments = { pages: true })))).toEqual([expect.stringContaining("payments.pages")]);
    expect(problems(programsDoc((d) => (d.payments = { pages: [] })))).toEqual([]);
  });

  it("changes nothing for the whole daemon: the role is absent, the profile rules answer as before", () => {
    const whole = parseConfig(yaml(baseConfig()));
    expect(whole.role).toBeNull();
    expect(whole.node).toBe("mini");
    expect(whole.google_search_profile).toBe("anon");
    // No profile at all: the one message the schema's min(1) gave, and nothing after it.
    const none: any = baseConfig();
    delete none.profiles;
    // Card NU1: no line at all is the first profile, off; an empty list is still refused.
    expect(problems(yaml(none))).toEqual([]);
    none.profiles = [];
    expect(problems(yaml(none))).toEqual(["profiles: at least one profile is required"]);
    // Profiles but no anon: the same rule as before.
    const noAnon: any = baseConfig();
    noAnon.profiles = (noAnon.profiles as { class: string }[]).filter((p) => p.class !== "anon");
    expect(problems(yaml(noAnon))).toEqual([expect.stringContaining("exactly one profile of class anon is required")]);
  });
});

describe("a program-only node's routes: deny by default (card N2)", () => {
  async function app(role: "programs" | undefined) {
    const dir = mkdtempSync(join(tmpdir(), "n2-"));
    const file = join(dir, "profiles.yaml");
    writeFileSync(file, role ? programsDoc() : yaml(baseConfig()));
    const configStore = new ConfigStore(file);
    await configStore.load();
    const store = new Store(":memory:");
    const registry = new Registry({ config: configStore.current.config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const bridge = new Bridge({ config: () => null, file: join(dir, "bridge-auth.json"), record: () => undefined, noteLost: () => undefined });
    const built = buildApp({ logger: pino({ level: "silent" }), configStore, registry, token: TOKEN, version: "0.1.0", build: "test", startedAt: new Date(), bridge, whois: async () => null, ...(role ? { role } : {}) });
    await built.ready();
    return built;
  }
  /** Every route the app registered, as method and path, read back from Fastify's printed radix tree. */
  function routesOf(built: Awaited<ReturnType<typeof app>>): { method: string; path: string }[] {
    const out: { method: string; path: string }[] = [];
    const stack: string[] = [];
    // eslint-disable-next-line no-control-regex
    for (const line of built.printRoutes({ commonPrefix: false }).replace(/\u001b\[[0-9;]*m/g, "").split("\n")) {
      const found = /^((?:[│ ]   )*)[├└]── (\S+)(?: \(([^)]*)\))?/.exec(line);
      if (!found) continue;
      const depth = found[1]!.length / 4;
      stack.length = depth;
      stack[depth] = found[2]!;
      if (!found[3]) continue;
      const path = stack.join("").replace(/\/{2,}/g, "/");
      for (const method of found[3].split(",").map((m) => m.trim())) if (method !== "HEAD" && method !== "OPTIONS") out.push({ method, path });
    }
    return out;
  }
  const concrete = (path: string) => path.replace(/:[A-Za-z]+/g, "x").replace(/\*/g, "x");
  const NOT_HERE = "this node runs programs only";

  it("answers 404 to every other route the app registers, and serves each listed one as before", async () => {
    const built = await app("programs");
    const routes = routesOf(built);
    expect(routes.length).toBeGreaterThan(40);
    const listed: string[] = [];
    for (const { method, path } of routes) {
      const key = `${method} ${path}`;
      const answer = await built.inject({ method: method as "GET", url: concrete(path), headers: { authorization: `Bearer ${TOKEN}` }, ...(method === "POST" ? { payload: {} } : {}) });
      const denied = answer.statusCode === 404 && answer.body.includes(NOT_HERE);
      if (PROGRAM_ONLY_ROUTES.has(key)) {
        listed.push(key);
        expect(denied, key).toBe(false);
      } else {
        expect(denied, key).toBe(true);
      }
    }
    // Every listed route exists in the app (so none is a stale name), and the list is what the manager ruled.
    expect(listed.sort()).toEqual([...PROGRAM_ONLY_ROUTES].sort());
    expect([...PROGRAM_ONLY_ROUTES].sort()).toEqual(["GET /api/events", "GET /api/health", "GET /api/restart-safety", "GET /api/seats/bridge", "GET /api/whoami", "POST /api/seats/bridge/confirm", "POST /api/seats/bridge/pair"]);
    // Still behind the token: a listed route with none is refused as it always was.
    expect((await built.inject({ method: "GET", url: "/api/events" })).statusCode).toBe(401);
    // And the UI, the config, the status, a profile's controls: closed.
    for (const url of ["/", "/ui/", "/api/config", "/api/status", "/api/profiles/anon/start"]) expect((await built.inject({ method: "GET", url, headers: { authorization: `Bearer ${TOKEN}` } })).body, url).toContain(NOT_HERE);
    await built.close();
  });

  it("is not there with the role absent: no route of the whole daemon answers it", async () => {
    const built = await app(undefined);
    for (const { method, path } of routesOf(built)) {
      const answer = await built.inject({ method: method as "GET", url: concrete(path), headers: { authorization: `Bearer ${TOKEN}` }, ...(method === "POST" ? { payload: {} } : {}) });
      expect(answer.body.includes(NOT_HERE), `${method} ${path}`).toBe(false);
    }
    await built.close();
  });
});

describe("src/main-programs.ts beside src/main.ts (card N2)", () => {
  /** The top-level option keys of each `new Name({ … })` in a source file, read from its text: the lines indented four spaces up to the closing `  });`. */
  function optionKeys(source: string, name: string): string[] {
    const lines = source.split("\n");
    const at = lines.findIndex((line) => new RegExp(`new ${name}\\(\\{\\s*$`).test(line));
    if (at < 0) return [];
    const keys: string[] = [];
    for (let i = at + 1; i < lines.length && !/^ {2}\}\)/.test(lines[i]!); i++) {
      const found = /^ {4}([A-Za-z_]\w*)\s*[:,(]/.exec(lines[i]!);
      if (found) keys.push(found[1]!);
    }
    return keys.sort();
  }

  it("builds the program service, the placement, the request queue and the program limits with the same options, so a dependency added to one is added to the other", async () => {
    const { readFileSync } = await import("node:fs");
    const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
    const programs = readFileSync(new URL("../src/main-programs.ts", import.meta.url), "utf8");
    for (const name of ["ProgramService", "Placement", "ProgramRequests", "ProgramLimits"]) {
      const theirs = optionKeys(main, name);
      expect(theirs.length, name).toBeGreaterThan(4);
      // The list `computers` is refused with this role (src/config/load.ts): the computers divide their turns on the shared page, where such a node has no place.
      expect(optionKeys(programs, name), name).toEqual(theirs.filter((key) => key !== "computers"));
    }
    // What `lineDown` asks is fed by the bridge alone: without it a dead line here would never be known.
    for (const text of [main, programs]) expect(text).toMatch(/new Bridge\(\{[^}]*callFailed: \(error\) => registry\.ownLine\.failed\(error\)/);
  });

  it("is loaded by main.ts only through the role's dispatch: the whole daemon never imports it", async () => {
    const { readFileSync } = await import("node:fs");
    const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
    expect(main.match(/main-programs/g)).toHaveLength(2);
    expect(main).toContain('if (snapshot.config.role === "programs") {');
    expect(main).not.toMatch(/^import .*main-programs/m);
  });

  it("starts as a process with role: programs and no profile, answers only its routes, and stops on SIGTERM", async () => {
    const { spawn } = await import("node:child_process");
    const { createServer } = await import("node:net");
    const { readFileSync, mkdirSync } = await import("node:fs");
    const home = mkdtempSync(join(tmpdir(), "n2-home-"));
    const port = await new Promise<number>((resolve) => {
      const probe = createServer();
      probe.listen(0, "127.0.0.1", () => {
        const found = (probe.address() as { port: number }).port;
        probe.close(() => resolve(found));
      });
    });
    mkdirSync(join(home, ".config", "onebrowser"), { recursive: true });
    const file = join(home, "profiles.yaml");
    // No real program: both on-by-default surfaces name a binary that is not there. Unpaired: nothing is published or asked.
    writeFileSync(file, programsDoc((d) => {
      d.daemon.bind = "127.0.0.1";
      d.daemon.port = port;
      d.programs = { enabled: true, surfaces: { codex: { binary: "/nonexistent/codex" }, "claude-code": { binary: "/nonexistent/claude" } } };
    }));
    const child = spawn(process.execPath, ["src/main.ts", "--config", file], { cwd: join(import.meta.dirname, ".."), env: scriptEnv({ HOME: home, ONEBROWSER_DATA_DIR: join(home, "data"), ONEBROWSER_BACKUP_DIR: join(home, "backup") }), stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
    try {
      let health: Response | null = null;
      for (let i = 0; i < 100 && !health; i++) {
        health = await fetch(`http://127.0.0.1:${port}/api/health`).catch(() => null);
        if (!health) await new Promise((r) => setTimeout(r, 100));
      }
      expect(health?.status, output).toBe(200);
      const token = readFileSync(join(home, ".config", "onebrowser", "token"), "utf8").trim();
      const auth = { authorization: `Bearer ${token}` };
      expect((await fetch(`http://127.0.0.1:${port}/api/events`, { headers: auth })).status).toBe(200);
      expect((await fetch(`http://127.0.0.1:${port}/api/restart-safety`, { headers: auth })).status).toBe(200);
      const bridge = await fetch(`http://127.0.0.1:${port}/api/seats/bridge`, { headers: auth });
      expect(bridge.status).toBe(200);
      expect(await bridge.json()).toMatchObject({ configured: true, state: "unpaired", paired: false });
      for (const path of ["/api/status", "/api/config", "/ui/", "/api/search", "/api/consumers"]) {
        const answer = await fetch(`http://127.0.0.1:${port}${path}`, { headers: auth });
        expect([path, answer.status, (await answer.text()).includes("runs programs only")]).toEqual([path, 404, true]);
      }
    } finally {
      child.kill("SIGTERM");
    }
    const code = await exited;
    rmSync(home, { recursive: true, force: true });
    expect(code, output).toBe(0);
    expect(output).toContain("role: programs");
    expect(output).not.toMatch(/chrome|profile "/i);
  }, 60_000);
});

describe("parallel_account in config (card N2, contract multi-node §10.10)", () => {
  const withSurface = (surface: Record<string, unknown>, shared?: number) =>
    yaml((() => {
      const doc: any = baseConfig();
      doc.programs = { enabled: true, ...(shared ? { parallel: shared } : {}), surfaces: { codex: surface } };
      return doc;
    })());
  it("is accepted from the node's own parallel to the ceiling, and read back as the account's figure", async () => {
    const { accountLimit } = await import("../src/programs/limits.ts");
    const config = parseConfig(withSurface({ parallel: 3, parallel_account: 4 }));
    expect(accountLimit(config.programs, "codex")).toBe(4);
    expect(accountLimit(config.programs, "claude-code")).toBeUndefined();
    expect(problems(withSurface({ parallel: 3, parallel_account: 3 }))).toEqual([]);
    expect(accountLimit(parseConfig(withSurface({ parallel: 3 })).programs, "codex")).toBeUndefined();
  });
  it("is refused below the node's parallel (the shared figure, or its default of 2, where the surface names none), and above the ceiling", () => {
    expect(problems(withSurface({ parallel: 3, parallel_account: 2 }))).toEqual([expect.stringContaining("cannot be below this node's parallel (3)")]);
    expect(problems(withSurface({ parallel_account: 1 }))).toEqual([expect.stringContaining("below this node's parallel (2)")]);
    expect(problems(withSurface({ parallel_account: 2 }, 3))).toEqual([expect.stringContaining("below this node's parallel (3)")]);
    expect(problems(withSurface({ parallel: 4, parallel_account: 5 })).join("\n")).toContain("parallel_account");
    expect(problems(withSurface({ parallel_account: 0 })).join("\n")).toContain("parallel_account");
  });
});
