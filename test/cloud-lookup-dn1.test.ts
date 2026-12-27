/**
 * Card DN1 (docs/operations.md): the lookup of our own cloud's hosts when the system says "not found". A made-up name, a small name server and web server on this
 * machine; nothing is asked of the network.
 */
import { createSocket, type Socket } from "node:dgram";
import dns, { lookup as namedLookup } from "node:dns";
import { lookup as namedPromised } from "node:dns/promises";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HOLD_CALL_TIMEOUT_MS } from "../src/holds/store.ts";
import { CLOUD_HOSTS, CloudLookup, DIRECT_MS, DIRECT_QUIET_MS, installCloudLookup, type LookupEvent } from "../src/net/cloud-lookup.ts";
import { failureKind, reachOf } from "../src/policy/reach.ts";

const OURS = "cloud.invalid";
const OTHER = "site.invalid";
let dnsd: Socket;
let web: Server;
let port: number;
/** What the name server was asked, `A` or `AAAA`; how it answers. */
let asked: string[];
let mode: "answers" | "unknown" | "silent";
let now: number;
let events: LookupEvent[];
let lookup: CloudLookup;
let undo: () => void;
/** The system's lookup, replaced: null finds the name, a code fails with it. */
let system: string | null;
let systemAsked: string[];
const real = { lookup: dns.lookup, promised: dns.promises.lookup };

beforeEach(async () => {
  [asked, mode, now, events, system, systemAsked] = [[], "answers", 1_000_000, [], "ENOTFOUND", []];
  dnsd = createSocket("udp4");
  dnsd.on("message", (query, from) => {
    const labels: string[] = [];
    let at = 12;
    while (query[at]) {
      labels.push(query.toString("latin1", at + 1, at + 1 + query[at]!));
      at += 1 + query[at]!;
    }
    const type = query.readUInt16BE(at + 1) === 28 ? "AAAA" : "A";
    asked.push(`${labels.join(".")} ${type}`);
    if (mode === "silent") return;
    const question = query.subarray(12, at + 5);
    const head = Buffer.alloc(12);
    query.copy(head, 0, 0, 2);
    head.writeUInt16BE(mode === "unknown" ? 0x8183 : 0x8180, 2);
    head.writeUInt16BE(1, 4);
    const data = type === "A" ? Buffer.from([127, 0, 0, 1]) : Buffer.concat([Buffer.alloc(15), Buffer.from([1])]);
    const answer = Buffer.concat([Buffer.from([0xc0, 12, 0, type === "A" ? 1 : 28, 0, 1, 0, 0, 0, 60, 0, data.length]), data]);
    if (mode === "answers") head.writeUInt16BE(1, 6);
    dnsd.send(mode === "answers" ? Buffer.concat([head, question, answer]) : Buffer.concat([head, question]), from.port, from.address);
  });
  await new Promise<void>((done) => dnsd.bind(0, "127.0.0.1", done));
  web = createServer((_request, reply) => reply.end("found")).listen(0, "127.0.0.1");
  await new Promise((done) => web.once("listening", done));
  port = (web.address() as AddressInfo).port;

  const fail = (host: string) => Object.assign(new Error(`getaddrinfo ${system} ${host}`), { code: system, syscall: "getaddrinfo", hostname: host });
  dns.lookup = ((host: string, options: unknown, callback?: unknown) => {
    if (!host.endsWith(".invalid")) return (real.lookup as unknown as (...a: unknown[]) => void)(host, options, callback);
    systemAsked.push(host);
    const done = (typeof options === "function" ? options : callback) as (...a: unknown[]) => void;
    const all = (options as { all?: boolean }).all === true;
    setImmediate(() => (system ? done(fail(host)) : all ? done(null, [{ address: "127.0.0.1", family: 4 }]) : done(null, "127.0.0.1", 4)));
  }) as typeof dns.lookup;
  // What Node hangs on its own (how `promisify` names the answer), so that the wrapper has it to pass on.
  for (const key of Object.getOwnPropertySymbols(real.lookup)) Object.defineProperty(dns.lookup, key, Object.getOwnPropertyDescriptor(real.lookup, key)!);
  dns.promises.lookup = (async (host: string, options?: { all?: boolean }) => {
    if (!host.endsWith(".invalid")) return (real.promised as unknown as (...a: unknown[]) => unknown)(host, options);
    systemAsked.push(host);
    if (system) throw fail(host);
    return options?.all ? [{ address: "127.0.0.1", family: 4 }] : { address: "127.0.0.1", family: 4 };
  }) as typeof dns.promises.lookup;
  lookup = new CloudLookup({ hosts: [OURS], servers: [`127.0.0.1:${(dnsd.address() as AddressInfo).port}`], now: () => now });
  undo = installCloudLookup(lookup);
  lookup.recordTo((event) => events.push(event));
});
afterEach(async () => {
  undo();
  dns.lookup = real.lookup;
  dns.promises.lookup = real.promised;
  const { syncBuiltinESMExports } = await import("node:module");
  syncBuiltinESMExports();
  dnsd.close();
  web.closeAllConnections();
  web.close();
});

const call = (options: unknown) => new Promise<unknown[]>((done) => (dns.lookup as unknown as (...a: unknown[]) => void)(OURS, options, (...a: unknown[]) => done(a)));
const FOUR = { address: "127.0.0.1", family: 4 };
const SIX = { address: "::1", family: 6 };

describe("the name servers asked directly", () => {
  it("serve the lookup that failed, in the form asked for: one address or all, either family", async () => {
    expect(await call({ all: true })).toEqual([null, [FOUR, SIX]]);
    expect(await call({})).toEqual([null, "127.0.0.1", 4]);
    expect(await call(6)).toEqual([null, "::1", 6]);
    expect(await call({ family: "IPv4", all: true })).toEqual([null, [FOUR]]);
    expect(await new Promise((done) => dns.lookup(OURS, (...a) => done(a)))).toEqual([null, "127.0.0.1", 4]);
    expect(await dns.promises.lookup(OURS)).toEqual(FOUR);
    expect(await dns.promises.lookup(OURS, { all: true })).toEqual([FOUR, SIX]);
    expect(await promisify(dns.lookup)(OURS)).toEqual(FOUR);
  });

  it("also reach a module that took `lookup` by name before the wrapper was there", async () => {
    expect(await new Promise((done) => namedLookup(OURS, (...a) => done(a)))).toEqual([null, "127.0.0.1", 4]);
    expect(await namedPromised(OURS)).toEqual(FOUR);
  });

  it("are asked on `not found` and `try again` alone, and never for a host that is not ours", async () => {
    system = "EAI_AGAIN";
    expect((await call({}))[0]).toBeNull();
    asked.length = 0;
    system = "EAI_FAIL";
    expect((await call({}))[0]).toMatchObject({ code: "EAI_FAIL" });
    system = "ENOTFOUND";
    await expect(fetch(`http://${OTHER}:${port}/`)).rejects.toThrow();
    await expect(dns.promises.lookup(OTHER)).rejects.toMatchObject({ code: "ENOTFOUND" });
    system = null;
    expect(await call({})).toEqual([null, "127.0.0.1", 4]);
    expect(asked).toEqual([]);
  });

  it("know nothing either: the system's own error stands, once per 10 s they are asked, and what is concluded from it is as before", async () => {
    mode = "unknown";
    const error = await fetch(`http://${OURS}:${port}/`).catch((e: unknown) => e);
    expect([reachOf(error), failureKind(error)]).toEqual(["never_reached", "no name lookup or no network"]);
    const once = asked.length;
    expect(once).toBe(2);
    for (let i = 0; i < 5; i++) expect((await call({}))[0]).toMatchObject({ code: "ENOTFOUND", syscall: "getaddrinfo" });
    expect(asked).toHaveLength(once);
    now += DIRECT_QUIET_MS;
    mode = "answers";
    expect((await call({}))[0]).toBeNull();
    expect(events.map((e) => e.type)).toEqual(["bridge.lookup_direct"]);
  });

  it("are asked once for calls of the same moment", async () => {
    await Promise.all(Array.from({ length: 24 }, () => call({ all: true })));
    expect(asked.sort()).toEqual([`${OURS} A`, `${OURS} AAAA`]);
  });

  it("silent, hold a lookup up 2 s at most, and 24 calls no longer than one; well inside the holds' own limit", async () => {
    mode = "silent";
    const began = Date.now();
    const answers = await Promise.all(Array.from({ length: 24 }, () => call({ all: true })));
    const took = Date.now() - began;
    expect(answers.every(([error]) => (error as { code?: string }).code === "ENOTFOUND")).toBe(true);
    expect(took).toBeLessThan(DIRECT_MS + 700);
    const again = Date.now();
    await call({});
    expect(Date.now() - again).toBeLessThan(200);
    expect(DIRECT_MS * 2).toBeLessThanOrEqual(HOLD_CALL_TIMEOUT_MS / 2);
  });

  it("a call's own time limit ends it all the same while the servers are asked", async () => {
    mode = "silent";
    const began = Date.now();
    await expect(fetch(`http://${OURS}:${port}/`, { signal: AbortSignal.timeout(300) })).rejects.toMatchObject({ name: "TimeoutError" });
    expect(Date.now() - began).toBeLessThan(1000);
  });

  it("are said once, and once more when the system finds the name again; no address in either, and what came before there was a log is not lost", async () => {
    const early = new CloudLookup({ hosts: [OURS], servers: [`127.0.0.1:${(dnsd.address() as AddressInfo).port}`], now: () => now });
    undo();
    const direct = early.wrapPromised(dns.promises.lookup);
    await direct(OURS);
    await direct(OURS);
    now += 65_000;
    system = null;
    await direct(OURS);
    await direct(OURS);
    const said: LookupEvent[] = [];
    early.recordTo((event) => said.push(event));
    expect(said.map((e) => [e.type, e.level])).toEqual([["bridge.lookup_direct", "warn"], ["bridge.lookup_restored", "info"]]);
    expect(said[1]!.msg).toContain("after 65 s");
    expect(JSON.stringify(said)).not.toContain("127.0.0.1");
  });
});

describe("where it is needed", () => {
  it("Node's own fetch reaches the host by it", async () => {
    expect(await (await fetch(`http://${OURS}:${port}/`)).text()).toBe("found");
    expect(systemAsked).toContain(OURS);
  });

  it("so does gRPC, as firebase-admin brings it (the queues' listeners)", async () => {
    let from = createRequire(import.meta.url);
    for (const step of ["firebase-admin/firestore", "@google-cloud/firestore", "google-gax"]) from = createRequire(from.resolve(step));
    const grpc = from("@grpc/grpc-js");
    const server = new grpc.Server();
    const bound: number = await new Promise((done, fail) => server.bindAsync("127.0.0.1:0", grpc.ServerCredentials.createInsecure(), (e: Error | null, p: number) => (e ? fail(e) : done(p))));
    const client = new grpc.Client(`${OURS}:${bound}`, grpc.credentials.createInsecure());
    try {
      await new Promise<void>((done, fail) => client.waitForReady(Date.now() + 4000, (e?: Error) => (e ? fail(e) : done())));
      expect(asked).toContain(`${OURS} A`);
    } finally {
      client.close();
      server.forceShutdown();
    }
  });

  it("both mains import it before anything else, and the hosts are the five of the card", () => {
    for (const file of ["src/main.ts", "src/main-programs.ts"]) {
      const imports = [...readFileSync(file, "utf8").matchAll(/^import .*from "([^"]+)";$/gm)].map((m) => m[1]);
      expect(imports[0], file).toBe("./net/cloud-lookup-first.ts");
      expect(readFileSync(file, "utf8")).toContain("cloudLookup.recordTo((event) => registry.record(event));");
    }
    expect(CLOUD_HOSTS).toEqual(["firestore", "securetoken", "identitytoolkit", "firebasestorage", "oauth2"].map((n) => `${n}.googleapis.com`));
  });
});
