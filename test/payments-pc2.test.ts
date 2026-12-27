/**
 * Card PC2 (24 December 2026), the repairs of the second reading of PC1: a machine says "Resolved" only of a notice it raised or has seen standing; a program signed out names its
 * machine, in the text and in the id, and notices already open under the old id are not told again; a failure of the conversation's carrying is said once, without a text.
 * Made-up accounts and words, no key, no network.
 */
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { paymentsAdapter } from "../src/holds/job-adapters.ts";
import { ChatLog } from "../src/payments/chat.ts";
import { CarriedPayments } from "../src/payments/carried.ts";
import { buildOverview, type ProgramLogin } from "../src/payments/overview.ts";
import { Store } from "../src/store/index.ts";

let now = Date.parse("2026-12-26T15:00:00.000Z");
const log = (store: Store) => new ChatLog({ store, now: () => new Date(now) });
const said = (store: Store) => store.paymentsChat().map((m) => `${m.role}: ${m.text}`);
const act = (id: string, text = `text of ${id}`) => ({ id, severity: "act" as const, text });

describe("a notice is said to be resolved only by a machine that knows it", () => {
  it("one taken in from the other machine, never seen standing here, stays open and says nothing, also over a restart", () => {
    const store = new Store(":memory:");
    store.takeChatItem({ itemId: "low:router", text: "Router: about 2 days of balance left", firstAt: new Date(now - 3_600_000).toISOString(), resolvedAt: null });
    expect(log(store).sync([])).toEqual({ opened: 0, resolved: 0 });
    // A restart: a new log over the same store knows no more than the first did.
    expect(log(store).sync([])).toEqual({ opened: 0, resolved: 0 });
    expect(store.openChatItems().has("low:router")).toBe(true);
    expect(said(store)).toEqual([]);
  });

  it("a notice taken in and then seen standing here is known: it is resolved, with a word, when it is gone", () => {
    const store = new Store(":memory:");
    store.takeChatItem({ itemId: "low:router", text: "Router: low", firstAt: new Date(now - 3_600_000).toISOString(), resolvedAt: null });
    const chat = log(store);
    expect(chat.sync([act("low:router", "Router: low")])).toEqual({ opened: 0, resolved: 0 });
    expect(chat.sync([])).toEqual({ opened: 0, resolved: 1 });
    expect(said(store)).toEqual(["onebrowser: Resolved: Router: low"]);
  });

  it("a notice this machine raised is resolved by it, and the way a single machine always did it is unchanged", () => {
    const store = new Store(":memory:");
    const chat = log(store);
    expect(chat.sync([act("a")])).toEqual({ opened: 1, resolved: 0 });
    expect(chat.sync([act("a")])).toEqual({ opened: 0, resolved: 0 });
    expect(chat.sync([])).toEqual({ opened: 0, resolved: 1 });
  });
});

describe("a program signed out names its machine", () => {
  const plan = { id: "gpt", provider: "openai", providerName: "openai", plan: "ChatGPT Plus", priceUsd: 10, interval: "month", perMonthUsd: 10, renewDay: null, surfaces: ["chatgpt.com", "codex"], note: "", allowance: { out: false, note: "" } };
  const totals = { monthlyUsd: 10, priced: 1, unpriced: 0, balanceUsd: 0, balanceAccounts: 0, meteredUsd: 0, meteredAccounts: 0, runwayDays: null, shortestRunwayDays: null };
  const view = (node?: string) =>
    buildOverview({ now: new Date(now), ...(node ? { node } : {}), accounts: [], subscriptions: [plan as never], totals, unproven: [], allowance: {}, programs: { codex: { signedOut: true, signIn: "codex login" } as ProgramLogin } }).needsYou[0]!;

  it("the text and the id carry the machine's name; two machines' notices are two notices", () => {
    const [a, b] = [view("mini"), view("linuxbox")];
    expect(a.text).toContain("is signed out on mini.");
    expect(b.text).toContain("is signed out on linuxbox.");
    expect(a.id).toBe("program_signed_out:codex:mini");
    expect(b.id).toBe("program_signed_out:codex:linuxbox");
  });

  it("without a name it is as it was (the mini's words, the old id)", () => {
    expect(view().id).toBe("program_signed_out:codex");
    expect(view().text).toContain("signed out on the mini");
  });

  it("the mini's open notice under the old id is the same notice under the new one: told no more, closed without a word", () => {
    const store = new Store(":memory:");
    store.openChatItem("program_signed_out:codex", "ChatGPT Plus: its program, codex, is signed out on the mini.", new Date(now - 86_400_000));
    const chat = log(store);
    expect(chat.sync([act("program_signed_out:codex:mini")], { node: "mini" })).toEqual({ opened: 0, resolved: 0 });
    expect(store.openChatItems().has("program_signed_out:codex")).toBe(false);
    expect(store.openChatItems().has("program_signed_out:codex:mini")).toBe(true);
    expect(said(store)).toEqual([]);
    // And once it is signed in again, the new notice is resolved as any is.
    expect(chat.sync([], { node: "mini" })).toEqual({ opened: 0, resolved: 1 });
  });

  it("the old id's notice that nothing stands behind any more is closed by the mini (it was the mini's), not by another machine", () => {
    const mini = new Store(":memory:");
    mini.openChatItem("program_signed_out:codex", "x signed out on the mini", new Date(now));
    expect(log(mini).sync([], { node: "mini" })).toEqual({ opened: 0, resolved: 1 });
    const other = new Store(":memory:");
    other.takeChatItem({ itemId: "program_signed_out:codex", text: "x signed out on the mini", firstAt: new Date(now).toISOString(), resolvedAt: null });
    expect(log(other).sync([], { node: "linuxbox" })).toEqual({ opened: 0, resolved: 0 });
  });
});

describe("the conversation's carrying fails in words", () => {
  it("is said once, with no text of the conversation, in both ways, and again after one that went well", () => {
    const store = new Store(":memory:");
    const events: { type: string; msg: string }[] = [];
    const adapter = paymentsAdapter({ store, carried: new CarriedPayments(null, () => now), now: () => new Date(now), chat: { record: (e) => void events.push(e), own: () => true } });
    store.addPaymentsChat({ at: new Date(now), role: "user", text: "a private sentence", actions: null, itemId: null });
    const real = store.paymentsChat.bind(store);
    (store as { paymentsChat: unknown }).paymentsChat = () => {
      throw new Error("a private sentence broke it");
    };
    adapter.export();
    adapter.export();
    expect(events.map((e) => e.type)).toEqual(["payments.chat_carry_failed"]);
    expect(JSON.stringify(events)).not.toContain("private");
    (store as { paymentsChat: unknown }).paymentsChat = real;
    adapter.export();
    (store as { paymentsChat: unknown }).paymentsChat = () => {
      throw new Error("again");
    };
    adapter.export();
    expect(events.map((e) => e.type)).toEqual(["payments.chat_carry_failed", "payments.chat_carry_failed"]);
    // The way in.
    const taking = paymentsAdapter({ store, carried: new CarriedPayments(null, () => now), now: () => new Date(now), chat: { record: (e) => void events.push(e), own: () => true } });
    (store as { takePaymentsChat: unknown }).takePaymentsChat = () => {
      throw new Error("a private sentence again");
    };
    const state = { chat: { messages: [{ at: new Date(now).toISOString(), role: "user", text: "hello", actions: null, itemId: null }], items: [] } };
    taking.import(state as never, { node: "mini", updatedAt: now });
    taking.import(state as never, { node: "mini", updatedAt: now });
    expect(events.filter((e) => e.type === "payments.chat_carry_failed")).toHaveLength(3);
    expect(JSON.stringify(events)).not.toContain("private");
  });
});

describe("what a machine knows is kept over a stop (a file of ids)", () => {
  const dir = mkdtempSync(join(tmpdir(), "pc2-"));
  const known = (name: string) => join(dir, `${name}.json`);
  const make = (store: Store, file: string, own: boolean, events: { type: string; msg: string }[] = []) => new ChatLog({ store, now: () => new Date(now), knownFile: file, own: () => own, record: (e) => void events.push(e) });

  it("raised, stopped, settled meanwhile, started: Resolved once", () => {
    const store = new Store(":memory:");
    const file = known("raised");
    expect(make(store, file, true).sync([act("low:router", "Router: low")])).toEqual({ opened: 1, resolved: 0 });
    // The stop: a new log over the same store and file; the notice stands no more.
    const again = make(store, file, true);
    expect(again.sync([])).toEqual({ opened: 0, resolved: 1 });
    expect(said(store).filter((t) => t.includes("Resolved"))).toEqual(["onebrowser: Resolved: Router: low"]);
    expect(again.sync([])).toEqual({ opened: 0, resolved: 0 });
  });

  it("the machine that only took it in says nothing, over a stop too, and holds nothing in its file", () => {
    const store = new Store(":memory:");
    const file = known("took");
    store.takeChatItem({ itemId: "low:router", text: "Router: low", firstAt: new Date(now).toISOString(), resolvedAt: null });
    expect(make(store, file, false).sync([])).toEqual({ opened: 0, resolved: 0 });
    expect(make(store, file, false).sync([])).toEqual({ opened: 0, resolved: 0 });
    expect(said(store)).toEqual([]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ items: [] });
  });

  it("the first start with this build: on the record's own machine every open notice is its own, on another none is", () => {
    const [mini, other] = [new Store(":memory:"), new Store(":memory:")];
    for (const s of [mini, other]) s.openChatItem("old:one", "an old notice", new Date(now - 86_400_000));
    const events: { type: string; msg: string }[] = [];
    expect(make(mini, known("mini-first"), true, events).sync([])).toEqual({ opened: 0, resolved: 1 });
    expect(events.filter((e) => e.type === "payments.chat_known")).toHaveLength(1);
    expect(make(other, known("other-first"), false).sync([])).toEqual({ opened: 0, resolved: 0 });
  });

  it("the file is ids with the time of the opening only, no text, mode 600, and an unreadable one gives an empty set and one warning, resolving nothing", () => {
    const store = new Store(":memory:");
    const file = known("ids");
    const chat = make(store, file, true);
    chat.sync([act("a", "a private sentence")]);
    expect(readFileSync(file, "utf8")).not.toContain("private");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, "utf8")).items).toEqual([{ id: "a", at: expect.stringMatching(/^\d{4}-/) }]);
    writeFileSync(file, "{ not json");
    const events: { type: string; msg: string }[] = [];
    expect(make(store, file, true, events).sync([])).toEqual({ opened: 0, resolved: 0 });
    expect(events).toEqual([expect.objectContaining({ level: "warn", type: "payments.chat_known" })]);
  });

  it("the time of the opening is kept over a restart: one settled and raised anew by another machine is not known here, one still the same opening is", () => {
    const store = new Store(":memory:");
    const file = known("opening");
    make(store, file, false).sync([act("a", "A")]);
    // Another machine settled it and raised it again (a new opening, as the hand-over leaves it in this store).
    store.resolveChatItem("a", new Date("2026-12-26T16:00:00Z"));
    store.openChatItem("a", "A", new Date("2026-12-26T17:00:00Z"));
    expect(make(store, file, false).sync([])).toEqual({ opened: 0, resolved: 0 });
    // The same opening, still standing here: known.
    const store2 = new Store(":memory:");
    const file2 = known("same");
    make(store2, file2, false).sync([act("a", "A")]);
    expect(make(store2, file2, false).sync([])).toEqual({ opened: 0, resolved: 1 });
  });

  it("the first start on the record's machine takes in its own open notices, but not one whose id names another machine", () => {
    const store = new Store(":memory:");
    store.openChatItem("program_signed_out:opencode:linuxbox", "Opencode is signed out on linuxbox", new Date("2026-12-26T15:00:00Z"));
    store.openChatItem("low_runway:a", "Low", new Date("2026-12-26T15:00:00Z"));
    expect(make(store, known("adopt"), true).sync([], { node: "mini" })).toEqual({ opened: 0, resolved: 1 });
    expect([...store.openChatItems().keys()]).toEqual(["program_signed_out:opencode:linuxbox"]);
  });
});
