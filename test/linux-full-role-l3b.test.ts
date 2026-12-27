/**
 * Card L3b: what a Linux node needs to run the whole daemon as its service. The installer's side (which config it accepts, the unit it writes) is in
 * test/linux-unit-n3.test.ts; this file holds the daemon's own side: the engine-probe switch, the headed-or-headless choice, and the guard on a config.
 */
import pino from "pino";
import { beforeAll, describe, expect, it } from "vitest";
import { engineIds, loadEngines } from "../src/engines/index.ts";
import { parseConfig } from "../src/config/load.ts";
import { resolveHeadless } from "../src/chrome/display.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { MaintenanceScheduler } from "../src/schedule/maintenance.ts";
import { PROBE_EVERY_MS, dueEngine } from "../src/schedule/engine-probe.ts";
import { nodeCheck } from "../src/systemd/guard.ts";
import { buildScratchConfig } from "../src/config/scratch.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";
import { absent } from "./docs-here.ts";

const registryOf = (mutate: (doc: any) => void = () => {}) =>
  new Registry({ config: parseConfig(configYaml(mutate)), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });

describe("maintenance.engine_probes", () => {
  beforeAll(async () => {
    await loadEngines();
  });

  it("is true when the section is absent, as the mini runs, and a tick schedules every engine a week out", async () => {
    const registry = registryOf();
    expect(registry.config.maintenance).toEqual({ engine_probes: true });
    const now = Date.now();
    await new MaintenanceScheduler({ registry, logger: pino({ level: "silent" }) }).tick(now);
    // Every engine has its first-sighting row, and none is due until a week on.
    expect(engineIds().every((id) => registry.store.engineHealth(id) !== null)).toBe(true);
    expect(dueEngine(registry, now + 1000)).toBeNull();
    expect(dueEngine(registry, now + PROBE_EVERY_MS + 1000)).not.toBeNull();
  });

  it("false schedules nothing and asks nothing, a week on or a year on", async () => {
    const registry = registryOf((doc) => (doc.maintenance = { engine_probes: false }));
    expect(registry.config.maintenance.engine_probes).toBe(false);
    const now = Date.now();
    const scheduler = new MaintenanceScheduler({ registry, logger: pino({ level: "silent" }) });
    await scheduler.tick(now);
    // No first-sighting row was written, so nothing was scheduled; and a tick a week and a year on writes none and asks nothing (a probe would
    // have left a row, and an event, however it ended).
    await scheduler.tick(now + PROBE_EVERY_MS + 1000);
    await scheduler.tick(now + 52 * PROBE_EVERY_MS);
    expect(engineIds().some((id) => registry.store.engineHealth(id) !== null)).toBe(false);
    expect(registry.status().events.filter((event) => event.type.startsWith("engine.probe"))).toEqual([]);
  });

  it("refuses an unknown key under maintenance, by path", () => {
    expect(() => parseConfig(configYaml((doc) => (doc.maintenance = { engine_probes: false, backups: true })))).toThrow(/maintenance/);
  });
});

describe("headed or headless (src/chrome/display.ts)", () => {
  it("the config's word first, on any platform", () => {
    expect(resolveHeadless(true, "darwin", {}).headless).toBe(true);
    expect(resolveHeadless(false, "linux", {}).headless).toBe(false);
  });

  it("a Mac is headed as ever; Linux is headed only with a display in the daemon's environment", () => {
    expect(resolveHeadless(null, "darwin", {})).toMatchObject({ headless: false });
    expect(resolveHeadless(null, "linux", {})).toMatchObject({ headless: true });
    expect(resolveHeadless(null, "linux", { WAYLAND_DISPLAY: "wayland-1" })).toMatchObject({ headless: false });
    expect(resolveHeadless(null, "linux", { DISPLAY: ":0" })).toMatchObject({ headless: false });
    expect(resolveHeadless(null, "linux", { WAYLAND_DISPLAY: " ", DISPLAY: "" })).toMatchObject({ headless: true });
  });

  it("an absent chrome_headless loads as null (the daemon decides), a stated one as itself", () => {
    expect(parseConfig(configYaml()).chrome_headless).toBeNull();
    expect(parseConfig(configYaml((doc) => (doc.chrome_headless = true))).chrome_headless).toBe(true);
    expect(parseConfig(configYaml((doc) => (doc.chrome_headless = false))).chrome_headless).toBe(false);
  });

  it("the profile list says which each Chrome is: null before it has a supervisor", () => {
    const profile = registryOf().status().profiles.find((p) => p.id === "anon")!;
    expect(profile.headless).toBeNull();
  });
});

describe("the node guard (src/systemd/guard.ts)", () => {
  const second = (mutate: (doc: any) => void = () => {}) => parseConfig(configYaml((doc) => { doc.node = "box2"; doc.profiles = doc.profiles.filter((p: any) => p.class === "anon"); mutate(doc); }));

  it("lets the mini be the mini: its whole config, singletons and all, is not refused (it is not installed with this script, but the rule is about other nodes)", () => {
    expect(nodeCheck(parseConfig(configYaml((doc) => (doc.node = "mini"))))).toEqual({ mode: "full", refusals: [] });
  });

  it("a second node with the anon profile only is a full-role node with nothing to refuse", () => {
    expect(nodeCheck(second())).toEqual({ mode: "full", refusals: [] });
  });

  it("names a singleton by its section", () => {
    const refusals = nodeCheck(second((doc) => { doc.payments = {}; doc.consumers = {}; })).refusals;
    expect(refusals.some((line) => line.startsWith("payments: "))).toBe(true);
  });
});

describe("the scratch config for the hand run", () => {
  it("states chrome_headless either way, so the hand run's mode is the one it asked for, not the display's guess", () => {
    expect(buildScratchConfig({ port: 7711, cdpPort: 7710, headless: false }).chrome_headless).toBe(false);
    expect(buildScratchConfig({ port: 7711, cdpPort: 7710, headless: true }).chrome_headless).toBe(true);
  });
});

describe.skipIf(absent("docs/linux-programs-node.md"))("the template in docs/linux-programs-node.md stays a config the installer accepts", () => {
  const block = async (): Promise<string> => {
    const { readFileSync } = await import("node:fs");
    const text = readFileSync(new URL("../docs/linux-programs-node.md", import.meta.url), "utf8");
    const found = /<!-- full-role-template -->\n```yaml\n([\s\S]*?)```/.exec(text)?.[1];
    expect(found, "the template block is in the doc").toBeTruthy();
    return found!;
  };

  it("parses exactly as the doc shows it, with only its four named placeholders replaced, and has nothing to refuse", async () => {
    const { stringify } = await import("yaml");
    const { baseConfig } = await import("./helpers.ts");
    const shown = await block();
    const base = baseConfig() as Record<string, any>;
    base["daemon"].bind = "127.0.0.1";
    // The four placeholders the doc names: the commented daemon and defaults lines, and the quoted project id and key.
    const placeholders = [/^# daemon:.*$/m, /^# defaults:.*$/m, /"<bloomwinnow's project id>"/, /"<given by the operator, never in a repo or message>"/];
    for (const placeholder of placeholders) expect(shown, String(placeholder)).toMatch(placeholder);
    const filled = shown
      .replace(placeholders[0]!, stringify({ daemon: base["daemon"] }).trimEnd())
      .replace(placeholders[1]!, stringify({ defaults: base["defaults"] }).trimEnd())
      .replace(placeholders[2]!, '"bloomwinnow"')
      .replace(placeholders[3]!, '"AIzaXXXX-not-a-real-key-0123456789"');
    expect(filled).not.toMatch(/<[^>]*>/);
    const config = parseConfig(filled);
    expect(config.role).toBeNull();
    expect(config.node).toBe("linuxbox");
    expect(config.profiles.map((p) => p.id)).toEqual(["anon"]);
    expect(config.seats?.bridge?.take_requests).toBe(false);
    expect(config.seats?.scheduled_readings).toBe(false);
    expect(config.maintenance.engine_probes).toBe(false);
    expect(nodeCheck(config)).toEqual({ mode: "full", refusals: [] });
  });

  it("as shown, the loader names only the project id: the daemon and defaults blocks have defaults of their own (card NU1)", async () => {
    let paths: string[] = [];
    try {
      parseConfig(await block());
    } catch (error) {
      paths = ((error as { problems?: { path: string; message: string }[] }).problems ?? []).map((p) => `${p.path}`);
    }
    expect(paths.sort()).toEqual(["seats.bridge.project_id"]);
  });
});
