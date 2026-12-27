import { beforeEach, describe, expect, it } from "vitest";
import { pino } from "pino";
import { applyConfigDelta } from "../src/config/apply.ts";
import { parseConfig } from "../src/config/load.ts";
import { diffConfigs } from "../src/config/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import type { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const logger = pino({ level: "silent" });
let registry: Registry;
const stops: string[] = [];

function supervise(id: string, state = "running") {
  const fake = {
    profile: registry.profile(id),
    state,
    pid: 1,
    memMb: 1,
    browser: { isConnected: () => true },
    crashLooped: false,
    on() {},
    async stop() {
      stops.push(id);
      fake.state = "stopped";
    },
    async start() {
      fake.state = "running";
    },
  };
  registry.attach(fake as unknown as ChromeSupervisor);
  return fake;
}

beforeEach(() => {
  stops.length = 0;
  launched.length = 0;
  registry = new Registry({
    config: parseConfig(configYaml()),
    store: new Store(":memory:"),
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7700,
      quietFile: TEST_QUIET_FILE,
  });
});

const empty = {
  added: [],
  removed: [],
  changed: [],
  class_changed: [],
  enabled: [],
  disabled: [],
};

const launched: string[] = [];
const hooks = {
  async launch(id: string) {
    launched.push(id);
    const supervisor = registry.supervisor(id) as unknown as { state: string } | undefined;
    if (supervisor) supervisor.state = "running";
  },
  async stop(id: string) {
    await (registry.supervisor(id) as unknown as { stop(): Promise<void> } | undefined)?.stop();
  },
};

describe("a reload that changes a profile's class", () => {
  it("stops that profile rather than migrating it", async () => {
    supervise("anon");
    supervise("nytimes");

    const applied = await applyConfigDelta(registry, { ...empty, class_changed: ["nytimes"] }, logger, hooks);

    expect(applied.stopped).toEqual(["nytimes"]);
    expect(stops).toEqual(["nytimes"]);
    expect(registry.supervisor("nytimes")!.state).toBe("stopped");
    // Everything else keeps running.
    expect(registry.supervisor("anon")!.state).toBe("running");
  });

  it("says so on the dashboard, so the stop is never a surprise", async () => {
    supervise("nytimes");
    await applyConfigDelta(registry, { ...empty, class_changed: ["nytimes"] }, logger, hooks);

    const event = registry.status().events.find((e) => e.type === "profile.class_changed");
    expect(event).toBeDefined();
    expect(event!.profile).toBe("nytimes");
    expect(event!.msg).toContain("stopped rather than migrated");
  });

  it("records the change even for a profile that was not running", async () => {
    supervise("nytimes", "stopped");
    const applied = await applyConfigDelta(registry, { ...empty, class_changed: ["nytimes"] }, logger, hooks);

    expect(applied.stopped).toEqual([]);
    expect(stops).toEqual([]);
    expect(registry.status().events.map((e) => e.type)).toContain("profile.class_changed");
  });

  it("survives a supervisor that will not stop", async () => {
    const fake = supervise("nytimes");
    fake.stop = () => Promise.reject(new Error("chrome is wedged"));

    await expect(
      applyConfigDelta(registry, { ...empty, class_changed: ["nytimes"] }, logger, hooks),
    ).resolves.toMatchObject({ stopped: [] });
  });
});

describe("a reload that adds or enables a profile", () => {
  /**
   * The registry is given the new config **first**, the way `main.ts` does it:
   *
   *     registry.updateConfig(next.config);
   *     void applyConfigDelta(registry, delta, …);
   *
   * These tests used to skip that line and hand `applyConfigDelta` a registry
   * still holding the old config — a state production never has. It passed
   * because nothing here asked the registry anything about the profile; the
   * moment something did, the test disagreed with the daemon rather than with
   * the change.
   */
  function reloadedWith(mutate: (doc: any) => void = () => {}): void {
    registry.updateConfig(parseConfig(configYaml(mutate)));
  }

  it("launches one that was added", async () => {
    reloadedWith();
    const applied = await applyConfigDelta(registry, { ...empty, added: ["nytimes"] }, logger, hooks);
    expect(applied.launched).toEqual(["nytimes"]);
    expect(launched).toEqual(["nytimes"]);
    expect(registry.status().events.map((e) => e.type)).toContain("profile.added");
  });

  it("launches one that was enabled", async () => {
    reloadedWith();
    const applied = await applyConfigDelta(registry, { ...empty, enabled: ["nytimes"] }, logger, hooks);
    expect(applied.launched).toEqual(["nytimes"]);
    expect(registry.status().events.map((e) => e.type)).toContain("profile.enabled");
  });

  /**
   * A new profile that arrived disabled is reported as added and **not**
   * launched — the two halves that used to be one filter.
   *
   * Every new subscription lands this way: `enabled: false`, waiting for a
   * hand-off. Adding the `google` profile on 16 September logged
   * `removed: ["runpod"], added: []` because the delta refused to call it an
   * addition, and a report that misses an addition hides the next thing.
   */
  it("reports a disabled addition without launching it", async () => {
    reloadedWith((doc: any) => {
      doc.profiles.find((p: any) => p.id === "nytimes").enabled = false;
    });
    const applied = await applyConfigDelta(registry, { ...empty, added: ["nytimes"] }, logger, hooks);
    expect(applied.launched).toEqual([]);
    expect(launched).toEqual([]);
  });

  /**
   * And an id the config does not have launches nothing.
   *
   * These tests used to name `ft`, which is not in the test config at all — so
   * they were driving the launcher with a profile the daemon could not have
   * known anything about, and passing. In production every id in a delta comes
   * from the config that produced it, so this case is a bug somewhere else;
   * starting a browser for it would turn that bug into a running Chrome.
   */
  it("launches nothing for an id the config does not have", async () => {
    reloadedWith();
    const applied = await applyConfigDelta(registry, { ...empty, added: ["invented"] }, logger, hooks);
    expect(applied.launched).toEqual([]);
    expect(launched).toEqual([]);
  });

  it("does not relaunch one that is already running", async () => {
    supervise("nytimes", "running");
    const applied = await applyConfigDelta(registry, { ...empty, added: ["nytimes"] }, logger, hooks);
    expect(applied.launched).toEqual([]);
    expect(launched).toEqual([]);
  });

  it("survives a profile that will not launch", async () => {
    const failing = {
      async launch() {
        throw new Error("chrome is missing");
      },
      async stop() {},
    };
    await expect(
      applyConfigDelta(registry, { ...empty, added: ["ft"] }, logger, failing),
    ).resolves.toMatchObject({ launched: [] });
  });
});

describe("a reload that removes or disables a profile", () => {
  it("stops one that was removed", async () => {
    supervise("nytimes");
    const applied = await applyConfigDelta(registry, { ...empty, removed: ["nytimes"] }, logger, hooks);
    expect(applied.stopped).toEqual(["nytimes"]);
    expect(registry.status().events.map((e) => e.type)).toContain("profile.removed");
  });

  it("stops one that was disabled", async () => {
    supervise("nytimes");
    const applied = await applyConfigDelta(registry, { ...empty, disabled: ["nytimes"] }, logger, hooks);
    expect(applied.stopped).toEqual(["nytimes"]);
    expect(registry.status().events.map((e) => e.type)).toContain("profile.disabled");
  });
});

describe("a reload that changes nothing structural", () => {
  it("stops nobody", async () => {
    supervise("anon");
    supervise("nytimes");
    await applyConfigDelta(registry, { ...empty, changed: ["anon"] }, logger, hooks);
    expect(stops).toEqual([]);
    expect(launched).toEqual([]);
  });
});

describe("the delta that drives it", () => {
  it("reports a profile being enabled and one being disabled", () => {
    const before = parseConfig(configYaml((doc) => (doc.profiles[1].enabled = false)));
    const after = parseConfig(configYaml((doc) => (doc.profiles[0].enabled = false)));
    const delta = diffConfigs(before, after);
    expect(delta.enabled).toEqual(["nytimes"]);
    expect(delta.disabled).toEqual(["anon"]);
  });

  /**
   * **This assertion is reversed from what it said, on purpose.**
   *
   * It used to read "does not call a profile added while disabled a launch"
   * and expect `added: []` — the defect written down as intended behaviour.
   * The filter was there because `added` drove the launching, so one field was
   * answering two questions: "what appeared in the file", which is a report,
   * and "what to launch", which is an action. The action was right and the
   * report was silently wrong.
   *
   * It showed on 16 September: adding the `google` profile logged
   * `removed: ["runpod"], added: []` for an edit that plainly added a profile,
   * because it arrived `enabled: false` as every new subscription does — they
   * all land disabled and wait for a hand-off. `removed` never carried the
   * condition, so the two halves of one sentence disagreed about what counts
   * as a change, and the half that under-reported was the half nobody notices.
   *
   * The launch decision moved to `applyConfigDelta`, where the launching is;
   * "reports a disabled addition without launching it" above is its other half.
   */
  it("calls a profile added while disabled an addition, because it is one", () => {
    const before = parseConfig(configYaml((doc) => doc.profiles.splice(1, 1)));
    const after = parseConfig(
      configYaml((doc: any) => {
        doc.profiles.find((p: any) => p.id === "nytimes").enabled = false;
      }),
    );
    expect(diffConfigs(before, after).added).toEqual(["nytimes"]);
  });

  /**
   * And the two halves of the sentence agree now. A profile added disabled and
   * a profile removed are both changes to the file, and the delta should not
   * have an opinion about which kind of change is worth mentioning.
   */
  it("reports an addition and a removal the same way", () => {
    const before = parseConfig(configYaml());
    const after = parseConfig(
      configYaml((doc) => {
        doc.profiles.splice(1, 1);
        doc.profiles.push({ id: "later", class: "subs", cdp_port: 7719, domains: ["later.test"], enabled: false });
      }),
    );
    const delta = diffConfigs(before, after);
    expect(delta.removed).toEqual(["nytimes"]);
    expect(delta.added).toEqual(["later"]);
  });

  it("reports a swapped pair of classes, which is what the loader allows", () => {
    const before = parseConfig(configYaml());
    const after = parseConfig(
      configYaml((doc) => {
        doc.profiles[0] = { id: "anon", class: "subs", cdp_port: 7710, domains: ["example.com"] };
        doc.profiles[1] = {
          id: "nytimes",
          class: "anon",
          cdp_port: 7711,
          reset: { every: "7d", on_breaker_trip: true },
        };
      }),
    );
    expect(diffConfigs(before, after).class_changed).toEqual(["anon", "nytimes"]);
  });
});
