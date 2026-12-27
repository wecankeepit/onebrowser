/**
 * Card v1 at the Firestore seam, with firebase-admin replaced: a consumer's named database is opened by
 * getFirestore(app, databaseId), the default one without it, each consumer is its own app, and health's
 * `listening` / `retrying` follow the listener. The credential goes the real way (a 0600 file outside the repo, its
 * checks applied), so only Google's client is stood in for.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pino } from "pino";

const calls = vi.hoisted(() => ({
  apps: [] as string[],
  firestore: [] as { app: string; over: string; database?: string }[],
  snapshot: [] as { next: () => void; fail: (error: Error) => void }[],
  /** Card v2: what a document get answers, and which database and path it was asked in. */
  probe: (() => Promise.reject(Object.assign(new Error("7 PERMISSION_DENIED: Missing or insufficient permissions."), { code: 7 }))) as () => Promise<unknown>,
  gets: [] as { app: string; database?: string; path: string }[],
  /** The settings each instance was given, by its kind: only their names. */
  settings: [] as { app: string; names: string[] }[],
}));

vi.mock("firebase-admin/app", () => ({
  cert: () => ({}),
  initializeApp: (_options: unknown, name: string) => (calls.apps.push(name), { name }),
}));

vi.mock("firebase-admin/firestore", () => {
  const query = {
    where: () => query,
    orderBy: () => query,
    onSnapshot: (next: (snapshot: { docChanges: () => never[] }) => void, fail: (error: Error) => void) => {
      calls.snapshot.push({ next: () => next({ docChanges: () => [] }), fail });
      return () => undefined;
    },
  };
  const store = (app: { name: string }, database: string | undefined, over: string) => {
    calls.firestore.push({ app: app.name, over, ...(database ? { database } : {}) });
    return {
      collection: () => query,
      settings: (given: object) => void calls.settings.push({ app: app.name, names: Object.keys(given) }),
      doc: (path: string) => ({ get: () => (calls.gets.push({ app: app.name, ...(database ? { database } : {}), path }), calls.probe()) }),
    };
  };
  return {
    Timestamp: { fromDate: (d: Date) => d },
    getFirestore: (app: { name: string }, database?: string) => store(app, database, "listening"),
    initializeFirestore: (app: { name: string }, settings: { preferRest?: boolean }, database?: string) => store(app, database, settings.preferRest === true ? "http" : "grpc"),
  };
});

const { parseConfig } = await import("../src/config/load.ts");
const { Registry } = await import("../src/registry/index.ts");
const { Store } = await import("../src/store/index.ts");
const { startConsumers } = await import("../src/consumers/googlong/index.ts");
const { baseConfig, TEST_QUIET_FILE, yaml } = await import("./helpers.ts");
const { refusalOf } = await import("../src/net/firestore-rest.ts");

const logger = pino({ level: "silent" });
let dir: string;

beforeEach(async () => {
  calls.apps.length = 0;
  calls.firestore.length = 0;
  calls.snapshot.length = 0;
  calls.gets.length = 0;
  calls.settings.length = 0;
  dir = await mkdtemp(join(tmpdir(), "onebrowser-v1fs-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function key(name: string): Promise<string> {
  const file = join(dir, `${name}-sa.json`);
  await writeFile(file, JSON.stringify({ type: "service_account" }));
  await chmod(file, 0o600);
  return `file:${file}`;
}

async function start() {
  const doc = baseConfig() as Record<string, unknown>;
  doc["consumers"] = {
    googlong: { enabled: true, project_id: "googlong", credentials: await key("googlong") },
    vtour: { enabled: true, project_id: "less-half-baked", credentials: await key("vtour"), database: "onebrowser-queue", routes: ["health", "videos"] },
  };
  const config = parseConfig(yaml(doc));
  const registry = new Registry({ config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const consumers = await startConsumers({ registry, config, logger, version: "1.1.0" });
  return { consumers, registry };
}

describe("a consumer's Firestore (card v1)", () => {
  it("opens vtour's named database and googlong's default one, each in its own app", async () => {
    const { consumers } = await start();
    expect(calls.apps).toHaveLength(4);
    expect(calls.apps[0]).toMatch(/^googlong-googlong-\d+$/);
    expect(calls.apps[2]).toMatch(/^vtour-less-half-baked-\d+$/);
    // Each twice: what is read and written goes over HTTP/1.1, and only the listener has an app that uses gRPC (src/net/firestore-rest.ts).
    expect([calls.apps[1], calls.apps[3]]).toEqual([`${calls.apps[0]}-listening`, `${calls.apps[2]}-listening`]);
    expect(calls.firestore).toEqual([
      { app: calls.apps[0], over: "http" },
      { app: calls.apps[1], over: "listening" },
      { app: calls.apps[2], over: "http", database: "onebrowser-queue" },
      { app: calls.apps[3], over: "listening", database: "onebrowser-queue" },
    ]);
    // What reads and writes has the time limit in its sign-in; what listens finds out a dead connection by itself.
    const pings = ["grpc.keepalive_time_ms", "grpc.keepalive_timeout_ms"];
    expect(calls.settings.map(({ app, names }) => [app, names])).toEqual([[calls.apps[0], ["auth"]], [calls.apps[1], pings], [calls.apps[2], ["auth"]], [calls.apps[3], pings]]);
    consumers.stop();
  });

  it("says which listener is live: starting, listening on a snapshot, retrying on a failure, the other untouched", async () => {
    const { consumers, registry } = await start();
    const state = () => Object.fromEntries(consumers.states().map((s) => [s.name, s.state]));
    expect(state()).toEqual({ googlong: "starting", vtour: "starting" });
    calls.snapshot[0]!.next();
    calls.snapshot[1]!.next();
    expect(state()).toEqual({ googlong: "listening", vtour: "listening" });

    calls.snapshot[1]!.fail(new Error("PERMISSION_DENIED: the project refused the key"));
    expect(state()).toEqual({ googlong: "listening", vtour: "retrying" });
    expect(consumers.states().find((s) => s.name === "vtour")).toMatchObject({ error: "PERMISSION_DENIED: the project refused the key" });
    expect(registry.store.recentEvents(20).find((e) => e.type === "consumer.listener_failed")!.msg).toMatch(/^vtour: /);
    consumers.stop();
  });
});

describe("a queue's key limited to its database (card v2)", () => {
  const scopeRows = (registry: { status(): { attention: { id: string; type: string; detail?: string }[] } }) => registry.status().attention.filter((a) => a.type === "consumer");

  it("passes where the read in (default) is refused, asking once in the default database at a path nothing writes", async () => {
    calls.probe = () => Promise.reject(Object.assign(new Error("7 PERMISSION_DENIED: Missing or insufficient permissions."), { code: 7 }));
    const { consumers, registry } = await start();
    const firestoreCalls = calls.firestore.length;
    expect(await consumers.get("vtour")!.scope()).toEqual({ name: "vtour", database: "onebrowser-queue", defaultRead: { result: "refused" }, pass: true });
    expect(calls.gets).toEqual([{ app: calls.apps[2], path: "onebrowser-scope-check/probe" }]);
    expect(calls.firestore.slice(firestoreCalls)).toEqual([{ app: calls.apps[2], over: "http" }]);
    expect(registry.store.recentEvents(20).find((e) => e.type === "consumer.scope_checked")!.msg).toMatch(/^vtour: its key was refused/);
    expect(scopeRows(registry as never)).toEqual([]);
    // googlong's queue is its project's (default) database: there is nothing to prove, and nothing is read.
    expect(await consumers.get("googlong")!.scope()).toBeNull();
    expect(calls.gets).toHaveLength(1);
    consumers.stop();
  });

  it("fails loudly where the key could read (default), returning and recording nothing it read", async () => {
    calls.probe = () => Promise.resolve({ exists: true, data: () => ({ tourName: "a private tour" }) });
    const { consumers, registry } = await start();
    const result = await consumers.get("vtour")!.scope();
    expect(result).toEqual({ name: "vtour", database: "onebrowser-queue", defaultRead: { result: "readable", found: true }, pass: false });
    const open = registry.store.recentEvents(20).find((e) => e.type === "consumer.scope_open")!;
    expect(open.level).toBe("error");
    expect(open.msg).toMatch(/^vtour: its key could read its project's \(default\) database/);
    expect(scopeRows(registry as never)).toEqual([expect.objectContaining({ id: "consumer:scope:vtour", detail: "a document get in (default) was answered with a document" })]);
    expect(JSON.stringify([result, registry.store.recentEvents(20), registry.status().attention])).not.toContain("private tour");

    // The owner's Acknowledge clears it until the next failing check.
    expect(registry.acknowledgeAttention("consumer:scope:vtour")).toBe(true);
    expect(scopeRows(registry as never)).toEqual([]);

    // A not-found is the fail too: the key could look there. A later refusal clears the row.
    calls.probe = () => Promise.resolve({ exists: false });
    expect(await consumers.get("vtour")!.scope()).toMatchObject({ defaultRead: { result: "readable", found: false }, pass: false });
    expect(scopeRows(registry as never)).toEqual([expect.objectContaining({ detail: "a document get in (default) was answered not found, so the key may read there" })]);
    // As it comes over HTTP/1.1, by src/net/firestore-rest.ts.
    calls.probe = () => Promise.reject(refusalOf(403, JSON.stringify({ error: { code: 403, message: "Missing or insufficient permissions.", status: "PERMISSION_DENIED" } })));
    expect(await consumers.get("vtour")!.scope()).toMatchObject({ pass: true });
    expect(scopeRows(registry as never)).toEqual([]);
    consumers.stop();
  });

  it("says inconclusive, with the code only, for an error that is neither a refusal nor a read", async () => {
    calls.probe = () => Promise.reject(Object.assign(new Error("14 UNAVAILABLE: projects/less-half-baked/databases/(default) unreachable"), { code: 14 }));
    const { consumers, registry } = await start();
    const result = await consumers.get("vtour")!.scope();
    expect(result).toEqual({ name: "vtour", database: "onebrowser-queue", defaultRead: { result: "inconclusive", code: "14" }, pass: false });
    expect(scopeRows(registry as never)).toEqual([]);
    expect(registry.store.recentEvents(20).find((e) => e.type === "consumer.scope_checked")!.level).toBe("warn");
    consumers.stop();
  });
});
