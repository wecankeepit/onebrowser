/**
 * Card HC3 (23 December 2026): the counts a hold document tells after a restart. At 21:38Z the house's line came back, linuxbox before the mini, and it took `anon` over with
 * `anon:fetch` 20 where the mini had 40: the mini had restarted at 20:52Z and made no such fetch since, its pacer was not made yet, and the document said nothing of it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { RegistryHoldState } from "../src/holds/state.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const NOON = new Date(2026, 11, 23, 12, 0, 0).getTime();
const MIDNIGHT = new Date(2026, 11, 23).getTime();
const MIN = 60_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOON);
});
afterEach(() => vi.useRealTimers());

function node(store = new Store(":memory:")) {
  const registry = new Registry({ config: parseConfig(yaml(baseConfig())), store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  return { store, registry, state: new RegistryHoldState({ registry }) };
}
const times = (n: number, last: number) => Array.from({ length: n }, (_, i) => last - (n - 1 - i) * 5000);

describe("a node that has just restarted", () => {
  /** What the daemon before the restart had written. */
  const before = () => {
    const store = new Store(":memory:");
    for (const at of times(20, NOON - 3 * 60 * MIN)) for (const key of ["anon", "anon:fetch", "anon@example.com"]) store.appendPacerHistory(key, at);
    for (const at of times(3, NOON - 10 * MIN)) for (const key of ["anon", "anon:fetch"]) store.appendPacerHistory(key, at);
    store.appendPacerHistory("anon:fetch", MIDNIGHT - 5 * MIN);
    store.appendPacerHistory("anon@old.example", MIDNIGHT - 5 * MIN);
    store.appendPacerHistory("anonymous:fetch", NOON - MIN);
    return store;
  };

  it("tells today's count of an engine and of a site it has not used since", () => {
    const { state } = node(before());
    const counts = state.snapshot("anon").counts;
    expect(Object.keys(counts).sort()).toEqual(["domain:example.com", "engine:fetch", "profile"]);
    expect(counts["engine:fetch"]).toEqual({ hour: times(3, NOON - 10 * MIN), day: 23, dayStart: MIDNIGHT });
    expect(counts["domain:example.com"]).toMatchObject({ hour: [], day: 20 });
  });

  it("so the node that takes over counts the same", () => {
    const first = node(before());
    const second = node();
    second.state.seed("anon", first.state.snapshot("anon"));
    for (const [key, n] of [["anon", 23], ["anon:fetch", 23], ["anon@example.com", 20]] as const) expect(second.store.pacerHistory(key, MIDNIGHT), key).toHaveLength(n);
    // And back again, unchanged, though the second made no fetch of its own either.
    first.state.seed("anon", second.state.snapshot("anon"));
    expect(first.store.pacerHistory("anon:fetch", MIDNIGHT)).toHaveLength(23);
  });

  it("says a used pacer's own times, once", () => {
    const { state, registry, store } = node(before());
    const pacer = registry.enginePacer("anon", "fetch", registry.profile("anon")!.pacing);
    expect(pacer.timestamps.filter((at) => at >= MIDNIGHT)).toHaveLength(23);
    expect(state.snapshot("anon").counts["engine:fetch"]!.day).toBe(23);
    expect(store.pacerKeysOf("anon", MIDNIGHT).sort()).toEqual(["anon:fetch", "anon@example.com"]);
  });

  it("keeps the last hour of a day that has just begun", () => {
    vi.setSystemTime(MIDNIGHT + 10 * MIN);
    const store = new Store(":memory:");
    store.appendPacerHistory("anon:fetch", MIDNIGHT - 5 * MIN);
    expect(node(store).state.snapshot("anon").counts["engine:fetch"]).toEqual({ hour: [MIDNIGHT - 5 * MIN], day: 0, dayStart: MIDNIGHT });
  });
});
