/**
 * Card HC2 (23 December 2026): a hand-over never lowers a count.
 *
 * At 16:56:27Z `home-archive` went from the mini to linuxbox. Requests today to www.accessdata.fda.gov: 947 on the mini (`pacer_history`), 945 on linuxbox after seeding
 * (407 filled in at the day's start and 538 with their own times). The day's limit is 1,000 a host, so a loss at each move would let requests through.
 *
 * The cause (found from the code, reproduced below): the day's figure that is not in the document's hour list is added as that many rows at the start of the day, one
 * millisecond apart (`midnight + i`), so that the next adoption finds them there. `mergeHistory` drops a time it already has, so on a SECOND adoption of a bigger figure
 * the new rows `midnight + 0 … midnight + extra-1` were the first ones of the earlier fill: nothing, or too few, were added. And a document's hour list with two
 * navigations in one millisecond collapsed to one on the receiving node.
 *
 * The mini's real spacing (the store read-only, times alone): 947 rows from 12:00:51.346Z to 16:49:46.000Z on 23 December, no two equal, no gap under 9,998 ms, the pacer's
 * 10 s gap with a few ms of jitter; the figures below are of that shape.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { HOME_ARCHIVE } from "../src/home-archive/index.ts";
import { primaryPacerKey } from "../src/home-archive/primary.ts";
import { RegistryHoldState } from "../src/holds/state.ts";
import { Pacer } from "../src/policy/pacing.ts";
import type { HoldState } from "../src/holds/document.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const HOST = "www.accessdata.fda.gov";
const KEY = primaryPacerKey(HOST);
const T0 = new Date(2026, 11, 23, 7, 0, 51, 346).getTime();
const midnight = new Date(2026, 11, 23).getTime();

// The fake clock starts at the day the test is about, not at the wall clock: a pacer is loaded from the store by its own clock, and the rows are of 23 December.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
});
afterEach(() => vi.useRealTimers());

/** The mini's day: `n` navigations a pacer's 10 s gap apart (a few ms of jitter, never under 9,998), from `T0`. */
const minisDay = (n: number, from = T0): number[] => Array.from({ length: n }, (_, i) => from + i * 10_000 + ((i * 7) % 5) - 2);

function node(name: string) {
  const doc = baseConfig() as any;
  doc.node = name;
  const registry = new Registry({ config: parseConfig(yaml(doc)), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const state = new RegistryHoldState({ registry, busy: () => false });
  return { registry, state, store: registry.store };
}
type Node = ReturnType<typeof node>;

/** The mini holding the identity with `times` counted today. */
function holder(times: readonly number[], now: number): Node {
  const n = node("mini");
  for (const at of times) n.store.appendPacerHistory(KEY, at);
  n.registry.homeArchive.primary.pacer(HOST);
  vi.setSystemTime(now);
  return n;
}
const documentOf = (n: Node, now: number): HoldState => {
  vi.setSystemTime(now);
  return n.state.snapshot(HOME_ARCHIVE, now);
};
const today = (n: Node) => n.store.pacerHistory(KEY, midnight).length;
const inMemory = (n: Node) => n.registry.homeArchive.primary.pacer(HOST).navigationsToday;

describe("a hand-over never lowers a count", () => {
  it("brings 947 across as 947 (the 23 December hand-over, one adoption)", () => {
    const times = minisDay(947);
    const now = new Date(2026, 11, 23, 11, 56, 27).getTime();
    const mini = holder(times, now);
    const doc = documentOf(mini, now);
    expect(doc.counts[`primary:${HOST}`]!.day).toBe(947);
    const linuxbox = node("linuxbox");
    vi.setSystemTime(now);
    linuxbox.state.seed(HOME_ARCHIVE, doc, now);
    expect(today(linuxbox)).toBe(947);
    expect(inMemory(linuxbox)).toBe(947);
  });

  it("brings the larger figure of a second hand-over across in full: the earlier fill does not swallow it", () => {
    const linuxbox = node("linuxbox");
    // The first hand-over (early afternoon): 400 counted, the last hour's listed, the rest only counted.
    const first = new Date(2026, 11, 23, 8, 6, 0).getTime();
    const mini1 = holder(minisDay(400), first);
    linuxbox.state.seed(HOME_ARCHIVE, documentOf(mini1, first), first);
    expect(today(linuxbox)).toBe(400);
    // It goes back and comes again with 947.
    const second = new Date(2026, 11, 23, 11, 56, 27).getTime();
    const mini2 = holder(minisDay(947), second);
    linuxbox.state.seed(HOME_ARCHIVE, documentOf(mini2, second), second);
    expect(today(linuxbox)).toBe(947);
    expect(inMemory(linuxbox)).toBe(947);
  });

  it("never lowers it however many times it moves, and a document read twice adds nothing", () => {
    const linuxbox = node("linuxbox");
    let last = 0;
    for (const [at, n] of [[8, 120], [9, 120], [9, 300], [10, 301], [11, 303], [12, 303], [13, 947]] as const) {
      const now = new Date(2026, 11, 23, at, 30, 0).getTime();
      const doc = documentOf(holder(minisDay(n), now), now);
      linuxbox.state.seed(HOME_ARCHIVE, doc, now);
      linuxbox.state.seed(HOME_ARCHIVE, doc, now);
      expect(today(linuxbox), `after the document of ${n}`).toBe(Math.max(last, n));
      last = today(linuxbox);
    }
  });

  it("keeps the rows of its own that the document does not have, and counts the union by the larger", () => {
    const linuxbox = node("linuxbox");
    const own = minisDay(50, new Date(2026, 11, 23, 3, 0, 0).getTime());
    for (const at of own) linuxbox.store.appendPacerHistory(KEY, at);
    const now = new Date(2026, 11, 23, 11, 56, 27).getTime();
    linuxbox.state.seed(HOME_ARCHIVE, documentOf(holder(minisDay(947), now), now), now);
    expect(today(linuxbox)).toBe(947);
    for (const at of own) expect(linuxbox.store.pacerHistory(KEY, at).includes(at)).toBe(true);
  });

  it("counts two navigations of one millisecond twice, in the store and in the pacer", () => {
    const now = new Date(2026, 11, 23, 11, 0, 0).getTime();
    const times = [now - 50_000, now - 30_000, now - 30_000, now - 10_000];
    const doc = documentOf(holder(times, now), now);
    expect(doc.counts[`primary:${HOST}`]!.hour).toEqual(times);
    const linuxbox = node("linuxbox");
    linuxbox.state.seed(HOME_ARCHIVE, doc, now);
    expect(today(linuxbox)).toBe(4);
    expect(inMemory(linuxbox)).toBe(4);
    // and a second reading of it adds nothing.
    linuxbox.state.seed(HOME_ARCHIVE, doc, now);
    expect(today(linuxbox)).toBe(4);
    expect(inMemory(linuxbox)).toBe(4);
  });
});

describe("the registry's merge of a history", () => {
  it("adds the second of two same-millisecond navigations when the store has only the first, and nothing on a repeat", () => {
    const n = node("linuxbox");
    const at = Date.now() - 60_000;
    vi.setSystemTime(at + 60_000);
    n.store.appendPacerHistory(KEY, at);
    expect(n.registry.mergeHistory(KEY, [at, at, at + 5])).toBe(2);
    expect(n.store.pacerHistory(KEY, at - 1)).toEqual([at, at, at + 5]);
    expect(n.registry.mergeHistory(KEY, [at, at, at + 5])).toBe(0);
  });
});

describe("the pacer's merge", () => {
  const limits = { min_interval_ms: 0, jitter_ms: 0, max_per_hour: 1000, max_per_day: 1000 };
  it("adds each time as many times as it is given more than it has, and no time twice over", () => {
    vi.setSystemTime(new Date(2026, 11, 23, 12, 0, 0).getTime());
    const at = new Date(2026, 11, 23, 11, 50, 0).getTime();
    const pacer = new Pacer(limits, { history: [at] });
    expect(pacer.merge([at, at, at + 1])).toEqual([at, at + 1]);
    expect(pacer.timestamps).toEqual([at, at, at + 1]);
    expect(pacer.merge([at, at, at + 1])).toEqual([]);
    expect(pacer.merge([Number.NaN, Infinity])).toEqual([]);
  });
});
