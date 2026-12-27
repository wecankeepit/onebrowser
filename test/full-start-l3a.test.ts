/**
 * Card L3a: the whole daemon (role unset) can start from a scratch config on a machine that must touch nothing real, and the three switches that made
 * that so: no `payments` block means no payments (no provider is asked), no `daemon.home_ip_check` means no address is asked, and `chrome_headless`
 * starts the profiles' Chrome headless. Fixtures only: the start below runs `src/main.ts` for real, in a temporary folder, with its one profile
 * (anon) disabled so no Chrome starts; the Chrome half (a headed or headless anon, its pid, the stop) is `scripts/full-start-hand-check.mjs`
 * on the Linux node.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { assertScratchSafe, BRIDGE_STUB, buildScratchConfig, scratchProblems } from "../src/config/scratch.ts";
import { PaygAccounts } from "../src/payments/accounts.ts";
import type { CheckFetch } from "../src/payments/check.ts";
import { MemoryKeyStore } from "../src/payments/key-store.ts";
import { PaygReadings } from "../src/payments/readings.ts";
import { Payments } from "../src/payments/service.ts";
import { PaygSubscriptions } from "../src/payments/subscriptions.ts";
import { Store } from "../src/store/index.ts";
import { configYaml } from "./helpers.ts";
import { scriptEnv } from "./script-env.ts";

describe("payments start only with a payments block (card L3a)", () => {
  function service(config: () => unknown, fetches: string[]) {
    const store = new Store(":memory:");
    const keys = new MemoryKeyStore();
    const fetch: CheckFetch = async (url) => {
      fetches.push(String(url));
      return { status: 401, json: async () => ({}) };
    };
    return new Payments({
      accounts: new PaygAccounts({ store, keys, onKey: () => {} }),
      keys,
      secrets: { resolve: async () => { throw new Error("no"); }, presence: async (names) => Object.fromEntries(names.map((x) => [x, false])) },
      subscriptions: new PaygSubscriptions({ store }),
      config: config as never,
      readings: () => ({}),
      ledger: new PaygReadings(store),
      fetch,
      record: () => {},
    });
  }
  afterEach(() => vi.useRealTimers());

  it("with no block, start() makes no provider call, ever; with one it proves the checks as before", async () => {
    vi.useFakeTimers();
    const off: string[] = [];
    const without = service(() => null, off);
    without.start();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(off).toEqual([]);
    without.stop();

    const on: string[] = [];
    const withBlock = service(() => ({}), on);
    withBlock.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(on.length).toBeGreaterThan(0);
    withBlock.stop();
  });
});

describe("the scratch config (card L3a)", () => {
  const options = { port: 7711, cdpPort: 7710, headless: true };

  it("is a valid config for the whole daemon: role unset, one anon profile, nothing asked for an address", () => {
    const parsed = parseConfig(JSON.stringify(buildScratchConfig(options)));
    expect(parsed.role).toBeNull();
    expect(parsed.node).toBe("scratch");
    expect(parsed.profiles.map((p) => p.id)).toEqual(["anon"]);
    expect(parsed.daemon.home_ip_check).toBeUndefined();
    expect(parsed.chrome_headless).toBe(true);
    expect(parsed.seats).toBeNull();
    expect(parsed.payments).toBeNull();
    expect(parsed.programs).toBeNull();
    expect(parsed.bmoretgif).toBeNull();
    expect(parsed.front_page).toBeNull();
    expect(Object.keys(parsed.consumers)).toEqual([]);
    expect(parseConfig(JSON.stringify(buildScratchConfig({ ...options, headless: false }))).chrome_headless).toBe(false);
  });

  it("assertScratchSafe passes it and refuses a bridge, a consumer, another profile, a payments block, an address check, a wider bind or a live notifier", () => {
    expect(scratchProblems(buildScratchConfig(options))).toEqual([]);
    const bad = (change: (doc: Record<string, any>) => void): string[] => {
      const doc = buildScratchConfig(options) as Record<string, any>;
      change(doc);
      return scratchProblems(doc);
    };
    expect(bad((d) => (d["seats"] = { bridge: { project: "x" } }))[0]).toContain("`seats` block that is not the bridge stub");
    // Card L3c: the stub is the only `seats` block allowed, and a real-looking bridge, a scheduled reading or an extra key is not it.
    expect(bad((d) => (d["seats"] = { scheduled_readings: false, bridge: { project_id: "real-project", api_key: "AIzaExamplengRealLooking", take_requests: false } }))[0]).toContain("bridge stub");
    expect(bad((d) => (d["seats"] = { bridge: { ...BRIDGE_STUB } }))[0]).toContain("bridge stub");
    expect(bad((d) => (d["seats"] = { scheduled_readings: false, bridge: { ...BRIDGE_STUB, take_requests: true } }))[0]).toContain("bridge stub");
    expect(bad((d) => (d["seats"] = { scheduled_readings: false, downloads_dir: "/x", bridge: { ...BRIDGE_STUB } }))[0]).toContain("bridge stub");
    expect(bad((d) => (d["consumers"] = { googlong: { enabled: false } }))[0]).toContain("consumer queue");
    expect(bad((d) => d["profiles"].push({ id: "nytimes", class: "subs", cdp_port: 7711 }))[0]).toContain("not just anon");
    expect(bad((d) => (d["profiles"][0].id = "pgcmls"))[0]).toContain("not just anon");
    expect(bad((d) => (d["payments"] = {}))[0]).toContain("`payments` block");
    expect(bad((d) => (d["role"] = "programs"))[0]).toContain("`role` block");
    expect(bad((d) => (d["daemon"].home_ip_check = "https://api.ipify.org"))[0]).toContain("home_ip_check");
    expect(bad((d) => (d["daemon"].bind = "0.0.0.0"))[0]).toContain("127.0.0.1");
    expect(bad((d) => (d["daemon"].notify.enabled = true))[0]).toContain("notifications");
    expect(() => assertScratchSafe({ ...buildScratchConfig(options), front_page: { enabled: false } })).toThrow(/not a scratch config: it has a `front_page` block/);
    expect(() => assertScratchSafe(null)).toThrow(/not an object/);
  });

  it("the config keys it relies on keep the mini as it is: home_ip_check still parses, chrome_headless is absent (the daemon decides at start)", () => {
    const parsed = parseConfig(configYaml());
    expect(parsed.daemon.home_ip_check).toBe("https://api.ipify.org");
    expect(parsed.chrome_headless).toBeNull();
  });
});

describe("a whole start from the scratch config (card L3a)", () => {
  let root: string | null = null;
  let child: ReturnType<typeof spawn> | null = null;
  afterEach(() => {
    if (child && child.exitCode === null) child.kill("SIGKILL");
    child = null;
    if (root) rmSync(root, { recursive: true, force: true });
    root = null;
  });

  const freePort = () =>
    new Promise<number>((done) => {
      const server = createServer();
      server.listen(0, "127.0.0.1", () => {
        const { port } = server.address() as { port: number };
        server.close(() => done(port));
      });
    });

  it("boots with every optional part off, makes no event of the parts that are off, and stops on SIGTERM with 0", async () => {
    root = mkdtempSync(join(tmpdir(), "full-start-"));
    const home = join(root, "home");
    for (const dir of ["home", "data", "cache", "logs"]) mkdirSync(join(root, dir), { recursive: true });
    const port = await freePort();
    // The anon profile is configured and disabled: the daemon starts the rest of itself and no Chrome.
    const config = buildScratchConfig({ port, cdpPort: 7777, headless: true }) as Record<string, any>;
    config["profiles"][0].enabled = false;
    assertScratchSafe(config);
    const file = join(root, "profiles.yaml");
    writeFileSync(file, JSON.stringify(config));
    const out = join(root, "out.txt");
    writeFileSync(out, "");
    child = spawn(process.execPath, ["src/main.ts", "--config", file], {
      cwd: resolve("."),
      env: scriptEnv({ HOME: home, ONEBROWSER_DATA_DIR: join(root, "data"), ONEBROWSER_CACHE_DIR: join(root, "cache"), ONEBROWSER_LOG_DIR: join(root, "logs"), ONEBROWSER_BACKUP_DIR: join(root, "no-drive", "backup") }),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let said = "";
    child.stdout!.on("data", (c) => (said += c));
    child.stderr!.on("data", (c) => (said += c));
    const exited = new Promise<number | null>((done) => child!.once("exit", (code) => done(code)));

    let health: { ok?: boolean } | null = null;
    for (let i = 0; i < 100 && child.exitCode === null; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) });
        if (r.ok) {
          health = (await r.json()) as { ok?: boolean };
          break;
        }
      } catch {
        // not yet
      }
      await new Promise((r) => setTimeout(r, 300));
    }
    expect(health?.ok, said.slice(-600)).toBe(true);

    // Past the five seconds the payments proof used to start at.
    await new Promise((r) => setTimeout(r, 7000));
    const token = readFileSync(join(home, ".config", "onebrowser", "token"), "utf8").trim();
    const get = async (path: string) => (await fetch(`http://127.0.0.1:${port}${path}`, { headers: { authorization: `Bearer ${token}` } })).json() as Promise<any>;
    const status = await get("/api/status");
    expect(status.profiles.map((p: { id: string }) => p.id)).toEqual(["anon"]);
    const events = (await get("/api/events?limit=500")).events as { level: string; type: string }[];
    // The one error a test's daemon may say: `guard.marks_set`, because scriptEnv() gives it the test mark (card SG says it at every start in whose environment the mark is set).
    expect(events.filter((e) => e.level === "error" && e.type !== "guard.marks_set"), JSON.stringify(events)).toEqual([]);
    expect(events.filter((e) => /^(bridge|payments|bmoretgif|frontpage|front_page|program|seat|consumer)/.test(e.type)).map((e) => e.type)).toEqual([]);

    child.kill("SIGTERM");
    expect(await Promise.race([exited, new Promise<"timeout">((r) => setTimeout(() => r("timeout"), 20_000))])).toBe(0);
  }, 60_000);
});

describe("the hand-check script (card L3a)", () => {
  it("refuses macOS, where the live profiles hold the debugging ports; elsewhere --dry writes and checks the config and starts nothing", () => {
    const run = spawnSync(process.execPath, ["scripts/full-start-hand-check.mjs", "--dry", "--binary", process.execPath], { cwd: resolve("."), env: scriptEnv({ HOME: tmpdir() }), encoding: "utf8" });
    if (process.platform === "darwin") {
      expect(run.status).toBe(2);
      expect(JSON.parse(run.stdout.trim().split("\n")[0]!)).toMatchObject({ step: "platform", ok: false });
      return;
    }
    expect(run.status, run.stdout + run.stderr).toBe(0);
    const steps = run.stdout.trim().split("\n").map((l) => JSON.parse(l) as { step: string; ok: boolean; names?: string[] });
    expect(steps.map((s) => s.step)).toEqual(["config", "mode", "environment", "dry", "scratch_removed", "done"]);
    expect(steps.every((s) => s.ok)).toBe(true);
    // An allow-list: no real ONEBROWSER_* or XDG_* name beyond the four paths and the runtime dir a headed Chrome needs.
    for (const name of steps.find((s) => s.step === "environment")!.names!) expect(["PATH", "HOME", "LANG", "TZ", "ONEBROWSER_DATA_DIR", "ONEBROWSER_CACHE_DIR", "ONEBROWSER_LOG_DIR", "ONEBROWSER_BACKUP_DIR", "WAYLAND_DISPLAY", "DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR"]).toContain(name);
  });

  it("--with-bridge-stub adds the stub's seats block and the two steps that look for a folder row and a seat reading (non-mac only; the mac refuses)", () => {
    const run = spawnSync(process.execPath, ["scripts/full-start-hand-check.mjs", "--dry", "--with-bridge-stub", "--binary", process.execPath], { cwd: resolve("."), env: scriptEnv({ HOME: tmpdir() }), encoding: "utf8" });
    if (process.platform === "darwin") {
      expect(run.status).toBe(2);
      return;
    }
    expect(run.status, run.stdout + run.stderr).toBe(0);
    expect(run.stdout).not.toContain('"ok":false');
  });
});
