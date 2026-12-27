/**
 * Card t1: a queue document's arrival against its write. vtour's first health document (18 November, 15:10:11Z by its
 * clock) was claimed about six seconds later, and nothing of ours recorded when it arrived. Now one line says the
 * queue, the id, `createdAt`, our arrival and the lag (warn past two seconds), with nothing of the body; and the
 * answered event says how long after its write the claim came.
 */
import { describe, expect, it } from "vitest";
import { Writable } from "node:stream";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { loadEngines } from "../src/engines/index.ts";
import { startConsumers } from "../src/consumers/googlong/index.ts";
import { ARRIVAL_WARN_MS, writtenLagMs } from "../src/consumers/googlong/worker.ts";
import { FakeRequestStore } from "./fakes/request-store.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

await loadEngines();

async function queue() {
  const lines: Record<string, unknown>[] = [];
  const sink = new Writable({ write(chunk, _enc, done) { lines.push(JSON.parse(String(chunk))); done(); } });
  const logger = pino({ level: "debug" }, sink);
  const doc = baseConfig() as Record<string, unknown>;
  doc["consumers"] = { vtour: { enabled: true, project_id: "less-half-baked", credentials: "file:/nowhere/key.json", routes: ["health", "videos"] } };
  const config = parseConfig(yaml(doc));
  const registry = new Registry({ config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const store = new FakeRequestStore();
  const consumers = await startConsumers({ registry, config, logger: logger as never, version: "1.1.0", storeFor: () => store });
  return { lines, registry, store, consumers };
}

async function answered(store: FakeRequestStore, id: string) {
  for (let i = 0; i < 200 && !store.finished.some((f) => f.id === id); i++) await new Promise((r) => setTimeout(r, 10));
}

const arrivals = (lines: Record<string, unknown>[]) => lines.filter((l) => l["msg"] === "queue document arrived");

describe("a queue document's arrival (card t1)", () => {
  it("says the queue, the id, createdAt, our arrival and the lag; debug when prompt, warn past two seconds; no body", async () => {
    const { lines, store, consumers, registry } = await queue();
    store.add({ id: "vtour_prompt", route: "health", body: { secret: "nothing of mine" } });
    store.add({ id: "vtour_slow", route: "health", createdAt: new Date(Date.now() - 6_000).toISOString() });
    await answered(store, "vtour_prompt");
    await answered(store, "vtour_slow");
    const [prompt, slow] = ["vtour_prompt", "vtour_slow"].map((id) => arrivals(lines).find((l) => l["request"] === id)!);
    expect(prompt).toMatchObject({ level: 20, consumer: "vtour", request: "vtour_prompt" });
    expect(prompt!["lagMs"] as number).toBeLessThan(ARRIVAL_WARN_MS);
    // Its own fields are these five and no more, beside pino's.
    const PINO = new Set(["level", "time", "pid", "hostname", "name", "msg"]);
    expect(Object.keys(prompt!).filter((k) => !PINO.has(k)).sort()).toEqual(["arrivedAt", "consumer", "createdAt", "lagMs", "request"]);
    expect(JSON.stringify(arrivals(lines))).not.toContain("nothing of mine");
    expect(slow).toMatchObject({ level: 40, consumer: "vtour", request: "vtour_slow" });
    expect(slow!["lagMs"] as number).toBeGreaterThanOrEqual(6_000);
    expect(Date.parse(slow!["arrivedAt"] as string) - Date.parse(slow!["createdAt"] as string)).toBe(slow!["lagMs"]);

    // The answered event carries the claim's lag behind the write.
    const row = registry.store.recentEvents(20).find((e) => e.type === "consumer.answered" && e.msg.includes("vtour_slow"))!;
    expect(row.msg).toMatch(/^vtour health vtour_slow: ok in \d+ms, claimed (\d+)ms after it was written$/);
    expect(Number(/claimed (\d+)ms/.exec(row.msg)![1])).toBeGreaterThanOrEqual(6_000);
    consumers.stop();
  });

  it("gives no lag for a document with no createdAt, rather than one since 1970", () => {
    expect(writtenLagMs({ createdAt: new Date(0).toISOString() }, Date.now())).toBeNull();
    expect(writtenLagMs({ createdAt: "not a time" }, Date.now())).toBeNull();
    expect(writtenLagMs({ createdAt: "2026-11-18T15:10:11.000Z" }, Date.parse("2026-11-18T15:10:17.890Z"))).toBe(6_890);
  });
});
