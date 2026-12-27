/**
 * The split-DNS responder, M15.
 *
 * It answers for a handful of names and refuses everything else, and the
 * refusals are the interesting part: a resolver on a tailnet that answered for
 * anything would be a resolver for the whole tailnet, and this one exists to
 * redirect three domains for one phone.
 *
 * `dig` runs against it at the bottom, because a DNS server that only satisfies
 * its own encoder is a DNS server nobody has tested.
 */
import { execFile, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { pino } from "pino";
import { describe, expect, it } from "vitest";
import {
  listed,
  normalise,
  respond,
  startResponder,
  type ResponderDeps,
} from "../src/dns/responder.ts";
import { addressBytes, readQuestion, RCODE_OK, RCODE_REFUSED, TYPE_A, TYPE_AAAA } from "../src/dns/wire.ts";

const logger = pino({ level: "silent" });
const DOMAINS = ["nytimes.com", "pgcmls.info"];
const SELF_V4 = "100.102.143.86";

/** A query the way a resolver sends one. */
function query(name: string, type = TYPE_A, id = 0x1234): Buffer {
  const labels = name.split(".").filter(Boolean);
  const body = Buffer.concat([
    ...labels.map((label) => Buffer.concat([Buffer.from([label.length]), Buffer.from(label, "latin1")])),
    Buffer.from([0]),
  ]);
  const packet = Buffer.alloc(12 + body.length + 4);
  packet.writeUInt16BE(id, 0);
  packet.writeUInt16BE(0x0100, 2); // recursion desired, as a client sends
  packet.writeUInt16BE(1, 4);
  body.copy(packet, 12);
  packet.writeUInt16BE(type, 12 + body.length);
  packet.writeUInt16BE(1, 12 + body.length + 2);
  return packet;
}

const deps = (over: Partial<ResponderDeps> = {}): ResponderDeps => ({
  domains: () => DOMAINS,
  modeFor: () => "via",
  selfAddress: (type) => (type === TYPE_A ? SELF_V4 : null),
  logger,
  ...over,
});

const rcodeOf = (reply: Buffer) => reply.readUInt16BE(2) & 0xf;
const answersIn = (reply: Buffer) => reply.readUInt16BE(6);

describe("which names this responder is for", () => {
  it("covers a listed domain and anything under it", () => {
    expect(listed("nytimes.com", DOMAINS)).toBe(true);
    expect(listed("www.nytimes.com", DOMAINS)).toBe(true);
    expect(listed("WWW.NYTIMES.COM.", DOMAINS)).toBe(true);
  });

  /** The suffix trap again: somebody else's domain is not a subdomain. */
  it("is not fooled by a name that merely ends with the text", () => {
    expect(listed("evilnytimes.com", DOMAINS)).toBe(false);
    expect(listed("example.com", DOMAINS)).toBe(false);
  });
});

describe("what it answers", () => {
  it("points a device in reading mode at the mini", async () => {
    const reply = (await respond(query("www.nytimes.com"), "100.64.0.2", deps()))!;
    expect(rcodeOf(reply)).toBe(RCODE_OK);
    expect(answersIn(reply)).toBe(1);
    // The address is the last four bytes of an A answer.
    expect([...reply.subarray(reply.length - 4)]).toEqual([100, 102, 143, 86]);
  });

  it("hands back the real answer to a device in direct mode", async () => {
    const reply = (await respond(
      query("www.nytimes.com"),
      "100.64.0.2",
      deps({ modeFor: () => "direct", resolveReal: async () => ["151.101.1.164"] }),
    ))!;
    expect(rcodeOf(reply)).toBe(RCODE_OK);
    expect([...reply.subarray(reply.length - 4)]).toEqual([151, 101, 1, 164]);
  });

  it("echoes the query id, or a resolver will not believe it", async () => {
    const reply = (await respond(query("www.nytimes.com", TYPE_A, 0xbeef), "100.64.0.2", deps()))!;
    expect(reply.readUInt16BE(0)).toBe(0xbeef);
  });

  /**
   * Ten seconds, so flipping the switch in the banner is felt in seconds rather
   * than after whatever a resolver decided to cache.
   */
  it("keeps the answer short-lived", async () => {
    const reply = (await respond(query("www.nytimes.com"), "100.64.0.2", deps()))!;
    expect(reply.readUInt32BE(reply.length - 6 - 4)).toBe(10);
  });
});

describe("what it refuses", () => {
  it("refuses a name no profile claims", async () => {
    const reply = (await respond(query("bank.example"), "100.64.0.2", deps()))!;
    expect(rcodeOf(reply)).toBe(RCODE_REFUSED);
    expect(answersIn(reply)).toBe(0);
  });

  /**
   * An address with no signed-in device is not "direct" — it is a stranger.
   * Treating the two the same would make this a resolver for the tailnet.
   */
  it("refuses an address it does not know, rather than serving it", async () => {
    const reply = (await respond(query("www.nytimes.com"), "100.99.99.99", deps({ modeFor: () => null })))!;
    expect(rcodeOf(reply)).toBe(RCODE_REFUSED);
  });

  it("says nothing at all to a packet it cannot parse", async () => {
    expect(await respond(Buffer.from([1, 2, 3]), "100.64.0.2", deps())).toBeNull();
    expect(await respond(Buffer.alloc(0), "100.64.0.2", deps())).toBeNull();
  });

  /** A listed name with a type we do not serve exists, but has no such record. */
  it("gives an empty answer for a type it does not serve on a name it does", async () => {
    const reply = (await respond(query("www.nytimes.com", 15), "100.64.0.2", deps()))!;
    expect(rcodeOf(reply)).toBe(RCODE_OK);
    expect(answersIn(reply)).toBe(0);
  });

  it("gives an empty answer when the mini has no address of that family", async () => {
    const reply = (await respond(query("www.nytimes.com", TYPE_AAAA), "100.64.0.2", deps()))!;
    expect(rcodeOf(reply)).toBe(RCODE_OK);
    expect(answersIn(reply)).toBe(0);
  });
});

describe("addresses on the wire", () => {
  it("writes four bytes for A", () => {
    expect([...addressBytes("1.2.3.4", TYPE_A)!]).toEqual([1, 2, 3, 4]);
  });

  it("writes sixteen for AAAA, compressed or not", () => {
    expect(addressBytes("fd7a:115c:a1e0::1", TYPE_AAAA)).toHaveLength(16);
    expect(addressBytes("fd7a:115c:a1e0:0:0:0:0:1", TYPE_AAAA)).toEqual(
      addressBytes("fd7a:115c:a1e0::1", TYPE_AAAA),
    );
  });

  it("refuses what is not an address of that family", () => {
    expect(addressBytes("1.2.3", TYPE_A)).toBeNull();
    expect(addressBytes("999.1.1.1", TYPE_A)).toBeNull();
    expect(addressBytes("not-an-address", TYPE_AAAA)).toBeNull();
  });

  it("treats a v4-mapped source as the device it is", () => {
    expect(normalise("::ffff:100.64.0.2")).toBe("100.64.0.2");
    expect(normalise("100.64.0.2")).toBe("100.64.0.2");
  });
});

/**
 * A real resolver, on a real socket. Everything above tests the decision; this
 * tests that a DNS client agrees the bytes are DNS.
 */
/**
 * `dig` has to run asynchronously, and that cost an hour.
 *
 * `execFileSync` blocks Node's event loop, so the responder cannot process the
 * UDP `message` event while it waits — dig waits for a reply the server cannot
 * send until dig exits, and dig exits by timing out. The symptom was a bare
 * "Command failed" that looked exactly like a broken responder, and the
 * responder was fine.
 */
const dig = promisify(execFile);

/** Card L0b: `dig` ships with macOS and is a separate package on Linux (bind9-dnsutils); without it these two tests cannot run, and are skipped by name. */
const hasDig = spawnSync("dig", ["-v"], { stdio: "ignore" }).error === undefined;

describe.skipIf(!hasDig)("dig against it (needs the dig program)", () => {
  it("answers a query from dig, and refuses one it should", async () => {
    const responder = await startResponder(deps({ modeFor: () => "via" }), {
      port: 0,
      address: "127.0.0.1",
    });
    try {
      const ask = async (name: string) =>
        (await dig("dig", ["@127.0.0.1", "-p", String(responder.port), name, "A", "+time=3", "+tries=1"])).stdout;

      const ours = await ask("www.nytimes.com");
      expect(ours).toContain("status: NOERROR");
      expect(ours).toContain(SELF_V4);

      const theirs = await ask("bank.example");
      expect(theirs).toContain("status: REFUSED");
    } finally {
      await responder.stop();
    }
  }, 30_000);

  it("answers over TCP too, which a resolver falls back to", async () => {
    const responder = await startResponder(deps(), { port: 0, address: "127.0.0.1" });
    try {
      const { stdout } = await dig("dig", [
        "@127.0.0.1", "-p", String(responder.port), "+tcp", "www.nytimes.com", "A", "+time=3", "+tries=1",
      ]);
      const out = stdout;
      expect(out).toContain("status: NOERROR");
      expect(out).toContain(SELF_V4);
    } finally {
      await responder.stop();
    }
  }, 30_000);
});
