/** Second reading of card SO1 (24 December 2026): the second look that is turned away, and two sightings a restart lies between. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SECOND_LOOK_MS, SignedOutWatch } from "../src/seats/signed-out.ts";
import { Store } from "../src/store/index.ts";

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 24, 9, 16, 0);
let clock = T0;
beforeEach(() => void (vi.useFakeTimers({ toFake: ["Date"] }), vi.setSystemTime(T0), (clock = T0)));
afterEach(() => vi.useRealTimers());
const at = (ms: number) => void ((clock = T0 + ms), vi.setSystemTime(clock));

function watch(store = new Store(":memory:")) {
  const looks: string[] = [];
  const sent: string[] = [];
  const free = { v: true };
  const w = new SignedOutWatch({
    node: "mini", store,
    record: (event) => void store.appendEvent({ ...event, at: new Date(clock).toISOString() } as never),
    note: () => undefined,
    // As main.ts gives it, but for the answer `SeatReader.start` gives: refused while another reading or a make runs.
    askReading: ((site: string) => (free.v ? (looks.push(site), true) : false)) as never,
    mine: () => true, quiet: async () => false,
    send: async (n) => (sent.push(n.body), "sent"),
    url: () => "<dashboard>", now: () => clock,
  });
  return { w, store, looks, sent, free };
}

it("X1: a second look refused because another reading runs is made at the next tick, not a day later", async () => {
  const m = watch();
  m.w.sight("claude.ai", "signed_out", "reading");
  at(SECOND_LOOK_MS + MIN);
  m.free.v = false;
  await m.w.tick();
  expect(m.looks).toEqual([]);
  m.free.v = true;
  at(SECOND_LOOK_MS + 2 * MIN);
  await m.w.tick();
  expect(m.looks).toEqual(["claude.ai"]);
  expect(m.store.eventsOfType("seat.signed_out_second_look", { since: "2026-12-24", limit: 9 })).toHaveLength(1);
});

it("X2: a turn's sighting, a restart, and a second turn a minute later: one kind of look in one minute confirms nothing", async () => {
  const m = watch();
  m.w.sight("claude.ai", "signed_out", "turn");
  at(MIN);
  const again = watch(m.store);
  again.w.sight("claude.ai", "signed_out", "turn");
  expect(again.w.signedOut("claude.ai")).toBe(false);
});
