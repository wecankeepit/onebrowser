/** Card LC2: which failures of ours certainly reached nobody, and that such a one tells the Archive's stop nothing. */
import { describe, expect, it } from "vitest";
import { createServer } from "node:net";
import { reachOf } from "../src/policy/reach.ts";
import { makeMetadataReader } from "../src/iarchive/metadata.ts";

const failed = (cause: unknown) => Object.assign(new TypeError("fetch failed"), { cause });
const coded = (code: string) => Object.assign(new Error(code), { code });

describe("reachOf", () => {
  it.each([
    ["a name not found", failed(coded("ENOTFOUND"))],
    ["a lookup that got no answer", failed(coded("EAI_AGAIN"))],
    ["no route from this machine", failed(coded("ENETUNREACH"))],
    ["the socket's own error, not wrapped", coded("ENOTFOUND")],
    ["every address without a route", failed(Object.assign(new AggregateError([coded("ENETUNREACH"), coded("ENETUNREACH")]), { code: "ENETUNREACH" }))],
    ["Chrome: the name", "net::ERR_NAME_NOT_RESOLVED"],
    ["Chrome: no network", "net::ERR_INTERNET_DISCONNECTED"],
    ["Playwright's sentence", new Error("page.goto: net::ERR_NAME_NOT_RESOLVED at https://example.test/")],
  ])("never reached: %s", (_name, error) => expect(reachOf(error)).toBe("never_reached"));

  it.each([
    ["refused", failed(coded("ECONNREFUSED"))],
    ["reset", failed(coded("ECONNRESET"))],
    ["timed out", failed(coded("ETIMEDOUT"))],
    ["undici's connect timeout", failed(coded("UND_ERR_CONNECT_TIMEOUT"))],
    ["our own abort", Object.assign(new Error("aborted"), { name: "AbortError" })],
    ["a certificate", failed(coded("CERT_HAS_EXPIRED"))],
    ["a host a firewall may hide", failed(coded("EHOSTUNREACH"))],
    ["no IPv6 route in front of an IPv4 refusal", failed(Object.assign(new AggregateError([coded("ENETUNREACH"), coded("ECONNREFUSED")]), { code: "ENETUNREACH" }))],
    ["Chrome: reset", "net::ERR_CONNECTION_RESET"],
    ["Chrome: TLS", "net::ERR_SSL_PROTOCOL_ERROR"],
    ["Chrome: address unreachable", "net::ERR_ADDRESS_UNREACHABLE"],
    ["an error that says nothing", new Error("fetch failed")],
    ["nothing", undefined],
  ])("ambiguous: %s", (_name, error) => expect(reachOf(error)).toBe("ambiguous"));

  it("reads Node's own error of a closed local port as ambiguous", async () => {
    const server = createServer();
    const port = await new Promise<number>((go) => server.listen(0, "127.0.0.1", () => go((server.address() as { port: number }).port)));
    await new Promise((go) => server.close(go));
    expect(reachOf(await fetch(`http://127.0.0.1:${port}/`).catch((error: unknown) => error))).toBe("ambiguous");
  });
});

describe("the item's metadata read and the Archive's stop", () => {
  const read = async (error: unknown) => {
    const told: unknown[] = [];
    const reader = makeMetadataReader({ fetch: async () => { throw error; }, step: async () => undefined, told: (answer) => (told.push(answer), null) });
    return { answer: await reader("bwb_ITEM"), told };
  };
  it("tells nothing of a request that never left us, and still answers unreadable", async () => {
    for (const code of ["ENOTFOUND", "EAI_AGAIN", "ENETUNREACH"]) expect(await read(failed(coded(code))), code).toEqual({ answer: { verdict: "unreadable", imagecount: null }, told: [] });
  });
  it("tells the ambiguous ones as before", async () => {
    expect((await read(failed(coded("ECONNREFUSED")))).told).toEqual(["refused"]);
    for (const code of ["ECONNRESET", "ETIMEDOUT", "EHOSTUNREACH", "CERT_HAS_EXPIRED"]) expect((await read(failed(coded(code)))).told, code).toEqual(["dropped"]);
    expect((await read(Object.assign(new Error("x"), { name: "AbortError" }))).told).toEqual(["dropped"]);
  });
});
