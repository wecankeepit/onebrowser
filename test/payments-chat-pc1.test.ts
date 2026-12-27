/**
 * Card PC1 (contract multi-node §14.3a): the Payments page's conversation goes with `job-payments`. Fixtures only: in-memory stores, no provider, no model, no cloud.
 * Every "key" here is made up.
 */
import { JSDOM } from "jsdom";
import Fastify from "fastify";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { placeChatMessages, sendFailed } from "../src/ui/payments-view.js";
import { registerPaymentsRoutes } from "../src/api/payments.ts";
import { paymentsAdapter } from "../src/holds/job-adapters.ts";
import { JobStates } from "../src/holds/job-state.ts";
import { CHAT_CARRY_BYTES, CHAT_CARRY_MESSAGES, cleanChat, exportChat, keyShaped, takeChat } from "../src/payments/chat-carry.ts";
import { CHAT_KEEP, Chat, ChatLog } from "../src/payments/chat.ts";
import { PaygAccounts } from "../src/payments/accounts.ts";
import { CarriedPayments } from "../src/payments/carried.ts";
import { MemoryKeyStore } from "../src/payments/key-store.ts";
import { PaygReadings } from "../src/payments/readings.ts";
import { Payments } from "../src/payments/service.ts";
import { PaygSubscriptions } from "../src/payments/subscriptions.ts";
import { Store } from "../src/store/index.ts";
import { refusingStrangers } from "./payments-fakes.ts";

const NOW = Date.parse("2026-12-24T15:00:00.000Z");
const KEYISH = `sk-${"ExamPLeH7jK9mN1pQ3rS5tU7vW9xY1zA".repeat(1)}`;
const at = (min: number) => new Date(NOW - min * 60_000).toISOString();
type Events = { level: string; type: string; msg: string }[];

function node(name: string, withChat = true) {
  const store = new Store(":memory:");
  const events: Events = [];
  const carried = new CarriedPayments(null, () => NOW);
  const adapter = () => paymentsAdapter({ store, carried, now: () => new Date(NOW), ...(withChat ? { chat: { record: (e) => events.push(e), own: () => name === "mini" } } : {}) });
  const log = new ChatLog({ store, record: (e) => events.push(e), now: () => new Date(NOW) });
  return { name, store, events, adapter, log, carried };
}
type Node = ReturnType<typeof node>;
const say = (n: Node, min: number, role: "user" | "onebrowser" | "assistant", text: string, extra: { actions?: unknown[]; itemId?: string } = {}) =>
  n.store.addPaymentsChat({ at: new Date(NOW - min * 60_000), role, text, actions: (extra.actions as never) ?? null, itemId: extra.itemId ?? null });
const texts = (n: Node) => n.store.paymentsChat().map((m) => `${m.role}:${m.text}`);
const handOver = (from: Node, to: Node) => to.adapter().import(from.adapter().export() as Record<string, unknown>, { node: from.name } as never);

describe("the conversation goes in the state under `chat`", () => {
  it("is the newest messages and every notice, as {at, role, text, actions, itemId} and {itemId, text, firstAt, resolvedAt}", () => {
    const a = node("mini");
    say(a, 30, "onebrowser", "DS: DeepSeek refuses this key.", { itemId: "refused:ds-1" });
    say(a, 20, "user", "what do I owe?");
    say(a, 19, "assistant", "Not much.", { actions: [{ type: "set_cap", accountId: "ds-1", value: 5, label: "Cap DS at $5 a day" }] });
    a.store.openChatItem("refused:ds-1", "DS: DeepSeek refuses this key.", new Date(NOW - 30 * 60_000));
    a.store.openChatItem("old:x", "Old thing", new Date(NOW - 90 * 60_000));
    a.store.resolveChatItem("old:x", new Date(NOW - 80 * 60_000));
    const state = a.adapter().export() as Record<string, any>;
    expect(Object.keys(state["chat"]).sort()).toEqual(["items", "messages"]);
    expect(state["chat"].messages).toEqual([
      { at: at(30), role: "onebrowser", text: "DS: DeepSeek refuses this key.", actions: null, itemId: "refused:ds-1" },
      { at: at(20), role: "user", text: "what do I owe?", actions: null, itemId: null },
      { at: at(19), role: "assistant", text: "Not much.", actions: [{ type: "set_cap", label: "Cap DS at $5 a day", accountId: "ds-1", value: 5 }], itemId: null },
    ]);
    expect(state["chat"].items).toEqual([
      { itemId: "old:x", text: "Old thing", firstAt: at(90), resolvedAt: at(80) },
      { itemId: "refused:ds-1", text: "DS: DeepSeek refuses this key.", firstAt: at(30), resolvedAt: null },
    ]);
    // The rest of the state is written as before.
    expect(state).toHaveProperty("accounts");
    expect(state).toHaveProperty("subscriptions");
  });

  it("is taken in by the next holder: the same messages, row numbers its own; a hand-over and back, and again, doubles nothing", () => {
    const a = node("mini");
    const b = node("linuxbox");
    say(a, 200, "user", "an earlier thing");
    for (let i = 0; i < 5; i++) say(a, 30 - i, i % 2 ? "assistant" : "user", `line ${i}`);
    handOver(a, b);
    expect(texts(b)).toEqual(texts(a));
    expect(b.store.paymentsChat().map((m) => m.id)).toEqual([1, 2, 3, 4, 5, 6]);
    // Back to the first, which takes the second's in: none of it is doubled.
    handOver(b, a);
    expect(a.store.paymentsChat()).toHaveLength(6);
    // And once more each way, the same documents again.
    handOver(a, b);
    handOver(b, a);
    handOver(b, a);
    expect(a.store.paymentsChat()).toHaveLength(6);
    expect(b.store.paymentsChat()).toHaveLength(6);
    // Nothing was removed from either.
    expect(texts(a)).toEqual(expect.arrayContaining(texts(b).map((t) => t)));
  });

  it("the page's `sinceId` polling still shows what was taken in", () => {
    const a = node("mini");
    const b = node("linuxbox");
    say(b, 100, "user", "own");
    const latest = b.log.latestId();
    say(a, 10, "onebrowser", "told on the mini", { itemId: "n:1" });
    say(a, 9, "assistant", "answered on the mini");
    handOver(a, b);
    const since = b.log.list({ sinceId: latest });
    expect(since.map((m) => m.text)).toEqual(["told on the mini", "answered on the mini"]);
    expect(since.every((m) => m.id > latest)).toBe(true);
    // The route's `latest`, as the page reads it, moved.
    expect(b.log.latestId()).toBeGreaterThan(latest);
  });
});

describe("never a key", () => {
  it("a made-up key-shaped text is recognised, and an address in a notice is not one", () => {
    expect(keyShaped(KEYISH)).toBe(true);
    expect(keyShaped(`my key is ${KEYISH} ok`)).toBe(true);
    expect(keyShaped("⟦K1⟧")).toBe(true);
    expect(keyShaped("DS: DeepSeek refuses this key. Replace it. https://platform.deepseek.com/api_keys")).toBe(false);
    expect(keyShaped("openai-1a2b3c4d")).toBe(false);
  });

  it("goes neither out nor in, counted, and its text is in no event", () => {
    const a = node("mini");
    const b = node("linuxbox");
    say(a, 10, "user", "fine one");
    // A row that got into a store some other way (an older build, a hand edit): it is not written to the document.
    a.store.addPaymentsChat({ at: new Date(NOW - 9 * 60_000), role: "user", text: `use ${KEYISH} please`, actions: null, itemId: null });
    a.store.openChatItem("k:1", `leak ${KEYISH}`, new Date(NOW - 8 * 60_000));
    const out = a.adapter().export() as Record<string, any>;
    expect(JSON.stringify(out)).not.toContain(KEYISH);
    expect(out["chat"].messages.map((m: any) => m.text)).toEqual(["fine one"]);
    expect(out["chat"].items).toEqual([]);
    expect(a.events.filter((e) => e.type === "payments.chat_kept").map((e) => e.msg)).toEqual(["2 messages of the conversation look like a key and are not carried"]);
    // Said again only when the count changes.
    a.adapter().export();
    expect(a.events.filter((e) => e.type === "payments.chat_kept")).toHaveLength(1);

    // A document written by something else, with a key in it: left out when taken in.
    const forged = { chat: { messages: [{ at: at(5), role: "assistant", text: `try ${KEYISH}`, actions: null, itemId: null }, { at: at(4), role: "user", text: "ok text", actions: null, itemId: null }], items: [{ itemId: "x:1", text: `see ${KEYISH}`, firstAt: at(5), resolvedAt: null }] } };
    b.adapter().import(forged as never, { node: "mini" } as never);
    expect(texts(b)).toEqual(["user:ok text"]);
    expect(b.store.openChatItems().size).toBe(0);
    expect(b.events.filter((e) => e.type === "payments.chat_kept").map((e) => e.msg)).toEqual(["2 messages taken from the state look like a key and were left out"]);
    for (const n of [a, b]) expect(JSON.stringify(n.events)).not.toContain(KEYISH);
    // An action with a key in its label is dropped alone; the message stays.
    const withAction = cleanChat({ messages: [{ at: at(3), role: "assistant", text: "do this", actions: [{ type: "recheck", accountId: "ds-1", label: `Recheck ${KEYISH}` }, { type: "recheck", accountId: "ds-2", label: "Recheck DS" }], itemId: null }], items: [] }, NOW)!;
    expect(withAction.chat.messages[0]!.actions).toEqual([{ type: "recheck", label: "Recheck DS", accountId: "ds-2" }]);
  });

  it("a message that is not well formed (a time in the future, a role of nobody's, too long) is not taken", () => {
    const b = node("linuxbox");
    const bad = [
      { at: new Date(NOW + 3_600_000).toISOString(), role: "user", text: "from the future", actions: null, itemId: null },
      { at: at(5), role: "root", text: "nobody", actions: null, itemId: null },
      { at: at(5), role: "user", text: "x".repeat(4001), actions: null, itemId: null },
      { at: "yesterday", role: "user", text: "no time", actions: null, itemId: null },
      "not a map",
    ];
    expect(takeChat(b.store, { messages: bad, items: [] }, NOW)).toEqual({ messages: 0, items: 0, kept: 0 });
    expect(b.store.paymentsChat()).toEqual([]);
  });
});

describe("notices: an open one isn't raised twice, a settled one doesn't come back", () => {
  it("the next holder knows what was told: nothing said again, and a resolution said once by the one that raised it", () => {
    const a = node("mini");
    const b = node("linuxbox");
    const act = (id: string) => ({ id, severity: "act" as const, text: `Needs you: ${id}` });
    a.log.sync([act("n:open"), act("n:settling")]);
    a.log.sync([act("n:open")]);
    expect(texts(a)).toEqual(["onebrowser:Needs you: n:open", "onebrowser:Needs you: n:settling", "onebrowser:Resolved: Needs you: n:settling"]);
    // Linuxbox took the job over with its own overview showing the same open one: it says nothing again.
    handOver(a, b);
    expect(b.log.sync([act("n:open")])).toEqual({ opened: 0, resolved: 0 });
    expect(b.store.paymentsChat()).toHaveLength(3);
    // The settled one is settled there too: it is not raised, and the other is resolved there once.
    expect(b.log.sync([])).toEqual({ opened: 0, resolved: 1 });
    expect(b.log.sync([])).toEqual({ opened: 0, resolved: 0 });
    // Without taking in, the same machine would have raised "n:open" a second time: the thing PC1 prevents.
    const lone = node("linuxbox");
    expect(lone.log.sync([act("n:open")])).toEqual({ opened: 1, resolved: 0 });
  });

  it("a notice open here that the holder settled is settled here, said by none; one it raised anew after a settling stands open; an older word changes nothing", () => {
    const a = node("mini");
    const b = node("linuxbox");
    b.store.openChatItem("n:a", "A", new Date(NOW - 120 * 60_000));
    b.store.openChatItem("n:b", "B", new Date(NOW - 120 * 60_000));
    b.store.openChatItem("n:c", "C", new Date(NOW - 50 * 60_000));
    b.store.resolveChatItem("n:c", new Date(NOW - 40 * 60_000));
    // The holder: a settled at -60; b settled and raised anew at -30; c was opened at -100 and settled at -90 (older than what b knows).
    a.store.openChatItem("n:a", "A", new Date(NOW - 120 * 60_000));
    a.store.resolveChatItem("n:a", new Date(NOW - 60 * 60_000));
    a.store.openChatItem("n:b", "B", new Date(NOW - 120 * 60_000));
    a.store.resolveChatItem("n:b", new Date(NOW - 90 * 60_000));
    a.store.openChatItem("n:b", "B", new Date(NOW - 30 * 60_000));
    a.store.openChatItem("n:c", "C", new Date(NOW - 100 * 60_000));
    a.store.resolveChatItem("n:c", new Date(NOW - 90 * 60_000));
    handOver(a, b);
    expect([...b.store.openChatItems().keys()]).toEqual(["n:b"]);
    const items = Object.fromEntries(b.store.paymentsChatItems().map((i) => [i.itemId, i]));
    expect(items["n:a"]!.resolvedAt).toBe(at(60));
    expect(items["n:b"]).toMatchObject({ firstAt: at(30), resolvedAt: null });
    // c: b's own word was its own (set aside at the first take-in), so the state's stands.
    expect(items["n:c"]).toMatchObject({ firstAt: at(100), resolvedAt: at(90) });
    // Taking in again changes nothing.
    expect(takeChat(b.store, (a.adapter().export() as any).chat, NOW)).toMatchObject({ messages: 0, items: 0 });
  });

  it("only the holder adds: a node that does not run payments now tells nothing of its own, and tells again when it holds the job", async () => {
    const store = new Store(":memory:");
    const events: Events = [];
    let blocked: string | null = "held by mini";
    const subscriptions = new PaygSubscriptions({ store, now: () => new Date(NOW) });
    const accounts = new PaygAccounts({ store, keys: new MemoryKeyStore(), newId: (p) => `${p}-1`, onKey: () => {} });
    const log = new ChatLog({ store, record: (e) => events.push(e), now: () => new Date(NOW) });
    const service = new Payments({
      accounts,
      keys: new MemoryKeyStore(),
      secrets: { resolve: async () => { throw new Error("no"); }, presence: async (names) => Object.fromEntries(names.map((x) => [x, false])) },
      subscriptions,
      config: () => null,
      readings: () => ({}),
      ledger: new PaygReadings(store),
      chat: log,
      fetch: refusingStrangers(async () => ({ status: 200, json: async () => ({}) })),
      record: (e) => events.push(e),
      now: () => NOW,
      blocked: () => blocked,
    });
    const acct = await accounts.create({ provider: "deepseek", label: "DS", key: "MADEUP-pc1_key_example789.xyz" });
    accounts.recordCheck(acct.id, { ok: false, code: "unauthorized", creditLeftUsd: null }, new Date(NOW));
    expect(await service.syncChat()).toEqual({ opened: 0, resolved: 0 });
    expect(store.paymentsChat()).toEqual([]);
    blocked = null;
    expect(await service.syncChat()).toEqual({ opened: 1, resolved: 0 });
    expect(store.paymentsChat()).toHaveLength(1);
  });
});

describe("the conversation is in the order it was said", () => {
  it("a message taken in stands where it was said, not where it was taken in, and `sinceId` still finds it as new", () => {
    const a = node("mini");
    const b = node("linuxbox");
    say(a, 50, "user", "said first on the mini");
    say(a, 40, "assistant", "answered on the mini");
    handOver(a, b);
    const seen = b.store.paymentsChat().reduce((m, r) => Math.max(m, r.id), 0);
    say(b, 10, "onebrowser", "newest, written here");
    // A message said earlier than that, but taken in later.
    say(a, 20, "user", "said in between on the mini");
    handOver(a, b);
    expect(b.store.paymentsChat().map((m) => m.text)).toEqual(["said first on the mini", "answered on the mini", "said in between on the mini", "newest, written here"]);
    // The polling by row number: both of the later rows are new, in the order said.
    expect(b.log.list({ sinceId: seen }).map((m) => m.text)).toEqual(["said in between on the mini", "newest, written here"]);
    // The newest hundred are by time too.
    expect(exportChat(b.store, NOW).chat.messages.map((m) => m.text).at(-1)).toBe("newest, written here");
  });
});

describe("`latest` is the highest row number of what is listed", () => {
  it("not the newest by time: after a take-in a caller that goes on from `latest` does not get the taken messages again; 0 where nothing is listed; the cut is respected", async () => {
    const a = node("mini");
    const b = node("linuxbox");
    expect(b.log.latestId()).toBe(0);
    say(b, 100, "user", "written on linuxbox before the cut");
    say(a, 50, "user", "said first");
    say(a, 40, "assistant", "answered");
    handOver(a, b);
    // Said later in time, taken in later (a higher row number); then a message said earlier than the newest is taken in last.
    say(b, 5, "onebrowser", "newest by time");
    say(a, 20, "user", "in between");
    handOver(a, b);
    const listed = b.store.paymentsChat();
    expect(listed.at(-1)!.text).toBe("newest by time");
    const highest = Math.max(...listed.map((m) => m.id));
    expect(listed.at(-1)!.id).toBeLessThan(highest);
    expect(b.log.latestId()).toBe(highest);
    // The route answers the same, and from it nothing more is new.
    const server = Fastify();
    registerPaymentsRoutes(server, { accounts: {} as never, view: { syncChat: async () => ({ opened: 0, resolved: 0 }), chatBlocked: () => null } as never, subscriptions: {} as never, chat: { log: b.log } as never }, async () => true);
    const got = (await server.inject({ method: "GET", url: "/api/payments/chat" })).json() as { latest: number };
    expect(got.latest).toBe(highest);
    const next = (await server.inject({ method: "GET", url: `/api/payments/chat?since=${got.latest}` })).json() as { messages: unknown[] };
    expect(next.messages).toEqual([]);
  });
});

describe("the page's code", () => {
  const dom = () => new JSDOM("<ol id='log'></ol><p id='status' hidden></p><textarea id='box'></textarea>");
  const make = (doc: Document) => (m: { id: number; at: string; text: string }) => {
    const li = doc.createElement("li");
    li.textContent = m.text;
    return li;
  };

  it("a message with an older `at` lands in its place, and the polling goes by row number", () => {
    const { document } = dom().window;
    const log = document.getElementById("log")!;
    let last = placeChatMessages(log, [{ id: 1, at: at(50), text: "first" }, { id: 2, at: at(10), text: "newest" }] as never, 0, make(document));
    expect(last).toBe(2);
    // Taken in later (row 3) but said between the two; and one already shown.
    last = placeChatMessages(log, [{ id: 2, at: at(10), text: "newest" }, { id: 3, at: at(30), text: "in between" }] as never, last, make(document));
    expect(last).toBe(3);
    expect([...log.children].map((c) => c.textContent)).toEqual(["first", "in between", "newest"]);
    // Equal times stay in the order they come; nothing new returns the same `last`.
    last = placeChatMessages(log, [{ id: 4, at: at(30), text: "same time" }] as never, last, make(document));
    expect([...log.children].map((c) => c.textContent)).toEqual(["first", "in between", "same time", "newest"]);
    expect(placeChatMessages(log, [], last, make(document))).toBe(4);
  });

  it("after a 409 the text is still in the box and the sentence stands beneath it, with the holder as a link where its address is known (https only)", () => {
    const { document } = dom().window;
    const ui = { box: document.getElementById("box") as HTMLTextAreaElement, status: document.getElementById("status")! };
    const link = (url: string, words: string) => {
      if (!/^https:\/\//.test(url)) return null;
      const a = document.createElement("a");
      a.href = url;
      a.textContent = words;
      return a;
    };
    const held = Object.assign(new Error("Payments runs on mini now. Send this message there."), { code: "held_elsewhere", holder: { node: "mini", url: "https://mini.example.test/" } });
    ui.box.value = "";
    sendFailed(ui, "how much did I spend?", held, link);
    expect(ui.box.value).toBe("how much did I spend?");
    expect(ui.status.hidden).toBe(false);
    expect(ui.status.textContent).toBe("Payments runs on mini now. Send this message there. mini");
    expect(ui.status.querySelector("a")?.getAttribute("href")).toBe("https://mini.example.test/");
    // No address, or one that is not https: the sentence only.
    for (const holder of [{ node: "mini", url: null }, { node: "mini", url: "http://mini.example.test/" }, null]) {
      sendFailed(ui, "again", Object.assign(new Error("Payments runs on mini now. Send this message there."), { code: "held_elsewhere", holder }), link);
      expect(ui.status.querySelector("a")).toBeNull();
      expect(ui.status.textContent).toBe("Payments runs on mini now. Send this message there.");
      expect(ui.box.value).toBe("again");
    }
    // Another failure: its own words, no link.
    sendFailed(ui, "x", Object.assign(new Error("no answer this time; try again"), { code: "chat_failed" }), link);
    expect(ui.status.textContent).toBe("no answer this time; try again");
  });

  it("the page wires both in (the code that is not in the tested module)", () => {
    const js = readFileSync(new URL("../src/ui/payments.js", import.meta.url), "utf8");
    expect(js).toContain("chatLast = placeChatMessages(chatUi.log, messages, chatLast, chatMessage);");
    expect(js).toContain("sendFailed(chatUi, text, error, goLink);");
    // After a send the page asks for all that is new: shown from the answer, its two high row numbers would pass over messages taken in since the last look.
    expect(js).toMatch(/await call\("POST", "\/api\/payments\/chat", \{ text \}\);[\s\S]{0,300}await loadChat\(\);/);
    expect(js.match(/addChat\(answer\.messages\)/g)).toHaveLength(1);
  });
});

describe("a notice raised by a standby itself does not undo what the holder settled", () => {
  const DEC10 = new Date("2026-12-10T12:00:00.000Z");
  it("settled on the mini on 10 December, raised by linuxbox itself on the 23rd: after the take-over it stays settled, on the mini too after the way back", () => {
    const a = node("mini");
    const b = node("linuxbox");
    a.store.openChatItem("n:x", "Needs you: n:x", new Date(DEC10.getTime() - 3_600_000));
    a.store.resolveChatItem("n:x", DEC10);
    b.store.openChatItem("n:x", "Needs you: n:x", new Date("2026-12-23T09:00:00.000Z"));
    expect(b.store.openChatItems().has("n:x")).toBe(true);
    handOver(a, b);
    const mine = Object.fromEntries(b.store.paymentsChatItems().map((i) => [i.itemId, i]));
    expect(mine["n:x"]).toMatchObject({ resolvedAt: DEC10.toISOString() });
    expect(b.store.openChatItems().size).toBe(0);
    expect(b.log.sync([])).toEqual({ opened: 0, resolved: 0 });
    // And back: the mini's own record is as it was.
    handOver(b, a);
    expect(a.store.paymentsChatItems().find((i) => i.itemId === "n:x")).toMatchObject({ resolvedAt: DEC10.toISOString() });
    expect(a.store.openChatItems().size).toBe(0);
  });
});

describe("a message written a second before the hand-over is there on the next holder (HB4's `owes`)", () => {
  it("the state is owed while it holds a message not yet written, and once written the next holder has it", async () => {
    const docs = new Map<string, Record<string, unknown>>();
    let clock = NOW;
    const client = {
      async get(path: string) { const d = docs.get(path); return d ? { path, data: structuredClone(d), updateTime: "v" } : null; },
      async commit(path: string, data: Record<string, unknown>) { docs.set(path, { ...structuredClone(data), updatedAt: new Date(clock).toISOString() }); return { updateTime: "v" }; },
    };
    const holds = { governs: () => true, usable: () => true, holdsDocument: () => true };
    const states = (n: Node) => new JobStates({ node: n.name, session: () => ({ store: client as never, owner: "owner" }), holds: () => holds, enabled: () => true, adapters: () => [n.adapter()], record: () => {}, now: () => clock });
    const a = node("mini");
    const b = node("linuxbox");
    const sa = states(a);
    const sb = states(b);
    await sa.tick();
    say(a, 5, "user", "an early message");
    clock += 61_000;
    await sa.tick();
    expect(sa.owes("payments")).toBe(false);
    // A second before the hand-over.
    say(a, 0, "assistant", "written just before");
    expect(sa.owes("payments")).toBe(true);
    clock += 61_000;
    await sa.tick();
    expect(sa.owes("payments")).toBe(false);
    await sb.tick();
    expect(texts(b)).toEqual(["user:an early message", "assistant:written just before"]);
  });
});

describe("what a standby wrote on its own before this card", () => {
  const act = (id: string) => ({ id, severity: "act" as const, text: `Needs you: ${id}` });

  it("is neither written into the state nor listed as told: the first take-in cuts it off, nothing is deleted, and the holder tells it afresh", () => {
    const a = node("mini");
    const b = node("linuxbox");
    // Linuxbox raised these itself while it did not hold the job.
    b.log.sync([act("n:x"), act("n:y")]);
    say(b, 500, "user", "typed on linuxbox");
    say(a, 30, "onebrowser", "Needs you: n:x", { itemId: "n:x" });
    a.store.openChatItem("n:x", "Needs you: n:x", new Date(NOW - 30 * 60_000));
    handOver(a, b);
    // The page lists the carried only; what the node wrote itself stays in its store (nothing was deleted).
    expect(texts(b)).toEqual(["onebrowser:Needs you: n:x"]);
    expect(b.store.paymentsChat({ all: true })).toHaveLength(4);
    const out = b.adapter().export() as any;
    expect(out.chat.messages.map((m: any) => m.text)).toEqual(["Needs you: n:x"]);
    expect(out.chat.items.map((i: any) => i.itemId)).toEqual(["n:x"]);
    // As the holder it tells y (its own record of y was set aside), and x not again.
    expect(b.log.sync([act("n:x"), act("n:y")])).toEqual({ opened: 1, resolved: 0 });
    expect((b.adapter().export() as any).chat.items.map((i: any) => i.itemId)).toEqual(["n:x", "n:y"]);
    // The cut is made once: a later take-in does not move it.
    const cut = b.store.chatCut();
    handOver(a, b);
    expect(b.store.chatCut()).toBe(cut);
  });

  it("the mini's own rows are the record: nothing is set aside there", () => {
    const a = node("mini");
    say(a, 30, "user", "the history");
    handOver(node("linuxbox"), a);
    expect(a.store.chatCut()).toBeNull();
    expect((a.adapter().export() as any).chat.messages.map((m: any) => m.text)).toEqual(["the history"]);
  });
});

describe("taking in removes nothing", () => {
  it("a machine with 500 rows of its own takes 100 more and keeps them all; the next message it writes itself prunes as before", () => {
    const a = node("mini");
    const b = node("linuxbox");
    for (let i = 0; i < 500; i++) say(b, 5000 - i, "user", `own ${i}`);
    for (let i = 0; i < 100; i++) say(a, 200 - i, "user", `mini ${i}`);
    handOver(a, b);
    expect(b.store.paymentsChat({ all: true, limit: 5000 })).toHaveLength(600);
    say(b, 0, "user", "said here");
    expect(b.store.paymentsChat({ all: true, limit: 5000 })).toHaveLength(500);
  });

  it("an answer being made is said by `busy`, and only then", async () => {
    const a = node("mini");
    let end: () => void = () => undefined;
    const chat = new Chat({ log: a.log, run: () => new Promise((resolve) => (end = () => resolve({ ok: true, answer: { reply: "ok", actions: [] }, steps: 1, ms: 1 } as never))), snapshot: async () => ({ overview: { needsYou: [], payg: [], subscriptions: [] }, accounts: [] }) as never, record: () => undefined });
    expect(chat.busy).toBe(false);
    const turn = chat.turn({ text: "how much did I spend?" }).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(chat.busy).toBe(true);
    end();
    await turn;
    expect(chat.busy).toBe(false);
  });
});

describe("a machine without the job refuses to be talked to", () => {
  async function app(blocked: string | null, holder: { node: string | null; url: string | null } | null) {
    const store = new Store(":memory:");
    const events: Events = [];
    const asked: string[] = [];
    const log = new ChatLog({ store, record: (e) => events.push(e), now: () => new Date(NOW) });
    const service = new Payments({
      accounts: new PaygAccounts({ store, keys: new MemoryKeyStore(), newId: (p) => `${p}-1`, onKey: () => {} }),
      keys: new MemoryKeyStore(),
      secrets: { resolve: async () => { throw new Error("no"); }, presence: async (names) => Object.fromEntries(names.map((x) => [x, false])) },
      subscriptions: new PaygSubscriptions({ store, now: () => new Date(NOW) }),
      config: () => null,
      readings: () => ({}),
      ledger: new PaygReadings(store),
      chat: log,
      fetch: refusingStrangers(async () => ({ status: 200, json: async () => ({}) })),
      record: (e) => events.push(e),
      now: () => NOW,
      blocked: () => blocked,
    });
    const chat = new Chat({ log, run: (request) => (asked.push(request.prompt), Promise.resolve({ ok: true, answer: { reply: "ok", actions: [] }, steps: 1, ms: 1 } as never)), snapshot: () => service.chatSnapshot(), record: (e) => events.push(e), now: () => NOW });
    const server = Fastify();
    registerPaymentsRoutes(server, { accounts: service as never, view: service, subscriptions: new PaygSubscriptions({ store, now: () => new Date(NOW) }), chat, ...(holder ? { chatHolder: async () => holder } : {}) }, async () => true);
    return { server, store, asked, events };
  }
  const post = (server: Awaited<ReturnType<typeof app>>["server"]) => server.inject({ method: "POST", url: "/api/payments/chat", headers: { "content-type": "application/json" }, payload: JSON.stringify({ text: "how much did I spend?" }) });

  it("answers 409 `held_elsewhere` with one plain sentence and the holder's name and page address; the model is not asked and nothing is written", async () => {
    const a = await app("held by mini", { node: "mini", url: "https://mini.example.test/" });
    const res = await post(a.server);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "held_elsewhere", message: "Payments runs on mini now. Send this message there.", holder: { node: "mini", url: "https://mini.example.test/" } });
    expect(a.asked).toEqual([]);
    expect(a.store.paymentsChat()).toEqual([]);
    // The address is in the answer for the page only: in no event.
    expect(JSON.stringify(a.events)).not.toContain("mini.example.test");
    // Without an address, only the name; without a holder, a sentence that names none.
    expect((await post((await app("held by mini", { node: "mini", url: null })).server)).json()).toMatchObject({ holder: { node: "mini", url: null } });
    expect((await post((await app("the holds are not up", null)).server)).json()).toMatchObject({ error: "held_elsewhere", holder: null, message: expect.not.stringContaining("runs on") });
  });

  it("with the job here (or none named) it answers as before", async () => {
    const a = await app(null, null);
    const res = await post(a.server);
    expect(res.statusCode).toBe(200);
    expect(a.asked).toHaveLength(1);
    expect(a.store.paymentsChat().map((m) => m.role)).toEqual(["user", "assistant"]);
  });
});

describe("32 KB, and an older build on the other side", () => {
  it("the document carries at most 32 KB of chat, the newest messages first, and the rest of the state is still written", () => {
    const a = node("mini");
    for (let i = 0; i < 150; i++) say(a, 1000 - i, i % 2 ? "assistant" : "user", `${String(i).padStart(3, "0")} ` + "word ".repeat(700));
    a.store.openChatItem("n:open", "still open", new Date(NOW - 5000 * 60_000));
    const state = a.adapter().export() as Record<string, any>;
    const chat = state["chat"];
    expect(Buffer.byteLength(JSON.stringify(chat))).toBeLessThanOrEqual(CHAT_CARRY_BYTES);
    expect(chat.messages.length).toBeGreaterThan(0);
    expect(chat.messages.length).toBeLessThan(CHAT_CARRY_MESSAGES);
    // The newest are the ones kept, in order.
    expect(chat.messages[chat.messages.length - 1].text.startsWith("149 ")).toBe(true);
    expect(chat.items.map((i: any) => i.itemId)).toEqual(["n:open"]);
    expect(state).toHaveProperty("accounts");
    expect(state).toHaveProperty("scheme");
    // At most 100 messages even when they are small.
    const small = node("linuxbox");
    for (let i = 0; i < 300; i++) say(small, 400 - i, "user", `m${i}`);
    expect(exportChat(small.store, NOW).chat.messages).toHaveLength(CHAT_CARRY_MESSAGES);
    expect(small.store.paymentsChat({ limit: 1000 })).toHaveLength(300 > CHAT_KEEP ? CHAT_KEEP : 300);
  });

  it("an older build's state has no `chat`: taking it in changes nothing and throws nothing, and the next export carries this node's own", () => {
    const b = node("linuxbox");
    say(b, 10, "user", "mine");
    const older = { ...(node("old").adapter().export() as Record<string, unknown>) };
    delete older["chat"];
    expect(() => b.adapter().import(older as never, { node: "mini" } as never)).not.toThrow();
    // Its own message is kept and not listed.
    expect(texts(b)).toEqual([]);
    expect(b.store.paymentsChat({ all: true }).map((m) => m.text)).toEqual(["mine"]);
    // What this node wrote when it did not hold the job is set aside: it carries on from what the state says (nothing), and a message written after that is carried.
    expect((b.adapter().export() as any).chat.messages).toHaveLength(0);
    say(b, 1, "onebrowser", "told as the holder", { itemId: "n:new" });
    expect((b.adapter().export() as any).chat.messages.map((m: any) => m.text)).toEqual(["told as the holder"]);
    // A `chat` that is not a map, or whose lists are not lists, is passed over.
    for (const junk of ["text", 5, null, [], { messages: "no", items: 4 }]) expect(() => b.adapter().import({ ...older, chat: junk } as never, { node: "mini" } as never)).not.toThrow();
    expect(texts(b)).toEqual(["onebrowser:told as the holder"]);
  });

  it("a build that does not carry the conversation (no `chat` dependency) neither writes the key nor reads it", () => {
    const old = node("old", false);
    const a = node("mini");
    say(a, 10, "user", "carried");
    say(old, 10, "user", "its own");
    expect(old.adapter().export()).not.toHaveProperty("chat");
    old.adapter().import(a.adapter().export() as never, { node: "mini" } as never);
    expect(texts(old)).toEqual(["user:its own"]);
  });
});
