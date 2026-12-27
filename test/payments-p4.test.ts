/**
 * Payments card P4 (plan ae1a3e6a; contract proposals/payments-profile.md §8.3): the spend bloomwinnow reports, kept here and
 * summed per account per day in America/New_York, with the daily cap. Fakes only: the Firestore client is an object in memory.
 * Where a body must not appear (events, errors) the captured output is searched for a made-up marker planted in the document.
 */
import { describe, expect, it } from "vitest";
import { PaygReadings } from "../src/payments/readings.ts";
import { PaygAccounts } from "../src/payments/accounts.ts";
import { MemoryKeyStore } from "../src/payments/key-store.ts";
import { Payments } from "../src/payments/service.ts";
import { PaygSubscriptions } from "../src/payments/subscriptions.ts";
import { refusingStrangers } from "./payments-fakes.ts";
import { paymentsSchema } from "../src/config/schema.ts";
import {
  COST_MAX_USD,
  spendDay,
  parseSpend,
  Spend,
  SPEND_EVERY_MS,
  SPEND_OVERLAP_MS,
  SPEND_PAGE,
  SPEND_RETRY_MS,
  type SpendClient,
} from "../src/payments/spend.ts";
import { BridgeFirestore } from "../src/seats/bridge/firestore.ts";
import { BridgeError } from "../src/seats/bridge/auth.ts";
import { Store } from "../src/store/index.ts";

const OWNER = "ownerUID9";
const PARENT = `users/${OWNER}/bridge/v1`;
const doc = (id: string) => `${PARENT}/spend/${id}`;
/** 2026-12-09 15:00 in New York (UTC-5). */
const NOW0 = Date.parse("2026-12-09T20:00:00.000Z");
const MARKER = "MADEUP-body-marker-7731";

function good(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { at: "2026-12-09T19:30:00.000Z", accountId: "openrouter-aaaa1111", provider: "openrouter", model: "some/model", inputTokens: 1200, outputTokens: 300, costUsd: 0.25, costFrom: "provider", requestId: "req-1", step: "draft", ...over };
}

class FakeClient implements SpendClient {
  readonly docs = new Map<string, Record<string, unknown>>();
  readonly calls: { parent: string; collection: string; field: string; from: string; limit: number }[] = [];
  fail: unknown = null;
  async since(parent: string, collection: string, field: string, from: Date, limit: number) {
    this.calls.push({ parent, collection, field, from: from.toISOString(), limit });
    if (this.fail) throw this.fail;
    return [...this.docs.entries()]
      .filter(([, d]) => typeof d["at"] === "string" && Date.parse(d["at"] as string) >= from.getTime())
      .sort((a, b) => Date.parse(a[1]["at"] as string) - Date.parse(b[1]["at"] as string))
      .slice(0, limit)
      .map(([path, data]) => ({ path, data: { ...data } }));
  }
}

function harness(config: { spend: boolean } | null = { spend: true }) {
  const store = new Store(":memory:");
  const client = new FakeClient();
  const events: { level: string; type: string; msg: string }[] = [];
  const clock = { at: NOW0 };
  const settings = { value: config };
  const spend = new Spend({ store, config: () => settings.value, record: (e) => events.push(e), now: () => clock.at });
  const put = (id: string, over: Record<string, unknown> = {}) => client.docs.set(doc(id), good(over));
  const run = () => spend.pass(client, OWNER);
  /** The next minute: a pass is allowed again. */
  const tick = (ms = SPEND_EVERY_MS) => {
    clock.at += ms;
  };
  return { store, client, events, clock, settings, spend, put, run, tick };
}

describe("a spend document", () => {
  it("is read into the agreed fields, with the day in New York", () => {
    const parsed = parseSpend(doc("abc123"), good());
    expect(parsed).toEqual({
      ok: true,
      row: { docId: "abc123", at: "2026-12-09T19:30:00.000Z", day: "2026-12-09", accountId: "openrouter-aaaa1111", provider: "openrouter", model: "some/model", inputTokens: 1200, outputTokens: 300, costUsd: 0.25, costFrom: "provider", requestId: "req-1", step: "draft" },
    });
  });

  it("ignores a field the contract does not name, and keeps nothing of it", () => {
    const parsed = parseSpend(doc("abc123"), good({ prompt: MARKER, extra: { a: 1 } }));
    expect(parsed.ok).toBe(true);
    expect(JSON.stringify(parsed)).not.toContain(MARKER);
  });

  it("counts the cost of a call that has no token counts, a video", () => {
    for (const none of [undefined, null]) {
      const parsed = parseSpend(doc("make-1"), good({ inputTokens: none, outputTokens: none, provider: "other:acme", costUsd: 1.25 }));
      expect(parsed).toMatchObject({ ok: true, row: { inputTokens: 0, outputTokens: 0, costUsd: 1.25 } });
    }
  });

  it("accepts an estimate, an other:<name> provider and a cost of 0", () => {
    expect(parseSpend(doc("a"), good({ costFrom: "estimate", costUsd: 0, provider: "other:acme" })).ok).toBe(true);
  });

  it.each([
    ["at", { at: "yesterday" }],
    ["at", { at: 1_765_000_000 }],
    ["at", { at: undefined }],
    ["accountId", { accountId: "Has Space" }],
    ["accountId", { accountId: 7 }],
    ["provider", { provider: "" }],
    ["provider", { provider: "x".repeat(61) }],
    ["model", { model: "" }],
    ["model", { model: "x".repeat(121) }],
    ["model", { model: "line\nbreak" }],
    ["inputTokens", { inputTokens: -1 }],
    ["inputTokens", { inputTokens: 1.5 }],
    ["inputTokens", { inputTokens: "12" }],
    ["inputTokens", { inputTokens: 2_000_000_000 }],
    ["outputTokens", { outputTokens: null }],
    ["costUsd", { costUsd: -0.01 }],
    ["costUsd", { costUsd: Number.NaN }],
    ["costUsd", { costUsd: Infinity }],
    ["costUsd", { costUsd: COST_MAX_USD + 1 }],
    ["costUsd", { costUsd: "0.25" }],
    ["costFrom", { costFrom: "guess" }],
    ["requestId", { requestId: "x".repeat(129) }],
    ["step", { step: "" }],
    ["step", { step: "x".repeat(65) }],
  ])("refuses a bad %s with that word and nothing else", (word, over) => {
    const parsed = parseSpend(doc("abc123"), good(over));
    expect(parsed).toEqual({ ok: false, word });
  });

  it("refuses an odd document id", () => {
    expect(parseSpend(`${PARENT}/spend/has space`, good())).toEqual({ ok: false, word: "id" });
    expect(parseSpend(`${PARENT}/spend/${"x".repeat(129)}`, good())).toEqual({ ok: false, word: "id" });
  });
});

describe("the day", () => {
  it("turns over at midnight in New York, in winter and in summer", () => {
    expect(spendDay(Date.parse("2026-12-10T04:59:59Z"))).toBe("2026-12-09");
    expect(spendDay(Date.parse("2026-12-10T05:00:00Z"))).toBe("2026-12-10");
    expect(spendDay(Date.parse("2026-07-01T03:59:59Z"))).toBe("2026-06-30");
    expect(spendDay(Date.parse("2026-07-01T04:00:00Z"))).toBe("2026-07-01");
  });
});

describe("the config switch", () => {
  it("is off by default and a boolean", () => {
    expect(paymentsSchema.parse({}).spend).toBe(false);
    expect(paymentsSchema.parse({ spend: true }).spend).toBe(true);
    expect(() => paymentsSchema.parse({ spend: "yes" })).toThrow();
  });
});

describe("the store", () => {
  it("keeps a document once whatever times it is offered, and sums by account and day", () => {
    const { store } = harness();
    const row = (docId: string, over: Record<string, unknown> = {}) => {
      const p = parseSpend(doc(docId), good(over));
      if (!p.ok) throw new Error("fixture");
      return p.row;
    };
    expect(store.addPaygSpend(row("a"), "t")).toBe(true);
    expect(store.addPaygSpend(row("a", { costUsd: 99 }), "t")).toBe(false);
    expect(store.addPaygSpend(row("b", { costUsd: 0.5 }), "t")).toBe(true);
    expect(store.addPaygSpend(row("c", { at: "2026-12-08T19:30:00.000Z", costUsd: 4 }), "t")).toBe(true);
    expect(store.addPaygSpend(row("d", { accountId: "other-1", costUsd: 2 }), "t")).toBe(true);
    expect(store.paygSpentOn("openrouter-aaaa1111", "2026-12-09")).toBe(0.75);
    expect(store.paygSpentOn("openrouter-aaaa1111", "2026-12-08")).toBe(4);
    expect(store.paygSpentOn("nobody", "2026-12-09")).toBe(0);
  });

  it("sums cents without drifting", () => {
    const { store } = harness();
    for (let i = 0; i < 10; i += 1) {
      const p = parseSpend(doc(`d${i}`), good({ costUsd: 0.1 }));
      if (p.ok) store.addPaygSpend(p.row, "t");
    }
    expect(store.paygSpentOn("openrouter-aaaa1111", "2026-12-09")).toBe(1);
  });

  it("moves the cursor forward only", () => {
    const { store } = harness();
    expect(store.paygSpendCursor()).toBeNull();
    store.setPaygSpendCursor("2026-12-09T10:00:00.000Z");
    store.setPaygSpendCursor("2026-12-09T09:00:00.000Z");
    expect(store.paygSpendCursor()).toBe("2026-12-09T10:00:00.000Z");
    store.setPaygSpendCursor("2026-12-09T11:00:00.000Z");
    expect(store.paygSpendCursor()).toBe("2026-12-09T11:00:00.000Z");
  });
});

describe("the pass", () => {
  it("does nothing while payments.spend is off, or the config has no payments block, and reads it live", async () => {
    const h = harness({ spend: false });
    h.put("a");
    await h.run();
    expect(h.client.calls).toHaveLength(0);
    h.settings.value = null;
    await h.run();
    expect(h.client.calls).toHaveLength(0);
    h.settings.value = { spend: true };
    await h.run();
    expect(h.client.calls).toHaveLength(1);
    expect(h.store.paygSpentOn("openrouter-aaaa1111", "2026-12-09")).toBe(0.25);
  });

  it("asks the spend collection under the bridge's own path, by `at`", async () => {
    const h = harness();
    await h.run();
    expect(h.client.calls[0]).toMatchObject({ parent: PARENT, collection: "spend", field: "at", limit: SPEND_PAGE });
  });

  it("reads at most once a minute", async () => {
    const h = harness();
    await h.run();
    h.tick(SPEND_EVERY_MS - 1);
    await h.run();
    expect(h.client.calls).toHaveLength(1);
    h.tick(1);
    await h.run();
    expect(h.client.calls).toHaveLength(2);
  });

  it("goes back three days with no cursor, then from the cursor less the overlap", async () => {
    const h = harness();
    h.put("a", { at: "2026-12-09T19:30:00.000Z" });
    await h.run();
    expect(h.client.calls[0]!.from).toBe(new Date(NOW0 - 3 * 24 * 3_600_000).toISOString());
    expect(h.store.paygSpendCursor()).toBe("2026-12-09T19:30:00.000Z");
    h.tick();
    await h.run();
    expect(h.client.calls[1]!.from).toBe(new Date(Date.parse("2026-12-09T19:30:00.000Z") - SPEND_OVERLAP_MS).toISOString());
  });

  it("keeps each document once across overlapping reads, and says only the new count", async () => {
    const h = harness();
    h.put("a");
    h.put("b", { at: "2026-12-09T19:31:00.000Z", costUsd: 0.5 });
    await h.run();
    h.tick();
    await h.run();
    expect(h.store.paygSpentOn("openrouter-aaaa1111", "2026-12-09")).toBe(0.75);
    const said = h.events.filter((e) => e.type === "payments.spend");
    expect(said).toHaveLength(1);
    expect(said[0]!.msg).toBe("spend: 2 new reports from the paired service");
    h.put("c", { at: "2026-12-09T19:45:00.000Z" });
    h.tick();
    await h.run();
    expect(h.events.filter((e) => e.type === "payments.spend").map((e) => e.msg)).toEqual(["spend: 2 new reports from the paired service", "spend: 1 new report from the paired service"]);
  });

  it("meets a document that became visible a little late (inside the overlap)", async () => {
    const h = harness();
    h.put("a", { at: "2026-12-09T19:30:00.000Z" });
    await h.run();
    h.put("late", { at: "2026-12-09T19:26:00.000Z", costUsd: 1 });
    h.tick();
    await h.run();
    expect(h.store.paygSpentOn("openrouter-aaaa1111", "2026-12-09")).toBe(1.25);
  });

  it("skips a malformed document, counts it once, and never puts its body in an event", async () => {
    const h = harness();
    h.put("good");
    h.put("bad1", { model: MARKER.repeat(20), at: "2026-12-09T19:31:00.000Z" });
    h.put("bad2", { costUsd: -1, prompt: MARKER, at: "2026-12-09T19:32:00.000Z" });
    await h.run();
    h.tick();
    await h.run();
    expect(h.store.paygSpentOn("openrouter-aaaa1111", "2026-12-09")).toBe(0.25);
    expect(h.spend.status()).toMatchObject({ kept: 1, skipped: 2 });
    const skipped = h.events.filter((e) => e.type === "payments.spend_skipped");
    expect(skipped.map((e) => e.msg)).toEqual(["spend: document bad1 skipped: bad model", "spend: document bad2 skipped: bad costUsd"]);
    expect(JSON.stringify(h.events)).not.toContain(MARKER);
    expect(h.events.find((e) => e.type === "payments.spend")!.msg).toBe("spend: 1 new report from the paired service, 2 skipped as malformed");
  });

  it("does not read a document whose `at` is not a time, and is not stopped by it", async () => {
    const h = harness();
    h.put("good");
    h.client.docs.set(doc("odd"), good({ at: "not a time", model: MARKER }));
    await h.run();
    expect(h.store.paygSpentOn("openrouter-aaaa1111", "2026-12-09")).toBe(0.25);
    expect(JSON.stringify(h.events)).not.toContain(MARKER);
  });

  it("reads on through a full page, and stops when a full page shares one time", async () => {
    const h = harness();
    for (let i = 0; i < SPEND_PAGE + 50; i += 1) h.put(`n${i}`, { at: new Date(Date.parse("2026-12-09T10:00:00.000Z") + i * 1000).toISOString(), costUsd: 0.01 });
    await h.run();
    expect(h.client.calls.length).toBe(2);
    expect(h.store.paygSpentOn("openrouter-aaaa1111", "2026-12-09")).toBe(2.5);

    const same = harness();
    for (let i = 0; i < SPEND_PAGE + 5; i += 1) same.put(`s${i}`, { at: "2026-12-09T10:00:00.000Z", costUsd: 0.01 });
    await same.run();
    // The second request starts at the shared time, gets the same page back and makes no progress, so the pass ends there (ties of 200 at one microsecond do not happen; this only proves it cannot loop).
    expect(same.client.calls.length).toBe(2);
    expect(same.store.paygSpentOn("openrouter-aaaa1111", "2026-12-09")).toBe(2);
  });

  it("says a refused read once by its status, waits ten minutes, and says when it reads again", async () => {
    const h = harness();
    h.client.fail = new BridgeError("firestore", 403, "PERMISSION_DENIED");
    await h.run();
    expect(h.events.map((e) => e.type)).toEqual(["payments.spend_refused"]);
    expect(h.events[0]!.msg).toBe("spend: the collection could not be read: refused (status 403); next try in 10 min");
    expect(h.spend.status().failed).toBe("refused (status 403)");
    h.tick(SPEND_RETRY_MS - 1);
    await h.run();
    expect(h.client.calls).toHaveLength(1);
    h.tick(1);
    await h.run();
    expect(h.client.calls).toHaveLength(2);
    expect(h.events.filter((e) => e.type === "payments.spend_refused")).toHaveLength(1);
    h.client.fail = null;
    h.tick(SPEND_RETRY_MS);
    await h.run();
    expect(h.events.map((e) => e.type)).toContain("payments.spend_read");
    expect(h.spend.status()).toMatchObject({ failed: null, lastReadAt: new Date(h.clock.at).toISOString() });
  });

  it("names an unreachable service, not an error's own words", async () => {
    const h = harness();
    h.client.fail = new BridgeError("firestore", "unreachable");
    await h.run();
    expect(h.events[0]!.msg).toContain("could not be read: unreachable;");
    h.client.fail = new Error(`connect ECONNREFUSED ${MARKER}`);
    h.tick(SPEND_RETRY_MS);
    await h.run();
    expect(JSON.stringify(h.events)).not.toContain(MARKER);
  });

  it("does not let two passes overlap", async () => {
    const h = harness();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow: SpendClient = {
      since: async (...args) => {
        await gate;
        return h.client.since(...args);
      },
    };
    const first = h.spend.pass(slow, OWNER);
    const second = h.spend.pass(slow, OWNER);
    release();
    await Promise.all([first, second]);
    expect(h.client.calls).toHaveLength(1);
  });
});

describe("the daily cap", () => {
  it("sums today in New York, at or over the cap stops, under does not", async () => {
    const h = harness();
    h.put("a", { costUsd: 1.5 });
    h.put("b", { costUsd: 0.5, at: "2026-12-09T19:31:00.000Z" });
    await h.run();
    expect(h.spend.spentTodayUsd("openrouter-aaaa1111")).toBe(2);
    expect(h.spend.capReached("openrouter-aaaa1111", 2.01)).toBe(false);
    expect(h.spend.capReached("openrouter-aaaa1111", 2)).toBe(true);
    expect(h.spend.capReached("openrouter-aaaa1111", 1)).toBe(true);
    expect(h.spend.capReached("openrouter-aaaa1111", null)).toBe(false);
    expect(h.spend.capReached("someone-else", 0.01)).toBe(false);
    expect(h.spend.capReached("someone-else", 0)).toBe(true);
  });

  it("counts yesterday's evening call against yesterday, and starts clean at midnight New York", async () => {
    const h = harness();
    // 23:30 New York on the 9th is 04:30Z on the 10th.
    h.clock.at = Date.parse("2026-12-10T04:45:00.000Z");
    h.put("late", { at: "2026-12-10T04:30:00.000Z", costUsd: 3 });
    await h.run();
    expect(h.spend.spentTodayUsd("openrouter-aaaa1111")).toBe(3);
    expect(h.spend.capReached("openrouter-aaaa1111", 3)).toBe(true);
    h.clock.at = Date.parse("2026-12-10T05:01:00.000Z");
    expect(h.spend.spentTodayUsd("openrouter-aaaa1111")).toBe(0);
    expect(h.spend.capReached("openrouter-aaaa1111", 3)).toBe(false);
  });

  it("keeps counting what it has read when the switch goes off, and reads no more", async () => {
    const h = harness();
    h.put("a", { costUsd: 2 });
    await h.run();
    h.settings.value = { spend: false };
    h.put("b", { costUsd: 5, at: "2026-12-09T19:40:00.000Z" });
    h.tick();
    await h.run();
    expect(h.spend.spentTodayUsd("openrouter-aaaa1111")).toBe(2);
  });
});

describe("unexplained spend", () => {
  it("lists reports for accounts not held, by account, over the last week", async () => {
    const h = harness();
    h.put("a", { accountId: "stranger-1", costUsd: 0.4 });
    h.put("b", { accountId: "stranger-1", costUsd: 0.6, at: "2026-12-09T19:31:00.000Z" });
    h.put("c", { accountId: "held-1", costUsd: 1 });
    await h.run();
    expect(h.spend.unexplained(["held-1"])).toEqual([{ accountId: "stranger-1", usd: 1, calls: 2, lastAt: "2026-12-09T19:31:00.000Z" }]);
    expect(h.spend.unexplained(["held-1", "stranger-1"])).toEqual([]);
  });

  it("forgets a stranger after a week, and counts a report from six days ago", async () => {
    const h = harness();
    // Seed rows straight into the store: the pass looks back only three days on a first read.
    const seed = (id: string, at: string) => {
      const p = parseSpend(doc(id), good({ accountId: "stranger-1", at }));
      if (p.ok) h.store.addPaygSpend(p.row, "t");
    };
    seed("old", "2026-12-01T15:00:00.000Z");
    seed("recent", "2026-12-03T15:00:00.000Z");
    expect(h.spend.unexplained([])).toEqual([{ accountId: "stranger-1", usd: 0.25, calls: 1, lastAt: "2026-12-03T15:00:00.000Z" }]);
  });
});

describe("BridgeFirestore.since", () => {
  it("asks for documents at or after a time, oldest first, and reads timestamps back as ISO strings", async () => {
    const seen: { url: string; body: unknown }[] = [];
    const store = new BridgeFirestore({
      projectId: "proj",
      region: "us-central1",
      idToken: async () => "tok",
      endpoints: { firestore: "https://fs.example/v1" },
      fetch: (async (url: string, init: { body?: string }) => {
        seen.push({ url, body: JSON.parse(init.body ?? "null") });
        return new Response(
          JSON.stringify([
            { document: { name: "projects/proj/databases/(default)/documents/users/o/bridge/v1/spend/x1", fields: { at: { timestampValue: "2026-12-09T19:30:00Z" }, costUsd: { doubleValue: 0.25 }, inputTokens: { integerValue: "1200" } }, updateTime: "t" } },
            { readTime: "t" },
          ]),
          { status: 200 },
        );
      }) as unknown as typeof fetch,
    });
    const docs = await store.since("users/o/bridge/v1", "spend", "at", new Date("2026-12-09T00:00:00.000Z"), 200);
    expect(seen[0]!.url).toBe("https://fs.example/v1/projects/proj/databases/(default)/documents/users/o/bridge/v1:runQuery");
    expect(seen[0]!.body).toEqual({
      structuredQuery: {
        from: [{ collectionId: "spend" }],
        where: { fieldFilter: { field: { fieldPath: "at" }, op: "GREATER_THAN_OR_EQUAL", value: { timestampValue: "2026-12-09T00:00:00.000Z" } } },
        orderBy: [{ field: { fieldPath: "at" }, direction: "ASCENDING" }],
        limit: 200,
      },
    });
    expect(docs).toEqual([{ path: "users/o/bridge/v1/spend/x1", data: { at: "2026-12-09T19:30:00Z", costUsd: 0.25, inputTokens: 1200 }, updateTime: "t" }]);
    expect(parseSpend(docs[0]!.path, { ...good(), ...docs[0]!.data }).ok).toBe(true);
  });
});

describe("the cap and the strangers in the service and the overview", () => {
  const KEY = "MADEUP-p4key_0123456789.abc";
  async function setup() {
    const h = harness();
    const keys = new MemoryKeyStore();
    const subscriptions = new PaygSubscriptions({ store: h.store, now: () => new Date(h.clock.at) });
    const accounts = new PaygAccounts({ store: h.store, keys, newId: (p) => `${p}-aaaa1111` });
    const service = new Payments({
      accounts,
      keys,
      secrets: { resolve: async () => { throw new Error("none"); }, presence: async (names) => Object.fromEntries(names.map((n) => [n, false])) },
      subscriptions,
      config: () => null,
      readings: () => ({}),
      spend: h.spend,
      fetch: refusingStrangers(async () => ({ status: 200, json: async () => ({ data: { limit_remaining: 3 } }) })),
      now: () => h.clock.at,
    });
    const created = await accounts.create({ provider: "openrouter", label: "OR", key: KEY, capPerDayUsd: "2" });
    await service.check(created.id);
    return { ...h, service, accounts, id: created.id };
  }

  it("is usable under the cap, not usable at it with `cap` as the reason, and keeps the sealed record", async () => {
    const t = await setup();
    t.put("a", { accountId: t.id, costUsd: 1.5 });
    await t.run();
    expect((await t.service.accounts())[0]).toMatchObject({ usable: true, capped: false, spentTodayUsd: 1.5 });
    let ov = await t.service.overview();
    expect(ov.payg[0]).toMatchObject({ usable: true, spentTodayUsd: 1.5 });
    expect(ov.payg[0]).not.toHaveProperty("reason");

    t.put("b", { accountId: t.id, costUsd: 0.5, at: "2026-12-09T19:31:00.000Z" });
    t.tick();
    await t.run();
    expect((await t.service.accounts())[0]).toMatchObject({ usable: false, capped: true, spentTodayUsd: 2 });
    ov = await t.service.overview();
    expect(ov.payg[0]).toMatchObject({ usable: false, reason: "cap", spentTodayUsd: 2 });
    expect((await t.service.profile()).payg[0]).toMatchObject({ usable: false, cap: { perDayUsd: 2, spentTodayUsd: 2 } });
    expect(t.store.paygAccounts()).toHaveLength(1);
  });

  it("is usable again when the day turns over in New York, or the cap is raised or cleared", async () => {
    const t = await setup();
    t.put("a", { accountId: t.id, costUsd: 5 });
    await t.run();
    expect((await t.service.accounts())[0]!.usable).toBe(false);
    t.accounts.update(t.id, { capPerDayUsd: 10 });
    expect((await t.service.accounts())[0]!.usable).toBe(true);
    t.accounts.update(t.id, { capPerDayUsd: 2 });
    expect((await t.service.accounts())[0]!.usable).toBe(false);
    t.clock.at = Date.parse("2026-12-10T05:01:00.000Z");
    expect((await t.service.accounts())[0]).toMatchObject({ usable: true, spentTodayUsd: 0 });
    t.accounts.update(t.id, { capPerDayUsd: null });
    t.put("c", { accountId: t.id, costUsd: 999, at: "2026-12-10T05:02:00.000Z" });
    t.tick();
    await t.run();
    expect((await t.service.accounts())[0]!.usable).toBe(true);
  });

  it("uses the larger of the provider's own figure and the reports", async () => {
    const t = await setup();
    t.store.addPaygReading({ accountId: t.id, at: new Date(t.clock.at).toISOString(), balanceUsd: null, spentUsd: null, period: "day", spentTodayUsd: 3, usageNote: null, meters: null, source: "api", ok: true, code: null });
    const withLedger = new Payments({
      accounts: t.accounts,
      keys: new MemoryKeyStore(),
      secrets: { resolve: async () => "x", presence: async () => ({}) },
      subscriptions: new PaygSubscriptions({ store: t.store, now: () => new Date(t.clock.at) }),
      config: () => null,
      readings: () => ({}),
      spend: t.spend,
      ledger: new PaygReadings(t.store),
      fetch: async () => ({ status: 200, json: async () => ({}) }),
      now: () => t.clock.at,
    });
    t.put("a", { accountId: t.id, costUsd: 1 });
    await t.run();
    expect((await withLedger.accounts())[0]).toMatchObject({ spentTodayUsd: 3, capped: true });
  });

  it("raises one act item for each account onebrowser does not hold, and none once it is held", async () => {
    const t = await setup();
    t.put("a", { accountId: "stranger-1", costUsd: 0.4 });
    t.put("b", { accountId: "stranger-1", costUsd: 0.6, at: "2026-12-09T19:31:00.000Z" });
    t.put("c", { accountId: t.id, costUsd: 0.1 });
    await t.run();
    const ov = await t.service.overview();
    const items = ov.needsYou.filter((n) => n.kind === "unexplained");
    expect(items).toEqual([
      {
        id: "unexplained:stranger-1",
        kind: "unexplained",
        severity: "act",
        text: 'the paired service reports $1.00 spent in 2 calls on "stranger-1", an account onebrowser does not hold. Add the key, or find what is using it.',
        accountId: "stranger-1",
      },
    ]);
  });

  it("raises nothing while the switch is off and nothing was kept", async () => {
    const t = await setup();
    expect((await t.service.overview()).needsYou.filter((n) => n.kind === "unexplained")).toEqual([]);
  });
});
