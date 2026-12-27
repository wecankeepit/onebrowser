/** Second reading of card PC2 (24 December 2026): what a machine knows of a notice is of that one opening of it, and what stood on the mini before the first start with PC2 is the mini's. Made-up notices. */
import { expect, it } from "vitest";
import { paymentsAdapter } from "../src/holds/job-adapters.ts";
import { CarriedPayments } from "../src/payments/carried.ts";
import { ChatLog } from "../src/payments/chat.ts";
import { Store } from "../src/store/index.ts";

let now = Date.parse("2026-12-26T15:00:00.000Z");
function machine(name: "mini" | "linuxbox") {
  const store = new Store(":memory:");
  const adapter = paymentsAdapter({ store, carried: new CarriedPayments(null, () => now), now: () => new Date(now), chat: { record: () => undefined, own: () => name === "mini" } });
  const start = () => new ChatLog({ store, now: () => new Date(now) });
  const m = { name, store, adapter, log: start(), start, sync: (ids: string[]) => ((now += 60_000), m.log.sync(ids.map((id) => ({ id, severity: "act" as const, text: `About ${id}` })), { node: name })), said: () => store.paymentsChat().map((r) => r.text) };
  return m;
}
const handOver = (from: ReturnType<typeof machine>, to: ReturnType<typeof machine>) => ((now += 60_000), to.adapter.import(JSON.parse(JSON.stringify(from.adapter.export())), { node: from.name, updatedAt: now }));

it("Q1: seen here once, settled by the mini, raised by it anew later: linuxbox, which does not see the new one, says nothing of it", () => {
  const mini = machine("mini");
  const linuxbox = machine("linuxbox");
  mini.sync(["low_runway:a"]);
  handOver(mini, linuxbox);
  linuxbox.sync(["low_runway:a"]);
  handOver(linuxbox, mini);
  mini.sync([]);
  expect(mini.said()).toEqual(["About low_runway:a", "Resolved: About low_runway:a"]);
  mini.sync(["low_runway:a"]);
  handOver(mini, linuxbox);
  expect(linuxbox.sync([])).toEqual({ opened: 0, resolved: 0 });
  expect(linuxbox.said().filter((t) => t.startsWith("Resolved"))).toHaveLength(1);
});

it("Q2: a notice the mini raised on the build before, over by the time PC2 starts there, is said to be resolved", () => {
  const mini = machine("mini");
  // As the build before left it: open, raised by the mini itself, and nothing noted of who knows it.
  mini.store.addPaymentsChat({ at: new Date(now), role: "onebrowser", text: "About refused:a", actions: null, itemId: "refused:a" });
  mini.store.openChatItem("refused:a", "About refused:a", new Date(now));
  mini.log = mini.start();
  expect(mini.sync([])).toEqual({ opened: 0, resolved: 1 });
});
