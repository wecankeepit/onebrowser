/**
 * The bloomwinnow bridge's pairing and its Firestore client (card t1, commit 2; contract 752fe95, 1f4df0b), against a
 * local stand-in for Firebase Auth, the callables and Firestore's REST API. Pinned: the code answered to the owner's
 * page alone; `bridges/{uid}` not-found, then paired, written to the identity file and the token refreshed once; the
 * code expiring unused; a refused identity raising the row and stopping the bridge; Dates written as timestamps; a
 * write's precondition; the where query; and the apiKey, the code, the uid and any address in no event, error or
 * answer of any failure path (the manager's addition, plan 03558d3).
 */
import { createServer, type Server } from "node:http";
import { FileTooLarge } from "../src/seats/files.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import Fastify from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Bridge } from "../src/seats/bridge/index.ts";
import { BridgeFirestore, decode, encode } from "../src/seats/bridge/firestore.ts";
import { readIdentity } from "../src/seats/bridge/auth.ts";
import { registerBridgeRoutes } from "../src/api/bridge.ts";
import { Presses, type Question } from "../src/api/press.ts";
import { FROM_THE_PAGE, injectAsOnPort, ONE_ACCOUNT } from "./helpers/own-page.ts";
import { seatsSchema } from "../src/config/schema.ts";
import type { LimitsTable } from "../src/seats/catalog.ts";
import { codeHeartbeat } from "../src/seats/front-door.ts";
import type { StoredSeatCatalog } from "../src/store/index.ts";
import { operatorChromeIn } from "../src/seats/bridge/chrome.ts";
import { expiryOf, hasWebSeats, HOLD_UNKNOWN_MS, SEAT_WATCH_FLOOR_MS } from "../src/seats/bridge/index.ts";
import { SeatRequests, sitesNamed } from "../src/seats/bridge/requests.ts";
import type { SeatAnswer, SeatTurnRequest } from "../src/seats/turn.ts";

const KEY = "AIzaXXXX-not-a-real-key-0123456789";
const CODE = "QXRT-7KMW";
const UID = "anonUID1234";
let server: Server;
let base: string;
let dir: string;
let paired = false;
let hello: "ok" | "fail" = "ok";
/**
 * Card N4 (contract multi-node §10.11): what bridgeHello's answer says of the node. "none": an old server, no `node` in the answer;
 * "echo": the node it was sent; any other string: that literal. `helloBodies` are the requests as the fake received them, and `helloAuth` its token.
 */
let helloNode: "none" | "echo" | (string & {}) = "none";
const helloBodies: unknown[] = [];
/** Card OS1: the account that bridges/{uid} names. */
let claimant = "ownerUID9";
/** When the pairing document says it was made, and the account's address where bloomwinnow wrote one. */
let claimedAt = "2026-11-11T17:11:00Z";
let claimantEmail: string | null = null;
/** Reads of bridges/{uid}: none may happen for a refused pairing. */
let bridgeReads = 0;
let refreshRefused = false;
/** Card R1e: the next this many token refreshes fail as an unreachable service (503). */
let tokenDown = 0;
/** With what they fail. */
let tokenStatus = 503;
/** Card HB1: how many of the next token refreshes answer 200 with no token in it (an answer cut off). */
let tokenCut = 0;
let heartbeat403 = false;
let catalog403 = false;
let slowCatalog = 0;
/** Card P2: whether the rules refuse the profile document. */
let profile403 = false;
/** Card N1: whether the rules refuse every document under `nodes/`. */
let node403 = false;
/** Card OL1: a rule that lists its keys: a per-node write carrying this field is refused (403), the same document without it is accepted. */
let refusedKey: string | null = null;
let refusedKeyStatus = 403;
/** Card HB1: how many of the next writes under `nodes/` get no answer (the connection is cut), and how many a 503. */
let nodeCut = 0;
/** Which of them `nodeCut` cuts: a path holding this. */
let nodeCutOn = "/nodes/";
let node503 = 0;
/** Storage's uploads as the fake received them (card a1), and whether it refuses them. */
const uploads: { name: string; bucket: string; auth: string; type: string; bytes: number; query: string[] }[] = [];
let storage403 = false;
/** Card b2: how many answer writes (done, error, running) the fake's rules refuse next. */
let answer403 = 0;
// Card u2 (plan bc44651): bloomwinnow's outbox as the bridge reads it, its gets, and the token's refreshes.
let outbox: Buffer | null = null;
const gets: { name: string; alt: string | null; auth: string }[] = [];
let refreshes = 0;
let staleQuery = false;
let queries = 0;
let docs: Map<string, { fields: Record<string, unknown>; updateTime: string }>;
const writes: { path: string; query: string; body: unknown }[] = [];
/** Card P2b: the next heartbeat write of a node is answered this many ms late; how many heartbeat writes are out at once, at most. */
let slowHeartbeat = 0;
let delayThis = 0;
let heartbeatsOut = 0;
let heartbeatsOutMax = 0;

beforeAll(async () => {
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      const url = new URL(request.url!, "http://x");
      const send = (status: number, value: unknown) => {
        const late = delayThis;
        delayThis = 0;
        if (late > 0) return void setTimeout(() => send(status, value), late);
        response.statusCode = status;
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify(value));
      };
      if (url.pathname === "/identity/accounts:signUp") return send(200, { localId: UID, idToken: "id-1", refreshToken: "r-1", expiresIn: "3600" });
      if (url.pathname === "/token/token") refreshes++;
      if (url.pathname === "/token/token" && tokenDown > 0) {
        tokenDown--;
        return send(tokenStatus, { error: { message: tokenStatus === 503 ? "UNAVAILABLE" : "RESOURCE_EXHAUSTED" } });
      }
      if (url.pathname === "/token/token" && tokenCut > 0) {
        tokenCut--;
        return send(200, { user_id: UID });
      }
      if (url.pathname === "/token/token") return refreshRefused ? send(400, { error: { message: "TOKEN_EXPIRED" } }) : send(200, { user_id: UID, id_token: "id-2", refresh_token: "r-1", expires_in: "3600" });
      // As the live callable answers (measured 11 November 2026): expiresAt in epoch ms.
      if (url.pathname === "/functions/bridgeHello") {
        // A Firebase callable over HTTPS: POST, JSON, `{ data }` where data is an object, a bearer token; anything else is INVALID_ARGUMENT
        // (400). bloomwinnow's bridgeHello takes `node` as a name of 1 to 24 of a-z, 0-9 and - (multi-node §10.1), and an invalid one is refused.
        let parsed: { data?: unknown } | null = null;
        try {
          parsed = JSON.parse(body) as { data?: unknown };
        } catch {
          parsed = null;
        }
        const data = parsed?.data;
        const wellFormed = request.method === "POST" && String(request.headers["content-type"]).startsWith("application/json") && /^Bearer \S+$/.test(String(request.headers["authorization"])) && typeof data === "object" && data !== null && !Array.isArray(data);
        const named = wellFormed ? (data as { node?: unknown }).node : undefined;
        if (!wellFormed || (named !== undefined && (typeof named !== "string" || !/^[a-z0-9-]{1,24}$/.test(named))) || Object.keys(data as object).some((k) => k !== "node")) return send(400, { error: { status: "INVALID_ARGUMENT", message: "Bad Request" } });
        helloBodies.push(parsed);
        const echo = helloNode === "echo" ? (named === undefined ? {} : { node: named }) : helloNode === "none" ? {} : { node: helloNode };
        return hello === "ok" ? send(200, { result: { code: CODE, expiresAt: Date.parse("2026-11-11T17:20:00.000Z"), ...echo } }) : send(500, { error: { status: "INTERNAL", message: `bad ${KEY}` } });
      }
      // Firebase Storage's REST upload (card a1; contract 7b86ba2): POST /v0/b/{bucket}/o?name=…
      const got = /^\/storage\/b\/[^/]+\/o\/(.+)$/.exec(url.pathname);
      if (got && request.method === "GET") {
        gets.push({ name: decodeURIComponent(got[1]!), alt: url.searchParams.get("alt"), auth: String(request.headers["authorization"]) });
        if (!outbox) return send(404, { error: { code: 404 } });
        response.statusCode = 200;
        response.setHeader("content-type", "application/octet-stream");
        response.setHeader("content-length", String(outbox.length));
        return response.end(outbox);
      }
      const st = /^\/storage\/b\/([^/]+)\/o$/.exec(url.pathname);
      if (st && request.method === "POST") {
        uploads.push({ name: url.searchParams.get("name") ?? "", bucket: st[1]!, auth: String(request.headers["authorization"]), type: String(request.headers["content-type"]), bytes: Buffer.byteLength(body, "latin1"), query: [...url.searchParams.keys()] });
        return storage403 ? send(403, { error: { code: 403 } }) : send(200, { name: url.searchParams.get("name") });
      }
      const at = url.pathname.indexOf("/documents/");
      if (at >= 0) {
        const path = decodeURIComponent(url.pathname.slice(at + "/documents/".length));
        if (path === `bridges/${UID}` && request.method === "GET") {
          bridgeReads++;
          return paired ? send(200, { name: `projects/p/databases/(default)/documents/${path}`, fields: { ownerUid: { stringValue: claimant }, pairedAt: { timestampValue: claimedAt }, ...(claimantEmail === null ? {} : { ownerEmail: { stringValue: claimantEmail } }) }, updateTime: "t1" }) : send(404, { error: { status: "NOT_FOUND" } });
        }
        if (path.endsWith(":runQuery")) {
          queries++;
          const parent = path.slice(0, -":runQuery".length);
          const found = [...docs.entries()].filter(([p]) => new RegExp(`^${parent}/requests/[^/]+$`).test(p) && (docs.get(p)!.fields["status"] as { stringValue: string }).stringValue === "open");
          return send(200, found.length ? found.map(([p, d]) => ({ document: { name: `x/documents/${p}`, fields: d.fields, updateTime: staleQuery ? "stale" : d.updateTime } })) : [{ readTime: "t" }]);
        }
        if (request.method === "PATCH") {
          writes.push({ path, query: url.search, body: JSON.parse(body) });
          if (path.endsWith("/status/heartbeat")) {
            heartbeatsOutMax = Math.max(heartbeatsOutMax, ++heartbeatsOut);
            response.on("close", () => void heartbeatsOut--);
            delayThis = slowHeartbeat;
            slowHeartbeat = 0;
          }
          if (path.includes("/catalog/") && slowCatalog > 0) {
            delayThis = slowCatalog;
            slowCatalog = 0;
          }
          if (catalog403 && path.includes("/catalog/")) return send(403, { error: { status: "PERMISSION_DENIED" } });
          if (heartbeat403 && path.endsWith("/status/heartbeat")) return send(403, { error: { status: "PERMISSION_DENIED" } });
          if (profile403 && path.endsWith("/profile/current")) return send(403, { error: { status: "PERMISSION_DENIED" } });
          if (node403 && path.includes("/nodes/")) return send(403, { error: { status: "PERMISSION_DENIED" } });
          if (refusedKey && path.includes("/nodes/") && body.includes(`"${refusedKey}"`)) return send(refusedKeyStatus, { error: { status: "PERMISSION_DENIED" } });
          if (nodeCut > 0 && path.includes("/nodes/") && path.includes(nodeCutOn)) {
            nodeCut--;
            return void response.destroy();
          }
          if (node503 > 0 && path.includes("/nodes/")) {
            node503--;
            return send(503, { error: { status: "UNAVAILABLE" } });
          }
          // The rules: no write to a request bloomwinnow closed.
          const was = (docs.get(path)?.fields["status"] as { stringValue?: string } | undefined)?.stringValue;
          if (/\/requests\/[^/]+$/.test(path) && (was === "cancelled" || was === "expired")) return send(403, { error: { status: "PERMISSION_DENIED" } });
          const writing = (JSON.parse(body) as { fields?: { status?: { stringValue?: string } } }).fields?.status?.stringValue;
          if (answer403 > 0 && /\/requests\/[^/]+$/.test(path) && writing !== "working") {
            answer403--;
            return send(403, { error: { status: "PERMISSION_DENIED" } });
          }
          const must = url.searchParams.get("currentDocument.updateTime");
          if (must && docs.get(path)?.updateTime !== must) return send(400, { error: { status: "FAILED_PRECONDITION" } });
          if (url.searchParams.get("currentDocument.exists") === "false" && docs.has(path)) return send(400, { error: { status: "FAILED_PRECONDITION" } });
          if (url.searchParams.getAll("updateMask.fieldPaths").length && docs.has(path)) {
            const merged = { ...docs.get(path)!.fields, ...(JSON.parse(body) as { fields: Record<string, unknown> }).fields };
            const doc = { fields: merged, updateTime: `u${writes.length}` };
            docs.set(path, doc);
            return send(200, { name: `x/documents/${path}`, ...doc });
          }
          const doc = { fields: (JSON.parse(body) as { fields: Record<string, unknown> }).fields, updateTime: `u${writes.length}` };
          docs.set(path, doc);
          return send(200, { name: `x/documents/${path}`, ...doc });
        }
        if (request.method === "GET") return docs.has(path) ? send(200, { name: `x/documents/${path}`, ...docs.get(path) }) : send(404, { error: { status: "NOT_FOUND" } });
      }
      send(404, {});
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((done) => server.close(() => done())));
beforeEach(() => {
  claimant = "ownerUID9";
  claimedAt = "2026-11-11T17:11:00Z";
  claimantEmail = null;
  slowHeartbeat = 0;
  delayThis = 0;
  heartbeatsOut = 0;
  heartbeatsOutMax = 0;
  dir = mkdtempSync(join(tmpdir(), "bridge-pair-"));
  paired = false;
  hello = "ok";
  helloNode = "none";
  helloBodies.length = 0;
  bridgeReads = 0;
  refreshRefused = false;
  tokenDown = 0;
  tokenStatus = 503;
  tokenCut = 0;
  heartbeat403 = false;
  catalog403 = false;
  slowCatalog = 0;
  profile403 = false;
  node403 = false;
  refusedKey = null;
  refusedKeyStatus = 403;
  nodeCut = 0;
  nodeCutOn = "/nodes/";
  node503 = 0;
  staleQuery = false;
  uploads.length = 0;
  storage403 = false;
  answer403 = 0;
  queries = 0;
  docs = new Map();
  writes.length = 0;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const CONFIG = seatsSchema.parse({ bridge: { project_id: "bloomwinnow", api_key: KEY, storage_bucket: "bloomwinnow.appspot.com" } }).bridge!;

/**
 * Wait until the fake server has stopped receiving writes for 30 ms (at most 1.5 s). A fixed 30 ms was too short on a loaded machine: one run of the file beside
 * another suite found no heartbeat yet in "program surfaces on the heartbeat and the catalog" (the daemon has no such wait; this is the test's own).
 */
async function settled(): Promise<void> {
  let seen = -1;
  for (let i = 0; i < 50 && writes.length !== seen; i++) {
    seen = writes.length;
    await new Promise((done) => setTimeout(done, 30));
  }
}

function bridge(opts: { press?: boolean; drivable?: () => boolean; chromeRunning?: () => Promise<boolean>; programOnly?: boolean; webSeats?: boolean; heartbeatExtra?: () => Record<string, unknown>; heartbeatPushed?: (written: Record<string, unknown>) => void; node?: string; webSurfaces?: (running: boolean, now: number) => Record<string, unknown>; now?: () => number; holdsDecided?: () => boolean; chrome?: boolean; catalogs?: StoredSeatCatalog[]; taking?: boolean; today?: { count: number; budget: number } | null; limits?: LimitsTable; driver?: { ok: boolean; why?: string; until?: string }; code?: (running: boolean) => Record<string, unknown>; programs?: NonNullable<ConstructorParameters<typeof Bridge>[0]['programs']>; concurrency?: NonNullable<ConstructorParameters<typeof Bridge>[0]['concurrency']>; profile?: () => Record<string, unknown> | null; seal?: NonNullable<ConstructorParameters<typeof Bridge>[0]['seal']>; spend?: NonNullable<ConstructorParameters<typeof Bridge>[0]['spend']> } = {}) {
  const events: { level: string; type: string; msg: string }[] = [];
  const lost: (string | null)[] = [];
  const timers: (() => void)[] = [];
  const delays: number[] = [];
  const watchers: (() => void)[] = [];
  const b = new Bridge({
    ...(opts.holdsDecided ? { holdsDecided: opts.holdsDecided } : {}),
    ...(opts.holdsDecided || opts.programs?.waiting ? { watchTimeout: (fn: () => void) => (watchers.push(fn), {}) } : {}),
    ...(opts.node ? { node: opts.node } : {}),
    ...(opts.programOnly ? { programOnly: true } : {}),
    ...(opts.webSeats === undefined ? {} : { webSeats: () => opts.webSeats! }),
    ...(opts.heartbeatExtra ? { heartbeatExtra: opts.heartbeatExtra } : {}),
    ...(opts.heartbeatPushed ? { heartbeatPushed: opts.heartbeatPushed } : {}),
    config: () => CONFIG,
    file: join(dir, "bridge-auth.json"),
    record: (event) => events.push(event),
    noteLost: (detail) => lost.push(detail),
    endpoints: { identity: `${base}/identity`, token: `${base}/token`, firestore: `${base}/v1`, functions: `${base}/functions`, storage: `${base}/storage` },
    setTimeout: (fn, ms) => (timers.push(fn), delays.push(ms), {}),
    ...(opts.now ? { now: opts.now } : {}),
    catalogs: () => opts.catalogs ?? [],
    drivable: opts.drivable ?? ((stored) => !!stored?.check?.box && !!stored.check.modelButton),
    busy: () => false,
    chromeRunning: opts.chromeRunning ?? (async () => opts.chrome ?? true),
    version: "0.1.0",
    build: "abc1234",
    taking: () => opts.taking ?? false,
    turnsToday: () => (opts.today === undefined ? { count: 13, budget: 30 } : opts.today),
    ...(opts.limits ? { limits: () => opts.limits! } : {}),
    ...(opts.driver ? { driver: () => opts.driver! } : {}),
    ...(opts.code ? { code: opts.code } : {}),
    ...(opts.programs ? { programs: opts.programs } : {}),
    ...(opts.concurrency ? { concurrency: opts.concurrency } : {}),
    ...(opts.webSurfaces ? { webSurfaces: opts.webSurfaces } : {}),
    ...(opts.profile ? { profile: async () => opts.profile!() } : {}),
    ...(opts.seal ? { seal: opts.seal } : {}),
    ...(opts.spend ? { spend: opts.spend } : {}),
  });
  /** Run the timers queued so far, and wait for what they started. A claim is allowed as the person at the computer would, unless `press: false` (card OS1). */
  const tick = async () => {
    const due = timers.splice(0);
    delays.splice(0);
    for (const fn of due) fn();
    await settled();
    if (opts.press !== false && b.status().state === "claimed") {
      await b.confirm(true);
      await settled();
    }
  };
  /** Card GR1: the seat watch's second goes by (only where `holdsDecided` was given). */
  const watch = async () => {
    const due = watchers.splice(0);
    for (const fn of due) fn();
    await settled();
  };
  return { b, events, lost, tick, watch, timers: () => [...delays], file: join(dir, "bridge-auth.json") };
}

describe("pairing", () => {
  it("answers the code to the page, watches bridges/{uid} until paired, writes the owner and refreshes once", async () => {
    const { b, events, tick, file } = bridge({ now: () => Date.parse("2026-11-11T17:10:00Z") });
    expect(b.status()).toMatchObject({ configured: true, state: "unpaired", paired: false });
    expect(await b.pair()).toEqual({ code: CODE, expiresAt: "2026-11-11T17:20:00.000Z" });
    expect(b.status()).toMatchObject({ state: "pairing", pairingUntil: "2026-11-11T17:20:00.000Z" });
    await tick();
    expect(b.status().state).toBe("pairing");
    paired = true;
    await tick();
    expect(b.status()).toMatchObject({ state: "paired", paired: true, pairedAt: "2026-11-11T17:11:00Z" });
    expect(readIdentity(file)).toMatchObject({ uid: UID, ownerUid: "ownerUID9", pairedAt: "2026-11-11T17:11:00Z" });
    expect(events.map((e) => e.type)).toEqual(["bridge.pairing", "bridge.claimed", "bridge.paired"]);
    expect(JSON.stringify(events)).not.toContain(CODE);
  });

  describe("a claim of the code waits for a yes on this computer (card OS1)", () => {
    const AT = Date.parse("2026-11-11T17:10:00Z");
    async function claimedBridge() {
      let now = AT;
      const made = bridge({ press: false, now: () => now });
      await made.b.pair();
      paired = true;
      await made.tick();
      return { ...made, at: (ms: number) => (now = AT + ms) };
    }
    const underUsers = () => writes.filter((w) => w.path.startsWith("users/"));

    it("stores no owner, takes no request and writes nothing until then, and says nothing of the account", async () => {
      const { b, events, file } = await claimedBridge();
      expect(b.status()).toMatchObject({ state: "claimed", paired: false, pairedAt: null, claim: { at: "2026-11-11T17:10:00.000Z", until: "2026-11-11T17:20:00.000Z" } });
      expect(b.session()).toBeNull();
      expect(readIdentity(file)!.ownerUid).toBeNull();
      expect(underUsers()).toEqual([]);
      expect(events.map((e) => e.type)).toEqual(["bridge.pairing", "bridge.claimed"]);
      expect(JSON.stringify([events, b.status()])).not.toContain(claimant);
    });

    it("starts on a yes", async () => {
      const { b, file } = await claimedBridge();
      await b.confirm(true);
      await settled();
      expect(b.status()).toMatchObject({ state: "paired", claim: null });
      expect(readIdentity(file)!.ownerUid).toBe("ownerUID9");
      expect(underUsers().length).toBeGreaterThan(0);
    });

    it("gives the identity up on a no", async () => {
      const { b, events, file, tick } = await claimedBridge();
      await b.confirm(false);
      await tick();
      expect(b.status()).toMatchObject({ state: "unpaired", claim: null });
      expect(readIdentity(file)).toBeNull();
      expect(underUsers()).toEqual([]);
      expect(events.at(-1)!.type).toBe("bridge.claim_refused");
      await expect(b.confirm(true)).rejects.toThrow("no pairing waiting");
    });

    it("gives it up after ten minutes without an answer, and takes no late yes", async () => {
      const timed = await claimedBridge();
      expect(timed.timers()).toContain(600_000);
      timed.at(600_000);
      await timed.tick();
      expect(timed.b.status().state).toBe("unpaired");
      expect(readIdentity(timed.file)).toBeNull();
      expect(timed.events.at(-1)!.type).toBe("bridge.claim_expired");

      paired = false;
      const late = await claimedBridge();
      late.at(600_000);
      await expect(late.b.confirm(true)).rejects.toThrow("no pairing waiting");
      expect(late.b.status().state).toBe("unpaired");
      expect(underUsers()).toEqual([]);
    });

    it("refuses where the account changed while it waited", async () => {
      const { b, file } = await claimedBridge();
      claimant = "ownerUID10";
      await expect(b.confirm(true)).rejects.toThrow("no pairing waiting");
      expect(b.status().state).toBe("unpaired");
      expect(readIdentity(file)).toBeNull();
      expect(underUsers()).toEqual([]);
    });

    it("is answered in person, as JSON, over the page's own route", async () => {
      const { b } = await claimedBridge();
      let here = false;
      const app = Fastify();
      registerBridgeRoutes(app, b, async () => here);
      const post = (payload: string, type = "application/json") => app.inject({ method: "POST", url: "/api/seats/bridge/confirm", headers: { "content-type": type }, payload });
      expect((await post('{"allow":true}')).statusCode).toBe(403);
      here = true;
      expect((await post('{"allow":true}', "text/plain")).statusCode).toBe(415);
      expect((await post('{"allow":"yes"}')).statusCode).toBe(400);
      expect(b.status().state).toBe("claimed");
      const answer = await post('{"allow":false}');
      expect(answer.statusCode).toBe(200);
      expect(answer.json()).toMatchObject({ state: "unpaired" });
      expect((await post('{"allow":true}')).statusCode).toBe(409);
      await app.close();
    });
  });

  it("takes the yes from the computer's own page once its window agreed, and a no from the token alone (press.ts)", async () => {
    claimantEmail = "someone@example.test";
    const claimed = async () => {
      paired = false;
      const made = bridge({ press: false, now: () => Date.parse("2026-11-11T17:10:00Z") });
      await made.b.pair();
      paired = true;
      await made.tick();
      expect(made.b.status().state).toBe("claimed");
      return made.b;
    };
    const asked: Question[] = [];
    const kept: string[] = [];
    let yes = false;
    const presses = new Presses({ record: (event) => kept.push(event.msg), token: "MADEUP-token", owner: async () => false, farEnd: ONE_ACCOUNT, window: { able: async () => true, ask: async (question) => (asked.push(question), yes) } });
    const serve = (b: Bridge) => {
      const app = Fastify();
      registerBridgeRoutes(app, b, async () => true, undefined, (request, question, gone) => presses.press(request, question, gone));
      injectAsOnPort(app);
      return (allow: boolean, headers: object = FROM_THE_PAGE, at = b.status().claim?.at) => app.inject({ method: "POST", url: "/api/seats/bridge/confirm", headers: { ...headers, authorization: "Bearer MADEUP-token" }, payload: allow ? { allow, at } : { allow } });
    };
    // The no first: it leaves nothing behind that the next one would go on with.
    expect((await serve(await claimed())(false, {})).json()).toMatchObject({ state: "unpaired" });
    const b = await claimed();
    const post = serve(b);
    expect((await post(true, {})).json()).toMatchObject({ error: "forbidden", no: "page" });
    // The yes names the claim the page showed; for another, or for none named, no window opens and nothing is paired.
    for (const at of ["2026-11-11T17:09:00.000Z", ""]) expect((await post(true, FROM_THE_PAGE, at)).json()).toMatchObject({ error: "changed" });
    expect(asked).toEqual([]);
    expect((await post(true)).json()).toMatchObject({ error: "forbidden", no: "declined" });
    expect(asked[0]!.text).toMatch(/^Let the paired service use this computer's seats\? The account someone@example\.test used your pairing code at \d\d:\d\d\./);
    expect(kept.join()).not.toContain("example.test");
    expect(b.status().state).toBe("claimed");
    yes = true;
    expect((await post(true)).json()).toMatchObject({ state: "paired" });
    expect(asked).toHaveLength(2);
  });

  it("shows the claiming account's address to the person at the computer alone, and writes it nowhere (card OS1)", async () => {
    claimantEmail = `someone\n@example.test ${"x".repeat(100)}`;
    const made = bridge({ press: false, now: () => Date.parse("2026-11-11T17:10:00Z") });
    await made.b.pair();
    paired = true;
    await made.tick();
    const shown = made.b.status().claim!.account!;
    expect(shown).toMatch(/^someone@example\.test x+…$/);
    expect(shown).toHaveLength(80);
    let here = false;
    const app = Fastify();
    registerBridgeRoutes(app, made.b, async () => here);
    const read = async () => (await app.inject({ method: "GET", url: "/api/seats/bridge" })).body;
    expect(await read()).not.toContain("example.test");
    here = true;
    expect(await read()).toContain("someone@example.test");
    await app.close();
    await made.b.confirm(true);
    await settled();
    expect(made.b.status().state).toBe("paired");
    expect(writes.length).toBeGreaterThan(0);
    expect(JSON.stringify([made.events, writes, docs.size ? [...docs.values()] : [], readIdentity(made.file), made.b.status()])).not.toContain("example.test");
  });

  it("takes the earlier pairing for no answer to a new code, and goes on beating where the code is not used (card OS1)", async () => {
    let now = Date.parse("2026-11-11T17:10:00Z");
    const { b, events, tick, file } = bridge({ now: () => now });
    await b.pair();
    paired = true;
    await tick();
    expect(b.status().state).toBe("paired");
    await b.pair();
    await tick();
    expect(b.status().state).toBe("pairing");
    now = Date.parse("2026-11-11T17:21:00Z");
    await tick();
    expect(b.status().state).toBe("paired");
    const beats = () => writes.filter((w) => w.path.endsWith("/status/heartbeat")).length;
    const before = beats();
    now += 60_000;
    await tick();
    await tick();
    expect(beats()).toBeGreaterThan(before);
    await b.pair();
    claimedAt = "2026-11-11T17:23:00Z";
    await tick();
    expect(b.status()).toMatchObject({ state: "paired", pairedAt: "2026-11-11T17:23:00Z" });
    expect(readIdentity(file)!.pairedAt).toBe("2026-11-11T17:23:00Z");
    expect(events.filter((e) => e.type === "bridge.paired")).toHaveLength(2);
  });

  it("says when the code expired unused", async () => {
    let now = Date.parse("2026-11-11T17:10:00Z");
    const { b, events, tick } = bridge({ now: () => now });
    await b.pair();
    now = Date.parse("2026-11-11T17:21:00Z");
    await tick();
    expect(b.status().state).toBe("unpaired");
    expect(events.at(-1)).toMatchObject({ type: "bridge.pairing_expired" });
  });

  it("resumes a paired identity at boot, and signs up nothing without one", async () => {
    const first = bridge({ now: () => Date.parse("2026-11-11T17:10:00Z") });
    await first.b.pair();
    paired = true;
    await first.tick();
    const again = bridge();
    expect(await again.b.start()).toMatchObject({ state: "paired", paired: true });
    rmSync(again.file);
    expect(await bridge().b.start()).toMatchObject({ state: "unpaired" });
  });

  it("a start that cannot reach bloomwinnow tries again (2 s, 30 s, 60 s, then answers), shows since when, writes one heartbeat a beat, and never retries a refused identity (card R1e)", async () => {
    const first = bridge({ now: () => Date.parse("2026-11-11T17:10:00Z") });
    await first.b.pair();
    paired = true;
    await first.tick();
    first.b.status(); // paired once; the next daemon starts with the stored identity

    tokenDown = 3;
    const now = { at: Date.parse("2026-12-21T17:25:00Z") };
    const again = bridge({ now: () => now.at });
    const refreshesBefore = refreshes;
    expect(await again.b.start()).toMatchObject({ state: "unpaired", paired: false, retryingSince: "2026-12-21T17:25:00.000Z" });
    expect(again.events.map((e) => e.type)).toEqual(["bridge.error"]);
    // One timer is queued: the early retry (2 s), once. It fails, and the next is queued (30 s), then 60 s.
    expect(again.timers()).toEqual([2_000]);
    now.at += 2_000;
    await again.tick();
    expect(again.timers()).toEqual([30_000]);
    now.at += 30_000;
    await again.tick();
    expect(again.b.status()).toMatchObject({ state: "unpaired", retryingSince: "2026-12-21T17:25:00.000Z" });
    expect(again.timers()).toEqual([60_000]);
    now.at += 60_000;
    writes.length = 0;
    await again.tick(); // the fourth attempt answers
    expect(refreshes - refreshesBefore).toBe(4);
    expect(again.b.status()).toMatchObject({ state: "paired", paired: true, retryingSince: null });
    // One heartbeat loop, not two: the only timer left is the next beat, and one tick makes one heartbeat write.
    expect(again.timers()).toEqual([30_000]);
    expect(writes.filter((w) => w.path.endsWith("/status/heartbeat"))).toHaveLength(1);
    writes.length = 0;
    await again.tick();
    expect(writes.filter((w) => w.path.endsWith("/status/heartbeat"))).toHaveLength(1);
    expect(again.timers()).toEqual([30_000]);
  });

  it("the retry doubles to five minutes and stops there", async () => {
    const first = bridge({ now: () => Date.parse("2026-11-11T17:10:00Z") });
    await first.b.pair();
    paired = true;
    await first.tick();
    tokenDown = 99;
    const later = bridge();
    await later.b.start();
    const seen: number[] = [];
    for (let i = 0; i < 9; i++) {
      seen.push(...later.timers());
      await later.tick();
    }
    expect(seen).toEqual([2_000, 30_000, 60_000, 120_000, 240_000, 300_000, 300_000, 300_000, 300_000]);
    expect(later.b.status().retryingSince).not.toBeNull();
  });

  it("one failure in passing costs two seconds: the early retry answers", async () => {
    const first = bridge({ now: () => Date.parse("2026-11-11T17:10:00Z") });
    await first.b.pair();
    paired = true;
    await first.tick();
    tokenDown = 1;
    const later = bridge();
    expect(await later.b.start()).toMatchObject({ state: "unpaired" });
    expect(later.timers()).toEqual([2_000]);
    await later.tick();
    expect(later.b.status()).toMatchObject({ state: "paired", retryingSince: null });
  });

  it("is not early after \"too many requests\": that waits as before", async () => {
    const first = bridge({ now: () => Date.parse("2026-11-11T17:10:00Z") });
    await first.b.pair();
    paired = true;
    await first.tick();
    tokenDown = 2;
    tokenStatus = 429;
    const later = bridge();
    await later.b.start();
    expect(later.timers()).toEqual([30_000]);
    await later.tick();
    expect(later.timers()).toEqual([60_000]);
  });

  it("a refused identity is not retried: lost, and no timer", async () => {
    const first = bridge();
    await first.b.pair();
    refreshRefused = true;
    const later = bridge();
    expect(await later.b.start()).toMatchObject({ state: "lost", retryingSince: null });
    expect(later.timers()).toEqual([]);
  });

  it("pairing while a retry is waiting ends the chain: no second start, no second heartbeat loop", async () => {
    const first = bridge({ now: () => Date.parse("2026-11-11T17:10:00Z") });
    await first.b.pair();
    paired = true;
    await first.tick();
    tokenDown = 1;
    const later = bridge({ now: () => Date.parse("2026-11-11T17:10:00Z") });
    await later.b.start();
    expect(later.b.status().retryingSince).not.toBeNull();
    expect(await later.b.pair()).toEqual({ code: CODE, expiresAt: "2026-11-11T17:20:00.000Z" });
    paired = true;
    await later.tick(); // the watch and the retry both fire; the retry finds the state no longer unpaired
    await later.tick();
    expect(later.b.status()).toMatchObject({ state: "paired", retryingSince: null });
    writes.length = 0;
    await later.tick();
    expect(writes.filter((w) => w.path.endsWith("/status/heartbeat"))).toHaveLength(1);
  });

  it("raises the row and stops on a refused identity: uid lost, pair again", async () => {
    const first = bridge();
    await first.b.pair();
    refreshRefused = true;
    const later = bridge();
    expect(await later.b.start()).toMatchObject({ state: "lost", paired: false });
    expect(later.lost.at(-1)).toBe("the bridge's identity was refused; pair again from this page");
    expect(later.events.at(-1)).toMatchObject({ type: "bridge.lost", level: "warn" });
  });
});

describe("pairing more than one node (card N4, contract multi-node §10.11)", () => {
  const NOW = () => Date.parse("2026-11-11T17:10:00Z");
  const everywhere = (parts: unknown[]) => JSON.stringify(parts);

  it("a daemon with no node name (the mini as it was) sends no data and pairs as before, with or without a node in the answer", async () => {
    for (const answers of ["none", "echo", "box2"]) {
      helloNode = answers;
      helloBodies.length = 0;
      const { b, events, tick } = bridge({ now: NOW });
      expect(await b.pair()).toEqual({ code: CODE, expiresAt: "2026-11-11T17:20:00.000Z" });
      expect(helloBodies).toEqual([{ data: {} }]);
      paired = true;
      await tick();
      paired = false;
      expect(events.map((e) => e.type)).toEqual(["bridge.pairing", "bridge.claimed", "bridge.paired"]);
      rmSync(join(dir, "bridge-auth.json"));
    }
  });

  it("the mini named `mini` sends its node and pairs as today whether or not the answer carries one", async () => {
    for (const answers of ["none", "echo", "other"]) {
      helloNode = answers;
      helloBodies.length = 0;
      const { b, events, tick } = bridge({ node: "mini", now: NOW });
      expect(await b.pair()).toEqual({ code: CODE, expiresAt: "2026-11-11T17:20:00.000Z" });
      expect(helloBodies).toEqual([{ data: { node: "mini" } }]);
      paired = true;
      await tick();
      paired = false;
      expect(events.map((e) => e.type)).toEqual(["bridge.pairing", "bridge.claimed", "bridge.paired"]);
      expect(events.map((e) => e.level)).toEqual(["info", "info", "info"]);
      rmSync(join(dir, "bridge-auth.json"));
    }
  });

  it("another node against an old-style answer (no node) is refused, and the code is nowhere: not the error, an event, the status, the identity file or a route's answer", async () => {
    const { b, events, tick, file } = bridge({ node: "box2", programOnly: true, now: NOW });
    const error = await b.pair().catch((e: unknown) => e);
    expect(error).toMatchObject({ name: "PairRefused", message: "the pairing service does not yet pair more than one computer; pairing this node now would replace the mini's pairing. Nothing was paired." });
    expect(helloBodies).toEqual([{ data: { node: "box2" } }]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ level: "warn", type: "bridge.pair_refused" });
    // No poll of bridges/{uid} starts: nothing is scheduled, so a tick reads nothing, even with a pairing waiting there.
    paired = true;
    await tick();
    await tick();
    expect(bridgeReads).toBe(0);
    expect(b.status()).toMatchObject({ state: "unpaired", paired: false, pairingUntil: null });
    expect(events.map((e) => e.type)).toEqual(["bridge.pair_refused"]);
    expect(everywhere([(error as Error).message, events, b.status(), readIdentity(file)])).not.toContain(CODE);
    expect(String((error as Error).stack)).not.toContain(CODE);

    const fastify = Fastify();
    registerBridgeRoutes(fastify, b, async () => true);
    await fastify.ready();
    const answer = await fastify.inject({ method: "POST", url: "/api/seats/bridge/pair" });
    expect(answer.statusCode).toBe(409);
    expect(answer.json()).toEqual({ error: "pair_refused", message: "the pairing service does not yet pair more than one computer; pairing this node now would replace the mini's pairing. Nothing was paired." });
    expect(answer.body).not.toContain(CODE);
    expect(bridgeReads).toBe(0);
    expect(events.map((e) => e.type)).toEqual(["bridge.pair_refused", "bridge.pair_refused"]);
    expect(everywhere(events)).not.toContain(CODE);
  });

  it("another node whose own name is echoed is given its code and pairs", async () => {
    helloNode = "echo";
    const { b, events, tick } = bridge({ node: "box2", programOnly: true, now: NOW });
    expect(await b.pair()).toEqual({ code: CODE, expiresAt: "2026-11-11T17:20:00.000Z" });
    expect(helloBodies).toEqual([{ data: { node: "box2" } }]);
    paired = true;
    await tick();
    expect(b.status()).toMatchObject({ state: "paired", paired: true });
    expect(events.map((e) => e.type)).toEqual(["bridge.pairing", "bridge.claimed", "bridge.paired"]);
    expect(JSON.stringify(events)).not.toContain(CODE);
  });

  it("an echo of another name (the mini's, or any other) is refused like no echo", async () => {
    for (const echoed of ["mini", "box3", ""]) {
      helloNode = echoed;
      const { b, events } = bridge({ node: "box2", programOnly: true, now: NOW });
      await expect(b.pair()).rejects.toMatchObject({ name: "PairRefused" });
      expect(events.map((e) => e.type)).toEqual(["bridge.pair_refused"]);
      expect(bridgeReads).toBe(0);
      rmSync(join(dir, "bridge-auth.json"), { force: true });
    }
  });

  it("the fake callable is as strict as a Firebase callable: a body without `data`, a data key it does not know and a bad node name are 400", async () => {
    const post = (payload: unknown, auth = "Bearer t") => fetch(`${base}/functions/bridgeHello`, { method: "POST", headers: { "content-type": "application/json", authorization: auth }, body: JSON.stringify(payload) });
    expect((await post({ node: "box2" })).status).toBe(400);
    expect((await post({ data: { nodes: "box2" } })).status).toBe(400);
    expect((await post({ data: { node: "Box 2" } })).status).toBe(400);
    expect((await post({ data: { node: 7 } })).status).toBe(400);
    expect((await post({ data: {} }, "none")).status).toBe(400);
    expect((await post({ data: { node: "box2" } })).status).toBe(200);
    expect((await post({ data: {} })).status).toBe(200);
  });
});

describe("the routes", () => {
  async function app(b: Bridge) {
    const fastify = Fastify();
    registerBridgeRoutes(fastify, b, async () => true);
    await fastify.ready();
    return fastify;
  }

  it("answers the state without a uid, and the code with no-store", async () => {
    const { b } = bridge();
    const fastify = await app(b);
    const state = await fastify.inject({ method: "GET", url: "/api/seats/bridge" });
    expect(state.json()).toEqual({ configured: true, state: "unpaired", paired: false, pairedAt: null, pairingUntil: null, claim: null, heartbeatAt: null, takingRequests: false, retryingSince: null, turnsToday: { count: 13, budget: 30 } });
    const pair = await fastify.inject({ method: "POST", url: "/api/seats/bridge/pair" });
    expect(pair.statusCode).toBe(200);
    expect(pair.headers["cache-control"]).toBe("no-store");
    expect(pair.json()).toEqual({ code: CODE, expiresAt: "2026-11-11T17:20:00.000Z" });
    expect(JSON.stringify((await fastify.inject({ method: "GET", url: "/api/seats/bridge" })).json())).not.toContain(UID);
  });

  it("answers 503 without seats.bridge", async () => {
    const off = new Bridge({ config: () => null, file: join(dir, "x.json"), record: () => {}, noteLost: () => {} });
    const fastify = await app(off);
    expect((await fastify.inject({ method: "GET", url: "/api/seats/bridge" })).statusCode).toBe(503);
    expect((await fastify.inject({ method: "POST", url: "/api/seats/bridge/pair" })).statusCode).toBe(503);
  });

  it("puts the key, the code, the uid and no address in any event, error or answer on every failure path", async () => {
    const { b, events, lost } = bridge();
    const fastify = await app(b);
    hello = "fail";
    const failed = await fastify.inject({ method: "POST", url: "/api/seats/bridge/pair" });
    expect(failed.statusCode).toBe(502);
    expect(failed.json()).toEqual({ error: "bridge_failed", message: "bridgeHello: 500 INTERNAL" });
    hello = "ok";
    await b.pair();
    refreshRefused = true;
    const lostOne = bridge();
    await lostOne.b.start();
    const unreachable = new Bridge({ config: () => CONFIG, file: join(dir, "u.json"), record: (e) => events.push(e), noteLost: () => {}, endpoints: { identity: "http://127.0.0.1:9/i", token: "http://127.0.0.1:9/t", firestore: "http://127.0.0.1:9/f", functions: "http://127.0.0.1:9/fn" } });
    const nowhere = await unreachable.pair().catch((e: Error) => e.message);
    const everything = JSON.stringify([events, lostOne.events, lost, lostOne.lost, failed.json(), nowhere]);
    for (const secret of [KEY, CODE, UID, "127.0.0.1", "cloudfunctions", "googleapis"]) expect(everything).not.toContain(secret);
    expect(nowhere).toBe("identitytoolkit: unreachable, another failure");
  });
});

describe("the Firestore client", () => {
  const store = () => new BridgeFirestore({ projectId: "p", region: "us-central1", idToken: async () => "id", endpoints: { firestore: `${base}/v1`, functions: `${base}/functions` } });

  it("writes a Date as a timestamp value and reads it back as its ISO string", () => {
    const at = new Date("2026-11-11T17:00:00.000Z");
    expect(encode({ lastSeen: at, busy: false, seats: [{ site: "claude.ai", drivable: true, readAt: at }], n: 3, x: 0.5, none: null })).toEqual({
      mapValue: {
        fields: {
          lastSeen: { timestampValue: "2026-11-11T17:00:00.000Z" },
          busy: { booleanValue: false },
          seats: { arrayValue: { values: [{ mapValue: { fields: { site: { stringValue: "claude.ai" }, drivable: { booleanValue: true }, readAt: { timestampValue: "2026-11-11T17:00:00.000Z" } } } }] } },
          n: { integerValue: "3" },
          x: { doubleValue: 0.5 },
          none: { nullValue: null },
        },
      },
    });
    expect(decode(encode({ lastSeen: at, n: 3 }))).toEqual({ lastSeen: "2026-11-11T17:00:00.000Z", n: 3 });
  });

  it("writes only when the precondition holds, and finds a document by a field", async () => {
    const s = store();
    const made = await s.patch("users/o/bridge/v1/requests/r1", { status: "open" });
    expect(made).toMatchObject({ path: "users/o/bridge/v1/requests/r1", data: { status: "open" } });
    expect((await s.where("users/o/bridge/v1", "requests", "status", "open", 1)).map((d) => d.path)).toEqual(["users/o/bridge/v1/requests/r1"]);
    const taken = await s.patch("users/o/bridge/v1/requests/r1", { status: "working", startedAt: new Date() }, { mask: ["status", "startedAt"], updateTime: made!.updateTime });
    expect(taken!.data["status"]).toBe("working");
    expect(writes.at(-1)!.query).toContain("updateMask.fieldPaths=status");
    // A second taker with the old update time loses.
    expect(await s.patch("users/o/bridge/v1/requests/r1", { status: "working" }, { mask: ["status"], updateTime: made!.updateTime })).toBeNull();
    expect(await s.where("users/o/bridge/v1", "requests", "status", "open", 1)).toEqual([]);
    expect(await s.get("users/o/bridge/v1/requests/none")).toBeNull();
  });
});

describe("the heartbeat and the catalog documents (commit 3)", () => {
  const GEMINI: StoredSeatCatalog = {
    site: "gemini.google.com",
    readAt: "2026-11-11T17:16:09.109Z",
    catalog: { site: "gemini.google.com", readAt: "2026-11-11T17:16:09.109Z", plan: "Pro", temporaryChat: { label: "Turn on temporary chat" }, memory: "on", modes: [], levels: {} },
    dropped: { modes: 0, models: 0, effort: 0, tools: 0, plan: 0, temporaryChat: 0 },
    check: { box: true, send: false, modelButton: true, temporaryOn: false },
  };
  const fieldsOf = (path: string) => (writes.filter((w) => w.path === path).at(-1)?.body as { fields: Record<string, unknown> } | undefined)?.fields;

  async function pairedBridge(opts: { chrome?: boolean; limits?: LimitsTable } = {}) {
    const made = bridge({ now: () => Date.parse("2026-11-11T17:20:00Z"), catalogs: [GEMINI], ...opts });
    await made.b.pair();
    paired = true;
    await made.tick();
    return made;
  }

  describe("a request's file from the paired service's outbox (card u2, plan bc44651)", () => {
    const NAME = "bridge-outbox/ownerUID9/req1/1";

    it("refreshes the token first, then makes one GET of exactly the request's object, alt=media", async () => {
      const made = await pairedBridge();
      const data = Buffer.from("a picture's bytes");
      outbox = data;
      gets.length = 0;
      const before = refreshes;
      const got = await made.b.download("req1", { n: 1, path: NAME, bytes: data.length });
      expect(got.equals(data)).toBe(true);
      expect(refreshes).toBe(before + 1);
      expect(gets).toEqual([{ name: NAME, alt: "media", auth: "Firebase id-2" }]);
      outbox = null;
    });

    it("streams a file to its path with its length and sum as written, and leaves no file where the answer is too long or the path is not the request's (contract program-seats §20)", async () => {
      const { createHash } = await import("node:crypto");
      const { existsSync, mkdtempSync, readFileSync, rmSync } = await import("node:fs");
      const { tmpdir } = await import("node:os");
      const { join } = await import("node:path");
      const dir = mkdtempSync(join(tmpdir(), "bridge-stream-"));
      try {
        const made = await pairedBridge();
        const data = Buffer.alloc(300_000, 7);
        outbox = data;
        const dest = join(dir, "1-clip.mp4");
        const got = await made.b.downloadTo("req1", { n: 1, path: NAME, bytes: data.length }, dest, 1_000_000);
        expect(got).toEqual({ bytes: data.length, sha256: createHash("sha256").update(data).digest("hex") });
        expect(readFileSync(dest).equals(data)).toBe(true);
        // Longer than the claim, or than the ceiling: refused by its length before the body is read, nothing written.
        const long = join(dir, "2.bin");
        expect(await made.b.downloadTo("req1", { n: 1, path: NAME, bytes: 100 }, long, 1_000_000).catch((e: unknown) => e)).toBeInstanceOf(FileTooLarge);
        expect(await made.b.downloadTo("req1", { n: 1, path: NAME, bytes: data.length }, long, 1_000).catch((e: unknown) => e)).toBeInstanceOf(FileTooLarge);
        expect(existsSync(long)).toBe(false);
        // Another request's object: no get, no file.
        gets.length = 0;
        await expect(made.b.downloadTo("req1", { n: 1, path: "bridge-outbox/someoneElse/req1/1", bytes: 5 }, long, 1_000_000)).rejects.toThrow("not this request's outbox object");
        expect(gets).toHaveLength(0);
        expect(existsSync(long)).toBe(false);
        outbox = null;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("refuses a path not the request's own without a get, an answer longer than its claim unread, and says a miss by status", async () => {
      const made = await pairedBridge();
      gets.length = 0;
      await expect(made.b.download("req1", { n: 1, path: "bridge-outbox/someoneElse/req1/1", bytes: 5 })).rejects.toThrow("storage: unreachable the path is not this request's outbox object");
      expect(gets).toHaveLength(0);
      outbox = Buffer.alloc(100, 1);
      const long = await made.b.download("req1", { n: 1, path: NAME, bytes: 50 }).catch((e: unknown) => e);
      expect(long).toBeInstanceOf(FileTooLarge);
      expect((long as FileTooLarge).bytes).toBe(100);
      // Contract program-seats §20: a program turn names its own ceiling; the claim still bounds the answer, and a ceiling below the answer refuses it.
      const media = await made.b.download("req1", { n: 1, path: NAME, bytes: 100 }, 200);
      expect(media.length).toBe(100);
      const capped = await made.b.download("req1", { n: 1, path: NAME, bytes: 100 }, 99).catch((e: unknown) => e);
      expect(capped).toBeInstanceOf(FileTooLarge);
      outbox = null;
      const missing = await made.b.download("req1", { n: 1, path: NAME, bytes: 50 }).catch((e: unknown) => e as Error);
      expect((missing as Error).message).toBe("storage: 404");
      expect((missing as Error).message).not.toContain("bridge-outbox");
    });
  });

  it("writes the heartbeat on pairing, with timestamps, the build, and each seat drivable as read and while Chrome runs", async () => {
    const { b } = await pairedBridge();
    const beat = fieldsOf("users/ownerUID9/bridge/v1/status/heartbeat")!;
    expect(beat["lastSeen"]).toEqual({ timestampValue: "2026-11-11T17:20:00.000Z" });
    expect(beat["build"]).toEqual({ stringValue: "abc1234" });
    expect(beat["busy"]).toEqual({ booleanValue: false });
    const seats = (beat["seats"] as { arrayValue: { values: { mapValue: { fields: Record<string, unknown> } }[] } }).arrayValue.values.map((v) => v.mapValue.fields);
    expect(seats).toEqual([
      { site: { stringValue: "chatgpt.com" }, drivable: { booleanValue: false }, readAt: { nullValue: null } },
      { site: { stringValue: "gemini.google.com" }, drivable: { booleanValue: true }, readAt: { timestampValue: "2026-11-11T17:16:09.109Z" } },
      { site: { stringValue: "claude.ai" }, drivable: { booleanValue: false }, readAt: { nullValue: null } },
    ]);
    expect(b.status().heartbeatAt).toBe("2026-11-11T17:20:00.000Z");
  });

  it("writes catalog/{site} at pairing, its readAt a timestamp and drivable as now", async () => {
    await pairedBridge();
    const doc = fieldsOf("users/ownerUID9/bridge/v1/catalog/gemini.google.com")!;
    expect(doc["readAt"]).toEqual({ timestampValue: "2026-11-11T17:16:09.109Z" });
    expect(doc["drivable"]).toEqual({ booleanValue: true });
    expect(doc["plan"]).toEqual({ stringValue: "Pro" });
    expect(doc["site"]).toEqual({ stringValue: "gemini.google.com" });
  });

  it("says drivable false for every seat while the owner's Chrome is not running", async () => {
    await pairedBridge({ chrome: false });
    const seats = (fieldsOf("users/ownerUID9/bridge/v1/status/heartbeat")!["seats"] as { arrayValue: { values: { mapValue: { fields: { drivable: unknown } } }[] } }).arrayValue.values;
    expect(seats.every((v) => JSON.stringify(v.mapValue.fields.drivable) === '{"booleanValue":false}')).toBe(true);
    expect(fieldsOf("users/ownerUID9/bridge/v1/catalog/gemini.google.com")!["drivable"]).toEqual({ booleanValue: false });
  });

  it("writes the catalog again when its drivable changes: a hold taken or given up after the start, Chrome opened or closed; not at every beat (card DR1)", async () => {
    let here = false;
    let chrome = true;
    const made = bridge({ now: () => Date.parse("2026-11-11T17:20:00Z"), catalogs: [GEMINI], drivable: () => here, chromeRunning: async () => chrome });
    await made.b.pair();
    paired = true;
    await made.tick();
    const path = "users/ownerUID9/bridge/v1/catalog/gemini.google.com";
    const pushes = () => writes.filter((w) => w.path === path).length;
    // At the start no hold names this node yet: false, as the heartbeat says.
    expect(fieldsOf(path)!["drivable"]).toEqual({ booleanValue: false });
    const start = pushes();
    await made.tick();
    expect(pushes()).toBe(start);
    // The hold is taken: the next beat writes the catalog again, once.
    here = true;
    await made.tick();
    expect(fieldsOf(path)!["drivable"]).toEqual({ booleanValue: true });
    expect(pushes()).toBe(start + 1);
    await made.tick();
    expect(pushes()).toBe(start + 1);
    // The owner's Chrome closed, and opened again.
    chrome = false;
    await made.tick();
    expect(fieldsOf(path)!["drivable"]).toEqual({ booleanValue: false });
    chrome = true;
    await made.tick();
    expect(fieldsOf(path)!["drivable"]).toEqual({ booleanValue: true });
    expect(pushes()).toBe(start + 3);
  });

  describe("a restart's wait for its own holds (card GR1)", () => {
    const PATH = "users/ownerUID9/bridge/v1/catalog/gemini.google.com";
    const BEAT = "users/ownerUID9/bridge/v1/status/heartbeat";
    const T0 = Date.parse("2026-12-23T20:55:18Z");
    const seatsOf = () => (fieldsOf(BEAT)!["seats"] as { arrayValue: { values: { mapValue: { fields: { site: { stringValue: string }; drivable: { booleanValue: boolean } } } }[] } }).arrayValue.values.map((v) => [v.mapValue.fields.site.stringValue, v.mapValue.fields.drivable.booleanValue]);
    async function restarted(state: { decided: boolean; here: boolean; now: number }) {
      const made = bridge({ now: () => state.now, catalogs: [GEMINI], drivable: () => state.here, holdsDecided: () => state.decided });
      await made.b.pair();
      paired = true;
      await made.tick();
      return made;
    }

    it("says nothing of the seats while it has not read its holds, and says true the second it holds the seat again", async () => {
      const state = { decided: false, here: false, now: T0 };
      const before = writes.length;
      const made = await restarted(state);
      // The start: no heartbeat, no catalog; in particular no "false" for a seat this node is about to take back.
      expect(writes.slice(before).filter((w) => w.path === PATH || w.path === BEAT)).toEqual([]);
      await made.watch();
      state.now += 1_000;
      expect(writes.slice(before).filter((w) => w.path === PATH || w.path === BEAT)).toEqual([]);
      // Five seconds on the holds' first tick names this node: the next watch says true, in the heartbeat and the catalog.
      state.now += 4_000;
      state.decided = true;
      state.here = true;
      await made.watch();
      expect(seatsOf().find(([site]) => site === "gemini.google.com")![1]).toBe(true);
      expect(fieldsOf(PATH)!["drivable"]).toEqual({ booleanValue: true });
      expect(writes.slice(before).filter((w) => w.path === PATH).length).toBe(1);
    });

    it("says false at once when the holds are read and another node holds the seat (a take-over in the restart), not only at the bound", async () => {
      const state = { decided: false, here: false, now: T0 };
      const before = writes.length;
      const made = await restarted(state);
      state.now += 5_000;
      state.decided = true;
      await made.watch();
      expect(fieldsOf(PATH)!["drivable"]).toEqual({ booleanValue: false });
      expect(seatsOf().every(([, drivable]) => drivable === false)).toBe(true);
      expect(writes.slice(before).filter((w) => w.path === PATH).length).toBe(1);
    });

    it("says false when it has not read the holds by the bound (Firestore unreachable for the holds), and not before", async () => {
      const state = { decided: false, here: false, now: T0 };
      const before = writes.length;
      const made = await restarted(state);
      state.now += HOLD_UNKNOWN_MS - 1;
      await made.watch();
      expect(writes.slice(before).filter((w) => w.path === PATH || w.path === BEAT)).toEqual([]);
      state.now += 1;
      await made.watch();
      expect(fieldsOf(PATH)!["drivable"]).toEqual({ booleanValue: false });
      expect(seatsOf().every(([, drivable]) => drivable === false)).toBe(true);
      // And when the holds are read after that, the change is said at the next watch (past the watch's floor).
      state.now += SEAT_WATCH_FLOOR_MS;
      state.decided = true;
      state.here = true;
      await made.watch();
      expect(fieldsOf(PATH)!["drivable"]).toEqual({ booleanValue: true });
    });

    it("says a hold lost or taken after the start within the watch's second, not at the next heartbeat; and nothing while nothing changes", async () => {
      const state = { decided: true, here: true, now: T0 };
      const made = await restarted(state);
      expect(fieldsOf(PATH)!["drivable"]).toEqual({ booleanValue: true });
      const count = () => writes.filter((w) => w.path === PATH || w.path === BEAT).length;
      const quiet = count();
      await made.watch();
      await made.watch();
      expect(count()).toBe(quiet);
      state.here = false;
      await made.watch();
      expect(fieldsOf(PATH)!["drivable"]).toEqual({ booleanValue: false });
      expect(seatsOf().find(([site]) => site === "gemini.google.com")![1]).toBe(false);
      const after = count();
      await made.watch();
      expect(count()).toBe(after);
      state.now += SEAT_WATCH_FLOOR_MS;
      state.here = true;
      await made.watch();
      expect(fieldsOf(PATH)!["drivable"]).toEqual({ booleanValue: true });
    });

    it("the first beat of a process writes the catalogs before the heartbeat: no reader sees a living node with the catalogs from before the restart", async () => {
      const state = { decided: false, here: false, now: T0 };
      const before = writes.length;
      const made = await restarted(state);
      state.decided = true;
      await made.watch();
      const paths = writes.slice(before).map((w) => w.path);
      expect(paths.indexOf(PATH)).toBeGreaterThanOrEqual(0);
      expect(paths.indexOf(BEAT)).toBeGreaterThan(paths.indexOf(PATH));
    });

    it("a catalog write that is refused does not hold the heartbeat back", async () => {
      const state = { decided: false, here: false, now: T0 };
      const before = writes.length;
      const made = await restarted(state);
      catalog403 = true;
      state.decided = true;
      await made.watch();
      expect(writes.slice(before).some((w) => w.path === BEAT)).toBe(true);
      expect(seatsOf().every(([, drivable]) => drivable === false)).toBe(true);
    });

    it("a catalog write that hangs holds the heartbeat back for CATALOGS_FIRST_MS only", async () => {
      const state = { decided: false, here: false, now: T0 };
      const before = writes.length;
      const made = await restarted(state);
      slowCatalog = 400;
      state.decided = true;
      await made.watch();
      // The catalog is answered late; the heartbeat has not gone yet.
      expect(writes.slice(before).some((w) => w.path === BEAT)).toBe(false);
      // The bound's timer goes off (the test's own clock): the heartbeat goes without waiting for the catalog.
      await made.watch();
      expect(writes.slice(before).some((w) => w.path === BEAT)).toBe(true);
      await new Promise((done) => setTimeout(done, 450));
    });

    it("the watch's own beats come at most once in the floor, and the last state is always told in the end", async () => {
      const state = { decided: true, here: true, now: T0 };
      const made = await restarted(state);
      const beats = () => writes.filter((w) => w.path === BEAT).length;
      const start = beats();
      // A hold that flips every second on a bad line: the first flip is told at once, the others wait for the floor.
      for (let flip = 1; flip <= 6; flip++) {
        state.here = flip % 2 === 0;
        state.now += 1_000;
        await made.watch();
      }
      expect(beats() - start).toBe(2);
      expect(fieldsOf(PATH)!["drivable"]).toEqual({ booleanValue: true });
      // And a change left waiting for the floor is told when it has passed, with no further change.
      state.here = false;
      state.now += SEAT_WATCH_FLOOR_MS;
      await made.watch();
      expect(fieldsOf(PATH)!["drivable"]).toEqual({ booleanValue: false });
      state.here = true;
      state.now += 1_000;
      await made.watch();
      expect(fieldsOf(PATH)!["drivable"]).toEqual({ booleanValue: false });
      state.now += SEAT_WATCH_FLOOR_MS;
      await made.watch();
      expect(fieldsOf(PATH)!["drivable"]).toEqual({ booleanValue: true });
    });

    it("is not in force where no holds answer is given: the beat and the catalog are written as before", async () => {
      const made = bridge({ now: () => T0, catalogs: [GEMINI], drivable: () => false });
      await made.b.pair();
      paired = true;
      const before = writes.length;
      await made.tick();
      expect(writes.slice(before).some((w) => w.path === BEAT)).toBe(true);
      expect(fieldsOf(PATH)!["drivable"]).toEqual({ booleanValue: false });
    });
  });

  it("pushes a catalog with the config's limits on it (card e1)", async () => {
    const { b } = await pairedBridge({ limits: { "gemini.google.com": { inputChars: 59_800, modes: { chat: { replyChars: 40_000 } } } } });
    const withChat = { ...GEMINI, catalog: { ...GEMINI.catalog, modes: [{ id: "chat", label: "Chat", via: ["Chat"], address: null, effort: null, tools: [], models: [] }] } } as StoredSeatCatalog;
    await b.pushCatalog(withChat);
    const doc = decode({ mapValue: { fields: fieldsOf("users/ownerUID9/bridge/v1/catalog/gemini.google.com")! } } as never) as { limits?: unknown; modes: { id: string; limits?: unknown }[] };
    expect(doc.limits).toEqual({ inputChars: 59_800 });
    expect(doc.modes.find((m) => m.id === "chat")!.limits).toEqual({ replyChars: 40_000 });
    // Card CT1: the document's time is that of the reading it shows, wherever it was made.
    await b.pushCatalog({ ...withChat, taken: { by: "mini", readAt: "2027-01-02T09:20:00.000Z", catalog: "{}" } });
    expect(Date.parse(Object.values(fieldsOf("users/ownerUID9/bridge/v1/catalog/gemini.google.com")!["readAt"] as object)[0] as string)).toBe(Date.parse("2027-01-02T09:20:00.000Z"));
  });

  it("beats again after heartbeat_s, and writes nothing while unpaired", async () => {
    const { tick } = await pairedBridge();
    const beats = () => writes.filter((w) => w.path.endsWith("/status/heartbeat")).length;
    const first = beats();
    await tick();
    expect(beats()).toBe(first + 1);
    const unpaired = bridge({ catalogs: [GEMINI] });
    const before = writes.length;
    await unpaired.b.pushCatalog(GEMINI);
    expect(writes.length).toBe(before);
  });

  it("says a failing heartbeat once in ten minutes, not every thirty seconds", async () => {
    const made = await pairedBridge();
    const errors = () => made.events.filter((e) => e.type === "bridge.error").length;
    // The same paired identity, its documents at a closed port: every write fails the same way.
    const broken = new Bridge({
      config: () => CONFIG,
      file: join(dir, "bridge-auth.json"),
      record: (event) => made.events.push(event),
      noteLost: () => {},
      endpoints: { identity: `${base}/identity`, token: `${base}/token`, firestore: "http://127.0.0.1:9/v1", functions: `${base}/functions` },
      setTimeout: () => ({}),
      catalogs: () => [GEMINI],
      drivable: () => true,
      chromeRunning: async () => true,
    });
    await broken.start();
    await broken.pushCatalog(GEMINI);
    await broken.pushCatalog(GEMINI);
    expect(errors()).toBe(1);
    expect(made.events.filter((e) => e.type === "bridge.error").at(-1)!.msg).toBe("firestore: unreachable, another failure");
  });
});

describe("the owner's Chrome, from the process list", () => {
  const ROOT = "/Volumes/X/onebrowser/profiles";
  it("is running when a main Chrome process is outside the daemon's profiles", () => {
    expect(operatorChromeIn(["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --silent-debugger-extension-api"], ROOT)).toBe(true);
    expect(operatorChromeIn(["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"], ROOT)).toBe(true);
  });

  it("is not running when only the daemon's profiles and helpers are", () => {
    expect(operatorChromeIn([
      `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=${ROOT}/pgcmls --remote-debugging-port=7711`,
      "/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Helpers/Google Chrome Helper (Renderer).app/Contents/MacOS/Google Chrome Helper (Renderer) --type=renderer",
      "/usr/sbin/cfprefsd agent",
    ], ROOT)).toBe(false);
    expect(operatorChromeIn([], ROOT)).toBe(false);
  });
});

describe("bridgeHello's expiry as bloomwinnow sends it (live, 11 November 2026)", () => {
  it("takes expiresAt as epoch ms, and answers the page an ISO time", async () => {
    const { b, events } = bridge();
    expect(await b.pair()).toEqual({ code: CODE, expiresAt: "2026-11-11T17:20:00.000Z" });
    expect(b.status()).toMatchObject({ state: "pairing", pairingUntil: "2026-11-11T17:20:00.000Z" });
    expect(events.some((e) => e.type === "bridge.error")).toBe(false);
  });

  it("reads epoch ms, epoch seconds and an ISO string; refuses anything else", () => {
    expect(expiryOf(1_794_420_000_000)).toBe(1_794_420_000_000);
    expect(expiryOf(1_794_420_000)).toBe(1_794_420_000_000);
    expect(expiryOf(99_999_999_999)).toBe(99_999_999_999_000);
    expect(expiryOf(100_000_000_000)).toBe(100_000_000_000);
    expect(expiryOf("2026-11-11T17:20:00.000Z")).toBe(Date.parse("2026-11-11T17:20:00.000Z"));
    for (const bad of [null, undefined, "soon", 0, -5, Number.NaN, {}]) expect(expiryOf(bad)).toBeNull();
  });
});

describe("bloomwinnow's seat requests (card t1, commit 4)", () => {
  const OWNER = "ownerUID9";
  const REQ = `users/${OWNER}/bridge/v1/requests/req1`;
  const NOW = Date.parse("2026-11-11T20:30:00Z");
  const body = (over: Record<string, unknown> = {}) => ({ site: "claude.ai", mode: "chat", modelLabel: "Haiku 5.5", effort: "Low", input: [{ role: "user", content: "Say OK." }], step: "respond", deadline_ms: NOW + 600_000, ...over });
  const open = (value: unknown = { route: "seat", body: body() }) => docs.set(REQ, { fields: { ...(encode(value) as { mapValue: { fields: Record<string, unknown> } }).mapValue.fields, status: { stringValue: "open" } }, updateTime: "t0" });
  const ANSWER: SeatAnswer = { ok: true, turnId: 7, response: { text: "OK", by: { site: "claude.ai", mode: "chat", modelLabel: "Haiku 5.5", names: "Haiku 5.5", effort: "Low", tools: [], label: "Haiku 5.5 Low" }, artifacts: [], finish: "stop", reply: { chars: 2, fnv: 123, from: "rendered" } }, input: { chars: 7, fnv: 456, rawDiffers: false }, trace: [] };

  async function listening(opts: { later?: { ms: number }; peerHolds?: (site: string) => boolean; elsewhere?: (site: string) => boolean; chrome?: boolean; taking?: boolean; turn?: (request: SeatTurnRequest, tick: () => Promise<void>) => Promise<SeatAnswer>; uploading?: boolean; undelivered?: (run: string) => void; sleeps?: number[]; puttingBack?: () => boolean } = {}) {
    const made = bridge({ now: () => NOW });
    await made.b.pair();
    paired = true;
    await made.tick();
    const asked: SeatTurnRequest[] = [];
    const timers: (() => void)[] = [];
    const events: { level: string; type: string; msg: string }[] = [];
    const tick = async () => {
      for (const fn of timers.splice(0)) fn();
      await new Promise((done) => setTimeout(done, 30));
    };
    const requests = new SeatRequests({
      ...(opts.elsewhere ? { elsewhere: opts.elsewhere } : {}),
      ...(opts.peerHolds ? { peerHolds: opts.peerHolds } : {}),
      session: () => made.b.session(),
      taking: () => opts.taking ?? true,
      chromeRunning: async () => opts.chrome ?? true,
      turn: async (request) => {
        asked.push(request);
        if (opts.turn) return opts.turn(request, tick);
        for (const status of ["opened", "selected", "sent", "generating", "finished"] as const) request.onStatus?.(status, "2026-11-11T20:30:0" + "12345"["opened selected sent generating finished".split(" ").indexOf(status)] + ".000Z");
        return ANSWER;
      },
      ...(opts.puttingBack ? { puttingBack: opts.puttingBack } : {}),
      record: (event) => events.push(event),
      now: () => NOW + (opts.later?.ms ?? 0),
      setTimeout: (fn) => (timers.push(fn), {}),
      // Card b2: no real wait between an answer's write tries.
      sleep: async (ms) => void opts.sleeps?.push(ms),
      ...(opts.undelivered ? { undelivered: opts.undelivered } : {}),
      ...(opts.uploading ? { upload: (id: string, n: number, file: { mime: string; data: Buffer }) => made.b.upload(id, n, file), refresh: () => made.b.refreshToken() } : {}),
    });
    writes.length = 0;
    return { requests, asked, events, made };
  }
  const fieldsOf = (path: string) => docs.get(path)?.fields as Record<string, Record<string, unknown>> | undefined;

  it("leaves a program surface's request alone and takes the web seat's beside it (plan 09565ab)", async () => {
    const PROG = `users/${OWNER}/bridge/v1/requests/prog1`;
    docs.set(PROG, { fields: { ...(encode({ route: "seat", body: { site: "codex", input: [{ role: "user", content: "x" }] } }) as { mapValue: { fields: Record<string, unknown> } }).mapValue.fields, status: { stringValue: "open" } }, updateTime: "t0" });
    open();
    const { requests, asked } = await listening();
    await requests.poll();
    expect(asked.map((r) => r.requestId)).toEqual(["req1"]);
    expect(fieldsOf(PROG)!["status"]).toEqual({ stringValue: "open" });
    // With only the program's document open, the web poll takes nothing and runs no turn.
    docs.delete(REQ);
    await requests.poll();
    expect(asked).toHaveLength(1);
  });

  it("takes an open request once, runs it as a seat turn, writes its items in order and its answer, every time a timestamp", async () => {
    open();
    const { requests, asked, events } = await listening();
    await requests.poll();
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ site: "claude.ai", mode: "chat", modelLabel: "Haiku 5.5", effort: "Low", requestId: "req1", step: "respond", deadlineMs: NOW + 600_000 });
    // The take: open → working on the document's update time, naming only its fields.
    const take = writes.find((w) => w.path === REQ)!;
    expect(take.query).toContain("currentDocument.updateTime=t0");
    expect(new URLSearchParams(take.query).getAll("updateMask.fieldPaths")).toEqual(["status", "startedAt", "updatedAt"]);
    expect((take.body as { fields: Record<string, unknown> }).fields).toEqual({ status: { stringValue: "working" }, startedAt: { timestampValue: "2026-11-11T20:30:00.000Z" }, updatedAt: { timestampValue: "2026-11-11T20:30:00.000Z" } });
    // The items, one per status, new documents only.
    const items = writes.filter((w) => w.path.startsWith(`${REQ}/items/`));
    expect(items.map((w) => w.path.split("/").at(-1))).toEqual(["1", "2", "3", "4", "5"]);
    expect(items.every((w) => w.query.includes("currentDocument.exists=false"))).toBe(true);
    expect((items[0]!.body as { fields: unknown }).fields).toEqual({ kind: { stringValue: "status" }, at: { timestampValue: "2026-11-11T20:30:01.000Z" }, text: { stringValue: "opened" } });
    // The answer: done, with only the fields the bridge may write.
    const done = writes.filter((w) => w.path === REQ).at(-1)!;
    expect(new URLSearchParams(done.query).getAll("updateMask.fieldPaths")).toEqual(["status", "response", "finishedAt", "updatedAt"]);
    const doc = fieldsOf(REQ)!;
    expect(doc["status"]).toEqual({ stringValue: "done" });
    expect(doc["finishedAt"]).toEqual({ timestampValue: "2026-11-11T20:30:00.000Z" });
    expect(decode(doc["response"] as never)).toMatchObject({ text: "OK", finish: "stop", by: { label: "Haiku 5.5 Low" }, reply: { chars: 2 }, input: { chars: 7, rawDiffers: false } });
    expect(events.map((e) => e.type)).toEqual(["bridge.request_taken", "bridge.request_done"]);
    // Taken once: the next poll finds nothing open.
    await requests.poll();
    expect(asked).toHaveLength(1);
  });

  it("writes a long run's start as running with its run and retryAfter, and takes a check body as a check by the bridge", async () => {
    open({ route: "seat", body: body({ long: true, chat: "ordinary", tools: ["Deep research"] }) });
    const running = { ok: true as const, status: "running" as const, turnId: 9, run: "d".repeat(24), retryAfter: 300, trace: [] };
    const first = await listening({ turn: async () => running });
    await first.requests.poll();
    expect(first.asked[0]).toMatchObject({ long: true, chat: "ordinary", tools: ["Deep research"] });
    let doc = fieldsOf(REQ)!;
    expect(doc["status"]).toEqual({ stringValue: "running" });
    expect(doc["run"]).toEqual({ stringValue: "d".repeat(24) });
    expect(doc["retryAfter"]).toEqual({ integerValue: "300" });
    expect(doc["response"]).toBeUndefined();
    open({ route: "seat", body: { check: { run: "d".repeat(24) } } });
    const second = await listening({ turn: async () => ANSWER });
    await second.requests.poll();
    expect(second.asked[0]).toMatchObject({ check: { run: "d".repeat(24) }, caller: "bridge", requestId: "req1" });
    doc = fieldsOf(REQ)!;
    expect(doc["status"]).toEqual({ stringValue: "done" });
    expect(second.events.map((e) => e.msg)).toContain("a check of a long run was taken");
  });

  // Card b2: bloomwinnow's rule refused our `running` write at 23:22Z on 17 November, and the caller never got its run.
  it("tries an answer's write again after short waits, and says on which try it was written", async () => {
    open();
    answer403 = 2;
    const sleeps: number[] = [];
    const { requests, events } = await listening({ sleeps });
    await requests.poll();
    expect(sleeps).toEqual([2_000, 5_000]);
    expect(fieldsOf(REQ)!["status"]).toEqual({ stringValue: "done" });
    expect(events.at(-1)).toMatchObject({ type: "bridge.request_done", msg: "a seat request for claude.ai was answered (2 characters); written on try 3" });
  });

  it("lets a long run go when its running answer cannot be written after its tries, and never says answered", async () => {
    open({ route: "seat", body: body({ long: true, chat: "ordinary", tools: ["Deep research"] }) });
    answer403 = 99;
    const sleeps: number[] = [];
    const let_go: string[] = [];
    const running = { ok: true as const, status: "running" as const, turnId: 9, run: "d".repeat(24), retryAfter: 300, trace: [] };
    const { requests, events } = await listening({ turn: async () => running, sleeps, undelivered: (run) => let_go.push(run) });
    await requests.poll();
    expect(sleeps).toEqual([2_000, 5_000, 15_000, 30_000]);
    expect(let_go).toEqual(["d".repeat(24)]);
    expect(events.map((e) => e.type)).not.toContain("bridge.request_done");
    expect(events.at(-1)).toMatchObject({ type: "bridge.request_unwritten", msg: "a seat request's running answer could not be written after 5 tries (firestore: 403 PERMISSION_DENIED); its caller has not got it" });
  });

  it("answers a body that is not a seat request as error invalid, and runs nothing", async () => {
    open({ route: "seat", body: body({ mode: "" }) });
    const { requests, asked, events } = await listening();
    await requests.poll();
    expect(asked).toEqual([]);
    expect(fieldsOf(REQ)!["status"]).toEqual({ stringValue: "error" });
    expect(decode(fieldsOf(REQ)!["error"] as never)).toEqual({ code: "invalid", message: `"mode" must be the catalog's mode id` });
    expect(events.at(-1)).toMatchObject({ type: "bridge.request_invalid" });
    docs.clear();
    open({ route: "harness", body: body() });
    await requests.poll();
    expect(decode(fieldsOf(REQ)!["error"] as never)).toEqual({ code: "invalid", message: `a request's "route" must be "seat"` });
  });

  it("asks nothing while the owner's Chrome is not running, or the bridge is not paired", async () => {
    open();
    const closed = await listening({ chrome: false });
    queries = 0;
    await closed.requests.poll();
    expect(queries).toBe(0);
    expect(closed.asked).toEqual([]);
    const unpaired = new SeatRequests({ session: () => null, taking: () => true, chromeRunning: async () => true, turn: async () => ANSWER, record: () => {} });
    await unpaired.poll();
    expect(queries).toBe(0);
  });

  const several = (sites: string[]) => ({ route: "seat", body: { mode: "chat", input: [{ role: "user", content: "Say OK." }], step: "respond", deadline_ms: NOW + 600_000, candidates: sites.map((site) => ({ site, sub: "Plus", model: "default" })) } });

  it("card P1c: a request naming several sites is taken by a node holding at least one, which considers only the sites it holds, in the request's order", async () => {
    // This node holds claude.ai and gemini; chatgpt.com is another's. The first named site is gemini's: taken at once, with chatgpt.com left out.
    open(several(["gemini.google.com", "chatgpt.com", "claude.ai"]));
    const first = await listening({ elsewhere: (site) => site === "chatgpt.com" });
    await first.requests.poll();
    expect(first.asked).toHaveLength(1);
    expect(first.asked[0]!.site).toBe("gemini.google.com");
    expect(first.asked[0]!.candidates?.map((c) => c.site)).toEqual(["gemini.google.com", "claude.ai"]);
  });

  it("card P1c: a node that does not hold the first site named waits 20 s (from its first look) before it takes the request for the sites it does hold", async () => {
    open(several(["chatgpt.com", "claude.ai"]));
    const later = { ms: 0 };
    const second = await listening({ elsewhere: (site) => site !== "claude.ai", later });
    await second.requests.poll();
    expect(second.asked).toEqual([]);
    expect(fieldsOf(REQ)!["status"]).toEqual({ stringValue: "open" });
    later.ms = 19_000;
    await second.requests.poll();
    expect(second.asked).toEqual([]);
    later.ms = 20_000;
    await second.requests.poll();
    expect(second.asked).toHaveLength(1);
    expect(second.asked[0]!.site).toBe("claude.ai");
    expect(second.asked[0]!.candidates?.map((c) => c.site)).toEqual(["claude.ai"]);
  });

  it("card P1c: a request whose every named site is another node's is left open however long it waits, and one that names a single site waits for no one", async () => {
    open(several(["chatgpt.com", "gemini.google.com"]));
    const later = { ms: 0 };
    const none = await listening({ elsewhere: (site) => site !== "claude.ai", later });
    later.ms = 120_000;
    await none.requests.poll();
    expect(none.asked).toEqual([]);
    docs.clear();
    open();
    const one = await listening({ elsewhere: (site) => site !== "claude.ai", later: { ms: 0 } });
    await one.requests.poll();
    expect(one.asked).toHaveLength(1);
  });

  it("card P1c: sites that went to another node between the look and the take: nothing is sent, the answer is `unavailable`, kind `elsewhere`, `sent: false`, with `retry` only where a live peer holds one", async () => {
    // A dry run counts how many times the sites are asked before the take; the real one answers "elsewhere" from the next ask on.
    let asks = 0;
    open(several(["chatgpt.com", "claude.ai"]));
    const dry = await listening({ elsewhere: () => (asks++, false) });
    await dry.requests.poll();
    const before = asks - 2; // the two asks of the candidates, made after the take
    for (const peer of [true, false]) {
      docs.clear();
      open(several(["chatgpt.com", "claude.ai"]));
      let n = 0;
      const gone = await listening({ elsewhere: () => n++ >= before, peerHolds: () => peer });
      await gone.requests.poll();
      expect(gone.asked).toEqual([]);
      const error = (fieldsOf(REQ)!["error"] as { mapValue: { fields: Record<string, any> } }).mapValue.fields;
      expect(fieldsOf(REQ)!["status"]).toEqual({ stringValue: "error" });
      expect(error["code"]).toEqual({ stringValue: "unavailable" });
      const detail = error["detail"].mapValue.fields;
      expect(detail["kind"]).toEqual({ stringValue: "elsewhere" });
      expect(detail["sent"]).toEqual({ booleanValue: false });
      if (peer) expect(error["retry"]).toEqual({ booleanValue: true });
      else expect(error).not.toHaveProperty("retry");
    }
  });

  it("card P1c: a long-run check names no site and is taken by the node it is addressed to, whichever sites that node holds", async () => {
    open({ route: "seat", body: { check: { run: "0123456789abcdef01234567" } } });
    const holder = await listening({ elsewhere: (site) => site !== "claude.ai" });
    await holder.requests.poll();
    expect(holder.asked).toHaveLength(1);
    expect(holder.asked[0]!.check).toMatchObject({ run: "0123456789abcdef01234567" });
  });

  it("card V4: with every site another node's nothing is asked, whatever Chrome runs; with one of them this node's, only a request that names it is taken", async () => {
    open();
    const none = await listening({ elsewhere: () => true });
    queries = 0;
    await none.requests.poll();
    expect(queries).toBe(0);
    expect(none.asked).toEqual([]);
    // Another site is this node's: the claude.ai request is left open, untouched.
    const other = await listening({ elsewhere: (site) => site !== "chatgpt.com" });
    await other.requests.poll();
    expect(other.asked).toEqual([]);
    expect(fieldsOf(REQ)!["status"]).toEqual({ stringValue: "open" });
    // One that names no site at all is not guessed at either.
    docs.clear();
    open({ route: "seat", body: { mode: "chat" } });
    await other.requests.poll();
    expect(fieldsOf(REQ)!["status"]).toEqual({ stringValue: "open" });
    docs.clear();
    open();
    const ours = await listening({ elsewhere: (site) => site !== "claude.ai" });
    await ours.requests.poll();
    expect(ours.asked).toHaveLength(1);
  });

  it("card V4: a request's sites are its own and its candidates'", () => {
    expect(sitesNamed({ body: { site: "claude.ai" } })).toEqual(["claude.ai"]);
    expect(sitesNamed({ body: { candidates: [{ site: "chatgpt.com" }, { site: "gemini.google.com" }, null, { site: "codex" }] } })).toEqual(["chatgpt.com", "gemini.google.com"]);
    for (const body of [undefined, null, "x", {}, { candidates: "x" }]) expect(sitesNamed({ body })).toEqual([]);
  });

  it("asks nothing while seats.bridge.take_requests is false, the default (card t1-5)", async () => {
    open();
    expect(seatsSchema.parse({ bridge: { project_id: "bloomwinnow", api_key: KEY } }).bridge!.take_requests).toBe(false);
    const off = await listening({ taking: false });
    queries = 0;
    await off.requests.poll();
    expect(queries).toBe(0);
    expect(off.asked).toEqual([]);
    expect(fieldsOf(REQ)!["status"]).toEqual({ stringValue: "open" });
  });

  it("leaves a request that changed between the query and the take", async () => {
    open();
    const { requests, asked, events } = await listening();
    staleQuery = true;
    await requests.poll();
    expect(asked).toEqual([]);
    expect(fieldsOf(REQ)!["status"]).toEqual({ stringValue: "open" });
    expect(events.at(-1)).toMatchObject({ type: "bridge.request_skipped" });
  });

  it("stops the turn when bloomwinnow cancels the request, and writes nothing more", async () => {
    open();
    let sawCancelled: boolean | null = null;
    const { requests, events } = await listening({
      turn: async (request, tick) => {
        fieldsOf(REQ)!["status"] = { stringValue: "cancelled" };
        await tick();
        sawCancelled = request.cancelled!();
        return { ok: false, turnId: 7, error: "cancelled", detail: "the request was cancelled or expired; the turn stopped there", message: "chatgpt.com: the request was cancelled or expired; the turn stopped there.", trace: [] };
      },
    });
    await requests.poll();
    expect(sawCancelled).toBe(true);
    expect(fieldsOf(REQ)!["status"]).toEqual({ stringValue: "cancelled" });
    expect(writes.filter((w) => w.path === REQ)).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: "bridge.request_closed" });
  });

  // Card EA1 (contract §5.9): `done` goes out as soon as the answer is read; the page is put back after, and nothing is taken until the runner is free.
  describe("an answer written before the page is put back (card EA1)", () => {
    const REQ2 = `users/${OWNER}/bridge/v1/requests/req2`;
    const openSecond = () => docs.set(REQ2, { fields: { ...(encode({ route: "seat", body: body() }) as { mapValue: { fields: Record<string, unknown> } }).mapValue.fields, status: { stringValue: "open" } }, updateTime: "t0" });

    it("leaves a next request open while the page is being put back, neither taken nor refused busy, and takes it once the runner is free", async () => {
      open();
      let back = false;
      const { requests, asked } = await listening({ puttingBack: () => back, turn: async () => ((back = true), ANSWER) });
      await requests.poll();
      expect(fieldsOf(REQ)!["status"]).toEqual({ stringValue: "done" });
      openSecond();
      await requests.poll();
      await requests.poll();
      expect(asked.map((r) => r.requestId)).toEqual(["req1"]);
      expect(fieldsOf(REQ2)!["status"]).toEqual({ stringValue: "open" });
      expect(writes.filter((w) => w.path === REQ2)).toHaveLength(0);
      back = false;
      await requests.poll();
      expect(asked.map((r) => r.requestId)).toEqual(["req1", "req2"]);
      expect(fieldsOf(REQ2)!["status"]).toEqual({ stringValue: "done" });
    });

    it("writes `done` when the turn answers, with the putting back still under way, and a write that fails is tried again beside it and arrives", async () => {
      open();
      answer403 = 2;
      let back = false;
      const sleeps: number[] = [];
      const { requests, events } = await listening({ sleeps, puttingBack: () => back, turn: async () => ((back = true), ANSWER) });
      await requests.poll();
      // Written on the third try, with the page still not back.
      expect(back).toBe(true);
      expect(sleeps).toEqual([2_000, 5_000]);
      expect(fieldsOf(REQ)!["status"]).toEqual({ stringValue: "done" });
      expect(events.at(-1)).toMatchObject({ type: "bridge.request_done", msg: expect.stringContaining("written on try 3") });
    });

    it("writes nothing of the putting back to the finished request: a later cancel or expiry is never read, and no write follows `done`", async () => {
      open();
      let back = false;
      const { requests, made } = await listening({ puttingBack: () => back, turn: async () => ((back = true), ANSWER) });
      await requests.poll();
      const count = writes.filter((w) => w.path === REQ).length;
      fieldsOf(REQ)!["status"] = { stringValue: "cancelled" };
      await made.tick();
      await requests.poll();
      expect(writes.filter((w) => w.path === REQ)).toHaveLength(count);
    });

    it("a cancel before `done` wins: nothing is written, whatever the turn answered", async () => {
      open();
      let back = false;
      const { requests, events } = await listening({
        puttingBack: () => back,
        turn: async (_request, tick) => {
          fieldsOf(REQ)!["status"] = { stringValue: "cancelled" };
          await tick();
          back = true;
          return ANSWER;
        },
      });
      await requests.poll();
      expect(fieldsOf(REQ)!["status"]).toEqual({ stringValue: "cancelled" });
      expect(writes.filter((w) => w.path === REQ)).toHaveLength(1);
      expect(events.at(-1)).toMatchObject({ type: "bridge.request_closed" });
    });
  });

  it("writes a failed turn as error {code, message}, the owner's sentence, and detail.kind where the code has one (card e1)", async () => {
    open();
    const message = "Claude.ai: the model button does not show the selection (Haiku 5.5 Low). Trying again can help.";
    const { requests } = await listening({ turn: async () => ({ ok: false, turnId: 7, error: "selection_not_shown", detail: "the model button does not show the selection (Haiku 5.5 Low)", message, sent: false, trace: [] }) });
    await requests.poll();
    expect(fieldsOf(REQ)!["status"]).toEqual({ stringValue: "error" });
    expect(decode(fieldsOf(REQ)!["error"] as never)).toEqual({ code: "selection_not_shown", message, detail: { sent: false } });
  });

  describe("an answer's images to bloomwinnow's inbox (card a1)", () => {
    const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 3)]);
    const WITH_IMAGE: SeatAnswer = { ...ANSWER, response: { ...ANSWER.response, artifacts: [{ kind: "image", mime: "image/png", bytes: PNG.length, sha256: "cd".repeat(32), name: "image-1.png" }], media: { images: 1, downloads: 1 } }, files: [{ name: "image-1.png", mime: "image/png", data: PNG }] } as SeatAnswer;

    it("uploads each image before done, exactly bloomwinnow's call, and the artifact carries the object's name", async () => {
      open();
      const { requests } = await listening({ uploading: true, turn: async () => WITH_IMAGE });
      await requests.poll();
      expect(uploads).toHaveLength(1);
      expect(uploads[0]).toMatchObject({ name: "bridge-inbox/ownerUID9/req1/1", bucket: "bloomwinnow.appspot.com", type: "image/png", bytes: PNG.length, query: ["name"] });
      expect(uploads[0]!.auth).toMatch(/^Firebase /);
      const response = decode(fieldsOf(REQ)!["response"] as never) as { artifacts: unknown[]; media: unknown };
      expect(response.artifacts).toEqual([{ kind: "image", mime: "image/png", bytes: PNG.length, sha256: "cd".repeat(32), name: "image-1.png", path: "bridge-inbox/ownerUID9/req1/1" }]);
      expect(response.media).toEqual({ images: 1, downloads: 1 });
      expect(JSON.stringify(fieldsOf(REQ))).not.toContain("files");
    });

    it("leaves an image that could not be uploaded out, said as service and status only", async () => {
      open();
      storage403 = true;
      const { requests, events } = await listening({ uploading: true, turn: async () => WITH_IMAGE });
      await requests.poll();
      expect((decode(fieldsOf(REQ)!["response"] as never) as { artifacts: unknown[] }).artifacts).toEqual([]);
      const said = events.find((e) => e.type === "bridge.error")!.msg;
      expect(said).toBe("a file could not be uploaded: storage: 403");
      expect(said).not.toContain("bridge-inbox");
    });
  });

  it("writes detail.kind beside the code where the turn gave one (card e1)", async () => {
    open();
    const { requests } = await listening({ turn: async () => ({ ok: false, turnId: 7, error: "unavailable", detail: "the owner's Chrome is not open, or not connected", kind: "chrome_closed", message: "x", trace: [] }) });
    await requests.poll();
    expect(decode(fieldsOf(REQ)!["error"] as never)).toEqual({ code: "unavailable", message: "x", detail: { kind: "chrome_closed", sent: true } });
  });

  it("marks its requests as the bridge's, so they wait for a busy runner, and writes retryAfter beside a busy refusal (card b1)", async () => {
    open();
    const seen: SeatTurnRequest[] = [];
    const { requests } = await listening({ turn: async (request: SeatTurnRequest) => (seen.push(request), { ok: false, turnId: null, error: "rate_limited", detail: "a seat turn is already running", kind: "busy", message: "z", retry: true, retryAfter: 95, trace: [] }) });
    await requests.poll();
    expect(seen[0]!.fromBridge).toBe(true);
    expect(decode(fieldsOf(REQ)!["error"] as never)).toEqual({ code: "rate_limited", message: "z", detail: { kind: "busy", sent: true, retryAfter: 95 }, retry: true });
  });

  it("writes retry beside the code where the turn gave it (plan ac7c646)", async () => {
    open();
    const { requests } = await listening({ turn: async () => ({ ok: false, turnId: 7, error: "rate_limited", detail: "a seat turn is already running", kind: "busy", message: "y", retry: true, trace: [] }) });
    await requests.poll();
    expect(decode(fieldsOf(REQ)!["error"] as never)).toEqual({ code: "rate_limited", message: "y", detail: { kind: "busy", sent: true }, retry: true });
  });
});

describe("a refused heartbeat: the pairing read at once (card t1, commit 4)", () => {
  async function pairedNow() {
    const made = bridge({ now: () => Date.parse("2026-11-11T20:30:00Z") });
    await made.b.pair();
    paired = true;
    await made.tick();
    return made;
  }

  it("is lost when bridges/{uid} is gone: the file kept as .lost, the row raised, the bridge stopped", async () => {
    const { b, tick, lost, events, file } = await pairedNow();
    heartbeat403 = true;
    paired = false;
    await tick();
    expect(b.status().state).toBe("lost");
    expect(readIdentity(file)).toBeNull();
    expect(readIdentity(`${file}.lost`)).toMatchObject({ uid: UID });
    expect(lost.at(-1)).toContain("pair again");
    expect(events.at(-1)).toMatchObject({ type: "bridge.lost" });
    expect(b.session()).toBeNull();
  });

  it("stays paired when bridges/{uid} is still there, and says the refusal", async () => {
    const { b, tick, events } = await pairedNow();
    heartbeat403 = true;
    await tick();
    expect(b.status().state).toBe("paired");
    expect(events.at(-1)).toMatchObject({ type: "bridge.error", msg: "firestore: 403 PERMISSION_DENIED" });
  });
});

describe("the bridge's state for the owner's page (card t1-5)", () => {
  it("says whether requests are asked for, and the day's seat turns against the budget", () => {
    const config = seatsSchema.parse({ bridge: { project_id: "bloomwinnow", api_key: KEY, take_requests: true } }).bridge!;
    const b = new Bridge({ config: () => config, file: join(dir, "bridge-auth.json"), record: () => {}, noteLost: () => {}, turnsToday: () => ({ count: 4, budget: 30 }) });
    expect(b.status()).toMatchObject({ takingRequests: true, turnsToday: { count: 4, budget: 30 } });
  });
});

describe("the heartbeat says whether requests are taken, and the day's budget (card h1)", () => {
  const HEARTBEAT = "users/ownerUID9/bridge/v1/status/heartbeat";
  const beat = () => (writes.filter((w) => w.path === HEARTBEAT).at(-1)?.body as { fields: Record<string, unknown> }).fields;
  async function beating(opts: Parameters<typeof bridge>[0]) {
    const made = bridge({ now: () => Date.parse("2026-11-11T21:50:00Z"), ...opts });
    await made.b.pair();
    paired = true;
    await made.tick();
    return made;
  }

  it("says taking false with the switch off, and the budget", async () => {
    await beating({ taking: false });
    expect(beat()["taking"]).toEqual({ booleanValue: false });
    expect(decode(beat()["budget"] as never)).toEqual({ used: 13, limit: 30 });
  });

  it("says taking true with the switch on and the owner's Chrome running; false with Chrome closed", async () => {
    await beating({ taking: true });
    expect(beat()["taking"]).toEqual({ booleanValue: true });
    writes.length = 0;
    await beating({ taking: true, chrome: false });
    expect(beat()["taking"]).toEqual({ booleanValue: false });
  });

  // Card h2 (plan c0658b7): while the driver cannot run, nothing is asked for, and the heartbeat says why and until when.
  it("says taking false and the driver's state while it cannot run", async () => {
    await beating({ taking: true, driver: { ok: false, why: "allowance", until: "2026-11-11T22:20:00.000Z" } });
    expect(beat()["taking"]).toEqual({ booleanValue: false });
    expect(decode(beat()["driver"] as never)).toEqual({ ok: false, why: "allowance", until: "2026-11-11T22:20:00.000Z" });
    writes.length = 0;
    await beating({ taking: true, driver: { ok: true } });
    expect(beat()["taking"]).toEqual({ booleanValue: true });
    expect(decode(beat()["driver"] as never)).toEqual({ ok: true });
  });

  // Contract gemini-by-code §2.
  it("says what onebrowser's own code can take beside the driver, whatever the driver's state, and nothing of it where the daemon gives none", async () => {
    const code = (running: boolean) => codeHeartbeat({ codeOk: () => true }, running);
    const state = (ok: boolean) => ({ "gemini.google.com": { ok, modes: ["chat"], maxChars: 30_000, named: true }, "chatgpt.com": { ok, modes: ["chat"], maxChars: 9_000, named: false }, "claude.ai": { ok, modes: ["chat"], maxChars: 3_000, named: true } });
    await beating({ taking: true, driver: { ok: false, why: "signed_out" }, code });
    expect(decode(beat()["code"] as never)).toEqual(state(true));
    expect(beat()["taking"]).toEqual({ booleanValue: false });
    writes.length = 0;
    await beating({ taking: true, chrome: false, driver: { ok: true }, code });
    expect(decode(beat()["code"] as never)).toEqual(state(false));
    writes.length = 0;
    await beating({ taking: true, driver: { ok: true } });
    expect(beat()).not.toHaveProperty("code");
  });

  // Card P1c (bloomwinnow's answer, 23 December): a standby that could take a site over says taking true, its driver ok, and the sites drivable false;
  // bloomwinnow closes an untaken web request after 90 s when nobody says taking, and a hold needs up to 117 s to pass.
  it("a standby that holds no site says taking true, its driver ok and every site drivable false, in its own node's heartbeat; what makes taking false is the switch, Chrome, the driver, or a node with no web seats", async () => {
    helloNode = "echo";
    const mine = "users/ownerUID9/bridge/v1/nodes/linuxbox/status/heartbeat";
    const own = () => (writes.filter((w) => w.path === mine).at(-1)?.body as { fields: Record<string, unknown> } | undefined)?.fields;
    await beating({ node: "linuxbox", taking: true, driver: { ok: true }, catalogs: [] });
    const standby = own()!;
    expect(standby["taking"]).toEqual({ booleanValue: true });
    expect(decode(standby["driver"] as never)).toEqual({ ok: true });
    const seats = (decode(standby["seats"] as never) as { site: string; drivable: boolean }[]).map((v) => [v.site, v.drivable]);
    expect(seats).toEqual([["chatgpt.com", false], ["gemini.google.com", false], ["claude.ai", false]]);
    for (const [why, opts, taking] of [
      ["the switch off", { taking: false, driver: { ok: true } }, false],
      ["Chrome not running", { taking: true, chrome: false, driver: { ok: true } }, false],
      ["the driver refused", { taking: true, driver: { ok: false, why: "signed_out" } }, false],
    ] as const) {
      writes.length = 0;
      await beating({ node: "linuxbox", catalogs: [], ...opts } as never);
      expect(own()!["taking"], why).toEqual({ booleanValue: taking });
    }
    // A node whose seats block has no web seats says the switch alone and lists no site (`seats` is empty): it cannot be named for one.
    writes.length = 0;
    await beating({ node: "linuxbox", taking: true, webSeats: false });
    expect(own()!["taking"]).toEqual({ booleanValue: true });
    expect(decode(own()!["seats"] as never)).toEqual([]);
  });

  it("stays taking at the budget's end, which answers rate_limited, and says the budget spent", async () => {
    await beating({ taking: true, today: { count: 30, budget: 30 } });
    expect(beat()["taking"]).toEqual({ booleanValue: true });
    expect(decode(beat()["budget"] as never)).toEqual({ used: 30, limit: 30 });
  });

  it("leaves budget out where the seats block gives none", async () => {
    await beating({ taking: false, today: null });
    expect(beat()["budget"]).toBeUndefined();
  });
});

describe("program surfaces on the heartbeat and the catalog (plan 09565ab, contract §12)", () => {
  const HEARTBEAT = "users/ownerUID9/bridge/v1/status/heartbeat";
  const beat = () => (writes.filter((w) => w.path === HEARTBEAT).at(-1)?.body as { fields: Record<string, unknown> }).fields;
  const doc = (readAt: string, parallel = 2) => ({ site: "codex", kind: "program", provider: "openai", readAt, models: [{ id: "gpt-6-luna", label: "GPT-6 Luna", efforts: ["low", "max"] }], efforts: ["low", "max"], tools: [{ label: "web search", does: "searches" }], permissions: ["read-only", "bypass"], levels: {}, parallel });
  const SURFACES = { "claude-code": { driver: { ok: false, why: "signed_out" }, allowance: { out: true, until: "2026-11-11T22:20:00.000Z" } }, codex: { driver: { ok: true }, allowance: { out: false } } };

  async function beating(opts: Parameters<typeof bridge>[0]) {
    const made = bridge({ now: () => Date.parse("2026-11-11T21:50:00Z"), ...opts });
    await made.b.pair();
    paired = true;
    await made.tick();
    return made;
  }

  it("writes the per-surface map beside the Chrome driver's own, which it leaves alone", async () => {
    await beating({ taking: true, driver: { ok: true }, programs: { heartbeat: () => SURFACES, catalogs: () => [] } });
    expect(decode(beat()["surfaces"] as never)).toEqual(SURFACES);
    expect(decode(beat()["driver"] as never)).toEqual({ ok: true });
    expect(beat()["taking"]).toEqual({ booleanValue: true });
  });

  it("writes the concurrency limits, each with its basis and, where measured, when (card K1, contract program-seats §28); none when nothing supplies them", async () => {
    await beating({ taking: true });
    expect(beat()["limits"]).toBeUndefined();
    let total: { value: number; basis: "measured" | "declared"; measuredAt?: string } = { value: 3, basis: "declared" };
    const made = await beating({ taking: true, concurrency: () => ({ webTotal: { value: 1, basis: "structural" }, programTotal: total, downloadTotal: { value: 1, basis: "rule" } }) });
    expect(decode(beat()["limits"] as never)).toEqual({ webTotal: { value: 1, basis: "structural" }, programTotal: { value: 3, basis: "declared" }, downloadTotal: { value: 1, basis: "rule" } });
    // Read at every beat: a config change shows at the next one.
    total = { value: 5, basis: "measured", measuredAt: "2026-12-19T10:00:00Z" };
    await made.tick();
    expect(decode(beat()["limits"] as never)).toMatchObject({ programTotal: { value: 5, basis: "measured", measuredAt: "2026-12-19T10:00:00Z" } });
  });

  it("writes the three web sites beside the programs', keyed by the full site string, as one whole map with no field path (front door card F3)", async () => {
    const WEB = { "chatgpt.com": { driver: { ok: true }, allowance: { out: false } }, "claude.ai": { driver: { ok: false, why: "asleep" }, allowance: { out: false } } };
    let seen: { running: boolean; now: number } | null = null;
    await beating({ taking: true, programs: { heartbeat: () => SURFACES, catalogs: () => [] }, webSurfaces: (running, now) => ((seen = { running, now }), WEB) });
    expect(decode(beat()["surfaces"] as never)).toEqual({ ...SURFACES, ...WEB });
    expect(seen).toEqual({ running: true, now: Date.parse("2026-11-11T21:50:00Z") });
    const heartbeats = writes.filter((w) => w.path === HEARTBEAT);
    // The heartbeat document is written whole: no update mask, so no key with a dot is read as a path to split into nested maps.
    expect(heartbeats.at(-1)!.query).not.toContain("updateMask");
    const fields = ((beat()["surfaces"] as { mapValue: { fields: Record<string, unknown> } }).mapValue.fields);
    expect(Object.keys(fields)).toContain("chatgpt.com");
    expect(fields["chatgpt"]).toBeUndefined();
  });

  it("writes web surfaces alone while programs are off", async () => {
    writes.length = 0;
    await beating({ taking: true, webSurfaces: () => ({ "gemini.google.com": { driver: { ok: true }, allowance: { out: false } } }) });
    expect(Object.keys(decode(beat()["surfaces"] as never) as object)).toEqual(["gemini.google.com"]);
  });

  it("writes no surfaces key while programs are off", async () => {
    await beating({ taking: true });
    expect(beat()["surfaces"]).toBeUndefined();
    writes.length = 0;
    await beating({ taking: true, programs: { heartbeat: () => ({}), catalogs: () => [] } });
    expect(beat()["surfaces"]).toBeUndefined();
  });

  it("writes a surface's catalog to catalog/{surface id} with readAt as a timestamp, once while it is unchanged", async () => {
    const made = await beating({ programs: { heartbeat: () => ({}), catalogs: () => [doc("2026-11-11T21:49:00.000Z")] } });
    const pushes = () => writes.filter((w) => w.path === "users/ownerUID9/bridge/v1/catalog/codex");
    expect(pushes()).toHaveLength(1);
    const fields = pushes()[0]!.body as { fields: Record<string, { timestampValue?: string }> };
    expect(fields.fields["readAt"]).toEqual({ timestampValue: "2026-11-11T21:49:00.000Z" });
    expect(decode({ mapValue: { fields: fields.fields } } as never)).toMatchObject({ site: "codex", kind: "program", provider: "openai", parallel: 2, levels: {}, permissions: ["read-only", "bypass"] });
    await made.tick();
    await made.tick();
    expect(pushes()).toHaveLength(1);
  });

  it("writes it again when its content changes", async () => {
    let parallel = 2;
    const made = await beating({ programs: { heartbeat: () => ({}), catalogs: () => [doc("2026-11-11T21:49:00.000Z", parallel)] } });
    parallel = 1;
    await made.tick();
    expect(writes.filter((w) => w.path === "users/ownerUID9/bridge/v1/catalog/codex")).toHaveLength(2);
  });
});

describe("the payments profile (card P2; plan 7963bcd)", () => {
  const PATH = "users/ownerUID9/bridge/v1/profile/current";
  const pushes = () => writes.filter((w) => w.path === PATH);
  const content = (usable = true) => ({ subscriptions: [{ id: "chatgpt-plus", provider: "openai", plan: "ChatGPT Plus", surfaces: ["codex"], allowance: { out: false, note: "codex: ok" } }], payg: [{ id: "openrouter-1", provider: "openrouter", label: "OpenRouter", fingerprint: "1d6e57ca", shared: true, usable, cap: { perDayUsd: 5, spentTodayUsd: 0 }, verifiedAt: "2026-12-08T14:00:00.000Z" }] });

  async function beating(opts: Parameters<typeof bridge>[0], now: { at: number }) {
    const made = bridge({ ...opts, now: () => now.at });
    await made.b.pair();
    paired = true;
    await made.tick();
    return made;
  }

  it("writes profile/current with readAt as a timestamp, and once while the content stands", async () => {
    const now = { at: Date.parse("2026-12-08T15:00:00Z") };
    const made = await beating({ profile: () => content() }, now);
    expect(pushes()).toHaveLength(1);
    const fields = (pushes()[0]!.body as { fields: Record<string, unknown> }).fields;
    expect(fields["readAt"]).toEqual({ timestampValue: "2026-12-08T15:00:00.000Z" });
    expect(decode({ mapValue: { fields } } as never)).toMatchObject({ payg: [{ id: "openrouter-1", fingerprint: "1d6e57ca", shared: true, cap: { perDayUsd: 5, spentTodayUsd: 0 } }], subscriptions: [{ id: "chatgpt-plus" }] });
    now.at += 60_000;
    await made.tick();
    await made.tick();
    expect(pushes()).toHaveLength(1);
  });

  it("writes it again when the content changes, and at least every 12 hours", async () => {
    const now = { at: Date.parse("2026-12-08T15:00:00Z") };
    let usable = true;
    const made = await beating({ profile: () => content(usable) }, now);
    usable = false;
    now.at += 60_000;
    await made.tick();
    expect(pushes()).toHaveLength(2);
    now.at += 11 * 3_600_000;
    await made.tick();
    expect(pushes()).toHaveLength(2);
    now.at += 61 * 60_000;
    await made.tick();
    expect(pushes()).toHaveLength(3);
  });

  it("writes nothing while publishing is off, and the whole document when it comes on", async () => {
    const now = { at: Date.parse("2026-12-08T15:00:00Z") };
    let on = false;
    const made = await beating({ profile: () => (on ? content() : null) }, now);
    expect(pushes()).toHaveLength(0);
    on = true;
    await made.tick();
    expect(pushes()).toHaveLength(1);
  });

  it("counts a refused write with its status and no body, tries again after ten minutes, and leaves the heartbeat alone", async () => {
    const now = { at: Date.parse("2026-12-08T15:00:00Z") };
    profile403 = true;
    const made = await beating({ profile: () => content() }, now);
    expect(pushes()).toHaveLength(1);
    const refused = () => made.events.filter((e) => e.type === "payments.profile_refused");
    expect(refused()).toHaveLength(1);
    expect(refused()[0]!.msg).toMatch(/status 403/);
    expect(refused()[0]!.msg).not.toMatch(/PERMISSION|fingerprint|openrouter/);
    expect(writes.filter((w) => w.path.endsWith("/status/heartbeat")).length).toBeGreaterThan(0);
    now.at += 60_000;
    await made.tick();
    expect(pushes()).toHaveLength(1);
    profile403 = false;
    now.at += 10 * 60_000;
    await made.tick();
    expect(pushes()).toHaveLength(2);
    expect(refused()).toHaveLength(1);
  });
});

describe("the sealed copies' pass (card P3)", () => {
  it("is handed the paired documents' client and the owner on each heartbeat, and a refusal inside it never stops the heartbeat", async () => {
    const now = { at: Date.parse("2026-12-09T01:00:00Z") };
    const seen: { owner: string; hasDelete: boolean; hasGet: boolean }[] = [];
    const made = bridge({
      now: () => now.at,
      seal: {
        pass: async (client, owner) => {
          seen.push({ owner, hasDelete: typeof client.delete === "function", hasGet: typeof client.get === "function" });
          throw new Error("a pass that fails");
        },
      },
    });
    await made.b.pair();
    paired = true;
    await made.tick();
    now.at += 30_000;
    await made.tick();
    expect(seen).toEqual([
      { owner: "ownerUID9", hasDelete: true, hasGet: true },
      { owner: "ownerUID9", hasDelete: true, hasGet: true },
    ]);
    expect(writes.filter((w) => w.path.endsWith("/status/heartbeat")).length).toBeGreaterThanOrEqual(2);
    expect(made.events.filter((e) => e.type === "bridge.error")).toEqual([]);
  });

  it("is not called while the bridge is unpaired", async () => {
    let calls = 0;
    const made = bridge({ seal: { pass: async () => void calls++ } });
    await made.tick();
    expect(calls).toBe(0);
  });
});

describe("the spend reports' pass (card P4)", () => {
  it("is handed a client that can read the collection from a time, and the owner, on each heartbeat; a refusal inside it never stops the heartbeat", async () => {
    const now = { at: Date.parse("2026-12-09T01:00:00Z") };
    const seen: { owner: string; hasSince: boolean }[] = [];
    const made = bridge({
      now: () => now.at,
      spend: {
        pass: async (client, owner) => {
          seen.push({ owner, hasSince: typeof client.since === "function" });
          throw new Error("a pass that fails");
        },
      },
    });
    await made.b.pair();
    paired = true;
    await made.tick();
    now.at += 30_000;
    await made.tick();
    expect(seen).toEqual([
      { owner: "ownerUID9", hasSince: true },
      { owner: "ownerUID9", hasSince: true },
    ]);
    expect(made.events.filter((e) => e.type === "bridge.error")).toEqual([]);
  });

  it("is not called while the bridge is unpaired", async () => {
    let calls = 0;
    const made = bridge({ spend: { pass: async () => void calls++ } });
    await made.tick();
    expect(calls).toBe(0);
  });
});

describe("the node's own documents beside the old paths (card N1, contract multi-node §10.2)", () => {
  const PROGRAM = { site: "codex", readAt: Date.parse("2026-12-20T17:00:00Z"), parallel: 4 };
  const catalogs = { heartbeat: () => ({}), catalogs: () => [PROGRAM] as never };
  const at = (path: string) => writes.filter((w) => w.path === path);
  const bodyOf = (path: string) => JSON.stringify((at(path).at(-1)?.body as { fields: unknown } | undefined)?.fields ?? null);
  async function beating(opts: Parameters<typeof bridge>[0], now = { at: Date.parse("2026-12-20T17:00:00Z") }) {
    const made = bridge({ now: () => now.at, ...opts });
    await made.b.pair();
    paired = true;
    await made.tick();
    return made;
  }

  it("writes the heartbeat and each program catalog under nodes/{node}/, the same content, after the old paths", async () => {
    await beating({ node: "mini", programs: catalogs, taking: true });
    const old = "users/ownerUID9/bridge/v1/status/heartbeat";
    const mine = "users/ownerUID9/bridge/v1/nodes/mini/status/heartbeat";
    expect(at(mine)).toHaveLength(1);
    expect(bodyOf(mine)).toBe(bodyOf(old));
    expect(writes.findIndex((w) => w.path === old)).toBeLessThan(writes.findIndex((w) => w.path === mine));
    expect(bodyOf("users/ownerUID9/bridge/v1/nodes/mini/catalog/codex")).toBe(bodyOf("users/ownerUID9/bridge/v1/catalog/codex"));
    expect(at("users/ownerUID9/bridge/v1/catalog/codex")).toHaveLength(1);
  });

  it("writes none when no node is named, as before", async () => {
    await beating({ programs: catalogs });
    expect(writes.filter((w) => w.path.includes("/nodes/"))).toHaveLength(0);
  });

  it("counts a refused per-node write, says it once, writes the old paths as before, and tries again after ten minutes", async () => {
    node403 = true;
    const now = { at: Date.parse("2026-12-20T17:00:00Z") };
    const made = await beating({ node: "mini", programs: catalogs }, now);
    const said = () => made.events.filter((e) => e.type === "bridge.node_write_refused");
    expect(said()).toHaveLength(1);
    expect(said()[0]!.msg).toMatch(/status 403/);
    expect(said()[0]!.msg).not.toMatch(/PERMISSION/);
    expect(made.b.nodeWritesRefused).toBe(1);
    expect(at("users/ownerUID9/bridge/v1/status/heartbeat")).toHaveLength(1);
    expect(at("users/ownerUID9/bridge/v1/catalog/codex")).toHaveLength(1);
    // The next beat, a minute on: the old paths again, the node's own not tried inside its wait, and still said once.
    now.at += 60_000;
    await made.tick();
    expect(at("users/ownerUID9/bridge/v1/status/heartbeat")).toHaveLength(2);
    // Card SH1: the first beat's node copies are two attempts now, the catalog's (written ahead of the heartbeat, refused, not counted) and the heartbeat's (counted); none inside the wait.
    expect(writes.filter((w) => w.path.includes("/nodes/"))).toHaveLength(2);
    expect(said()).toHaveLength(1);
    // After ten minutes and the rules accepting: written, the heartbeat and the catalog, and said to be accepted.
    node403 = false;
    now.at += 10 * 60_000;
    await made.tick();
    expect(at("users/ownerUID9/bridge/v1/nodes/mini/status/heartbeat")).toHaveLength(2);
    // Card SH1: the refused attempt before the heartbeat and the accepted one after the wait.
    expect(at("users/ownerUID9/bridge/v1/nodes/mini/catalog/codex")).toHaveLength(2);
    expect(made.b.nodeWritesRefused).toBe(0);
    expect(said().map((e) => e.level)).toEqual(["warn", "info"]);
  });
});

describe("a program-only node's bridge, and the whole daemon's, pinned (card N2)", () => {
  const PROGRAM = { site: "codex", readAt: Date.parse("2026-12-20T17:00:00Z"), parallel: 4 };
  const SURFACES = { codex: { drivable: true } };
  const OLD = "users/ownerUID9/bridge/v1";
  const doc = (path: string) => {
    const fields = (writes.filter((w) => w.path === path).at(-1)?.body as { fields: Record<string, never> } | undefined)?.fields;
    return fields ? Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, decode(v)])) : null;
  };
  async function beating(opts: Parameters<typeof bridge>[0]) {
    // These nodes are paired against a server that pairs more than one node and says so (card N4): it echoes the node it was sent.
    helloNode = "echo";
    const made = bridge({ now: () => Date.parse("2026-12-20T17:00:00Z"), ...opts });
    await made.b.pair();
    paired = true;
    await made.tick();
    return made;
  }

  it("writes only under nodes/{node}/, never the single-node paths, and the heartbeat has the one shape: seats [], no driver, budget, busy, webTotal or downloadTotal", async () => {
    const made = await beating({ programOnly: true, node: "box-1", taking: true, chrome: false, programs: { heartbeat: () => SURFACES, catalogs: () => [PROGRAM] as never }, concurrency: () => ({ programTotal: { value: 1, basis: "declared" } }), driver: { ok: false, why: "no" }, today: { count: 3, budget: 30 } });
    expect(writes.filter((w) => w.path.includes("/bridge/v1/") && !w.path.includes("/nodes/") && !w.path.includes("/requests/")).map((w) => w.path)).toEqual([]);
    expect(doc(`${OLD}/nodes/box-1/status/heartbeat`)).toEqual({ lastSeen: "2026-12-20T17:00:00.000Z", version: "0.1.0", build: "abc1234", seats: [], taking: true, surfaces: SURFACES, limits: { programTotal: { value: 1, basis: "declared" } } });
    expect(doc(`${OLD}/nodes/box-1/catalog/codex`)).toMatchObject({ site: "codex", parallel: 4 });
    expect(made.b.status().heartbeatAt).toBe("2026-12-20T17:00:00.000Z");
  });

  it("asks for requests whenever the switch is on and it is paired: no Chrome stands between them", async () => {
    await beating({ programOnly: true, node: "box-1", taking: true, chrome: false });
    expect(doc(`${OLD}/nodes/box-1/status/heartbeat`)!["taking"]).toBe(true);
    writes.length = 0;
    await beating({ programOnly: true, node: "box-1", taking: false });
    expect(doc(`${OLD}/nodes/box-1/status/heartbeat`)!["taking"]).toBe(false);
  });

  it("says a refused node write once, writes nothing at the single-node paths either way, and has no heartbeat time while refused", async () => {
    node403 = true;
    const made = await beating({ programOnly: true, node: "box-1", programs: { heartbeat: () => SURFACES, catalogs: () => [PROGRAM] as never } });
    expect(made.events.filter((e) => e.type === "bridge.node_write_refused")).toHaveLength(1);
    expect(made.b.status().heartbeatAt).toBeNull();
    expect(writes.filter((w) => !w.path.includes("/nodes/") && w.path.includes("/bridge/v1/status"))).toHaveLength(0);
    expect(made.b.status().state).toBe("paired");
  });

  it("leaves the whole daemon's heartbeat and catalog exactly as they were (pinned)", async () => {
    await beating({ node: "mini", taking: true, driver: { ok: true }, programs: { heartbeat: () => SURFACES, catalogs: () => [PROGRAM] as never }, concurrency: () => ({ webTotal: { value: 1, basis: "structural" }, programTotal: { value: 4, basis: "measured", measuredAt: "2026-12-18T18:41:57.203Z" }, downloadTotal: { value: 1, basis: "rule" } }), webSurfaces: () => ({ "claude.ai": { drivable: false } }) });
    const pinned = {
      lastSeen: "2026-12-20T17:00:00.000Z",
      version: "0.1.0",
      build: "abc1234",
      busy: false,
      seats: [
        { site: "chatgpt.com", drivable: false, readAt: null },
        { site: "gemini.google.com", drivable: false, readAt: null },
        { site: "claude.ai", drivable: false, readAt: null },
      ],
      taking: true,
      driver: { ok: true },
      surfaces: { codex: { drivable: true }, "claude.ai": { drivable: false } },
      limits: { webTotal: { value: 1, basis: "structural" }, programTotal: { value: 4, basis: "measured", measuredAt: "2026-12-18T18:41:57.203Z" }, downloadTotal: { value: 1, basis: "rule" } },
      budget: { used: 13, limit: 30 },
    };
    expect(doc(`${OLD}/status/heartbeat`)).toEqual(pinned);
    expect(doc(`${OLD}/nodes/mini/status/heartbeat`)).toEqual(pinned);
    expect(doc(`${OLD}/catalog/codex`)).toEqual({ site: "codex", parallel: 4, readAt: "2026-12-20T17:00:00.000Z" });
    expect(doc(`${OLD}/nodes/mini/catalog/codex`)).toEqual(doc(`${OLD}/catalog/codex`));
  });
});

describe("a full-role node that is not the mini writes only under nodes/{node}/ (card R1b, contract multi-node §10.2, §10.10)", () => {
  const OLD = "users/ownerUID9/bridge/v1";
  const PROGRAM = { site: "codex", readAt: Date.parse("2026-12-20T17:00:00Z"), parallel: 4 };
  const programs = { heartbeat: () => ({ codex: { drivable: true } }), catalogs: () => [PROGRAM] as never };
  const GEMINI: StoredSeatCatalog = {
    site: "gemini.google.com",
    readAt: "2026-11-11T17:16:09.109Z",
    catalog: { site: "gemini.google.com", readAt: "2026-11-11T17:16:09.109Z", plan: "Pro", temporaryChat: { label: "Turn on temporary chat" }, memory: "on", modes: [], levels: {} },
    dropped: { modes: 0, models: 0, effort: 0, tools: 0, plan: 0, temporaryChat: 0 },
    check: { box: true, send: false, modelButton: true, temporaryOn: false },
  };
  const oldPathWrites = () => writes.filter((w) => w.path.startsWith(`${OLD}/`) && !w.path.includes("/nodes/") && !w.path.includes("/requests/")).map((w) => w.path);
  async function run(node: string, extra: Record<string, unknown> = {}) {
    const calls = { seal: 0, spend: 0, profile: 0 };
    helloNode = "echo";
    const made = bridge({
      node,
      now: () => Date.parse("2026-12-20T17:00:00Z"),
      catalogs: [GEMINI],
      taking: true,
      programs,
      profile: () => (calls.profile++, { accounts: [] }),
      seal: { pass: async () => void calls.seal++ },
      spend: { pass: async () => void calls.spend++ },
      ...extra,
    });
    await made.b.pair();
    paired = true;
    await made.tick();
    return { ...made, calls };
  }

  // Card OL1: a node's own address in its own heartbeat copy; a rule that refuses the unknown field costs the address, not the beat.
  describe("the dashboard address in the per-node heartbeat (card OL1)", () => {
    const NODE_DOC = "users/ownerUID9/bridge/v1/nodes/linuxbox/status/heartbeat";
    const ADDRESS = "https://linuxbox.example.test/ui/";
    const extra = { heartbeatExtra: () => ({ dashboardUrl: ADDRESS, programShares: { codex: { running: 0, limit: 1, borrowed: 0 } } }) };
    const bodies = () => writes.filter((w) => w.path === NODE_DOC).map((w) => JSON.stringify(w.body));

    it("is written in the node's own copy and never at the single-node path", async () => {
      await run("linuxbox", extra);
      expect(bodies()).toHaveLength(1);
      expect(bodies()[0]).toContain("dashboardUrl");
      expect(writes.filter((w) => w.path === "users/ownerUID9/bridge/v1/status/heartbeat" && JSON.stringify(w.body).includes("dashboardUrl"))).toHaveLength(0);
    });

    it("is left out after one refusal that names it, at once, said once without the address, and stays out while the beat goes on", async () => {
      refusedKey = "dashboardUrl";
      const pushed: Record<string, unknown>[] = [];
      const made = await run("linuxbox", { ...extra, heartbeatPushed: (written: Record<string, unknown>) => void pushed.push(written) });
      // Two tries in the one beat: with it (refused), then without (accepted).
      expect(bodies()).toHaveLength(2);
      expect(bodies()[0]).toContain("dashboardUrl");
      expect(bodies()[1]).not.toContain("dashboardUrl");
      expect(bodies()[1]).toContain("programShares");
      expect(pushed).toHaveLength(1);
      expect(pushed[0]).not.toHaveProperty("dashboardUrl");
      const said = made.events.filter((e) => e.type === "bridge.dashboard_field_refused");
      expect(said).toHaveLength(1);
      expect(said[0]!.level).toBe("warn");
      expect(JSON.stringify(made.events)).not.toContain("example.test");
      expect(made.b.status().heartbeatAt).toBe("2026-12-20T17:00:00.000Z");
      // The next beats do not carry it and are not refused.
      await made.tick();
      expect(bodies()).toHaveLength(3);
      expect(bodies()[2]).not.toContain("dashboardUrl");
      expect(made.events.filter((e) => e.type === "bridge.dashboard_field_refused")).toHaveLength(1);
      // The beat was accepted without the address, so the per-node write is not "refused" (no count, no line).
      expect(made.events.filter((e) => e.type === "bridge.node_write_refused")).toHaveLength(0);
      expect(made.b.nodeWritesRefused).toBe(0);
    });

    it("takes a 400 for a rule that does not know the key as it takes a 403, and a 500 for neither", async () => {
      refusedKey = "dashboardUrl";
      refusedKeyStatus = 400;
      const made = await run("linuxbox", extra);
      expect(bodies()).toHaveLength(2);
      expect(made.events.filter((e) => e.type === "bridge.dashboard_field_refused")).toHaveLength(1);
      writes.length = 0;
      refusedKeyStatus = 500;
      const other = await run("linuxbox", extra);
      expect(bodies()).toHaveLength(1);
      expect(other.events.filter((e) => e.type === "bridge.dashboard_field_refused")).toHaveLength(0);
      expect(other.events.filter((e) => e.type === "bridge.node_write_refused" && e.level === "warn")).toHaveLength(1);
    });

    it("tries a failing beat once only when the address is already out: no second try of the same document", async () => {
      refusedKey = "dashboardUrl";
      const now = { at: Date.parse("2026-12-20T17:00:00Z") };
      helloNode = "echo";
      const made = bridge({ node: "linuxbox", now: () => now.at, taking: true, programs, ...extra });
      await made.b.pair();
      paired = true;
      await made.tick();
      expect(bodies()).toHaveLength(2);
      node403 = true;
      now.at += 60_000;
      await made.tick();
      expect(bodies()).toHaveLength(3);
      expect(made.events.filter((e) => e.type === "bridge.dashboard_field_refused")).toHaveLength(1);
    });

    it("is not the cause where the document is refused whatever it carries: one retry, no flag, and the next accepted beat carries it again", async () => {
      node403 = true;
      const now = { at: Date.parse("2026-12-20T17:00:00Z") };
      helloNode = "echo";
      const made = bridge({ node: "linuxbox", now: () => now.at, taking: true, programs, ...extra });
      await made.b.pair();
      paired = true;
      await made.tick();
      expect(bodies()).toHaveLength(2);
      expect(made.events.filter((e) => e.type === "bridge.dashboard_field_refused")).toHaveLength(0);
      node403 = false;
      now.at += 10 * 60_000;
      await made.tick();
      expect(bodies()).toHaveLength(3);
      expect(bodies()[2]).toContain("dashboardUrl");
    });

    it("tries nothing more for a refusal that is not about the rules, and for a beat that carries no address", async () => {
      refusedKey = "programShares";
      await run("linuxbox", { heartbeatExtra: () => ({ programShares: { codex: { running: 0, limit: 1, borrowed: 0 } } }) });
      expect(bodies()).toHaveLength(1);
    });
  });

  it("tells the daemon when its own per-node heartbeat was written (card P2: write, then read), after the write and never for a node with no name", async () => {
    const pushed: number[] = [];
    const documents: Record<string, unknown>[] = [];
    const made = await run("linuxbox", { heartbeatExtra: () => ({ programShares: { codex: { running: 0, limit: 1, borrowed: 0 } } }), heartbeatPushed: (written: Record<string, unknown>) => void (documents.push(written), pushed.push(writes.filter((w) => w.path === `${OLD}/nodes/linuxbox/status/heartbeat`).length)) });
    expect(pushed.length).toBeGreaterThanOrEqual(1);
    // It is handed the document that was written, with the fields the beat carried (the figure is tied to that write, not to what a later beat says).
    expect(documents[0]).toMatchObject({ programShares: { codex: { borrowed: 0 } } });
    // The callback came after the heartbeat document was in the writes.
    expect(pushed[0]).toBeGreaterThanOrEqual(1);
    expect(made.b.status().heartbeatAt).toBe("2026-12-20T17:00:00.000Z");
  });

  it("card P2b: beats are one at a time: one asked for while another is out is made once after it, the calls meanwhile share it, and the writes land in the order they were composed", async () => {
    let composed = 0;
    const acknowledged: number[] = [];
    const made = await run("linuxbox", {
      heartbeatExtra: () => ({ programShares: { codex: { running: 0, limit: 1, borrowed: ++composed } } }),
      heartbeatPushed: (written: Record<string, unknown>) => void acknowledged.push((written["programShares"] as { codex: { borrowed: number } }).codex.borrowed),
    });
    const before = composed;
    acknowledged.length = 0;
    heartbeatsOutMax = 0;
    slowHeartbeat = 150;
    const first = made.b.beatNow();
    await new Promise((done) => setTimeout(done, 30));
    // Three asked for while the first write is still out: one more beat, shared by the three.
    const rest = [made.b.beatNow(), made.b.beatNow(), made.b.beatNow()];
    await Promise.all([first, ...rest]);
    expect(composed - before).toBe(2);
    expect(acknowledged).toEqual([before + 1, before + 2]);
    expect(heartbeatsOutMax).toBe(1);
    // And later ones start afresh.
    await made.b.beatNow();
    expect(composed - before).toBe(3);
  });

  it("linuxbox, whole daemon: the heartbeat, the web catalog and the program catalog go under nodes/linuxbox/, and nothing at the single-node paths", async () => {
    const made = await run("linuxbox");
    expect(oldPathWrites()).toEqual([]);
    expect(writes.map((w) => w.path)).toEqual(expect.arrayContaining([`${OLD}/nodes/linuxbox/status/heartbeat`, `${OLD}/nodes/linuxbox/catalog/codex`]));
    // The whole daemon's heartbeat shape (seats, driver, budget) is still the node's own copy.
    const heartbeat = JSON.stringify(writes.find((w) => w.path === `${OLD}/nodes/linuxbox/status/heartbeat`)!.body);
    expect(heartbeat).toContain("seats");
    expect(made.b.status().heartbeatAt).toBe("2026-12-20T17:00:00.000Z");
    await made.b.pushCatalog(GEMINI);
    expect(oldPathWrites()).toEqual([]);
    expect(writes.some((w) => w.path === `${OLD}/nodes/linuxbox/catalog/gemini.google.com`)).toBe(true);
    // The payments documents have no per-node path: the profile, the sealed copies and the spend read are not run.
    expect(made.calls).toEqual({ seal: 0, spend: 0, profile: 0 });
  });

  it("a whole daemon with no web seats (linuxbox with only anon) publishes seats [], none of driver, budget, busy, webTotal or downloadTotal, no web catalog, and the codex catalog with its own parallel (card R1f)", async () => {
    const holdsFields = { holds: { anon: { holder: "linuxbox" } } };
    const made = await run("linuxbox", {
      webSeats: false,
      heartbeatExtra: () => holdsFields,
      driver: { ok: true },
      today: { count: 3, budget: 30 },
      webSurfaces: () => ({ "chatgpt.com": { driver: { ok: true } }, "claude.ai": { driver: { ok: true } } }),
      concurrency: () => ({ webTotal: { value: 1, basis: "structural" }, programTotal: { value: 1, basis: "declared" }, downloadTotal: { value: 1, basis: "rule" } }) as never,
    });
    expect(oldPathWrites()).toEqual([]);
    const fields = (path: string) => {
      const body = (writes.filter((w) => w.path === path).at(-1)?.body as { fields: Record<string, never> } | undefined)?.fields;
      return body ? Object.fromEntries(Object.entries(body).map(([k, v]) => [k, decode(v)])) : null;
    };
    const heartbeat = fields(`${OLD}/nodes/linuxbox/status/heartbeat`)!;
    expect(heartbeat["seats"]).toEqual([]);
    for (const key of ["driver", "budget", "busy", "webTotal", "downloadTotal"]) expect(heartbeat).not.toHaveProperty(key);
    expect(heartbeat["surfaces"]).toEqual({ codex: { drivable: true } });
    expect(heartbeat["limits"]).toEqual({ programTotal: { value: 1, basis: "declared" } });
    expect(heartbeat["holds"]).toEqual(holdsFields.holds);
    expect(heartbeat["taking"]).toBe(true);
    // The program catalog is its own share; a web catalog is neither pushed at a beat nor when a reading stores one.
    expect(fields(`${OLD}/nodes/linuxbox/catalog/codex`)).toMatchObject({ site: "codex", parallel: 4 });
    await made.b.pushCatalog(GEMINI);
    await made.tick();
    expect(writes.filter((w) => w.path.includes("/catalog/") && !w.path.endsWith("/catalog/codex"))).toEqual([]);
    expect(oldPathWrites()).toEqual([]);
    expect(made.b.status().heartbeatAt).toBe("2026-12-20T17:00:00.000Z");
  });

  it("which daemons have web seats: the mini and an unnamed one always; another node unless its seats block says it reads no sites (card R1f)", () => {
    expect(hasWebSeats("mini", { scheduled_readings: false })).toBe(true);
    expect(hasWebSeats(undefined, { scheduled_readings: false })).toBe(true);
    expect(hasWebSeats("mini", undefined)).toBe(true);
    expect(hasWebSeats("linuxbox", { scheduled_readings: false })).toBe(false);
    expect(hasWebSeats("linuxbox", { scheduled_readings: true })).toBe(true);
    expect(hasWebSeats("linuxbox", {})).toBe(true);
  });

  it("the same node with web seats, and the mini whatever its seats say, keep the whole heartbeat (card R1f)", async () => {
    await run("linuxbox", { webSeats: true, driver: { ok: true } });
    const seats = (writes.find((w) => w.path === `${OLD}/nodes/linuxbox/status/heartbeat`)!.body as { fields: Record<string, { arrayValue: { values: unknown[] } }> }).fields["seats"]!.arrayValue.values;
    expect(seats).toHaveLength(3);
    writes.length = 0;
    await run("mini", { driver: { ok: true } });
    expect(writes.some((w) => w.path === `${OLD}/status/heartbeat`)).toBe(true);
  });

  it("a refused node write says so once and stops nothing else: still no single-node write, state paired", async () => {
    node403 = true;
    const made = await run("linuxbox");
    expect(oldPathWrites()).toEqual([]);
    expect(made.events.filter((e) => e.type === "bridge.node_write_refused")).toHaveLength(1);
    expect(made.b.status().heartbeatAt).toBeNull();
    expect(made.b.status().state).toBe("paired");
  });

  it("the mini is unchanged: the single-node heartbeat, the catalogs and the profile, then its own copies, and the payments passes run", async () => {
    const made = await run("mini");
    expect(oldPathWrites()).toEqual(expect.arrayContaining([`${OLD}/status/heartbeat`, `${OLD}/catalog/codex`, `${OLD}/profile/current`]));
    expect(writes.some((w) => w.path === `${OLD}/nodes/mini/status/heartbeat`)).toBe(true);
    expect(made.calls.profile).toBe(1);
    expect(made.calls.seal).toBe(1);
    expect(made.calls.spend).toBe(1);
  });

  it("no node name (the old single-node daemon) writes the single-node paths as it always did", async () => {
    const calls = { seal: 0 };
    const made = bridge({ now: () => Date.parse("2026-12-20T17:00:00Z"), programs, seal: { pass: async () => void calls.seal++ } });
    await made.b.pair();
    paired = true;
    await made.tick();
    expect(oldPathWrites()).toEqual(expect.arrayContaining([`${OLD}/status/heartbeat`, `${OLD}/catalog/codex`]));
    expect(calls.seal).toBe(1);
  });
});

describe("the account's figure on the old catalog, the node's share on its own (card N2, contract multi-node §10.10)", () => {
  const SHARE = { site: "codex", readAt: Date.parse("2026-12-20T17:00:00Z"), parallel: 2, parallelBasis: "measured", parallelMeasuredAt: "2026-12-18T18:41:57.203Z" };
  const OLD = "users/ownerUID9/bridge/v1";
  const doc = (path: string) => {
    const fields = (writes.filter((w) => w.path === path).at(-1)?.body as { fields: Record<string, never> } | undefined)?.fields;
    return fields ? Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, decode(v)])) : null;
  };
  async function beating(opts: Parameters<typeof bridge>[0]) {
    const made = bridge({ now: () => Date.parse("2026-12-20T17:00:00Z"), ...opts });
    await made.b.pair();
    paired = true;
    await made.tick();
    return made;
  }

  it("states parallel_account as `parallel` on catalog/{surface} and the node's own parallel on nodes/{node}/catalog/{surface}, the basis and its time unchanged on both", async () => {
    await beating({ node: "mini", programs: { heartbeat: () => ({}), catalogs: () => [SHARE] as never, accountParallel: (site) => (site === "codex" ? 4 : undefined) }, concurrency: () => ({ programTotal: { value: 4, basis: "measured", measuredAt: "2026-12-18T18:41:57.203Z" } }) });
    expect(doc(`${OLD}/catalog/codex`)).toEqual({ site: "codex", parallel: 4, parallelBasis: "measured", parallelMeasuredAt: "2026-12-18T18:41:57.203Z", readAt: "2026-12-20T17:00:00.000Z" });
    expect(doc(`${OLD}/nodes/mini/catalog/codex`)).toEqual({ site: "codex", parallel: 2, parallelBasis: "measured", parallelMeasuredAt: "2026-12-18T18:41:57.203Z", readAt: "2026-12-20T17:00:00.000Z" });
    // The old heartbeat's programTotal stays the node's own figure.
    expect((doc(`${OLD}/status/heartbeat`)!["limits"] as { programTotal: { value: number } }).programTotal.value).toBe(4);
  });

  it("leaves `parallel` (and its basis) out of the node's own catalog while the node may start nothing, and writes it again when it may (card P2, the published figure); the old catalog is the account's, as before", async () => {
    let figure = 0;
    const now = { at: Date.parse("2026-12-20T17:00:00Z") };
    const made = bridge({ now: () => now.at, node: "mini", programs: { heartbeat: () => ({}), catalogs: () => [{ ...SHARE, parallel: figure }] as never, accountParallel: () => 4 } });
    await made.b.pair();
    paired = true;
    await made.tick();
    expect(doc(`${OLD}/nodes/mini/catalog/codex`)).toEqual({ site: "codex", readAt: "2026-12-20T17:00:00.000Z" });
    expect(doc(`${OLD}/catalog/codex`)).toMatchObject({ parallel: 4 });
    figure = 3;
    now.at += 30_000;
    await made.tick();
    expect(doc(`${OLD}/nodes/mini/catalog/codex`)).toMatchObject({ parallel: 3, parallelBasis: "measured" });
  });

  it("with the key absent both documents are exactly what they were: the same, and the pushed document is the node's", async () => {
    await beating({ node: "mini", programs: { heartbeat: () => ({}), catalogs: () => [SHARE] as never, accountParallel: () => undefined } });
    const before = doc(`${OLD}/catalog/codex`);
    expect(before).toEqual({ site: "codex", parallel: 2, parallelBasis: "measured", parallelMeasuredAt: "2026-12-18T18:41:57.203Z", readAt: "2026-12-20T17:00:00.000Z" });
    expect(doc(`${OLD}/nodes/mini/catalog/codex`)).toEqual(before);
    writes.length = 0;
    await beating({ node: "mini", programs: { heartbeat: () => ({}), catalogs: () => [SHARE] as never } });
    expect(doc(`${OLD}/catalog/codex`)).toEqual(before);
  });

  it("writes the old catalog again when parallel_account changes, and never moves what the node states", async () => {
    let account: number | undefined;
    const now = { at: Date.parse("2026-12-20T17:00:00Z") };
    const made = bridge({ now: () => now.at, node: "mini", programs: { heartbeat: () => ({}), catalogs: () => [SHARE] as never, accountParallel: () => account } });
    await made.b.pair();
    paired = true;
    await made.tick();
    const oldWrites = () => writes.filter((w) => w.path === `${OLD}/catalog/codex`).length;
    const nodeWrites = () => writes.filter((w) => w.path === `${OLD}/nodes/mini/catalog/codex`).length;
    expect([oldWrites(), nodeWrites()]).toEqual([1, 1]);
    await made.tick();
    expect([oldWrites(), nodeWrites()]).toEqual([1, 1]);
    account = 3;
    await made.tick();
    expect(oldWrites()).toBe(2);
    expect(doc(`${OLD}/catalog/codex`)!["parallel"]).toBe(3);
    expect(nodeWrites()).toBe(1);
    expect(doc(`${OLD}/nodes/mini/catalog/codex`)!["parallel"]).toBe(2);
  });
});

describe("a node's catalogs go before both its heartbeats at its first beat and after a failed one (card SH1, 23 December 2026)", () => {
  const OLD = "users/ownerUID9/bridge/v1";
  const SHARE = { site: "codex", readAt: Date.parse("2026-12-23T21:30:00Z"), parallel: 3, parallelBasis: "measured", parallelMeasuredAt: "2026-12-18T18:41:57.203Z" };
  const order = (from: number) => writes.slice(from).map((w) => w.path.replace(`${OLD}/`, ""));
  const make = (opts: Parameters<typeof bridge>[0], figure: { now: number; parallel: number }) =>
    bridge({ now: () => figure.now, programs: { heartbeat: () => ({}), catalogs: () => [{ ...SHARE, parallel: figure.parallel }] as never, accountParallel: () => 4 }, ...opts });

  it("after a cut, the node's catalog (parallel left out) is written before the node heartbeat and before the old heartbeat: no live node beside the old figure", async () => {
    const state = { now: Date.parse("2026-12-23T21:30:00Z"), parallel: 3 };
    const made = make({ node: "mini" }, state);
    await made.b.pair();
    paired = true;
    await made.tick();
    expect(writes.filter((w) => w.path === `${OLD}/nodes/mini/catalog/codex`).at(-1)).toBeDefined();
    // The cut: the old heartbeat is refused; the beat fails. What it would say meanwhile is 0 (waiting).
    heartbeat403 = true;
    state.now += 30_000;
    state.parallel = 0;
    await made.tick();
    heartbeat403 = false;
    state.now += 400_000;
    const mark = writes.length;
    await made.tick();
    const seen = order(mark);
    const catalogAt = seen.indexOf("nodes/mini/catalog/codex");
    expect(catalogAt).toBeGreaterThanOrEqual(0);
    expect(seen.indexOf("nodes/mini/status/heartbeat")).toBeGreaterThan(catalogAt);
    expect(seen.indexOf("status/heartbeat")).toBeGreaterThan(catalogAt);
    const catalog = writes.slice(mark).find((w) => w.path === `${OLD}/nodes/mini/catalog/codex`)!.body as { fields: Record<string, unknown> };
    expect(catalog.fields["parallel"]).toBeUndefined();
  });

  it("a node heartbeat that could not be written (refused) makes the next beat write the catalogs first too", async () => {
    const state = { now: Date.parse("2026-12-23T21:30:00Z"), parallel: 3 };
    node403 = true;
    const made = make({ node: "mini" }, state);
    await made.b.pair();
    paired = true;
    await made.tick();
    node403 = false;
    state.now += 11 * 60_000;
    state.parallel = 0;
    const mark = writes.length;
    await made.tick();
    const seen = order(mark);
    expect(seen.indexOf("nodes/mini/catalog/codex")).toBeGreaterThanOrEqual(0);
    expect(seen.indexOf("nodes/mini/catalog/codex")).toBeLessThan(seen.indexOf("status/heartbeat"));
    expect(seen.indexOf("nodes/mini/catalog/codex")).toBeLessThan(seen.indexOf("nodes/mini/status/heartbeat"));
  });

  it("a beat that is neither the first nor after a failure keeps the old order: the heartbeat, then a changed catalog", async () => {
    const state = { now: Date.parse("2026-12-23T21:30:00Z"), parallel: 0 };
    const made = make({ node: "mini" }, state);
    await made.b.pair();
    paired = true;
    await made.tick();
    state.parallel = 3;
    state.now += 30_000;
    const mark = writes.length;
    await made.tick();
    const seen = order(mark);
    expect(seen.indexOf("nodes/mini/catalog/codex")).toBeGreaterThan(seen.indexOf("nodes/mini/status/heartbeat"));
    expect(seen.indexOf("nodes/mini/catalog/codex")).toBeGreaterThan(seen.indexOf("status/heartbeat"));
  });

  it("the first beat of a process writes the catalogs first, and a refused catalog does not hold either heartbeat back", async () => {
    const state = { now: Date.parse("2026-12-23T21:30:00Z"), parallel: 3 };
    catalog403 = true;
    const made = make({ node: "mini" }, state);
    await made.b.pair();
    paired = true;
    const mark = writes.length;
    await made.tick();
    const seen = order(mark);
    expect(seen).toContain("status/heartbeat");
    expect(seen).toContain("nodes/mini/status/heartbeat");
    expect(seen.indexOf("catalog/codex")).toBeLessThan(seen.indexOf("status/heartbeat"));
  });

  it("a program-only node writes its catalogs before its heartbeat at its first beat too", async () => {
    const state = { now: Date.parse("2026-12-23T21:30:00Z"), parallel: 0 };
    helloNode = "echo";
    const made = make({ node: "box2", programOnly: true }, state);
    await made.b.pair();
    paired = true;
    const mark = writes.length;
    await made.tick();
    const seen = order(mark);
    expect(seen.indexOf("nodes/box2/catalog/codex")).toBeGreaterThanOrEqual(0);
    expect(seen.indexOf("nodes/box2/status/heartbeat")).toBeGreaterThan(seen.indexOf("nodes/box2/catalog/codex"));
  });
});

describe("program shares that stop waiting are said within the watch's floor (card SH2, 23 December 2026)", () => {
  const NODE = "users/ownerUID9/bridge/v1/nodes/linuxbox";
  const SITES = ["codex", "hermes", "opencode"];
  const T = Date.parse("2026-12-23T22:40:55Z");
  /** A node as linuxbox is: three shared programs, waiting until the other node's heartbeat has been read (`waits`). */
  async function run(extra: Partial<Parameters<typeof bridge>[0]> = {}) {
    helloNode = "echo";
    const state = { at: T, waits: [...SITES] };
    const made = bridge({
      now: () => state.at,
      node: "linuxbox",
      programs: {
        heartbeat: () => ({}),
        catalogs: () => SITES.map((site) => ({ site, readAt: new Date(T).toISOString(), parallel: state.waits.includes(site) ? 0 : 1, parallelBasis: "declared" })) as never,
        waiting: () => state.waits,
      },
      ...extra,
    });
    await made.b.pair();
    paired = true;
    await made.tick();
    const second = async (n = 1) => {
      for (let i = 0; i < n; i++) {
        state.at += 1_000;
        await made.watch();
      }
    };
    const beats = () => writes.filter((w) => w.path === `${NODE}/status/heartbeat`).length;
    const parallel = (site: string) => (writes.filter((w) => w.path === `${NODE}/catalog/${site}`).at(-1)?.body as { fields: Record<string, { integerValue?: string }> } | undefined)?.fields["parallel"]?.integerValue;
    return { ...made, state, second, beats, parallel };
  }

  it("after a start `parallel` is absent, and present in every catalog a second after the wait ends, with one beat for all of them", async () => {
    const r = await run();
    expect(SITES.map(r.parallel)).toEqual([undefined, undefined, undefined]);
    const before = r.beats();
    await r.second(3);
    expect(r.beats()).toBe(before);
    r.state.waits = [];
    await r.second();
    expect(SITES.map(r.parallel)).toEqual(["1", "1", "1"]);
    expect(r.beats()).toBe(before + 1);
    await r.second(20);
    expect(r.beats()).toBe(before + 1);
  });

  it("a node whose read of the other keeps failing waits on, and makes no extra beat", async () => {
    const r = await run();
    const before = r.beats();
    await r.second(60);
    expect(r.beats()).toBe(before);
    expect(r.parallel("codex")).toBeUndefined();
  });

  it("programs that come back one after another share the floor: no two such beats within 5 s, and the last word is said", async () => {
    const r = await run();
    const before = r.beats();
    r.state.waits = ["hermes", "opencode"];
    await r.second();
    expect([r.beats(), r.parallel("codex"), r.parallel("hermes")]).toEqual([before + 1, "1", undefined]);
    r.state.waits = [];
    await r.second(4);
    expect(r.beats()).toBe(before + 1);
    await r.second();
    expect(r.beats()).toBe(before + 2);
    expect(SITES.map(r.parallel)).toEqual(["1", "1", "1"]);
  });

  it("a beat that fails is not repeated by the watch: the next is the loop's", async () => {
    const r = await run();
    const before = r.beats();
    r.state.waits = [];
    nodeCut = 1;
    await r.second(20);
    expect(r.beats()).toBeLessThanOrEqual(before + 1);
    expect(r.parallel("codex")).toBeUndefined();
    await r.tick();
    expect(r.parallel("codex")).toBe("1");
  });

  it("the same for a program-only node, and for a node with no web seats", async () => {
    for (const extra of [{ programOnly: true }, { webSeats: false }]) {
      writes.length = 0;
      paired = false;
      const r = await run(extra);
      expect(r.parallel("codex")).toBeUndefined();
      r.state.waits = [];
      await r.second();
      expect(r.parallel("codex")).toBe("1");
    }
  });
});

describe("a per-node write that could not be reached is tried again at the next beat (card HB1)", () => {
  const OLD = "users/ownerUID9/bridge/v1";
  const GEMINI: StoredSeatCatalog = {
    site: "gemini.google.com",
    readAt: "2026-11-11T17:16:09.109Z",
    catalog: { site: "gemini.google.com", readAt: "2026-11-11T17:16:09.109Z", plan: "Pro", temporaryChat: { label: "Turn on temporary chat" }, memory: "on", modes: [], levels: {} },
    dropped: { modes: 0, models: 0, effort: 0, tools: 0, plan: 0, temporaryChat: 0 },
    check: { box: true, send: false, modelButton: true, temporaryOn: false },
  };
  const BEAT = `${OLD}/nodes/linuxbox/status/heartbeat`;
  const CATALOG = `${OLD}/nodes/linuxbox/catalog/gemini.google.com`;
  const START = Date.parse("2026-12-23T20:27:00Z");
  const tries = (path: string) => writes.filter((w) => w.path === path).length;
  async function run(node: string, extra: Partial<Parameters<typeof bridge>[0]> = {}) {
    helloNode = "echo";
    const now = { at: START };
    const made = bridge({ now: () => now.at, node, ...extra });
    await made.b.pair();
    paired = true;
    await made.tick();
    const said = () => made.events.filter((e) => e.type === "bridge.node_write_refused");
    const beat = async () => {
      now.at += 30_000;
      await made.b.beatNow();
    };
    return { ...made, now, said, beat };
  }
  const iso = (ms: number) => new Date(ms).toISOString();

  it("one cut write: the next beat is written, 30 s on, and it is said once each way, with no word of old paths on a node that has none", async () => {
    const { b, now, said, beat } = await run("linuxbox");
    expect(b.status().heartbeatAt).toBe(iso(START));
    nodeCut = 1;
    await beat();
    expect(b.status().heartbeatAt).toBe(iso(START));
    expect(b.nodeWritesRefused).toBe(1);
    await beat();
    expect(b.status().heartbeatAt).toBe(iso(now.at));
    expect(b.nodeWritesRefused).toBe(0);
    expect(said().map((e) => e.level)).toEqual(["warn", "info"]);
    expect(said()[0]!.msg).toBe("a per-node document write could not be reached (status unreachable); it is tried again at the next beat");
    expect(said()[1]!.msg).toBe("per-node documents are accepted again after 1 failed");
  });

  it("three in a row, a 5xx among them: one try a beat and one line, and the fourth beat is written", async () => {
    const { b, now, said, beat } = await run("linuxbox", { catalogs: [GEMINI], drivable: () => true });
    const before = writes.filter((w) => w.path.includes("/nodes/")).length;
    nodeCut = 2;
    await beat();
    await beat();
    node503 = 1;
    await beat();
    expect(writes.filter((w) => w.path.includes("/nodes/")).length - before).toBe(3);
    expect(b.status().heartbeatAt).toBe(iso(START));
    expect(said()).toHaveLength(1);
    await beat();
    expect(b.status().heartbeatAt).toBe(iso(now.at));
    expect(said().map((e) => e.level)).toEqual(["warn", "info"]);
    expect(said()[1]!.msg).toMatch(/after 3 failed/);
  });

  it("a 403 is still waited out for ten minutes, and said as a refusal, also right after a write that was not reached", async () => {
    const { b, now, said, beat } = await run("linuxbox");
    nodeCut = 1;
    await beat();
    node403 = true;
    await beat();
    expect(said().map((e) => e.msg)).toEqual([
      "a per-node document write could not be reached (status unreachable); it is tried again at the next beat",
      "a per-node document write was refused (status 403); the next try is in 10 min",
    ]);
    const refused = tries(BEAT);
    node403 = false;
    await beat();
    now.at += 8 * 60_000;
    await beat();
    expect(tries(BEAT)).toBe(refused);
    expect(b.status().heartbeatAt).toBe(iso(START));
    now.at += 30_000;
    await beat();
    expect(tries(BEAT)).toBe(refused + 1);
    expect(b.status().heartbeatAt).toBe(iso(now.at));
  });

  it("a token's answer cut off (a 200 without a token) is no refusal: the next beat is written", async () => {
    const { b, now, said, beat } = await run("linuxbox");
    // Past the ID token's hour, so the next beat needs a new one.
    now.at += 60 * 60_000;
    tokenCut = 1;
    await beat();
    expect(b.status().heartbeatAt).toBe(iso(START));
    expect(said().map((e) => e.msg)).toEqual(["a per-node document write could not be reached (status 200); it is tried again at the next beat"]);
    await beat();
    expect(b.status().heartbeatAt).toBe(iso(now.at));
    expect(said().map((e) => e.level)).toEqual(["warn", "info"]);
  });

  it("with the dashboard address in it (card OL1): a cut write is no refusal of the address, which is in the next beat's document", async () => {
    const { b, now, said, events, beat } = await run("linuxbox", { heartbeatExtra: () => ({ dashboardUrl: "https://linuxbox.example.test/ui/" }) });
    nodeCut = 1;
    const before = tries(BEAT);
    await beat();
    // One try: the second one, without the address, is only for a refusal.
    expect(tries(BEAT)).toBe(before + 1);
    await beat();
    expect(b.status().heartbeatAt).toBe(iso(now.at));
    expect((writes.filter((w) => w.path === BEAT).at(-1)!.body as { fields: object }).fields).toHaveProperty("dashboardUrl");
    expect(events.filter((e) => e.type === "bridge.dashboard_field_refused")).toEqual([]);
    expect(said().map((e) => e.level)).toEqual(["warn", "info"]);
  });

  it("a web catalog whose write was cut is written at the next beat with its new `drivable`, not tried again within the beat", async () => {
    let here = false;
    const { b, now, said, beat } = await run("linuxbox", { catalogs: [GEMINI], drivable: () => here });
    await beat();
    const drivable = () => (writes.filter((w) => w.path === CATALOG).at(-1)?.body as { fields: Record<string, unknown> }).fields["drivable"];
    expect(drivable()).toEqual({ booleanValue: false });
    const before = tries(CATALOG);
    here = true;
    // The line goes as the beat begins: the heartbeat is the beat's one try, and the catalog, which differs now, waits with it.
    nodeCut = 1;
    await beat();
    expect(tries(CATALOG)).toBe(before);
    await beat();
    expect(tries(CATALOG)).toBe(before + 1);
    expect(drivable()).toEqual({ booleanValue: true });
    // The line goes after the heartbeat, at the catalog itself: the heartbeat stands, the catalog is tried once, and again at the next beat.
    here = false;
    nodeCut = 1;
    nodeCutOn = "/catalog/";
    const cut = tries(CATALOG);
    await beat();
    expect(b.status().heartbeatAt).toBe(iso(now.at));
    expect(tries(CATALOG)).toBe(cut + 1);
    expect(b.nodeWritesRefused).toBe(1);
    await beat();
    expect(tries(CATALOG)).toBe(cut + 2);
    expect(drivable()).toEqual({ booleanValue: false });
    expect(b.nodeWritesRefused).toBe(0);
    expect(said().map((e) => e.level)).toEqual(["warn", "info", "warn", "info"]);
  });

  it("on the mini too, where the old paths are written at every beat and the words say so", async () => {
    const { b, now, said, beat } = await run("mini");
    const old = tries(`${OLD}/status/heartbeat`);
    const own = tries(`${OLD}/nodes/mini/status/heartbeat`);
    nodeCut = 1;
    await beat();
    expect(b.status().heartbeatAt).toBe(iso(now.at));
    await beat();
    expect(tries(`${OLD}/status/heartbeat`)).toBe(old + 2);
    expect(tries(`${OLD}/nodes/mini/status/heartbeat`)).toBe(own + 2);
    expect(said()[0]!.msg).toBe("a per-node document write could not be reached (status unreachable); the old paths are written as before; it is tried again at the next beat");
  });
});
