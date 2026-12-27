import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigError } from "../src/config/errors.ts";
import { ConfigStore, diffConfigs } from "../src/config/store.ts";
import { parseConfig } from "../src/config/load.ts";
import { configYaml } from "./helpers.ts";

let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "onebrowser-config-"));
  file = join(dir, "profiles.yaml");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("ConfigStore", () => {
  it("refuses to serve a config before the first load", () => {
    const store = new ConfigStore(file);
    expect(store.loaded).toBe(false);
    expect(() => store.current).toThrow(/has not been loaded/);
  });

  it("explains a missing file", async () => {
    const store = new ConfigStore(file);
    await expect(store.load()).rejects.toThrow(/no config file at this path/);
  });

  it("loads a good file", async () => {
    await writeFile(file, configYaml());
    const store = new ConfigStore(file);
    const snapshot = await store.load();
    expect(snapshot.config.profiles).toHaveLength(2);
    expect(snapshot.text).toContain("version: 1");
  });

  it("keeps the last good config when a reload is invalid", async () => {
    await writeFile(file, configYaml());
    const store = new ConfigStore(file);
    await store.load();

    const errors: ConfigError[] = [];
    store.on("error", (e) => errors.push(e));

    await writeFile(file, configYaml((doc) => (doc.profiles[1].cdp_port = 7710)));
    const delta = await store.reload();

    expect(delta).toBeNull();
    expect(errors).toHaveLength(1);
    expect(errors[0]!.message).toMatch(/already used by profile "anon"/);
    // Nothing was half applied: the previous document is still in force.
    expect(store.current.config.profiles[1]!.cdp_port).toBe(7711);
  });

  it("swaps the whole document at once on a good reload", async () => {
    await writeFile(file, configYaml());
    const store = new ConfigStore(file);
    await store.load();

    await writeFile(
      file,
      configYaml((doc) => {
        doc.profiles[1].pacing = { max_per_day: 60 };
        doc.profiles.push({ id: "ft", class: "subs", cdp_port: 7712, domains: ["ft.com"] });
      }),
    );
    const delta = await store.reload();

    expect(delta).toEqual({
      added: ["ft"],
      removed: [],
      changed: ["nytimes"],
      class_changed: [],
      enabled: [],
      disabled: [],
    });
    expect(store.current.config.profiles[1]!.pacing.max_per_day).toBe(60);
  });

  it("reports a class change separately, because such a profile is stopped and not migrated", () => {
    // The two profiles swap classes, which is a valid document and a change no
    // amount of in-place editing can survive.
    const before = parseConfig(configYaml());
    const after = parseConfig(
      configYaml((doc) => {
        doc.profiles[0] = {
          id: "anon",
          class: "subs",
          cdp_port: 7710,
          domains: ["example.com"],
        };
        doc.profiles[1] = {
          id: "nytimes",
          class: "anon",
          cdp_port: 7711,
          reset: { every: "7d", on_breaker_trip: true },
        };
      }),
    );

    expect(diffConfigs(before, after)).toEqual({
      added: [],
      removed: [],
      changed: [],
      class_changed: ["anon", "nytimes"],
      enabled: [],
      disabled: [],
    });
  });
});
