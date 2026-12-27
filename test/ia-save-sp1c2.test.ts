/**
 * Card SP1c2 (contract proposals/ia-save.md; the manager's ruling of 22 December 2026): the owner's own local run (`POST /api/consumers/googlong/run`,
 * loopback and token only) may send `ia_save` once, by hand, before any queue's `routes` names it. A queued request still cannot, and no document a client
 * writes can carry the marker. Fixtures only: no socket, no key, no address is touched.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { loadEngines } from "../src/engines/index.ts";
import { budgetForDocument, makeHandler } from "../src/consumers/googlong/index.ts";
import { documentFrom } from "../src/consumers/googlong/firestore.ts";
import { ROUTE_BUDGET_MS, type IaSaveRoute } from "../src/ia-save/route.ts";
import type { RequestDocument } from "../src/consumers/googlong/requests.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

await loadEngines();
const config = parseConfig(yaml(baseConfig() as any));
const registry = new Registry({ config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
const logger = pino({ level: "silent" });
const GOOD = { url: "https://example.com/a", why: "w" };
const document = (extra: Partial<RequestDocument> = {}, body: Record<string, unknown> = GOOD): RequestDocument => ({
  id: "r1",
  route: "ia_save",
  body,
  status: "working",
  createdAt: new Date().toISOString(),
  deadlineAt: new Date(Date.now() + 10_000).toISOString(),
  ...extra,
});
const answered: string[] = [];
const route: IaSaveRoute = {
  handle: async (doc) => {
    answered.push(doc.body["url"] as string);
    return { ok: true, url: "u", job_id: "j", status: "success", capture: { timestamp: "20261222120000", wayback: "w", final_url: "u" }, cached: false, why: "w" };
  },
};
const handlerFor = (name: string, routes?: string[]) => makeHandler({ name, registry, config, logger, version: "1", ...(routes ? { routes } : {}), iaSave: route } as never);

describe("the owner's own run of ia_save, before any queue names it", () => {
  it("is answered for a local document where googlong's routes do not name it, or there is no list, and a queued one is not_found", async () => {
    for (const routes of [["health"], ["search"], undefined]) {
      const handle = handlerFor("googlong", routes);
      expect(await handle(document({ local: true })), String(routes)).toMatchObject({ ok: true, job_id: "j" });
      expect(await handle(document()), String(routes)).toMatchObject({ ok: false, error: { code: "not_found" } });
    }
    expect(answered).toHaveLength(3);
  });

  it("is not available to another queue, even for a local document", async () => {
    expect(await handlerFor("vtour", ["health"])(document({ local: true }))).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await handlerFor("bloomwinnow")(document({ local: true }))).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("gets the route's own 150 s only for a local document or where the list names it", () => {
    expect(budgetForDocument(document({ local: true }), false, Date.now(), false, false, false)).toBe(ROUTE_BUDGET_MS);
    expect(budgetForDocument(document(), false, Date.now(), false, false, false)).toBeUndefined();
    expect(budgetForDocument(document(), false, Date.now(), false, false, true)).toBe(ROUTE_BUDGET_MS);
  });

  it("a request document from the queue cannot carry the marker, whatever it says in the document or its body", async () => {
    const fromQueue = documentFrom("req_x", { route: "ia_save", body: { ...GOOD, local: true }, status: "pending", createdAt: new Date().toISOString(), local: true } as Record<string, unknown>);
    expect(fromQueue.local).toBeUndefined();
    expect(Object.keys(fromQueue)).not.toContain("local");
    // A body that says `local` is a body, not the marker.
    expect(await handlerFor("googlong", ["health"])({ ...fromQueue, id: "r2" })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("the marker is set by the daemon's own run path and by no other, and the run route still refuses without a purpose", () => {
    const index = readFileSync(new URL("../src/consumers/googlong/index.ts", import.meta.url), "utf8");
    expect(index.match(/\blocal: true,/g)).toHaveLength(1);
    expect(index).toMatch(/worker\.runLocally\(\{[\s\S]*?local: true,/);
    const server = readFileSync(new URL("../src/api/server.ts", import.meta.url), "utf8");
    expect(server).toContain('said !== "work" && said !== "investigation"');
    expect(server).toContain("isLoopbackRequest(request)");
    expect(readFileSync(new URL("../src/consumers/googlong/firestore.ts", import.meta.url), "utf8")).not.toMatch(/\blocal\b/);
  });
});
