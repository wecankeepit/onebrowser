/**
 * Payments card P2c (plan 09:50 of 8 December 2026): paste, redact, read, review. The redactor on a corpus, the
 * daemon's second pass, and (below) the interpret route on a scripted spawn. Fixtures only: no model, no provider, and
 * every key is made up by a seeded generator.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import type { ChildProcess } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/api/server.ts";
import { BrowseRunner } from "../src/browse/run.ts";
import { browseSchema } from "../src/config/schema.ts";
import { ConfigStore } from "../src/config/store.ts";
import { PaygAccounts } from "../src/payments/accounts.ts";
import { INTERPRET_PER_WINDOW, INTERPRET_SCHEMA, Interpreter, interpretPrompt, MAX_TEXT, sanitize } from "../src/payments/interpret.ts";
import { MemoryKeyStore } from "../src/payments/key-store.ts";
import { PROVIDERS } from "../src/payments/providers.ts";
import { checkHints, leftover, PUBLIC_PREFIXES, redact, hintOf, looksLikeKey, placeholderOf } from "../src/payments/redact.ts";
import { Payments } from "../src/payments/service.ts";
import { PaygSubscriptions } from "../src/payments/subscriptions.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

/** A seeded generator, so the corpus is the same every run and none of it is anyone's key. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const LOWER_NUM = "abcdefghijklmnopqrstuvwxyz0123456789";
const HEX = "0123456789abcdef";
const TOKEN = ALNUM + "_-";
function gen(random: () => number, alphabet: string, length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) out += alphabet[Math.floor(random() * alphabet.length)];
  return out;
}

/** Made-up keys in every catalog shape, many of each, with the length each shape allows. */
function corpus(): { shape: string; key: string }[] {
  const r = rng(20261208);
  const out: { shape: string; key: string }[] = [];
  const add = (shape: string, make: () => string, n = 40) => {
    for (let i = 0; i < n; i++) out.push({ shape, key: make() });
  };
  add("openrouter", () => "sk-or-v1-" + gen(r, HEX, 64));
  add("openai-proj", () => "sk-proj-" + gen(r, TOKEN, 90));
  add("openai", () => "sk-" + gen(r, ALNUM, 48));
  add("anthropic", () => "sk-ant-api03-" + gen(r, TOKEN, 93));
  add("google", () => "AIza" + gen(r, TOKEN, 35));
  add("nous", () => gen(r, TOKEN, 32));
  add("opencode", () => gen(r, TOKEN, 32));
  add("moonshot", () => "sk-" + gen(r, TOKEN, 48));
  add("fireworks", () => "fw_" + gen(r, ALNUM, 24));
  add("deepseek", () => "sk-" + gen(r, HEX, 32));
  add("mistral", () => gen(r, ALNUM, 32));
  add("mistral-lower", () => gen(r, LOWER_NUM, 32));
  add("deepinfra", () => gen(r, ALNUM, 32));
  add("xai", () => "xai-" + gen(r, TOKEN, 80));
  add("zai", () => gen(r, HEX, 32) + "." + gen(r, ALNUM, 16));
  add("alibaba", () => "sk-" + gen(r, HEX, 32));
  add("fal", () => gen(r, HEX, 8) + "-" + gen(r, HEX, 4) + "-" + gen(r, HEX, 4) + "-" + gen(r, HEX, 4) + "-" + gen(r, HEX, 12) + ":" + gen(r, HEX, 32));
  add("brave", () => "BSA" + gen(r, TOKEN, 28));
  add("exa", () => gen(r, HEX, 8) + "-" + gen(r, HEX, 4) + "-" + gen(r, HEX, 4) + "-" + gen(r, HEX, 4) + "-" + gen(r, HEX, 12));
  add("fish", () => gen(r, HEX, 32));
  add("perplexity", () => "pplx-" + gen(r, ALNUM, 48));
  add("manus", () => "sk-" + gen(r, TOKEN, 60));
  add("letta", () => "sk-let-" + gen(r, TOKEN, 90));
  add("other-20", () => gen(r, HEX, 20));
  add("other-lower-20", () => gen(r, LOWER_NUM, 20));
  return out;
}

describe("the redactor: every made-up key shape is caught", () => {
  const keys = corpus();
  it("holds a case for each catalog provider's key shape", () => {
    // 25 shapes above; the catalog has 24 providers, and every provider's shape is among them.
    expect(new Set(keys.map((k) => k.shape)).size).toBeGreaterThanOrEqual(PROVIDERS.length);
  });

  it("replaces each key, alone or in a sentence, in a line of config, or in a URL", () => {
    const missed: string[] = [];
    for (const { shape, key } of keys) {
      const shapes = [`${key}`, `my key is ${key}.`, `OPENAI_API_KEY=${key}`, `Authorization: Bearer ${key}`, `"${key}"`, `https://api.example.com/v1/models?api_key=${key}`, `key: ${key}, next`];
      for (const text of shapes) {
        const done = redact(text);
        if (done.text.includes(key) || done.keys.length === 0) missed.push(`${shape} in ${text.replace(key, "<KEY>")}`);
      }
    }
    expect(missed).toEqual([]);
  });

  it("numbers keys in order of first appearance, the same key the same number, and keeps only hints with them", () => {
    const [a, b] = [keys[0]!.key, keys[60]!.key];
    const done = redact(`first ${a} second ${b} again ${a}`);
    expect(done.text).toBe(`first ${placeholderOf(1)} second ${placeholderOf(2)} again ${placeholderOf(1)}`);
    expect(done.keys.map((k) => k.ph)).toEqual([placeholderOf(1), placeholderOf(2)]);
    expect(done.keys[0]).toMatchObject({ value: a, prefix: "sk-or-", length: a.length });
    const hint = hintOf(a);
    expect(Object.keys(hint).sort()).toEqual(["classes", "length", "prefix"]);
    expect(JSON.stringify(hint)).not.toContain(a.slice(10));
  });

  it("takes an id:secret pair (fal's uuid:32hex) as one key: one placeholder, the whole length, in every placement", () => {
    const pairs = keys.filter((k) => k.shape === "fal");
    expect(pairs).toHaveLength(40);
    const wrong: string[] = [];
    for (const { key } of pairs) {
      expect(key).toMatch(/^[0-9a-f-]{36}:[0-9a-f]{32}$/);
      for (const text of [key, `my key is ${key}.`, `FAL_KEY=${key}`, `Authorization: Key ${key}`, `"${key}"`, `key: ${key}, next`]) {
        const done = redact(text);
        if (done.keys.length !== 1 || done.keys[0]!.value !== key || done.keys[0]!.length !== 69 || (done.text.match(/⟦K\d+⟧/g) ?? []).length !== 1) wrong.push(text.replace(key, "<KEY>"));
      }
    }
    expect(wrong).toEqual([]);
    const done = redact(`key ${pairs[0]!.key}`);
    expect(done.text).toBe("key ⟦K1⟧");
    expect(done.keys[0]).toMatchObject({ prefix: null, length: 69 });
    // The first part's prefix, when it has one, is the pair's.
    const prefixed = "sk-or-v1-" + "ab12cd34".repeat(4) + ":" + "ef56ab78".repeat(4);
    expect(redact(prefixed).keys).toHaveLength(1);
    expect(redact(prefixed).keys[0]).toMatchObject({ prefix: "sk-or-", length: prefixed.length });
  });

  it("does not join what is not a pair of keys: times, host:port, a word before a colon, two keys with a space or a comma between", () => {
    for (const text of ["at 12:30 and 12:30:45", "localhost:7700 and example.com:443 and 127.0.0.1:7700", "Tier3: prepay", "note:remember the plan", "ratio 16:9"]) {
      expect(redact(text)).toEqual({ text, keys: [] });
    }
    const [a, b] = [keys[0]!.key, keys[60]!.key];
    expect(redact(`${a} ${b}`).keys).toHaveLength(2);
    expect(redact(`${a}: ${b}`).keys).toHaveLength(2);
    expect(redact(`${a},${b}`).keys).toHaveLength(2);
    // A key after a word and a colon stays its own: the word is not key-shaped.
    expect(redact(`label:${a}`).keys.map((k) => k.value)).toEqual([a]);
  });

  it("counts the literal [secret] and any case of it", () => {
    const done = redact("Tier3 prepay key: [secret] and [SECRET]");
    expect(done.keys.map((k) => k.value)).toEqual(["[secret]", "[SECRET]"]);
    expect(done.text).toBe("Tier3 prepay key: ⟦K1⟧ and ⟦K2⟧");
  });

  it("redacts a query string's values and a URL's password but keeps its path", () => {
    const done = redact("see https://user:xxxxer2hunter2@example.com/billing/plans?session=abcd1234&plan=pro and https://example.com/pricing#tok=zzzzzzzzzz9");
    expect(done.text).toBe("see https://user:⟦K1⟧@example.com/billing/plans?session=⟦K2⟧&plan=pro and https://example.com/pricing#tok=⟦K3⟧");
  });

  it("marks words the owner clicks, as whole words, numbering on from the keys he holds", () => {
    const first = redact("Tier3 prepay (harbor4x4) at acme, then Acme-two");
    expect(first.keys).toEqual([]);
    const marked = redact(first.text, { words: ["acme"], start: 2 });
    expect(marked.text).toBe("Tier3 prepay (harbor4x4) at ⟦K3⟧, then Acme-two");
    expect(marked.keys[0]).toMatchObject({ ph: "⟦K3⟧", value: "acme", prefix: null, length: 4 });
  });

  it("is not defeated by a trailing sentence stop, a colon, or a comma", () => {
    const key = keys[100]!.key;
    expect(redact(`key ${key}, then ${key}. And ${key}:`).text).toBe("key ⟦K1⟧, then ⟦K1⟧. And ⟦K1⟧:");
  });

  it("holds its prefix list equal to the catalog's: a prefix the catalog adds must be added here", () => {
    const catalog = new Set(PROVIDERS.flatMap((p) => p.keyShapes.flatMap((s) => (s.prefix ? [s.prefix] : []))));
    expect([...catalog].sort()).toEqual([...PUBLIC_PREFIXES].sort());
  });
});

describe("the redactor: what is not a key is kept", () => {
  const KEEP = [
    "Claude Max is $100 a month, renews on the 14th.",
    "Tier3 prepay (harbor4x4)",
    "OpenRouter credits: $24.50 left of $50.00; auto top-up at $5",
    "Google AI Pro, $19.99/month; Google AI Ultra from $99.99/month",
    "ChatGPT Plus renews 2026-12-21 for $20.00",
    "Nous Portal Super $100 (billed 2026-12-03T15:11:57.123Z)",
    "Opus 5.5 and Sonnet 5.5 and Haiku 5.5 via the Max plan",
    "see https://claude.com/pricing and https://one.google.com/about/google-ai-plans/",
    "details at docs.anthropic.com/en/docs/about-claude/models and platform.openai.com/docs/pricing",
    "https://portal.nousresearch.com/account/billing/usage-and-credits",
    "notes in onebrowser-plan.md and payments_profile.json and pnpm-lock.yaml",
    "pay-as-you-go-plan-monthly-billing-statement",
    "annual-subscription-renewal-reminder-schedule",
    "The monthly statement of the subscription that auto-renews on the fourteenth of each month.",
    "Subscription: Claude Pro $20/mo; ChatGPT Plus $20/mo; Google AI Plus $4.99/mo; OpenCode Go $10/mo",
    "invoice #INV-2026-1208 for $20.00 paid 12/08/2026 by Visa ending 4242",
    "Prepaid balance: $12.34 (credit expires 2027-06-01)",
    "harbor4x4 / bloomwinnow / bmoreTGIF / googlong / vtour",
  ];
  it.each(KEEP)("keeps: %s", (text) => {
    const done = redact(text);
    expect({ text: done.text, keys: done.keys.map((k) => k.value) }).toEqual({ text, keys: [] });
    expect(leftover(text)).toBe(0);
  });

  it("does not take a placeholder for a key, and a text already redacted has nothing left", () => {
    expect(looksLikeKey("⟦K1⟧")).toBe(false);
    const done = redact(`a ${keysFor()[0]} b`);
    expect(leftover(done.text)).toBe(0);
  });

  function keysFor(): string[] {
    return [corpus()[3]!.key];
  }
});

describe("the daemon's checks", () => {
  it("leftover counts what the page missed", () => {
    const key = corpus()[0]!.key;
    expect(leftover(`all clear ⟦K1⟧ and ${key}`)).toBe(1);
    expect(leftover("all clear ⟦K1⟧")).toBe(0);
  });

  it("accepts a well-formed hint and nothing that could carry a key's characters", () => {
    const good = { ph: "⟦K1⟧", prefix: "sk-ant-", length: 108, classes: ["lower", "digit", "symbol"] };
    expect(checkHints([good])).toEqual([good]);
    expect(checkHints([{ ...good, prefix: "sk-ant-abc123" }])).toBeNull();
    expect(checkHints([{ ...good, prefix: "MADEUPKEY" }])).toBeNull();
    expect(checkHints([{ ...good, ph: "K1" }])).toBeNull();
    expect(checkHints([{ ...good, ph: "⟦K1⟧abc" }])).toBeNull();
    expect(checkHints([{ ...good, length: 0 }])).toBeNull();
    expect(checkHints([{ ...good, length: 1.5 }])).toBeNull();
    expect(checkHints([{ ...good, classes: ["lower", "fish"] }])).toBeNull();
    expect(checkHints([{ ...good, classes: ["lower", "lower"] }])).toBeNull();
    expect(checkHints([good, good])).toBeNull();
    expect(checkHints("nope")).toBeNull();
    expect(checkHints([{ ...good, extra: "x" }])).toEqual([good]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The interpret route, on a scripted spawn: no model, no provider.

const SEARCHED = readFileSync("test/fixtures/browse/search-artbma.jsonl", "utf8").split("\n").filter(Boolean);
const TOKEN_AUTH = "test-token-exampleqqqqqqqqqqqqqqqqq";
const json = { "content-type": "application/json" };

/** The recorded search call's stream with its structured answer replaced by this one. */
function streamOf(answer: unknown): string[] {
  const lines = [...SEARCHED];
  const at = lines.findIndex((l) => l.includes('"name":"StructuredOutput"'));
  const use = JSON.parse(lines[at]!);
  use.message.content[0].input = answer;
  lines[at] = JSON.stringify(use);
  const last = lines.length - 1;
  const result = JSON.parse(lines[last]!);
  result.structured_output = answer;
  result.result = JSON.stringify(answer);
  lines[last] = JSON.stringify(result);
  return lines;
}

interface Spawned {
  args: string[];
  prompt: string;
}

/** A `claude` that is a script: it records its arguments and the prompt on stdin, then plays `lines` and closes. */
function scripted(spawned: Spawned[], lines: () => string[], delayMs = 0, exit = 0) {
  return ((_command: string, args: string[]) => {
    const child = new EventEmitter() as EventEmitter & Partial<ChildProcess>;
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let prompt = "";
    stdin.on("data", (c: Buffer) => (prompt += c.toString()));
    stdin.on("end", () => {
      spawned.push({ args, prompt });
      setTimeout(() => {
        for (const line of lines()) stdout.write(line + "\n");
        stdout.end();
        if (exit !== 0) stderr.write("a CLI's own message that quotes the prompt");
        child.emit("close", exit);
      }, delayMs);
    });
    Object.assign(child, { stdin, stdout, stderr, kill: () => true });
    return child as unknown as ChildProcess;
  }) as unknown as ConstructorParameters<typeof BrowseRunner>[0]["spawn"];
}

describe("POST /api/payments/interpret", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "payments-p2c-"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  async function harness(options: { answer?: unknown; delayMs?: number; exit?: number; browse?: boolean; hold?: boolean } = {}) {
    const configFile = join(dir, `profiles-${Math.random().toString(36).slice(2)}.yaml`);
    writeFileSync(configFile, configYaml());
    const configStore = new ConfigStore(configFile);
    await configStore.load();
    const store = new Store(":memory:");
    const registry = new Registry({ config: configStore.current.config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const lines: string[] = [];
    const sink = new Writable({ write: (chunk, _enc, done) => (lines.push(String(chunk)), done()) });
    const logger = pino({ level: "trace", serializers: { req: (r: { method?: string; url?: string }) => ({ method: r.method, url: r.url }) } }, sink);
    const spawned: Spawned[] = [];
    const runnerLog: string[] = [];
    let answer: object = (options.answer as object | undefined) ?? { subscriptions: [], keys: [], newProviders: [] };
    const conf = browseSchema.parse({ devices: ["0b5e0000-0000-4000-8000-00000000b001"], effort: { 1: { model: "claude-haiku-5-5" }, 2: { model: "claude-sonnet-5-5", effort: "low" }, 3: { model: "claude-sonnet-5-5" }, 4: { model: "claude-opus-5-5", effort: "high" }, 5: { model: "claude-fable-5-1", effort: "max" } } });
    const runner = new BrowseRunner({
      config: () => (options.browse === false ? null : conf),
      deps: { record: (e) => registry.record(e), log: (fields, msg) => runnerLog.push(JSON.stringify({ fields, msg })), appendPacerHistory: () => {}, noteBrowseDevice: () => {} },
      spawn: scripted(spawned, () => streamOf(answer), options.delayMs ?? 0, options.exit ?? 0),
    });
    const interpreter = new Interpreter({ run: (request) => runner.run(request), record: (e) => registry.record(e), now: () => 1_000_000 });
    const keys = new MemoryKeyStore();
    const subscriptions = new PaygSubscriptions({ store, record: (e) => registry.record(e) });
    // eslint-disable-next-line prefer-const
    let view: Payments;
    const accounts = new PaygAccounts({ store, keys, record: (e) => registry.record(e), onKey: () => {} });
    view = new Payments({ accounts, subscriptions, keys, secrets: { resolve: async () => { throw new Error("no"); }, presence: async (names) => Object.fromEntries(names.map((n) => [n, false])) }, config: () => null, readings: () => ({}), fetch: async () => ({ status: 200, json: async () => ({}) }) });
    const app = buildApp({ logger, configStore, registry, token: TOKEN_AUTH, version: "0.1.0", build: "test", startedAt: new Date(), whois: async () => null, payments: { accounts, view, subscriptions, interpreter } });
    await app.ready();
    const send = (payload: unknown, headers: Record<string, string> = {}) =>
      app.inject({ method: "POST", url: "/api/payments/interpret", headers: { authorization: `Bearer ${TOKEN_AUTH}`, ...json, ...headers }, payload: typeof payload === "string" ? payload : JSON.stringify(payload) });
    const events = () => store.recentEvents(500);
    return { app, store, lines, spawned, runnerLog, send, events, setAnswer: (a: object) => (answer = a), close: async () => (await app.close(), store.close()) };
  }

  /** What the page sends: the paste, redacted by the page's own redactor, and its keys' hints. */
  function pasted(raw: string) {
    const done = redact(raw);
    return { page: { text: done.text, hints: done.keys.map(({ ph, prefix, length, classes }) => ({ ph, prefix, length, classes })) }, keys: done.keys.map((k) => k.value) };
  }

  const ANSWER = {
    subscriptions: [
      { provider: "anthropic", plan: "Claude Max 20x", priceUsd: 200, interval: "month", renewDay: 14, confidence: "high", question: null, sources: ["https://claude.com/pricing?x=1"] },
      { provider: "Acme Cloud", plan: "Team", priceUsd: -3, interval: "weekly", confidence: "bogus", sources: ["javascript:alert(1)"] },
      { provider: "", plan: "No provider" },
    ],
    keys: [
      { ph: "⟦K1⟧", provider: "openrouter", label: "OpenRouter prepay", kind: "inference", confidence: "high", question: null },
      { ph: "K2", provider: null, label: "the Tier3 key", kind: "nonsense", confidence: "low", question: "Which provider is this key for?" },
      { ph: "⟦K9⟧", provider: "openai", label: "invented", kind: "inference", confidence: "high" },
      { ph: "⟦K1⟧", provider: "openai", label: "twice", kind: "inference", confidence: "high" },
    ],
    newProviders: [{ name: "Acme Cloud", kind: "inference", keyShape: "acme_ then 32 letters", checkHint: "GET https://api.acme.example/v1/me", sources: ["https://acme.example/docs"] }],
  };
  const RECORD = (a: string, b: string) => `Claude Max 20x $200 a month, renews on the 14th.\nOpenRouter prepay key ${a}\nTier3 prepay (harbor4x4) ${b}\n`;

  it("reads a redacted record: the call is a private search call, the prompt holds placeholders and no key, the rows come back cut to the catalog and the placeholders", async () => {
    const h = await harness({ answer: ANSWER });
    try {
      const { page, keys } = pasted(RECORD(corpus()[0]!.key, corpus()[60]!.key));
      expect(keys).toHaveLength(2);
      const res = await h.send(page);
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.subscriptions).toEqual([
        { provider: "anthropic", plan: "Claude Max 20x", priceUsd: 200, interval: "month", confidence: "high", question: null, sources: ["https://claude.com/pricing"] },
        { provider: "other:Acme Cloud", plan: "Team", priceUsd: null, interval: "month", confidence: "low", question: null, sources: [] },
      ]);
      expect(body.keys).toEqual([
        { ph: "⟦K1⟧", provider: "openrouter", label: "OpenRouter prepay", kind: "inference", confidence: "high", question: null },
        { ph: "⟦K2⟧", provider: null, label: "the Tier3 key", kind: "inference", confidence: "low", question: "Which provider is this key for?" },
      ]);
      expect(body.newProviders).toEqual([{ name: "Acme Cloud", kind: "inference", keyShape: "acme_ then 32 letters", checkHint: "GET https://api.acme.example/v1/me", sources: ["https://acme.example/docs"] }]);
      // The row with no provider, the invented placeholder, the repeated one: three rows cut.
      expect(body.dropped).toBe(3);
      expect(body).toMatchObject({ steps: 7, model: "claude-haiku-5-5" });

      expect(h.spawned).toHaveLength(1);
      const { args, prompt } = h.spawned[0]!;
      expect(args).toEqual(expect.arrayContaining(["--tools=WebSearch,WebFetch", "--allowedTools=WebSearch,WebFetch", "--strict-mcp-config", "--model", "claude-sonnet-5-5", "--json-schema", JSON.stringify(INTERPRET_SCHEMA)]));
      expect(args).not.toContain("--chrome");
      expect(prompt).toContain("⟦K1⟧");
      expect(prompt).toContain("Claude Max 20x $200 a month");
      expect(prompt).toContain("Tier3 prepay (harbor4x4)");
      for (const key of keys) expect(prompt).not.toContain(key);
      expect(prompt).not.toMatch(/sk-or-v1-[0-9a-f]{8}/);
      expect(args.join(" ")).not.toContain("Claude Max");
      expect(prompt).toBe(`You are carrying out one web search request with WebSearch and WebFetch.\nThe request: ${interpretPrompt(page.text, page.hints.map((x) => ({ ...x, classes: x.classes as never })))}`);
    } finally {
      await h.close();
    }
  });

  it("never logs or stores the record: the runner's line and the events hold counts, and nothing holds the text or a key", async () => {
    const h = await harness({ answer: ANSWER });
    try {
      const { page, keys } = pasted(RECORD(corpus()[0]!.key, corpus()[60]!.key));
      await h.send(page);
      const events = h.events();
      expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(["payments.interpreted", "websearch.completed"]));
      expect(events.find((e) => e.type === "payments.interpreted")!.msg).toBe(`2 plan(s), 2 key(s), 1 new provider(s), 3 dropped; ${page.text.length} characters, 2 placeholder(s); 7 steps, ${expectMs(events)} ms`);
      expect(h.runnerLog).toHaveLength(1);
      expect(h.runnerLog[0]).toContain('"private":true');
      expect(h.runnerLog[0]).toContain(`"asked":${interpretPrompt(page.text, page.hints.map((x) => ({ ...x, classes: x.classes as never }))).length}`);
      const everything = [...h.lines, ...h.runnerLog, JSON.stringify(events)].join("\n");
      for (const key of keys) expect(everything).not.toContain(key);
      for (const words of ["Claude Max", "Tier3", "harbor4x4", "OpenRouter prepay", "Acme"]) expect(everything).not.toContain(words);
    } finally {
      await h.close();
    }
  });

  function expectMs(events: { type: string; msg: string }[]): string {
    return /(\d+) ms$/.exec(events.find((e) => e.type === "payments.interpreted")!.msg)![1]!;
  }

  it("refuses a record that still holds a key: 422, nothing quoted, nothing spawned, nothing logged", async () => {
    const h = await harness({ answer: ANSWER });
    try {
      const key = corpus()[100]!.key;
      for (const text of [`my key ${key} is here`, `see https://example.com/x?token=exampleh12345 now`, "leftover [secret] here"]) {
        const res = await h.send({ text, hints: [] });
        expect(res.statusCode).toBe(422);
        expect(res.json().error).toBe("key_in_text");
        expect(res.body).not.toContain(key);
        expect(res.body).not.toContain("example.com");
        expect(res.body).not.toContain("leftover");
      }
      expect(h.spawned).toEqual([]);
      expect([...h.lines, JSON.stringify(h.events())].join("\n")).not.toContain(key);
    } finally {
      await h.close();
    }
  });

  it("refuses hints that could carry a key's characters, a placeholder with no hint, and a record too long, all without quoting it", async () => {
    const h = await harness();
    try {
      const good = { ph: "⟦K1⟧", prefix: null, length: 40, classes: ["lower", "digit"] };
      expect((await h.send({ text: "a ⟦K1⟧", hints: [{ ...good, prefix: "sk-ant-abcdef1234" }] })).json().error).toBe("bad_hints");
      expect((await h.send({ text: "a ⟦K1⟧ b ⟦K2⟧", hints: [good] })).json().error).toBe("bad_hints");
      expect((await h.send({ text: "", hints: [] })).statusCode).toBe(400);
      expect((await h.send({ hints: [] })).statusCode).toBe(400);
      const big = await h.send({ text: "x ".repeat(MAX_TEXT), hints: [] });
      expect([big.statusCode, big.json().error]).toEqual([413, "too_large"]);
      expect(h.spawned).toEqual([]);
    } finally {
      await h.close();
    }
  });

  it("takes a body of a record's size here and a key's size elsewhere in the payments scope", async () => {
    const h = await harness();
    try {
      const text = "Claude Pro is $20 a month. ".repeat(400);
      expect(text.length).toBeGreaterThan(8000);
      expect((await h.send({ text, hints: [] })).statusCode).toBe(200);
      const probe = await h.app.inject({ method: "POST", url: "/api/payments/probe", headers: { authorization: `Bearer ${TOKEN_AUTH}`, ...json }, payload: JSON.stringify({ provider: "openai", key: "x".repeat(9000) }) });
      expect(probe.statusCode).toBe(413);
    } finally {
      await h.close();
    }
  });

  it("answers the owner in person only, and an unreadable body in one fixed sentence", async () => {
    const h = await harness();
    try {
      const relayed = await h.send({ text: "Claude Pro $20", hints: [] }, { "x-forwarded-for": "100.84.65.35" });
      expect(relayed.statusCode).toBe(403);
      expect(h.spawned).toEqual([]);
      const bad = await h.send("{ not json and the words Claude Max");
      expect(bad.statusCode).toBe(400);
      expect(bad.body).not.toContain("Claude Max");
    } finally {
      await h.close();
    }
  });

  it("reads one record at a time and six in ten minutes", async () => {
    const h = await harness({ delayMs: 30 });
    try {
      const body = { text: "Claude Pro $20 a month", hints: [] };
      const [a, b] = await Promise.all([h.send(body), h.send(body)]);
      expect([a.statusCode, b.statusCode].sort()).toEqual([200, 429]);
      expect([a, b].find((r) => r.statusCode === 429)!.json().error).toBe("busy");
      for (let i = 1; i < INTERPRET_PER_WINDOW; i++) expect((await h.send(body)).statusCode).toBe(200);
      const paced = await h.send(body);
      expect([paced.statusCode, paced.json().error]).toEqual([429, "paced"]);
    } finally {
      await h.close();
    }
  });

  it("says a failed call in its own words: 502, the CLI's text kept nowhere, a warn event", async () => {
    const h = await harness({ exit: 1 });
    try {
      const res = await h.send({ text: "Claude Pro $20 a month", hints: [] });
      expect([res.statusCode, res.json().error]).toEqual([502, "interpret_failed"]);
      const event = h.events().find((e) => e.type === "payments.interpret_failed")!;
      expect(event).toMatchObject({ level: "warn" });
      expect(event.msg).toMatch(/^claude exited 1; 22 characters, 0 placeholder\(s\); /);
      expect([...h.lines, ...h.runnerLog, JSON.stringify(h.events()), res.body].join("\n")).not.toContain("quotes the prompt");
    } finally {
      await h.close();
    }
  });

  it("serves the redactor to the page as the file the daemon runs", async () => {
    const h = await harness();
    try {
      const res = await h.app.inject({ method: "GET", url: "/ui/redact.js" });
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toMatch(/javascript/);
      expect(res.body).toBe(readFileSync("src/ui/redact.js", "utf8"));
    } finally {
      await h.close();
    }
  });

  it("names the catalog providers a key's public shape fits, best first, three at most, and nothing else", async () => {
    const h = await harness();
    try {
      const fits = (key: string, headers: Record<string, string> = {}) => h.app.inject({ method: "POST", url: "/api/payments/fits", headers: { authorization: `Bearer ${TOKEN_AUTH}`, ...json, ...headers }, payload: JSON.stringify({ key }) });
      const anthropic = await fits("sk-ant-api03-MADEUP012" + "3456789abcdefexample789");
      expect(anthropic.statusCode).toBe(200);
      expect(anthropic.json().providers[0]).toEqual({ id: "anthropic", name: "Anthropic", checked: true });
      expect(anthropic.json().providers.length).toBeLessThanOrEqual(3);
      expect(anthropic.body).not.toContain("MADEUP");
      expect((await fits("has a space in it")).statusCode).toBe(400);
      expect((await fits("sk-ant-api03-MADEUP012" + "3456789abcdefexample789", { "x-forwarded-for": "100.84.65.35" })).statusCode).toBe(403);
      expect(h.lines.join("\n")).not.toContain("MADEUP");
    } finally {
      await h.close();
    }
  });

  it("is 503 where the browse route is not configured, and spawns nothing", async () => {
    const h = await harness({ browse: false });
    try {
      const res = await h.send({ text: "Claude Pro $20 a month", hints: [] });
      expect([res.statusCode, res.json().error]).toEqual([503, "browse_off"]);
      expect(h.spawned).toEqual([]);
    } finally {
      await h.close();
    }
  });
});

describe("sanitize: the model's answer is not trusted either", () => {
  const hints = [{ ph: "⟦K1⟧", prefix: null, length: 40, classes: ["lower" as const] }];
  it("drops a string that looks like a key, and what is not an object", () => {
    const key = corpus()[0]!.key;
    const out = sanitize({ subscriptions: [{ provider: "openai", plan: `Plus ${key}`, interval: "month" }, "x", null], keys: [{ ph: "⟦K1⟧", provider: "openai", label: `the ${key} one`, kind: "inference", confidence: "high", question: `is it ${key}?` }], newProviders: [] }, hints);
    expect(JSON.stringify(out)).not.toContain(key);
    expect(out.keys[0]).toMatchObject({ ph: "⟦K1⟧", label: "", question: null });
    expect(out.subscriptions).toEqual([]);
    expect(sanitize("nonsense", hints)).toEqual({ subscriptions: [], keys: [], newProviders: [], dropped: 0 });
  });
});
