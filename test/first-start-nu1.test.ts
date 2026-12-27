/**
 * Card NU1: a computer with no settings file starts on safe defaults, a computer that has lost its file doesn't, and a config written before the card loads as it did.
 * Nothing here starts a program or a daemon: the loader, the store and `scripts/first-config.mjs` (which writes one file in a temporary HOME, and as a test is
 * refused the question about a battery) are all it runs, and the shell line that reads Linux's power supplies, on a folder made here.
 */
import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { firstConfigText, lostBlocks, lostConfig, nodeNameFrom, nodeNameRefused } from "../src/config/first.ts";
import { parseConfig } from "../src/config/load.ts";
import { ConfigStore } from "../src/config/store.ts";
import { ownZone } from "../src/config/zone.ts";
import { isLaptop, type LaptopAsk } from "../src/laptop.ts";
import { nodeCheck } from "../src/systemd/guard.ts";
import { baseConfig, yaml } from "./helpers.ts";
import { scriptEnv } from "./script-env.ts";

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "nu1-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("the first settings", () => {
  it("are this computer only: loopback, no phone, one profile that is off, no search of its own, and the installer takes them", () => {
    const config = parseConfig(firstConfigText("desk"));
    expect(config.daemon.bind).toBe("127.0.0.1");
    expect(config.daemon.port).toBe(7700);
    expect(config.daemon.dashboard_url).toBe("http://127.0.0.1:7700/ui/");
    expect(config.daemon.notify.enabled).toBe(false);
    expect(config.maintenance.engine_probes).toBe(false);
    expect(config.profiles.map((p) => [p.id, p.class, p.enabled])).toEqual([["anon", "anon", false]]);
    expect(Object.keys(config.consumers)).toEqual([]);
    expect(nodeCheck(config)).toEqual({ mode: "full", refusals: [] });
  });

  it("name the computer by what it is, never by its host name, and the same at every start", () => {
    for (const host of ["Annas-MacBook-Pro.local", "mini", "MINI.local", "", "\u4e2d", "x".repeat(300)]) {
      for (const [platform, kind] of [["darwin", "mac"], ["linux", "linux"], ["win32", "windows"], ["freebsd", "computer"]] as const) {
        const name = nodeNameFrom(host, platform);
        expect(name).toMatch(new RegExp(`^${kind}-[0-9a-f]{4}$`));
        expect(nodeNameFrom(host, platform)).toBe(name);
        expect(parseConfig(firstConfigText(name)).node).toBe(name);
      }
    }
  });

  it("two Macs of one person don't share a name, since a pairing takes the place of one under the same name", () => {
    expect(nodeNameFrom("Annas-MacBook-Pro.local", "darwin")).not.toBe(nodeNameFrom("Annas-iMac.local", "darwin"));
  });

  it("a chosen name is taken in the shape `node:` has, and never `mini`", () => {
    for (const name of ["macbook", "a", "x".repeat(24)]) expect(nodeNameRefused(name)).toBeNull();
    for (const name of ["", "x".repeat(25), "MacBook", "mac book", "mac\nport: 1"]) expect(nodeNameRefused(name)).toMatch(/1 to 24/);
    expect(nodeNameRefused("mini")).toMatch(/kept for one particular computer/);
  });

  it("the installers' script writes the name it is given, and nothing with a refused one", () => {
    const home = mkdtempSync(join(tmpdir(), "nu1-name-"));
    try {
      const write = (file: string, ...name: string[]) =>
        spawnSync(process.execPath, ["scripts/first-config.mjs", join(home, file), ...name], { env: scriptEnv({ HOME: home, ONEBROWSER_DATA_DIR: join(home, "data") }), encoding: "utf8" });
      expect(write("own.yaml", "macbook").status).toBe(0);
      expect(parseConfig(readFileSync(join(home, "own.yaml"), "utf8")).node).toBe("macbook");
      expect(write("plain.yaml").status).toBe(0);
      expect(parseConfig(readFileSync(join(home, "plain.yaml"), "utf8")).node).toBe(nodeNameFrom());
      const refused = write("mini.yaml", "mini");
      expect([refused.status, existsSync(join(home, "mini.yaml"))]).toEqual([2, false]);
      expect(refused.stderr).toContain("kept for one particular computer");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("a laptop", () => {
  const says = (stdout: string): LaptopAsk["run"] => async () => ({ stdout });
  const MAC = "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1234567)\t83%; discharging; 5:10 remaining present: true\n";
  const MAC_WITH_UPS = "Now drawing from 'AC Power'\n -Back-UPS ES 700 (id=1234567)\t100%; charged; 0:00 remaining present: true\n";

  it("has the line that lets the others go first, with its reason, and no other computer has it", () => {
    const text = firstConfigText("attic", true);
    expect(parseConfig(text).programs?.take_last).toBe(true);
    expect(text).toMatch(/^  take_last: true +# this computer has a battery, .*asked first$/m);
    expect(text.split("\n").filter((line) => !line.includes("take_last")).join("\n")).toBe(firstConfigText("attic"));
    expect(parseConfig(firstConfigText("attic")).programs?.take_last).toBeUndefined();
  });

  it("on a Mac is one with a battery inside, not one with an external supply", async () => {
    expect(await isLaptop({ platform: "darwin", run: says(MAC) })).toBe(true);
    expect(await isLaptop({ platform: "darwin", run: says(MAC_WITH_UPS) })).toBe(false);
    expect(await isLaptop({ platform: "darwin", run: says("Now drawing from 'AC Power'\n") })).toBe(false);
  });

  it("on Linux is one with a battery of its own, not one with a wireless mouse or an external supply", async () => {
    const supply = (computer: string, name: string, files: Record<string, string>) => {
      mkdirSync(join(root, computer, name), { recursive: true });
      for (const [file, text] of Object.entries(files)) writeFileSync(join(root, computer, name, file), `${text}\n`);
    };
    supply("a laptop", "AC", { type: "Mains" });
    supply("a laptop", "BAT0", { type: "Battery" });
    supply("another", "BAT1", { type: "Battery", scope: "System" });
    supply("a desktop", "hidpp_battery_0", { type: "Battery", scope: "Device" });
    supply("a desktop", "ups", { type: "UPS" });
    mkdirSync(join(root, "a desktop", "nothing in it"));
    mkdirSync(join(root, "none"));
    const run: LaptopAsk["run"] = (file, args, options) => promisify(execFile)(file, [...args], { ...options, encoding: "utf8" });
    const found = await Promise.all(["a laptop", "another", "a desktop", "none", "no such folder"].map((name) => isLaptop({ platform: "linux", supplies: join(root, name), run })));
    expect(found).toEqual([true, true, false, false, false]);
  });

  it("is not taken for one where nothing answers, and on Windows nothing is asked", async () => {
    const asked: number[] = [];
    const run: LaptopAsk["run"] = async (_file, _args, { timeout }) => {
      asked.push(timeout);
      throw new Error("did not answer");
    };
    for (const platform of ["darwin", "linux", "win32"] as const) expect(await isLaptop({ platform, run })).toBe(false);
    expect(asked).toEqual([3_000, 3_000]);
  });
});

describe("a block left out", () => {
  it("has the example's own figures, never looser ones", () => {
    const example = parse(readFileSync("config/profiles.example.yaml", "utf8")) as { defaults: Record<string, unknown> };
    const bare = parseConfig("version: 1\nnode: desk\n");
    const written = parseConfig(yaml({ version: 1, node: "desk", defaults: { on_challenge: example.defaults["on_challenge"], google_sso: example.defaults["google_sso"], pacing: example.defaults["pacing"], breaker: example.defaults["breaker"] } }));
    expect(bare.profiles).toEqual(written.profiles);
  });

  it("follows the port and the address that are written", () => {
    const at = (daemon: object) => parseConfig(yaml({ version: 1, node: "desk", daemon })).daemon.dashboard_url;
    expect(at({ port: 7800 })).toBe("http://127.0.0.1:7800/ui/");
    expect(at({ bind: "::1" })).toBe("http://[::1]:7700/ui/");
    expect(at({ bind: "tailscale" })).toBe("http://127.0.0.1:7700/ui/");
    expect(at({ dashboard_url: "https://example.org/ui/" })).toBe("https://example.org/ui/");
  });

  it("uses the computer's own time zone, and a written one wins", () => {
    expect(ownZone()).toBe(new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
    const zone = (seats: object) => parseConfig(yaml({ version: 1, node: "desk", seats })).seats?.timezone;
    expect(zone({ scheduled_readings: false })).toBe(ownZone());
    expect(zone({ scheduled_readings: false, timezone: "Asia/Tokyo" })).toBe("Asia/Tokyo");
  });

  it("an empty file, a file without `version`, and `profiles: []` are refused as before", () => {
    expect(() => parseConfig("")).toThrow(/the file is empty/);
    expect(() => parseConfig("node: desk\n")).toThrow(/version/);
    expect(() => parseConfig("version: 1\nnode: desk\nprofiles: []\n")).toThrow(/at least one profile is required/);
  });
});

describe("a missing file", () => {
  const file = () => join(root, "profiles.yaml");

  it("starts on the first settings where the caller says so, and is a fault otherwise", async () => {
    const store = new ConfigStore(file());
    await expect(store.load()).rejects.toThrow(/no config file/);
    await expect(store.load(() => null)).rejects.toThrow(/no config file/);
    const snapshot = await store.load(() => firstConfigText("desk"));
    expect(snapshot.written).toBe(false);
    expect(snapshot.config.node).toBe("desk");
    expect(existsSync(file())).toBe(false);
  });

  it("a file that is there and broken is never replaced by the first settings", async () => {
    writeFileSync(file(), "version: 1\n  bad: [\n");
    await expect(new ConfigStore(file()).load(() => firstConfigText("desk"))).rejects.toThrow(/not valid YAML/);
  });

  it("a first file that arrives later is taken, whatever blocks it leaves out", async () => {
    const store = new ConfigStore(file());
    await store.load(() => firstConfigText("desk"));
    writeFileSync(file(), "version: 1\nnode: desk\n");
    await store.reload();
    expect(store.current.written).toBe(true);
  });

  it("isn't a new computer where it was paired or has other profiles", () => {
    const at = { bridgeFile: join(root, "bridge-auth.json"), profileRoot: join(root, "profiles") };
    expect(lostConfig(at)).toBeNull();
    mkdirSync(join(at.profileRoot, "anon"), { recursive: true });
    mkdirSync(join(at.profileRoot, "e2e-1"));
    expect(lostConfig(at)).toBeNull();
    mkdirSync(join(at.profileRoot, "wapo"));
    expect(lostConfig(at)).toContain("1 other browser profile");
    expect(lostConfig(at)).not.toContain("wapo");
    writeFileSync(at.bridgeFile, "{}");
    expect(lostConfig(at)).toContain("paired");
  });
});

describe("a file saved by halves", () => {
  it("keeps the running settings where a block they were written with is gone", async () => {
    const file = join(root, "profiles.yaml");
    writeFileSync(file, yaml(baseConfig()));
    const store = new ConfigStore(file);
    await store.load();
    const before = store.current.config;
    for (const block of ["daemon", "defaults", "profiles"]) {
      const half = baseConfig() as Record<string, unknown>;
      delete half[block];
      writeFileSync(file, yaml(half));
      await store.reload().catch(() => undefined);
      expect(store.current.config, block).toBe(before);
    }
  });

  it("names only blocks that were written and are gone", () => {
    expect(lostBlocks({ daemon: {}, profiles: [] }, { daemon: {} })).toEqual(["profiles"]);
    expect(lostBlocks({ version: 1 }, { version: 1 })).toEqual([]);
    expect(lostBlocks(null, null)).toEqual([]);
  });
});

describe("scripts/first-config.mjs", () => {
  const run = () => spawnSync(process.execPath, ["--no-warnings", "scripts/first-config.mjs", join(root, ".config/onebrowser/profiles.yaml")], { env: scriptEnv({ HOME: root, ONEBROWSER_DATA_DIR: join(root, "data") }), encoding: "utf8" });

  it("writes one private file that loads, once", () => {
    const first = run();
    expect(first.stderr).toBe("");
    expect(first.status).toBe(0);
    const file = join(root, ".config/onebrowser/profiles.yaml");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const text = readFileSync(file, "utf8");
    expect(parseConfig(text).daemon.bind).toBe("127.0.0.1");
    writeFileSync(file, `${text}# mine\n`);
    const again = run();
    expect(again.status).toBe(1);
    expect(again.stderr).toContain("there is a settings file already");
    expect(readFileSync(file, "utf8")).toContain("# mine");
  });

  it("writes nothing on a computer that was paired", () => {
    mkdirSync(join(root, ".config/onebrowser"), { recursive: true });
    writeFileSync(join(root, ".config/onebrowser/bridge-auth.json"), "{}");
    expect(run().status).toBe(1);
    expect(existsSync(join(root, ".config/onebrowser/profiles.yaml"))).toBe(false);
  });
});
