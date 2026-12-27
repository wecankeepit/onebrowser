/**
 * What Google's Firestore library lacks over HTTP/1.1 and src/net/firestore-rest.ts gives back: a time limit for a call, and the numbers by which the library
 * knows a failure of the moment. The real library, against a small server here that answers as Google's does, breaks off, or says nothing.
 */
import { generateKeyPairSync } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { cert, deleteApp, initializeApp, type App } from "firebase-admin/app";
import { pino } from "pino";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FirestoreRequests, permissionDenied } from "../src/consumers/googlong/firestore.ts";
import { callOnce, refusalOf, restFirestore } from "../src/net/firestore-rest.ts";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
const credential = { type: "service_account", project_id: "a-test-project", client_email: "queue@a-test-project.iam.gserviceaccount.com", private_key: privateKey };

const NAME = "projects/a-test-project/databases/(default)/documents/q/r1";
const refused = (status: number, word: string, message = "said by the server") => ({ status, body: { error: { code: status, status: word, message } } });
type Reply = { status: number; body: unknown } | "breaks off" | "says nothing";

let server: Server;
/** The document's fields as Google's own JSON has them. */
let fields: Record<string, { stringValue?: string; timestampValue?: string }>;
/** What came, by the call's name, and what a commit is to answer instead of doing its work. */
let came: string[];
let commits: (Reply | (() => Reply))[];
/** A commit that does its work, and whose answer is then lost. */
let loseAnswer: boolean;
let apps: App[];

const readBody = async (request: IncomingMessage): Promise<Record<string, any>> => {
  let text = "";
  for await (const piece of request) text += String(piece);
  return text ? (JSON.parse(text) as Record<string, any>) : {};
};

function reply(request: IncomingMessage, response: ServerResponse, one: Reply): void {
  if (one === "says nothing") return;
  if (one === "breaks off") return void request.socket.destroy();
  response.writeHead(one.status, { "content-type": "application/json" }).end(JSON.stringify(one.body));
}

beforeAll(async () => {
  server = createServer((request, response) => {
    void (async () => {
      const call = /:(\w+)(\?|$)/.exec(request.url ?? "")?.[1] ?? "?";
      const asked = await readBody(request);
      came.push(call);
      const now = "2026-12-26T12:00:00.000001Z";
      if (call === "batchGet") {
        const found = { found: { name: NAME, fields, createTime: now, updateTime: now }, readTime: now };
        return reply(request, response, { status: 200, body: [...(asked["newTransaction"] ? [{ transaction: Buffer.from(`t${came.length}`).toString("base64") }] : []), found] });
      }
      if (call === "beginTransaction") return reply(request, response, { status: 200, body: { transaction: Buffer.from("t").toString("base64") } });
      if (call !== "commit") return reply(request, response, { status: 200, body: {} });
      const instead = commits.shift();
      if (instead !== undefined) return reply(request, response, typeof instead === "function" ? instead() : instead);
      for (const write of (asked["writes"] ?? []) as { update?: { fields?: typeof fields } }[]) Object.assign(fields, write.update?.fields);
      if (loseAnswer) {
        loseAnswer = false;
        // The library sends the same commit again, and the server no longer knows its transaction.
        commits.push(refused(400, "INVALID_ARGUMENT", "The referenced transaction has expired or is no longer valid."));
        return reply(request, response, "breaks off");
      }
      reply(request, response, { status: 200, body: { writeResults: ((asked["writes"] ?? []) as unknown[]).map(() => ({ updateTime: now })), commitTime: now } });
    })();
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(() => {
  vi.stubEnv("FIRESTORE_EMULATOR_HOST", `127.0.0.1:${(server.address() as AddressInfo).port}`);
  fields = { route: { stringValue: "search" }, status: { stringValue: "pending" } };
  came = [];
  commits = [];
  loseAnswer = false;
  apps = [];
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(apps.map((app) => deleteApp(app)));
});

let made = 0;
function store(limitMs?: number) {
  const app = initializeApp({ projectId: "a-test-project", credential: cert(credential as never) }, `firestore-rest-${++made}`);
  apps.push(app);
  return restFirestore(app, credential, { ...(limitMs ? { limitMs } : {}) });
}
const document = (limitMs?: number) => store(limitMs).collection("q").doc("r1");
const commitsThatCame = () => came.filter((call) => call === "commit").length;

describe("a call to the store over HTTP/1.1", () => {
  it("goes again after a failure of the moment: a server that is overloaded, a line that breaks", async () => {
    commits = [refused(503, "UNAVAILABLE"), "breaks off"];
    await document().set({ status: "done" });
    expect(commitsThatCame()).toBe(3);
    expect(fields["status"]).toEqual({ stringValue: "done" });
  });

  it("a claim goes through both, and through another writer's commit in between", async () => {
    commits = [refused(503, "UNAVAILABLE"), "breaks off", refused(409, "ABORTED")];
    const db = store();
    await db.runTransaction(async (transaction) => {
      const read = await transaction.get(db.collection("q").doc("r1"));
      transaction.update(read.ref, { status: "working" });
    });
    expect(fields["status"]).toEqual({ stringValue: "working" });
    // The library waits about a second before it begins a transaction anew.
  }, 15_000);

  it("ends at its limit where nothing answers, and says so", async () => {
    commits = ["says nothing"];
    const from = performance.now();
    await expect(document(400).set({ status: "done" })).rejects.toMatchObject({ code: 4, message: expect.stringContaining("no answer in 400 ms") });
    expect(performance.now() - from).toBeLessThan(5_000);
    expect(commitsThatCame()).toBe(1);
  });

  it("is made once where another try can't help, though the HTTP number is one that is tried again", async () => {
    commits = [refused(409, "ALREADY_EXISTS")];
    await expect(document().create({ status: "pending" })).rejects.toMatchObject({ code: 6 });
    commits = [refused(400, "FAILED_PRECONDITION")];
    await expect(document().set({ status: "done" })).rejects.toMatchObject({ code: 9 });
    expect(commitsThatCame()).toBe(2);
  });

  it("a refusal is known as one, and its error carries nothing of the request or the sign-in", async () => {
    commits = [refused(403, "PERMISSION_DENIED")];
    const error = await document().set({ status: "a word of the document" }).then(() => null, (thrown: unknown) => thrown as Error);
    expect(permissionDenied(error)).toBe(true);
    const all = JSON.stringify(Object.getOwnPropertyNames(error).map((name) => (error as unknown as Record<string, unknown>)[name]));
    expect(all).toContain("said by the server");
    expect(all).not.toContain("a word of the document");
    expect(all.toLowerCase()).not.toContain("bearer");
  });
});

describe("a claim whose answer was lost", () => {
  const T0 = new Date("2026-12-26T12:00:00.000Z");
  const lease = new Date(T0.getTime() + 90_000);
  const queue = () => new FirestoreRequests({ projectId: "a-test-project", credential, collection: "q", logger: pino({ level: "silent" }) });

  it("is ours when the library tries again", async () => {
    loseAnswer = true;
    expect(await queue().claim("r1", "here", T0, lease)).toMatchObject({ id: "r1", route: "search", status: "working", worker: "here", claimedAt: T0.toISOString(), leaseUntil: lease.toISOString() });
    expect(fields).toMatchObject({ status: { stringValue: "working" }, worker: { stringValue: "here" } });
  }, 15_000);

  it("isn't where another took it before the second try, nor where it was taken before the first", async () => {
    commits = [
      () => {
        fields = { ...fields, status: { stringValue: "working" }, worker: { stringValue: "there" }, claimedAt: { timestampValue: T0.toISOString() } };
        return refused(409, "ABORTED");
      },
    ];
    expect(await queue().claim("r1", "here", T0, lease)).toBeNull();
    fields = { ...fields, worker: { stringValue: "here" } };
    expect(await queue().claim("r1", "here", T0, lease)).toBeNull();
  }, 15_000);
});

describe("a refusal's number", () => {
  it("follows Google's word, then the HTTP number", () => {
    const code = (status: number, body: string) => (refusalOf(status, body) as Error & { code: number }).code;
    expect(code(409, JSON.stringify({ error: { status: "ALREADY_EXISTS" } }))).toBe(6);
    expect(code(409, JSON.stringify([{ error: { status: "ABORTED", message: "m" } }]))).toBe(10);
    expect([401, 403, 404, 409, 429, 500, 502, 503, 504, 418].map((status) => code(status, "<html>something in between</html>"))).toEqual([16, 7, 5, 10, 8, 13, 14, 14, 4, 2]);
    expect(code(503, "null")).toBe(14);
    expect(code(503, JSON.stringify({ error: { status: "constructor" } }))).toBe(14);
    // What something in between says isn't repeated: it isn't Google's.
    expect(refusalOf(502, "<html>a private name</html>").message).toBe("14 UNAVAILABLE: the store answered 502");
  });
});

describe("one call", () => {
  const init = { method: "POST" };
  it("its limit holds for the answer's end too", async () => {
    const send = async () => ({ ok: true, status: 200, arrayBuffer: () => new Promise<ArrayBuffer>((_done, fail) => setTimeout(() => fail(new Error("aborted")), 80)) });
    await expect(callOnce(send, "http://x.test/", init, 20)).rejects.toMatchObject({ code: 4 });
  });

  it("called off by the library is no failure of the line, and a key that can't be used isn't either", async () => {
    const off = AbortSignal.abort();
    await expect(callOnce(async () => Promise.reject(new Error("aborted")), "http://x.test/", { ...init, signal: off }, 1_000)).rejects.toMatchObject({ code: 1 });
    const bad = Object.assign(new Error("a line of the key"), { code: "ERR_OSSL_UNSUPPORTED" });
    await expect(callOnce(async () => Promise.reject(bad), "http://x.test/", init, 1_000)).rejects.toMatchObject({ code: 2, message: "2 UNKNOWN: the call could not be made (ERR_OSSL_UNSUPPORTED)" });
  });
});
