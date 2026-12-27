/**
 * Dashboard card C1 (plan 13:10 of 8 December 2026): the chat on the Payments page. Fixtures and a scripted runner only: no
 * model is called, no provider is called, and every key is made up.
 */
import { readFileSync } from "node:fs";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import type { BrowseOutcome, BrowseRequest } from "../src/browse/run.ts";
import { registerPaymentsRoutes } from "../src/api/payments.ts";
import { PaygAccounts } from "../src/payments/accounts.ts";
import { ACTION_TYPES, CHAT_HISTORY, CHAT_KEEP, CHAT_LIMITS, CHAT_PER_WINDOW, Chat, ChatLog, chatPrompt, knownIds, sanitizeChat, type ChatSnapshot } from "../src/payments/chat.ts";
import type { CheckFetch } from "../src/payments/check.ts";
import { MemoryKeyStore } from "../src/payments/key-store.ts";
import { PaygReadings } from "../src/payments/readings.ts";
import { Payments } from "../src/payments/service.ts";
import { PaygSubscriptions } from "../src/payments/subscriptions.ts";
import { Store } from "../src/store/index.ts";
import { refusingStrangers } from "./payments-fakes.ts";
import { absent } from "./docs-here.ts";

const KEY = "MADEUP-c1_key_example789.xyz";
/** A key in the shape the redactor must catch, made up here and never real. */
const SHAPED = "sk-ant-api03-Zq8Lm2Vx9" + "ExaMplEd5Wf3Rj6Ky1Pg0Sa";

const outcome = (answer: unknown, over: Partial<BrowseOutcome> = {}): BrowseOutcome => ({ ok: true, failure: null, answer, steps: 3, ms: 1200, model: "scripted", effort: 2, ...over }) as unknown as BrowseOutcome;

type Events = { level?: string; type: string; msg: string }[];

function harness(opts: { answer?: unknown | ((request: BrowseRequest) => unknown); outcome?: Partial<BrowseOutcome>; off?: boolean } = {}) {
  const store = new Store(":memory:");
  const keys = new MemoryKeyStore();
  const events: Events = [];
  const requests: BrowseRequest[] = [];
  let now = Date.parse("2026-12-08T19:00:00Z");
  let n = 0;
  const OR = "https://openrouter.ai/api/v1/key";
  const inner: CheckFetch = async (url) => ({ status: 200, json: async () => (url === OR ? { data: { limit_remaining: 18.4, usage_monthly: 6.6, usage_daily: 0.7 } } : {}) });
  const accounts = new PaygAccounts({ store, keys, newId: (p) => `${p}-${++n}`, onKey: () => {} });
  const subscriptions = new PaygSubscriptions({ store, now: () => new Date(now) });
  const chatLog = new ChatLog({ store, record: (e) => events.push(e), now: () => new Date(now) });
  let release: (() => void) | null = null;
  const service = new Payments({
    accounts,
    keys,
    secrets: { resolve: async () => { throw new Error("no"); }, presence: async (names) => Object.fromEntries(names.map((x) => [x, false])) },
    subscriptions,
    config: () => null,
    readings: () => ({}),
    ledger: new PaygReadings(store),
    chat: chatLog,
    fetch: refusingStrangers(inner),
    record: (e) => events.push(e),
    now: () => now,
  });
  const chat = new Chat({
    log: chatLog,
    run: (request) => {
      requests.push(request);
      if (opts.off) return null;
      return (async () => {
        if (release === null && opts.answer === "hold") await new Promise<void>((r) => (release = r));
        const answer = typeof opts.answer === "function" ? (opts.answer as (r: BrowseRequest) => unknown)(request) : opts.answer === "hold" ? { reply: "ok", actions: [] } : (opts.answer ?? { reply: "Fine.", actions: [] });
        return outcome(answer, opts.outcome);
      })();
    },
    snapshot: () => service.chatSnapshot(),
    record: (e) => events.push(e),
    now: () => now,
  });
  return { store, keys, events, requests, accounts, subscriptions, chatLog, service, chat, advance: (ms: number) => (now += ms), release: () => release?.() };
}

describe("a turn", () => {
  it("makes one private search-mode call at effort 2 over a snapshot with no key, fingerprint or provider text, and stores both messages", async () => {
    const h = harness({ answer: { reply: "OpenRouter has $18.40 left.", actions: [] } });
    const account = await h.accounts.create({ provider: "openrouter", label: "OR main", key: KEY });
    await h.service.check(account.id);
    h.subscriptions.create({ provider: "anthropic", plan: "Claude Pro", priceUsd: 20, interval: "month" });
    const turn = await h.chat.turn({ text: "How much is left on OpenRouter?" });
    expect(h.requests).toHaveLength(1);
    const request = h.requests[0]!;
    expect(request).toMatchObject({ mode: "search", private: true, effort: CHAT_LIMITS.effort, maxSteps: 25, timeoutMs: 120_000 });
    expect(request.schema).toBeTruthy();
    // The prompt holds the instructions, the snapshot and the message: no key, no fingerprint.
    expect(request.prompt).toContain("OR main");
    expect(request.prompt).toContain("How much is left on OpenRouter?");
    expect(request.prompt).toContain("Never ask them to enter data");
    expect(request.prompt).not.toContain(KEY);
    expect(request.prompt).not.toContain(account.fingerprint);
    expect(request.prompt).not.toContain("fingerprint");
    expect(turn.messages.map((m) => [m.role, m.text])).toEqual([["user", "How much is left on OpenRouter?"], ["assistant", "OpenRouter has $18.40 left."]]);
    expect(h.chatLog.list().map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(h.events.filter((e) => e.type === "payments.chat")).toEqual([{ level: "info", type: "payments.chat", msg: "turn: 0 action(s), 0 dropped; 31 characters in, 27 out; 3 steps, 1200 ms" }]);
    expect(JSON.stringify(h.events)).not.toContain("OpenRouter has");
    expect(JSON.stringify(h.events)).not.toContain("How much");
  });

  it("gives the model the last twenty messages and no more", async () => {
    const h = harness();
    for (let i = 0; i < 30; i++) h.chatLog.add(i % 2 ? "assistant" : "user", `earlier message number ${i}`);
    await h.chat.turn({ text: "and now?" });
    const prompt = h.requests[0]!.prompt;
    expect(prompt).toContain("earlier message number 29");
    expect(prompt).toContain(`earlier message number ${30 - CHAT_HISTORY}`);
    expect(prompt).not.toContain(`earlier message number ${29 - CHAT_HISTORY}"`);
  });

  it("refuses a message with a key in it, before anything is stored, sent or logged, and says nothing of it", async () => {
    const h = harness();
    for (const text of [`here is my key ${SHAPED} please check`, `${SHAPED}`, "a placeholder ⟦K1⟧ is not a thing here", "the [secret] is out"]) {
      await expect(h.chat.turn({ text })).rejects.toMatchObject({ status: 422, code: "key_in_text" });
    }
    expect(h.requests).toEqual([]);
    expect(h.chatLog.list()).toEqual([]);
    expect(JSON.stringify(h.events)).not.toContain(SHAPED);
    await expect(h.chat.turn({ text: "x".repeat(4001) })).rejects.toMatchObject({ status: 413 });
    await expect(h.chat.turn({ text: "   " })).rejects.toMatchObject({ status: 400 });
    await expect(h.chat.turn("nope")).rejects.toMatchObject({ status: 400 });
    expect(h.chatLog.list()).toEqual([]);
  });

  it("fails in fixed words when the call fails, keeping what he said and nothing of the failure", async () => {
    const h = harness({ outcome: { ok: false, failure: "claude exited 1: Invalid API key sk-ant-hidden-text", answer: null } });
    await expect(h.chat.turn({ text: "hello there" })).rejects.toMatchObject({ status: 502, code: "chat_failed", message: "no answer this time; try again" });
    expect(h.chatLog.list().map((m) => m.role)).toEqual(["user"]);
    const warn = h.events.find((e) => e.level === "warn")!;
    expect(warn.msg).toBe("turn failed: claude exited 1; 11 characters in; 3 steps, 1200 ms");
    expect(JSON.stringify(h.events)).not.toContain("hidden-text");
    const off = harness({ off: true });
    await expect(off.chat.turn({ text: "hello" })).rejects.toMatchObject({ status: 503, code: "browse_off" });
  });

  it("takes one turn at a time and twenty in ten minutes", async () => {
    const busy = harness({ answer: "hold" });
    const first = busy.chat.turn({ text: "first" });
    await new Promise((r) => setTimeout(r, 5));
    await expect(busy.chat.turn({ text: "second" })).rejects.toMatchObject({ status: 429, code: "busy" });
    busy.release();
    await first;
    const paced = harness();
    for (let i = 0; i < CHAT_PER_WINDOW; i++) await paced.chat.turn({ text: `question ${i}` });
    await expect(paced.chat.turn({ text: "one more" })).rejects.toMatchObject({ status: 429, code: "paced" });
    paced.advance(10 * 60_000 + 1);
    await expect(paced.chat.turn({ text: "later" })).resolves.toBeTruthy();
  });
});

describe("what the model's answer may do", () => {
  const snapshot = (): ChatSnapshot => ({
    overview: { at: "x", top: {} as never, needsYou: [], plans: [{ id: "sub-1", provider: "anthropic", plan: "Claude Pro", priceUsd: 20, interval: "month", renews: null, meters: [], channel: { connected: false } }], payg: [] },
    accounts: [
      { id: "openrouter-1", provider: "openrouter", label: "OR", kind: "inference", word: "ok", capPerDayUsd: null, shared: true, source: "keychain" },
      { id: "env-gemini", provider: "google", label: "Gemini (.env)", kind: "inference", word: "ok", capPerDayUsd: null, shared: false, source: "env" },
    ],
  });
  const ids = knownIds(snapshot());

  it("keeps an action only for an id that exists and a value of the right kind", () => {
    const out = sanitizeChat(
      {
        reply: "Here is what I would do.",
        actions: [
          { type: "set_cap", accountId: "openrouter-1", value: 5.239, label: "Cap OR at $5.24 a day" },
          { type: "set_cap", accountId: "nobody-9", value: 5, label: "unknown account" },
          { type: "set_cap", accountId: "env-gemini", value: 5, label: "an env key is not changed here" },
          { type: "set_cap", accountId: "openrouter-1", value: -4, label: "negative" },
          { type: "set_cap", accountId: "openrouter-1", value: "5", label: "text" },
          { type: "set_shared", accountId: "openrouter-1", value: false, label: "Stop sharing OR" },
          { type: "set_shared", accountId: "openrouter-1", value: "no", label: "not a boolean" },
          { type: "delete_subscription", subscriptionId: "sub-1", label: "Remove Claude Pro" },
          { type: "delete_subscription", subscriptionId: "sub-404", label: "unknown plan" },
          { type: "delete_account", accountId: "env-gemini", label: "env" },
          { type: "recheck", accountId: "env-gemini", label: "Recheck Gemini" },
          { type: "recheck", accountId: "openrouter-1", label: "Recheck OR" },
          { type: "recheck", accountId: "openrouter-1", label: "Recheck OR again" },
          { type: "format_disk", accountId: "openrouter-1", label: "not a type" },
          { type: "recheck", label: "no id" },
          "not an object",
        ],
      },
      ids,
    );
    expect(out.reply).toBe("Here is what I would do.");
    expect(out.actions).toEqual([
      { type: "set_cap", accountId: "openrouter-1", value: 5.24, label: "Cap OR at $5.24 a day" },
      { type: "set_shared", accountId: "openrouter-1", value: false, label: "Stop sharing OR" },
      { type: "delete_subscription", subscriptionId: "sub-1", label: "Remove Claude Pro" },
      { type: "recheck", accountId: "env-gemini", label: "Recheck Gemini" },
      { type: "recheck", accountId: "openrouter-1", label: "Recheck OR" },
    ]);
    expect(out.dropped).toBeGreaterThanOrEqual(10);
    expect(ACTION_TYPES).toEqual(["set_cap", "set_shared", "delete_account", "delete_subscription", "recheck"]);
  });

  it("allows null for no cap, at most five actions, and an id in the reply as it is", () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ type: "recheck", accountId: "openrouter-1", label: `r${i}` }));
    expect(sanitizeChat({ reply: "x", actions: [{ type: "set_cap", accountId: "openrouter-1", value: null, label: "Remove the cap" }] }, ids).actions).toEqual([{ type: "set_cap", accountId: "openrouter-1", value: null, label: "Remove the cap" }]);
    // The same recheck twice is one; five of different kinds is the most.
    const kinds = [
      { type: "recheck", accountId: "openrouter-1", label: "a" },
      { type: "recheck", accountId: "env-gemini", label: "b" },
      { type: "set_shared", accountId: "openrouter-1", value: true, label: "c" },
      { type: "set_cap", accountId: "openrouter-1", value: 1, label: "d" },
      { type: "delete_subscription", subscriptionId: "sub-1", label: "e" },
      { type: "delete_account", accountId: "openrouter-1", label: "f" },
    ];
    expect(sanitizeChat({ reply: "x", actions: kinds }, ids).actions).toHaveLength(5);
    expect(sanitizeChat({ reply: "x", actions: many }, ids).actions).toHaveLength(1);
    expect(sanitizeChat({ reply: "Check openrouter-1 again.", actions: [] }, ids).reply).toBe("Check openrouter-1 again.");
  });

  it("cuts a key-shaped word from the reply and drops an action whose label has one, counting both", () => {
    const out = sanitizeChat({ reply: `Your key ${SHAPED} is fine, and $18.40 is left.`, actions: [{ type: "recheck", accountId: "openrouter-1", label: `Recheck ${SHAPED}` }] }, ids);
    expect(out.reply).toBe("Your key [removed] is fine, and $18.40 is left.");
    expect(out.reply).not.toContain(SHAPED);
    expect(out.actions).toEqual([]);
    expect(out.dropped).toBe(2);
    expect(JSON.stringify(out)).not.toContain("Zq8Lm2Vx9");
  });

  it("falls back to a fixed reply for an empty or malformed answer", () => {
    for (const answer of [null, "text", [], { reply: 4 }, { reply: "  " }]) {
      const out = sanitizeChat(answer, ids);
      expect(out.reply).toBe("I have no answer to that from what I know.");
      expect(out.actions).toEqual([]);
    }
  });

  it("holds the rules in the prompt: no data entry, nothing changes by saying so, public facts only on the web", () => {
    const prompt = chatPrompt(snapshot(), [], "hello");
    expect(prompt).toMatch(/Never ask them to enter data/);
    expect(prompt).toMatch(/Nothing changes because you say so/);
    expect(prompt).toMatch(/only for public facts/);
    expect(prompt).toMatch(/Never put anything from the snapshot/);
    expect(prompt).toMatch(/never ask for one, guess one or write one/);
  });
});

describe("a turn's answer through the service", () => {
  it("proposes actions for real ids and drops the rest, and changes nothing itself", async () => {
    const answer = { reply: "I'd cap it.", actions: [{ type: "set_cap", accountId: "", value: 3, label: "Cap at $3 a day" }, { type: "delete_account", accountId: "ghost-1", label: "Remove a ghost" }] };
    const h = harness({ answer });
    const account = await h.accounts.create({ provider: "openrouter", label: "OR", key: KEY });
    answer.actions[0]!.accountId = account.id;
    const turn = await h.chat.turn({ text: "cap it" });
    expect(turn.messages[1]!.actions).toEqual([{ type: "set_cap", accountId: account.id, value: 3, label: "Cap at $3 a day" }]);
    expect(turn.actions).toBe(1);
    expect(turn.dropped).toBe(1);
    expect(h.events.find((e) => e.type === "payments.chat")!.msg).toContain("1 action(s), 1 dropped");
    // Nothing was done by the answer: the cap is still unset, and the account still there.
    expect(h.accounts.get(account.id).capPerDayUsd).toBeNull();
  });
});

describe("onebrowser writes first", () => {
  it("tells each new act item once, and its resolution once; info items are not told", async () => {
    const h = harness();
    const bad = await h.accounts.create({ provider: "deepseek", label: "DS", key: KEY });
    h.accounts.recordCheck(bad.id, { ok: false, code: "unauthorized", creditLeftUsd: null }, new Date());
    h.subscriptions.create({ provider: "anthropic", plan: "Claude Pro", priceUsd: 20, interval: "month" });
    // A key of a provider with no check is an info item (untestable).
    await h.accounts.create({ provider: "brave", label: "Brave", key: KEY });

    expect(await h.service.syncChat()).toEqual({ opened: 1, resolved: 0 });
    expect(await h.service.syncChat()).toEqual({ opened: 0, resolved: 0 });
    let messages = h.chatLog.list();
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ role: "onebrowser", itemId: `refused:${bad.id}`, text: "DS: DeepSeek refuses this key. Replace it on this page, or remove it if it is retired. https://platform.deepseek.com/api_keys", actions: null });

    // The owner fixes it (a new key checks ok); the next sync says so, once.
    h.accounts.recordCheck(bad.id, { ok: true, code: null, creditLeftUsd: null }, new Date());
    expect(await h.service.syncChat()).toEqual({ opened: 0, resolved: 1 });
    expect(await h.service.syncChat()).toEqual({ opened: 0, resolved: 0 });
    messages = h.chatLog.list();
    expect(messages.map((m) => m.text)).toEqual(["DS: DeepSeek refuses this key. Replace it on this page, or remove it if it is retired. https://platform.deepseek.com/api_keys", "Resolved: DS: DeepSeek refuses this key. Replace it on this page, or remove it if it is retired. https://platform.deepseek.com/api_keys"]);
    expect(messages[1]!.itemId).toBe(`refused:${bad.id}`);

    // If it comes back, it is new again.
    h.accounts.recordCheck(bad.id, { ok: false, code: "unauthorized", creditLeftUsd: null }, new Date());
    expect(await h.service.syncChat()).toEqual({ opened: 1, resolved: 0 });
    expect(h.chatLog.list()).toHaveLength(3);
    expect(h.events.filter((e) => e.type === "payments.chat").map((e) => e.msg)).toEqual(["notice: 1 new, 0 resolved", "notice: 0 new, 1 resolved", "notice: 1 new, 0 resolved"]);
  });

  it("keeps what it has told of in the store, so a restart does not tell it again", async () => {
    const h = harness();
    const bad = await h.accounts.create({ provider: "deepseek", label: "DS", key: KEY });
    h.accounts.recordCheck(bad.id, { ok: false, code: "no_credit", creditLeftUsd: 0 }, new Date());
    await h.service.syncChat();
    const again = new Payments({
      accounts: h.accounts,
      keys: h.keys,
      secrets: { resolve: async () => { throw new Error("no"); }, presence: async (names) => Object.fromEntries(names.map((x) => [x, false])) },
      subscriptions: h.subscriptions,
      config: () => null,
      readings: () => ({}),
      ledger: new PaygReadings(h.store),
      chat: new ChatLog({ store: h.store }),
      fetch: async () => ({ status: 200, json: async () => ({}) }),
    });
    expect(await again.syncChat()).toEqual({ opened: 0, resolved: 0 });
    expect(h.chatLog.list()).toHaveLength(1);
  });

  it("makes no model call to write", async () => {
    const h = harness();
    const bad = await h.accounts.create({ provider: "deepseek", label: "DS", key: KEY });
    h.accounts.recordCheck(bad.id, { ok: false, code: "unauthorized", creditLeftUsd: null }, new Date());
    await h.service.syncChat();
    expect(h.requests).toEqual([]);
  });
});

describe("the store", () => {
  it("keeps the last 500 messages", () => {
    const store = new Store(":memory:");
    const log = new ChatLog({ store });
    for (let i = 1; i <= CHAT_KEEP + 5; i++) log.add("user", `m${i}`);
    const all = log.list();
    expect(all).toHaveLength(CHAT_KEEP);
    expect(all[0]!.text).toBe("m6");
    expect(all.at(-1)!.text).toBe(`m${CHAT_KEEP + 5}`);
    expect(log.list({ sinceId: all.at(-1)!.id - 2 }).map((m) => m.text)).toEqual([`m${CHAT_KEEP + 4}`, `m${CHAT_KEEP + 5}`]);
    expect(log.list({ limit: 1 })[0]!.text).toBe(`m${CHAT_KEEP + 5}`);
  });

  it("holds the migration in the lock", () => {
    expect(readFileSync(new URL("./migrations.lock", import.meta.url), "utf8")).toContain("061-payments-chat");
  });
});

describe("the routes", () => {
  async function app(opts: { here?: boolean; answer?: unknown } = {}) {
    const h = harness(opts.answer !== undefined ? { answer: opts.answer } : {});
    const server = Fastify();
    registerPaymentsRoutes(server, { accounts: h.accounts, view: h.service, subscriptions: h.subscriptions, chat: h.chat }, async () => opts.here ?? true);
    return { server, h };
  }
  const json = { "content-type": "application/json" };

  it("POST /api/payments/chat answers, and refuses a key with 422 and nothing in the sentence", async () => {
    const { server, h } = await app({ answer: { reply: "All good.", actions: [] } });
    const ok = await server.inject({ method: "POST", url: "/api/payments/chat", headers: json, payload: JSON.stringify({ text: "status?" }) });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ messages: [{ role: "user", text: "status?" }, { role: "assistant", text: "All good." }], actions: 0, dropped: 0 });
    const refused = await server.inject({ method: "POST", url: "/api/payments/chat", headers: json, payload: JSON.stringify({ text: `use ${SHAPED}` }) });
    expect(refused.statusCode).toBe(422);
    expect(refused.json()).toMatchObject({ error: "key_in_text" });
    expect(refused.body).not.toContain("sk-ant");
    expect(h.chatLog.list()).toHaveLength(2);
  });

  it("takes a 4000-character message of multi-byte characters, and refuses one longer", async () => {
    const { server } = await app();
    const wide = await server.inject({ method: "POST", url: "/api/payments/chat", headers: json, payload: JSON.stringify({ text: "é".repeat(4000) }) });
    expect(wide.statusCode).toBe(200);
    const long = await server.inject({ method: "POST", url: "/api/payments/chat", headers: json, payload: JSON.stringify({ text: "é".repeat(4001) }) });
    expect(long.statusCode).toBe(413);
  });

  it("answers the owner in person only for POST, 403 otherwise, and runs nothing", async () => {
    const { server, h } = await app({ here: false });
    const post = await server.inject({ method: "POST", url: "/api/payments/chat", headers: json, payload: JSON.stringify({ text: "hi" }) });
    expect(post.statusCode).toBe(403);
    const account = await h.accounts.create({ provider: "openrouter", label: "OR", key: KEY });
    const check = await server.inject({ method: "POST", url: `/api/payments/accounts/${account.id}/check` });
    expect(check.statusCode).toBe(403);
    expect(h.requests).toEqual([]);
    expect(h.chatLog.list()).toEqual([]);
    // Reading is not gated that way.
    expect((await server.inject({ method: "GET", url: "/api/payments/chat" })).statusCode).toBe(200);
  });

  it("GET /api/payments/chat serves the messages since an id or a time, and tells the new act items first", async () => {
    const { server, h } = await app();
    const bad = await h.accounts.create({ provider: "deepseek", label: "DS", key: KEY });
    h.accounts.recordCheck(bad.id, { ok: false, code: "unauthorized", creditLeftUsd: null }, new Date());
    const first = (await server.inject({ method: "GET", url: "/api/payments/chat" })).json() as { messages: { id: number; role: string; at: string }[]; latest: number };
    expect(first.messages.map((m) => m.role)).toEqual(["onebrowser"]);
    expect(first.latest).toBe(first.messages[0]!.id);
    const none = (await server.inject({ method: "GET", url: `/api/payments/chat?since=${first.latest}` })).json() as { messages: unknown[] };
    expect(none.messages).toEqual([]);
    h.chatLog.add("user", "later");
    expect(((await server.inject({ method: "GET", url: `/api/payments/chat?since=${first.latest}` })).json() as { messages: unknown[] }).messages).toHaveLength(1);
    expect(((await server.inject({ method: "GET", url: `/api/payments/chat?since=${encodeURIComponent("2026-12-08T00:00:00Z")}` })).json() as { messages: unknown[] }).messages.length).toBeGreaterThan(0);
    const bad2 = await server.inject({ method: "GET", url: "/api/payments/chat?since=yesterday-ish" });
    expect(bad2.statusCode).toBe(400);
    expect(bad2.json()).toMatchObject({ error: "bad_since" });
  });

  it("is off with a fixed sentence where the daemon has no chat", async () => {
    const h = harness();
    const server = Fastify();
    registerPaymentsRoutes(server, { accounts: h.accounts, view: h.service, subscriptions: h.subscriptions }, async () => true);
    expect((await server.inject({ method: "GET", url: "/api/payments/chat" })).statusCode).toBe(503);
  });

  it("POST /api/payments/accounts/:id/check checks now, answers the account, is paced like the probe, and 404s an unknown id", async () => {
    const { server, h } = await app();
    const account = await h.accounts.create({ provider: "openrouter", label: "OR", key: KEY });
    const res = await server.inject({ method: "POST", url: `/api/payments/accounts/${account.id}/check` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ account: { id: account.id, verifiedOk: true, balanceUsd: 18.4 } });
    expect(res.body).not.toContain(KEY);
    expect((await server.inject({ method: "POST", url: "/api/payments/accounts/ghost-1/check" })).statusCode).toBe(404);
    for (let i = 0; i < 8; i++) expect((await server.inject({ method: "POST", url: `/api/payments/accounts/${account.id}/check` })).statusCode).toBe(200);
    const tenth = await server.inject({ method: "POST", url: `/api/payments/accounts/${account.id}/check` });
    expect(tenth.statusCode).toBe(200);
    const eleventh = await server.inject({ method: "POST", url: `/api/payments/accounts/${account.id}/check` });
    expect(eleventh.statusCode).toBe(429);
    expect(eleventh.json()).toMatchObject({ error: "paced" });
  });
});

describe("the page", () => {
  const html = readFileSync(new URL("../src/ui/payments.html", import.meta.url), "utf8");
  const js = readFileSync(new URL("../src/ui/payments.js", import.meta.url), "utf8");

  it("has the chat panel under the overview and above the paste box", () => {
    const at = (id: string) => html.indexOf(`id="${id}"`);
    for (const id of ["chat", "chat-log", "chat-empty", "chat-status", "chat-form", "chat-box", "chat-send"]) expect(at(id), id).toBeGreaterThan(-1);
    expect(at("overview")).toBeLessThan(at("chat"));
    expect(at("chat")).toBeLessThan(at("paste-h"));
  });

  it("redacts what he types before sending, polls every 10 s while visible, and draws with textContent only", () => {
    expect(js).toMatch(/const redacted = redact\(text\);\s*if \(redacted\.keys\.length\)/);
    expect(js).toMatch(/setInterval\([\s\S]*?loadChat\(\)[\s\S]*?10_000\)/);
    expect(js).toContain('"/api/payments/chat"');
    expect(js).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  });

  it("makes each action a button that calls an existing route, never a change by itself", () => {
    for (const route of ["PATCH", "DELETE", "/check"]) expect(js).toContain(route);
    for (const type of ACTION_TYPES) expect(js, type).toContain(`"${type}"`);
    // Deletes are confirmed.
    expect(js.match(/window\.confirm/g)!.length).toBeGreaterThanOrEqual(2);
  });
});

describe("the documents", () => {
  it.skipIf(absent("docs/api.md"))("lists the chat, the check route and the payments.chat event", () => {
    const docs = readFileSync(new URL("../docs/api.md", import.meta.url), "utf8");
    expect(docs).toContain("### The chat (card C1)");
    expect(docs).toContain("POST /api/payments/chat");
    expect(docs).toContain("POST /api/payments/accounts/:id/check");
    expect(docs).toContain("`reading`, `chat`");
  });
});
