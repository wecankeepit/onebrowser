/**
 * Card NU3b: the dashboard opened signed in by a one-time code (docs/api.md, "a one-time code"). The whole app is built in memory with a stand-in profile:
 * no listener, no browser, nothing started. The page's script runs against a stand-in window.
 */
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/api/server.ts";
import { SIGN_IN_CODE_MS, SIGN_IN_CODES_HELD, SignInCodes } from "../src/api/sign-in.ts";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { canAsk, signInFromHash, tradeCode } from "../src/ui/sign-in.js";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const TOKEN = "test-token-exampleddddddddddddddddd";
const PAGE = { host: "127.0.0.1:7700", origin: "http://127.0.0.1:7700" };
const logged: string[] = [];
let store: Store;
let registry: Registry;
let app: ReturnType<typeof buildApp>;

/** Another run of the daemon over the same store: its own codes. The caller awaits `ready`. */
function daemon(): ReturnType<typeof buildApp> {
  return buildApp({
    logger: pino({ level: "trace" }, { write: (line: string) => void logged.push(line) }),
    configStore: { current: { config: registry.config } } as never,
    registry,
    token: TOKEN,
    version: "0.1.0",
    build: "test",
    startedAt: new Date(),
    whois: async () => null,
  });
}

beforeEach(async () => {
  logged.length = 0;
  store = new Store(":memory:");
  registry = new Registry({ config: parseConfig(configYaml()), store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  app = daemon();
  await app.ready();
});
afterEach(async () => {
  await app.close();
  store.close();
});

const ask = (headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` }, remoteAddress = "127.0.0.1", on = app) => on.inject({ method: "POST", url: "/api/sign-in/code", headers, remoteAddress });
const trade = (code: unknown, headers: Record<string, string> = PAGE, remoteAddress = "127.0.0.1", on = app) =>
  on.inject({ method: "POST", url: "/api/sign-in/redeem", headers: { "content-type": "application/json", ...headers }, remoteAddress, payload: JSON.stringify({ code }) });
const code = async (): Promise<string> => (await ask()).json().code;

describe("asking for a code", () => {
  it("gives one to the token from this computer, a different one each time, 256 bits", async () => {
    const answer = await ask();
    expect(answer.statusCode).toBe(201);
    expect(answer.headers["cache-control"]).toBe("no-store");
    expect(answer.json()).toEqual({ code: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), expires_in_s: 60 });
    expect((await ask()).json().code).not.toBe(answer.json().code);
  });

  it("gives none without the token, with a wrong one, from another machine, or passed on by something", async () => {
    expect((await ask({})).statusCode).toBe(401);
    expect((await ask({ authorization: "Bearer wrong" })).statusCode).toBe(401);
    for (const from of ["192.168.1.9", "100.101.102.103", "::1"]) expect((await ask(undefined, from)).statusCode, from).toBe(403);
    expect((await ask({ authorization: `Bearer ${TOKEN}`, "x-forwarded-for": "203.0.113.9" })).statusCode).toBe(403);
  });
});

describe("trading a code", () => {
  it("gives the token once, to the page itself, and records it without the code or the token", async () => {
    const issued = await code();
    const first = await trade(issued);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ token: TOKEN });
    expect(first.headers["cache-control"]).toBe("no-store");
    // Used twice.
    const second = await trade(issued);
    expect(second.statusCode).toBe(403);
    expect(second.body).not.toContain(TOKEN);
    const events = JSON.stringify(store.recentEvents(50));
    expect(events + logged.join("")).not.toContain(issued);
    expect(events + logged.join("")).not.toContain(TOKEN);
    expect(events).toContain("auth.page_sign_in");
  });

  it("refuses another origin, a renamed address and a missing origin, and the code is still good afterwards", async () => {
    const issued = await code();
    for (const headers of [
      { host: PAGE.host, origin: "http://evil.example" },
      { host: PAGE.host, origin: "null" },
      { host: PAGE.host, origin: "http://localhost:7700" },
      { host: PAGE.host, origin: "http://127.0.0.1:9999" },
      { host: PAGE.host },
      // A page elsewhere whose name has been pointed at this computer: its origin and address agree, and are not this computer's.
      { host: "evil.example:7700", origin: "http://evil.example:7700" },
    ] as Record<string, string>[]) {
      expect((await trade(issued, headers)).statusCode, JSON.stringify(headers)).toBe(403);
    }
    expect((await trade(issued)).statusCode).toBe(200);
  });

  it("refuses another machine's address and a relayed request", async () => {
    const issued = await code();
    for (const from of ["192.168.1.9", "100.101.102.103", "::1"]) expect((await trade(issued, PAGE, from)).statusCode, from).toBe(403);
    expect((await trade(issued, { ...PAGE, "tailscale-user-login": "someone@example.test" })).statusCode).toBe(403);
    expect((await trade(issued)).statusCode).toBe(200);
  });

  it("forgets every code at a restart", async () => {
    const issued = await code();
    const restarted = daemon();
    await restarted.ready();
    try {
      expect((await trade(issued, PAGE, "127.0.0.1", restarted)).statusCode).toBe(403);
    } finally {
      await restarted.close();
    }
  });

  it("refuses a made-up code and a body that is not the one thing asked for, without quoting it", async () => {
    expect((await trade("A".repeat(43))).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/sign-in/redeem", headers: { ...PAGE, "content-type": "text/plain" }, payload: "code=x" })).statusCode).toBe(415);
    for (const payload of ['{"code":1}', '{"code":"a","more":1}', "not json SECRETCODE", "[]"]) {
      const answer = await app.inject({ method: "POST", url: "/api/sign-in/redeem", headers: { ...PAGE, "content-type": "application/json" }, payload });
      expect(answer.statusCode, payload).toBe(400);
      expect(answer.body).not.toContain("SECRETCODE");
    }
  });

  it("opens no other route: the rest of the API still needs the token", async () => {
    expect((await app.inject({ method: "GET", url: "/api/status", headers: PAGE })).statusCode).toBe(401);
  });
});

describe("how long and how many", () => {
  it("is good for under a minute, too late after it", () => {
    let now = 1000;
    const codes = new SignInCodes(() => now);
    const early = codes.issue();
    const late = codes.issue();
    now += SIGN_IN_CODE_MS - 1;
    expect(codes.redeem(early)).toBe(true);
    now += 1;
    expect(codes.redeem(late)).toBe(false);
  });

  it("holds four at most, the oldest forgotten first", () => {
    const codes = new SignInCodes();
    const all = Array.from({ length: SIGN_IN_CODES_HELD + 1 }, () => codes.issue());
    expect(codes.redeem(all[0]!)).toBe(false);
    for (const later of all.slice(1)) expect(codes.redeem(later)).toBe(true);
  });
});

describe("the page", () => {
  function page(hash: string, answer: { ok: boolean; token?: unknown } | "fail") {
    const did: string[] = [];
    const kept: Record<string, string> = {};
    const win = {
      location: { hash, pathname: "/ui/", search: "" },
      history: { replaceState: (_: unknown, __: string, url: string) => void did.push(`address:${url}`) },
      localStorage: { setItem: (k: string, v: string) => void (kept[k] = v) },
      fetch: async (url: string, init: { method: string; body: string }) => {
        did.push(`${init.method} ${url} ${init.body}`);
        if (answer === "fail") throw new Error("down");
        return { ok: answer.ok, json: async () => ({ token: answer.token }) };
      },
    };
    return { win, did, kept };
  }
  const CODE = "c".repeat(43);

  it("takes the code out of the address before it sends anything, keeps the token as the dialog does, and asks to load afresh", async () => {
    const { win, did, kept } = page(`#code=${CODE}`, { ok: true, token: "t-1" });
    expect(await signInFromHash(win)).toBe(true);
    expect(did).toEqual(["address:/ui/", `POST /api/sign-in/redeem {"code":"${CODE}"}`]);
    expect(kept).toEqual({ "onebrowser.token": "t-1" });
  });

  it("keeps nothing when refused or unreachable, and leaves an ordinary address alone", async () => {
    for (const answer of [{ ok: false }, { ok: true, token: "" }, "fail"] as const) {
      const { win, kept } = page(`#code=${CODE}`, answer);
      expect(await signInFromHash(win)).toBe(false);
      expect(kept).toEqual({});
    }
    const other = page("#review", { ok: true, token: "t" });
    expect(await signInFromHash(other.win)).toBe(false);
    expect(other.did).toEqual([]);
    const junk = page("#code=<script>", { ok: true, token: "t" });
    expect(await signInFromHash(junk.win)).toBe(false);
    expect(junk.did).toEqual(["address:/ui/"]);
  });

  it("has the page call nothing while a call could only be refused", () => {
    const at = (hostname: string, held: string | null, signing = false) => ({ location: { hostname }, onebrowserSigningIn: signing, localStorage: { getItem: () => held } });
    for (const here of ["127.0.0.1", "localhost", "[::1]"]) expect(canAsk(at(here, null) as never), here).toBe(false);
    expect(canAsk(at("127.0.0.1", "t") as never)).toBe(true);
    // By a Tailscale name the owner's own sign-in can carry a request, so the page tries.
    expect(canAsk(at("mini.tail-scale.ts.net", null) as never)).toBe(true);
    // While the code is being traded, the rest of the page holds still.
    expect(canAsk(at("127.0.0.1", "old", true) as never)).toBe(false);
  });

  it("holds every other call until the code is answered, then lets a stored key count if the code did not work", async () => {
    for (const works of [true, false]) {
      const seen: string[] = [];
      const kept: Record<string, string> = { "onebrowser.token": "old" };
      const win = {
        location: { hash: `#code=${CODE}`, hostname: "127.0.0.1", pathname: "/ui/", search: "", reload: () => void seen.push("reload") },
        history: { replaceState: () => undefined },
        localStorage: { getItem: (k: string) => kept[k] ?? null, setItem: (k: string, v: string) => void (kept[k] = v) },
        fetch: async () => {
          seen.push(`may others ask: ${canAsk(win as never)}`);
          return { ok: works, json: async () => ({ token: "new" }) };
        },
        Event,
        dispatchEvent: (event: Event) => void seen.push(`${event.type}, may others ask: ${canAsk(win as never)}`),
        onebrowserSigningIn: false,
      };
      await tradeCode(win);
      expect(seen).toEqual(works ? ["may others ask: false", "reload"] : ["may others ask: false", "onebrowser:key, may others ask: true"]);
      expect(kept["onebrowser.token"]).toBe(works ? "new" : "old");
    }
  });
});
