/**
 * Second reading of card PC1 (24 December 2026): the first hand-over of `job-payments` with two machines whose overviews are the daemon's own. Made-up accounts, no key, no network.
 */
import { expect, it } from "vitest";
import { paymentsAdapter } from "../src/holds/job-adapters.ts";
import { PaygAccounts } from "../src/payments/accounts.ts";
import { CarriedPayments } from "../src/payments/carried.ts";
import { ChatLog } from "../src/payments/chat.ts";
import { MemoryKeyStore } from "../src/payments/key-store.ts";
import { PaygReadings } from "../src/payments/readings.ts";
import { Payments } from "../src/payments/service.ts";
import { PaygSubscriptions } from "../src/payments/subscriptions.ts";
import { Store } from "../src/store/index.ts";
import { refusingStrangers } from "./payments-fakes.ts";

const T0 = Date.parse("2026-12-26T15:00:00.000Z");
const HOUR = 3_600_000;
let now = T0;

function machine(name: "mini" | "linuxbox") {
  const store = new Store(":memory:");
  const carried = new CarriedPayments(null, () => now);
  const keys = new MemoryKeyStore();
  const accounts = new PaygAccounts({ store, keys, newId: (p) => `${p}-1`, onKey: () => {} });
  const log = new ChatLog({ store, now: () => new Date(now) });
  const service = new Payments({
    accounts, keys,
    secrets: { resolve: async () => { throw new Error("no"); }, presence: async (names) => Object.fromEntries(names.map((x) => [x, false])) },
    subscriptions: new PaygSubscriptions({ store, now: () => new Date(now) }),
    config: () => null, readings: () => ({}), ledger: new PaygReadings(store), chat: log,
    fetch: refusingStrangers(async () => ({ status: 200, json: async () => ({}) })),
    now: () => now, blocked: () => null,
  });
  const adapter = paymentsAdapter({ store, carried, now: () => new Date(now), chat: { record: () => undefined, own: () => name === "mini" } });
  return { name, store, accounts, service, adapter, said: () => store.paymentsChat().map((m) => `${m.role}: ${m.text}`) };
}
const handOver = (from: ReturnType<typeof machine>, to: ReturnType<typeof machine>) => to.adapter.import(JSON.parse(JSON.stringify(from.adapter.export())), { node: from.name, updatedAt: now });

async function start() {
  now = T0;
  const mini = machine("mini");
  const linuxbox = machine("linuxbox");
  const id = (await mini.accounts.create({ provider: "openrouter", label: "Router", key: "MADEUP-pc1_key_example789.xyz" })).id;
  mini.accounts.recordCheck(id, { ok: true, code: null, creditLeftUsd: 4 }, new Date(now));
  // Three days of balances on the mini: about 2 dollars a day, 4 left.
  for (const [ago, balanceUsd] of [[72, 10], [48, 8], [24, 6], [0, 4]] as const)
    mini.store.addPaygReading({ accountId: id, at: new Date(now - ago * HOUR).toISOString(), balanceUsd, spentUsd: null, period: null, spentTodayUsd: null, usageNote: null, meters: null, source: "api", ok: true, code: null });
  mini.store.addPaymentsChat({ at: new Date(now - HOUR), role: "user", text: "What is left on Router?", actions: null, itemId: null });
  mini.store.addPaymentsChat({ at: new Date(now - HOUR + 20_000), role: "assistant", text: "About 4 dollars.", actions: null, itemId: null });
  await mini.service.syncChat();
  return { mini, linuxbox };
}

it("P1: the owner's words and the answers are there once on both machines, over the first hand-over and back, with a message on each", async () => {
  const { mini, linuxbox } = await start();
  linuxbox.store.addPaymentsChat({ at: new Date(now - 2 * HOUR), role: "onebrowser", text: "a notice of its own, from before", actions: null, itemId: "x" });
  handOver(mini, linuxbox);
  now += HOUR;
  linuxbox.store.addPaymentsChat({ at: new Date(now), role: "user", text: "And today?", actions: null, itemId: null });
  handOver(linuxbox, mini);
  handOver(mini, linuxbox);
  handOver(linuxbox, mini);
  for (const m of [mini, linuxbox]) expect(m.said().filter((t) => !t.startsWith("onebrowser:"))).toEqual(["user: What is left on Router?", "assistant: About 4 dollars.", "user: And today?"]);
});

it("P2: a notice the mini raised from its own history of balances still stands on linuxbox: it isn't said to be resolved, nor raised again after the way back", async () => {
  const { mini, linuxbox } = await start();
  const raised = mini.said().filter((t) => t.startsWith("onebrowser:"));
  expect(raised).toHaveLength(1);
  expect(raised[0]).toContain("of balance left");
  handOver(mini, linuxbox);
  now += 60_000;
  await linuxbox.service.syncChat();
  now += 60_000;
  handOver(linuxbox, mini);
  await mini.service.syncChat();
  expect(mini.said().filter((t) => t.startsWith("onebrowser:"))).toEqual(raised);
});

it("P3: taken from a machine still on the build before (a state with no conversation in it), nothing of the owner's is lost or doubled once the newer build has it back", async () => {
  const { mini, linuxbox } = await start();
  const { chat: _none, ...before } = JSON.parse(JSON.stringify(mini.adapter.export())) as Record<string, unknown>;
  linuxbox.adapter.import(before, { node: "mini", updatedAt: now });
  now += 60_000;
  linuxbox.store.addPaymentsChat({ at: new Date(now), role: "user", text: "Said on linuxbox.", actions: null, itemId: null });
  handOver(linuxbox, mini);
  handOver(mini, linuxbox);
  for (const m of [mini, linuxbox]) expect(m.said().filter((t) => !t.startsWith("onebrowser:"))).toEqual(["user: What is left on Router?", "assistant: About 4 dollars.", "user: Said on linuxbox."]);
});
