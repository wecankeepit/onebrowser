/**
 * The bloomwinnow bridge's identity (card t1, commit 1; plan 03558d3), against a local stand-in for Firebase Auth's two
 * REST endpoints. Pinned: a sign-up written to an owner-only file; a second instance resuming it with the same uid; a
 * rotated refresh token written back; the ID token refreshed five minutes before it expires, and once after pairing;
 * each refusal code "lost", the file kept as `.lost`; a file others may read refused; and the apiKey in no error.
 */
import { createServer, type Server } from "node:http";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BridgeAuth, BridgeError, BridgeLost, readIdentity, REFRESH_EARLY_MS } from "../src/seats/bridge/auth.ts";
import { seatsSchema } from "../src/config/schema.ts";

const KEY = "AIzaXXXX-not-a-real-key-0123456789";
let server: Server;
let base: string;
let dir: string;
let file: string;
let refuse: { status: number; message: string } | null = null;
let rotate = true;
let counter = 0;
const seen: { path: string; key: string | null; body: string }[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      const url = new URL(request.url!, "http://x");
      seen.push({ path: url.pathname, key: url.searchParams.get("key"), body });
      response.setHeader("content-type", "application/json");
      if (refuse) {
        response.statusCode = refuse.status;
        return response.end(JSON.stringify({ error: { code: refuse.status, message: refuse.message } }));
      }
      if (url.pathname === "/identity/accounts:signUp") return response.end(JSON.stringify({ localId: "anonUID1234", idToken: `id-${++counter}`, refreshToken: "refresh-0", expiresIn: "3600" }));
      if (url.pathname === "/identity/accounts:delete") return response.end("{}");
      if (url.pathname === "/token/token") {
        const given = new URLSearchParams(body).get("refresh_token");
        return response.end(JSON.stringify({ user_id: "anonUID1234", id_token: `id-${++counter}`, refresh_token: rotate ? `${given}+` : given, expires_in: "3600" }));
      }
      response.statusCode = 404;
      response.end("{}");
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((done) => server.close(() => done())));
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bridge-auth-"));
  file = join(dir, "bridge-auth.json");
  refuse = null;
  rotate = true;
  seen.length = 0;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const auth = (now?: () => number) => new BridgeAuth({ apiKey: KEY, file, endpoints: { identity: `${base}/identity`, token: `${base}/token` }, ...(now ? { now } : {}) });

describe("the bridge's identity", () => {
  it("signs up once, writing an owner-only file, and a second instance resumes it with the same uid", async () => {
    const first = await auth().signIn();
    expect(first).toEqual({ uid: "anonUID1234", refreshToken: "refresh-0", ownerUid: null, pairedAt: null });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(seen.map((s) => s.path)).toEqual(["/identity/accounts:signUp"]);
    const second = auth();
    expect((await second.signIn()).uid).toBe("anonUID1234");
    expect(seen.map((s) => s.path)).toEqual(["/identity/accounts:signUp", "/token/token"]);
    // The refresh token rotated and was written back; nothing else was left beside the file.
    expect(readIdentity(file)!.refreshToken).toBe("refresh-0+");
    expect(readdirSync(dir)).toEqual(["bridge-auth.json"]);
    expect(seen.every((s) => s.key === KEY)).toBe(true);
  });

  it("all who ask while a refresh is out get that one refresh's token (card ST1), and the next one refreshes anew", async () => {
    let now = Date.now();
    const one = auth(() => now);
    await one.signIn();
    seen.length = 0;
    now += 3_600_000;
    const tokens = await Promise.all(Array.from({ length: 24 }, () => one.idToken()));
    expect(new Set(tokens).size).toBe(1);
    expect(seen.map((s) => s.path)).toEqual(["/token/token"]);
    now += 3_600_000;
    refuse = { status: 503, message: "UNAVAILABLE" };
    await expect(one.idToken()).rejects.toThrow();
    refuse = null;
    expect(await one.idToken()).not.toBe(tokens[0]);
  });

  it("keeps the file as it is when the refresh token does not rotate", async () => {
    await auth().signIn();
    rotate = false;
    const before = statSync(file).mtimeMs;
    await auth().signIn();
    expect(readIdentity(file)!.refreshToken).toBe("refresh-0");
    expect(statSync(file).mtimeMs).toBe(before);
  });

  it("holds the ID token until five minutes before it expires, and refreshes once more after pairing", async () => {
    let now = 1_000_000;
    const a = auth(() => now);
    await a.signIn();
    const held = await a.idToken();
    now += 3_600_000 - REFRESH_EARLY_MS - 1_000;
    expect(await a.idToken()).toBe(held);
    now += 2_000;
    expect(await a.idToken()).not.toBe(held);
    const refreshes = seen.filter((s) => s.path === "/token/token").length;
    a.setOwner("ownerUID9", "2026-11-11T17:00:00.000Z");
    await a.refreshNow();
    expect(seen.filter((s) => s.path === "/token/token").length).toBe(refreshes + 1);
    expect(readIdentity(file)).toMatchObject({ ownerUid: "ownerUID9", pairedAt: "2026-11-11T17:00:00.000Z" });
  });

  for (const code of ["TOKEN_EXPIRED", "USER_DISABLED", "USER_NOT_FOUND", "INVALID_REFRESH_TOKEN"]) {
    it(`calls the uid lost on ${code}, keeping the file as .lost`, async () => {
      await auth().signIn();
      refuse = { status: 400, message: code === "INVALID_REFRESH_TOKEN" ? `${code} : the token is bad` : code };
      const error = await auth().signIn().catch((e: Error) => e);
      expect(error).toBeInstanceOf(BridgeLost);
      expect((error as BridgeLost).code).toBe(code);
      expect(readdirSync(dir).sort()).toEqual(["bridge-auth.json.lost"]);
    });
  }

  it("names the service and the status of any other failure, never the address or the key", async () => {
    refuse = { status: 500, message: "INTERNAL" };
    const failed = await auth().signIn().catch((e: Error) => e);
    expect(failed).toBeInstanceOf(BridgeError);
    expect((failed as Error).message).toBe("identitytoolkit: 500 INTERNAL");
    const unreachable = await new BridgeAuth({ apiKey: KEY, file, endpoints: { identity: "http://127.0.0.1:9/identity", token: "http://127.0.0.1:9/token" } }).signIn().catch((e: Error) => e);
    expect((unreachable as Error).message).toBe("identitytoolkit: unreachable, another failure");
    await auth().signIn().catch(() => undefined);
    refuse = { status: 400, message: "TOKEN_EXPIRED" };
    const lost = await auth().signIn().catch((e: Error) => e);
    for (const error of [failed, unreachable, lost]) {
      expect(String((error as Error).message) + JSON.stringify(error)).not.toContain(KEY);
      expect(String((error as Error).message)).not.toContain("127.0.0.1");
    }
  });

  it("refuses a file that others may read", async () => {
    await auth().signIn();
    writeFileSync(file, readFileSync(file, "utf8"));
    chmodSync(file, 0o644);
    await expect(auth().signIn()).rejects.toThrow("may be read by others (mode 644). Run: chmod 600 ");
  });

  it("takes the seats.bridge block, with its defaults", () => {
    expect(seatsSchema.parse({ bridge: { project_id: "bloomwinnow", api_key: KEY } }).bridge).toEqual({ project_id: "bloomwinnow", api_key: KEY, functions_region: "us-central1", heartbeat_s: 30, take_requests: false });
    expect(() => seatsSchema.parse({ bridge: { project_id: "Bloom Winnow", api_key: KEY } })).toThrow();
  });

  it("is ended on \"Disconnect\": the account there and the file here, and the file also where the service can't be told", async () => {
    const one = auth();
    await one.signIn();
    expect(await one.end()).toBe(true);
    expect(seen.at(-1)!.path).toBe("/identity/accounts:delete");
    expect(readdirSync(dir)).toEqual([]);
    // Nothing kept: the next sign-in is a new account's.
    seen.length = 0;
    await one.signIn();
    expect(seen.map((s) => s.path)).toEqual(["/identity/accounts:signUp"]);
    refuse = { status: 503, message: "UNAVAILABLE" };
    expect(await one.end()).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
    // Never signed in: nobody is told of anything.
    seen.length = 0;
    await auth().end();
    expect(seen).toEqual([]);
  });
});
