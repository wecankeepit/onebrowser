import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pino } from "pino";
import { ConfigStore } from "../src/config/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import type { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { buildApp } from "../src/api/server.ts";
import type { StatusDocument } from "../src/api/status.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const TOKEN = "test-token-exampleaaaaaaaaaaaaaaaaa";
const STARTED_AT = new Date("2026-09-05T12:00:00Z");

let dir: string;
let app: ReturnType<typeof buildApp>;
/** So a test can build a second app against the same config. */
let sharedConfigStore: ConfigStore;
let registry: Registry;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "onebrowser-server-"));
  const file = join(dir, "profiles.yaml");
  await writeFile(
    file,
    configYaml((doc) => {
      // Long enough that the paced test is never a race with the real clock.
      doc.defaults.pacing.min_interval_ms = 60_000;
    }),
  );
  const configStore = new ConfigStore(file);
  await configStore.load();
  sharedConfigStore = configStore;

  registry = new Registry({
    config: configStore.current.config,
    store: new Store(":memory:"),
    version: "0.1.0",
    build: "test",
    startedAt: STARTED_AT,
    bindAddress: "100.101.102.103",
    port: 7700,
      quietFile: TEST_QUIET_FILE,
  });

  app = buildApp({
    logger: pino({ level: "silent" }),
    configStore,
    registry,
    token: TOKEN,
    version: "0.1.0",
    build: "test",
    startedAt: STARTED_AT,
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await rm(dir, { recursive: true, force: true });
});

const authed = (url: string) =>
  app.inject({ method: "GET", url, headers: { authorization: `Bearer ${TOKEN}` } });

describe("a rehearsal", () => {
  const ask = (payload: unknown) =>
    app.inject({
      method: "POST",
      url: "/api/challenges/rehearsal",
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: payload as object,
    });

  it("needs a token", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/challenges/rehearsal",
      payload: { profile: "nytimes" },
    });
    expect(response.statusCode).toBe(401);
  });

  it("404s for a profile that is not in the config", async () => {
    expect((await ask({ profile: "nowhere" })).statusCode).toBe(404);
  });

  it("refuses a body that does not name a profile", async () => {
    expect((await ask({})).statusCode).toBe(400);
    expect((await ask({ profile: "nytimes", url: "not a url" })).statusCode).toBe(400);
  });

  /**
   * The first rehearsal was raised by a script with its own Registry, which came
   * up with the disabled notifier — so the notification was suppressed and the
   * owner's phone never rang, while the daemon three feet away had a working
   * notifier the whole time. It has to happen inside the daemon, which is what
   * this route is for. With no browser running it cannot, and says so.
   */
  it("says the profile is unavailable rather than pretending", async () => {
    const response = await ask({ profile: "nytimes" });
    expect(response.statusCode).toBe(503);
    expect(response.json().error).toBe("profile_unavailable");
  });
});

describe("quiet mode", () => {
  const ask = (payload: unknown) =>
    app.inject({
      method: "POST",
      url: "/api/quiet",
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: payload as object,
    });

  it("starts quiet and says when it ends", async () => {
    const response = await ask({ minutes: 30 });
    expect(response.statusCode).toBe(200);

    const until = new Date(response.json().quiet_until).getTime();
    const minutes = (until - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(29);
    expect(minutes).toBeLessThan(31);
  });

  const status = () =>
    app.inject({ method: "GET", url: "/api/status", headers: { authorization: `Bearer ${TOKEN}` } });

  it("shows on the status document, which is where the dashboard reads it", async () => {
    await ask({ minutes: 15 });
    expect((await status()).json().quiet_until).not.toBeNull();
  });

  it("ends when asked", async () => {
    await ask({ minutes: 15 });
    const ended = await app.inject({
      method: "DELETE",
      url: "/api/quiet",
      headers: { authorization: `Bearer ${TOKEN}` },
    });

    expect(ended.statusCode).toBe(200);
    expect(ended.json().quiet_until).toBeNull();
    expect((await status()).json().quiet_until).toBeNull();
  });

  it("refuses a length that is not a length", async () => {
    for (const bad of [{ minutes: 0 }, { minutes: -5 }, { minutes: 1.5 }, { minutes: "30" }, {}]) {
      expect((await ask(bad)).statusCode).toBe(400);
    }
  });

  /**
   * Twelve hours is the ceiling. Quiet is "give me my desk back for a bit", not
   * a way to turn the daemon off, and an entitlement left unattended for longer
   * than that would lapse anyway.
   */
  it("refuses more than twelve hours", async () => {
    expect((await ask({ minutes: 720 })).statusCode).toBe(200);
    expect((await ask({ minutes: 721 })).statusCode).toBe(400);
  });

  it("needs a token", async () => {
    expect((await app.inject({ method: "POST", url: "/api/quiet", payload: { minutes: 15 } })).statusCode).toBe(401);
    expect((await app.inject({ method: "DELETE", url: "/api/quiet" })).statusCode).toBe(401);
  });
});

describe("token", () => {
  it("refuses an API request with no token", async () => {
    const response = await app.inject({ method: "GET", url: "/api/status" });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: "unauthorized" });
  });

  it("refuses a wrong token, including one of a different length", async () => {
    for (const token of ["wrong", `${TOKEN}x`, TOKEN.slice(0, -1)]) {
      const response = await app.inject({
        method: "GET",
        url: "/api/status",
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode, token).toBe(401);
    }
  });

  it("refuses a token in the query string on an ordinary route", async () => {
    // A URL reaches request logs, referrers, and shell history, so only the two
    // WebSocket paths, where a browser cannot set a header, may carry it there.
    const response = await app.inject({ method: "GET", url: `/api/status?token=${TOKEN}` });
    expect(response.statusCode).toBe(401);
  });

  it("answers /api/health without a token so the dashboard can tell down from unauthorized", async () => {
    const response = await app.inject({ method: "GET", url: "/api/health" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ ok: true, version: "0.1.0" });
  });

  // Which commit this process runs, so a restart can be checked against the
  // snapshot it was meant to run (scripts/safe-restart.sh reads it).
  it("says which build it runs", async () => {
    const response = await app.inject({ method: "GET", url: "/api/health" });
    expect(typeof response.json().build).toBe("string");
    expect(response.json().build.length).toBeGreaterThan(0);
    expect(["match", "differ", "unknown"]).toContain(response.json().dependencies);
  });
});

describe("GET /api/status", () => {
  it("returns the section 6 document", async () => {
    const response = await authed("/api/status");
    expect(response.statusCode).toBe(200);
    const status = response.json() as StatusDocument;

    expect(Object.keys(status).sort()).toEqual([
      "accounts",
      "attention",
      "events", "not_working",
      "profiles",
      "quiet_by",
      "quiet_elsewhere",
      "quiet_until",
      "service",
    ]);
    expect(status.service.bind).toBe("100.101.102.103:7700");
    expect(status.service.started_at).toBe(STARTED_AT.toISOString());
    expect(status.service.uptime_s).toBeGreaterThan(0);
    expect(status.service.home_ip).toBeNull();
    expect(status.attention).toEqual([]);
  });

  it("reports a profile that was never launched as stopped, not as a placeholder", async () => {
    // The daemon has finished its launch loop by the time anybody is reading
    // status in anger; before that a profile with no supervisor reads
    // `starting`, which is the honest answer and has its own test in
    // dashboard.test.ts. See `markBooted`.
    registry.markBooted();
    const status = (await authed("/api/status")).json() as StatusDocument;
    expect(status.profiles.map((p) => p.id)).toEqual(["anon", "nytimes"]);
    for (const profile of status.profiles) {
      expect(profile.state, profile.id).toBe("stopped");
      expect(profile.pid, profile.id).toBeNull();
      expect(profile.mem_mb, profile.id).toBeNull();
      expect(profile.sessions, profile.id).toEqual({ active: 0, today: 0 });
      expect(profile.navigations_today, profile.id).toBe(0);
      expect(profile.breaker, profile.id).toEqual({ state: "closed", until: null });
    }
  });

  it("keeps the anon and subs shapes distinct", async () => {
    const status = (await authed("/api/status")).json() as StatusDocument;
    const anon = status.profiles.find((p) => p.id === "anon")!;
    const nytimes = status.profiles.find((p) => p.id === "nytimes")!;

    expect(anon.class).toBe("anon");
    expect(anon.auth).toBe("n/a");
    expect(anon.sso_roundtrips_today).toBeUndefined();
    expect(anon.keepalive).toBeNull();
    expect(anon.reset).toEqual({ last_at: null, next_at: null });

    expect(nytimes.class).toBe("subs");
    expect(nytimes.auth).toBe("unknown");
    expect(nytimes.sso_roundtrips_today).toBe(0);
    expect(nytimes.reset).toBeNull();
    expect(nytimes.keepalive).toEqual({
      mode: "interval",
      // Null in interval mode, and the recipe's name in recipe mode. Reading
      // this document on 7 September 2026 I went looking for a `refresh` field,
      // found none, and reported the refresh unconfigured — when it was here
      // under the other mechanism's name.
      recipe: null,
      every: "3d",
      last_at: null,
      last_result: null,
      next_at: null,
      expires_at: null,
    });
  });

  it("gives every profile the fields the dashboard reads", async () => {
    const status = (await authed("/api/status")).json() as StatusDocument;
    for (const profile of status.profiles) {
      expect(Object.keys(profile)).toEqual(
        expect.arrayContaining([
          "id",
          "class",
          "state",
          "pid",
          "cdp_port",
          "mem_mb",
          "egress_ip",
          "auth",
          "auth_checked_at",
          "sessions",
          "navigations_today",
          "denials_today",
          "interstitials_today",
          "breaker",
          "pacing",
          "reset",
          "keepalive",
        ]),
      );
    }
  });

  it("returns the event tail, newest first and no more than fifty", async () => {
    for (let i = 0; i < 60; i++) {
      registry.record({ level: "info", type: "test.event", msg: `event ${i}`, profile: "anon" });
    }
    const status = (await authed("/api/status")).json() as StatusDocument;
    expect(status.events).toHaveLength(50);
    expect(status.events[0]!.msg).toBe("event 59");
  });
});

describe("GET /api/events", () => {
  it("pages further back than the status tail", async () => {
    for (let i = 0; i < 60; i++) {
      registry.record({ level: "info", type: "test.event", msg: `event ${i}`, profile: "anon" });
    }
    const response = await authed("/api/events?limit=500");
    expect(response.statusCode).toBe(200);
    expect(response.json().events.length).toBeGreaterThan(50);
  });

  it("filters by profile and by type", async () => {
    registry.record({ level: "warn", type: "policy.denied", msg: "nope", profile: "nytimes" });
    const byType = await authed("/api/events?type=policy.denied");
    expect(byType.json().events.map((e: { msg: string }) => e.msg)).toEqual(["nope"]);

    const byProfile = await authed("/api/events?profile=nytimes&type=policy.denied");
    expect(byProfile.json().events).toHaveLength(1);
    expect((await authed("/api/events?profile=ft")).json().events).toEqual([]);
  });

  it("rejects a limit it will not honour", async () => {
    expect((await authed("/api/events?limit=9000")).statusCode).toBe(400);
    expect((await authed("/api/events?nonsense=1")).statusCode).toBe(400);
  });

  it("needs a token", async () => {
    expect((await app.inject({ method: "GET", url: "/api/events" })).statusCode).toBe(401);
  });
});

describe("GET /api/challenges/:id", () => {
  it("returns the challenge a 409 pointed at", async () => {
    registry.store.insertChallenge({
      id: "ch_poll",
      profile: "nytimes",
      kind: "login",
      url: "https://myaccount.nytimes.com/auth/login",
      title: "Log in",
      detected_at: new Date().toISOString(),
      detected_during: "keepalive",
      session_id: null,
      handler: "notify",
      resolved_at: null,
      resolution: null,
      resolve_seconds: null,
      acknowledged_at: null,
    });
    const response = await authed("/api/challenges/ch_poll");
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ id: "ch_poll", kind: "login", resolved_at: null });
  });

  it("404s for one that does not exist", async () => {
    expect((await authed("/api/challenges/ch_nope")).statusCode).toBe(404);
  });
});

describe("GET /api/config", () => {
  it("serves the loaded file and its path for the dashboard's config panel", async () => {
    const response = await authed("/api/config");
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.file).toContain("profiles.yaml");
    expect(body.text).toContain("version: 1");
    expect(body.profiles).toEqual([
      { id: "anon", class: "anon", cdp_port: 7710 },
      { id: "nytimes", class: "subs", cdp_port: 7711 },
    ]);
  });

  it("needs a token", async () => {
    expect((await app.inject({ method: "GET", url: "/api/config" })).statusCode).toBe(401);
  });
});

describe("POST /api/search", () => {
  const post = (body: unknown) =>
    app.inject({
      method: "POST",
      url: "/api/search",
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: body as object,
    });

  it("needs a token", async () => {
    const response = await app.inject({ method: "POST", url: "/api/search", payload: { q: "x" } });
    expect(response.statusCode).toBe(401);
  });

  it("rejects a body without a query", async () => {
    for (const body of [{}, { q: "" }, { q: "   " }, { query: "x" }, { q: "x", extra: 1 }]) {
      const response = await post(body);
      expect(response.statusCode, JSON.stringify(body)).toBe(400);
      expect(response.json().error).toBe("bad_request");
    }
  });

  it("refuses when the anon profile is not running", async () => {
    // No supervisor is attached in this suite, so the profile is stopped.
    const response = await post({ q: "onebrowser" });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: "profile_unavailable", state: "stopped" });
  });

  it("refuses with next_allowed_at when the slot is further off than the caller can wait", async () => {
    // A running profile whose browser is never reached, because pacing decides
    // first. Section 10: wait up to thirty seconds, otherwise 503 paced.
    const stub = {
      profile: registry.anon,
      state: "running",
      browser: { isConnected: () => true },
      crashLooped: false,
      on() {},
    } as unknown as ChromeSupervisor;
    registry.attach(stub);
    registry.pacer("anon").record(Date.now());

    const response = await post({ q: "onebrowser" });
    expect(response.statusCode).toBe(503);
    const body = response.json();
    expect(body.error).toBe("paced");
    expect(body.wait_ms).toBeGreaterThan(30_000);
    expect(new Date(body.next_allowed_at).getTime()).toBeGreaterThan(Date.now());

    const status = (await authed("/api/status")).json() as StatusDocument;
    const anon = status.profiles.find((p) => p.id === "anon")!;
    expect(anon.pacing.next_allowed_at).toBe(body.next_allowed_at);
    expect(status.events[0]).toMatchObject({ type: "policy.paced", profile: "anon" });
  });
});

describe("the static dashboard", () => {
  it("serves /ui/ without a token", async () => {
    const response = await app.inject({ method: "GET", url: "/ui/" });
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("<title>onebrowser</title>");
  });

  it("tells the pages which optional parts are set up, so that they ask for no other (card NU3)", async () => {
    expect((await app.inject({ method: "GET", url: "/ui/" })).body).toContain('<meta name="onebrowser-parts" content="">');
    for (const [set, content] of [[{ seats: {} }, "catalog"], [{ seats: { bridge: {} } }, "bridge catalog"], [{ front_page: {} }, "front"], [{ payments: {} }, "payments"], [{ bmoretgif: {} }, "bmoretgif"], [{ home: { page: "https://example.org/" } }, "home"]] as const) {
      const other = buildApp({ logger: pino({ level: "silent" }), configStore: { current: { config: { ...registry.config, ...set } } } as never, registry, token: TOKEN, version: "0.1.0", build: "test", startedAt: STARTED_AT });
      await other.ready();
      for (const url of ["/ui/", "/ui/front.html"]) expect((await other.inject({ method: "GET", url })).body).toContain(`<meta name="onebrowser-parts" content="${content}">`);
      await other.close();
    }
  });

  it("serves the stylesheet and the script", async () => {
    for (const path of ["/ui/style.css", "/ui/app.js"]) {
      expect((await app.inject({ method: "GET", url: path })).statusCode, path).toBe(200);
    }
  });

  it("redirects the root to the dashboard", async () => {
    const response = await app.inject({ method: "GET", url: "/" });
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe("/ui/");
  });
});

/**
 * Sending the owner to a sign-in page on one of their own profiles.
 *
 * Some sites cannot be logged into by a recipe and the honest answer is not a
 * cleverer recipe: Tapesearch puts a Cloudflare check in front of its identity
 * provider, and this daemon will not answer one. So the daemon opens the page
 * and raises a login challenge, and the owner arrives by the same
 * notification and live view they would for a wall the daemon hit on its own.
 */
describe("asking the owner to sign in", () => {
  const signin = (profile: string, body?: unknown) =>
    app.inject({
      method: "POST",
      url: `/api/profiles/${profile}/signin`,
      headers: { authorization: `Bearer ${TOKEN}` },
      ...(body === undefined ? {} : { payload: body as object }),
    });

  it("needs the owner token", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/profiles/nytimes/signin",
      payload: { url: "https://www.nytimes.com/" },
    });
    expect(response.statusCode).toBe(401);
  });

  it("refuses the anonymous profile, which is signed in to nothing by design", async () => {
    const response = await signin("anon", { url: "https://example.com/" });
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe("not_a_subs_profile");
  });

  it("404s a profile that does not exist", async () => {
    const response = await signin("nope", { url: "https://example.com/" });
    expect(response.statusCode).toBe(404);
  });

  /**
   * **The daemon's own origin, refused with a reason rather than allowed here
   * and blocked silently a moment later.**
   *
   * `decideNavigation` takes the daemon origin as an *optional* parameter and
   * `isDaemonOrigin` returns false when it is absent — **fail-open on a rule,
   * without saying so.** This route omitted it, so it answered `allowed`, the
   * navigation went ahead, and the watch blocked it: the owner got a page
   * that did not load and no reason at all. Not a hole, since the watch does
   * refuse it — **a diagnostic one**, and precisely the outcome the check was
   * added to prevent.
   */
  it("refuses the daemon's own origin, and says why", async () => {
    const response = await signin("nytimes", { url: "http://127.0.0.1:7700/ui/" });
    expect(response.statusCode, "allowed here, and silently blocked later").toBe(403);
    expect(response.json().error).toBe("class_boundary");
    expect(
      response.json().detail,
      "refused without a reason is the failure this call exists to avoid",
    ).toMatch(/daemon/i);
  });

  it("insists on an absolute URL", async () => {
    expect((await signin("nytimes", { url: "/auth/login" })).statusCode).toBe(400);
    expect((await signin("nytimes", {})).statusCode).toBe(400);
  });

  it("refuses a URL that would cross the class boundary", async () => {
    // A subs profile may not be sent to Google, sign-in or not. The route asks
    // the same rule the navigation watch would apply a moment later.
    const response = await signin("nytimes", { url: "https://www.google.com/" });
    expect(response.statusCode).toBe(403);
    expect(response.json().error).toBe("class_boundary");
  });

  it("503s when the profile is not running, rather than pretending", async () => {
    // Nothing is attached in this suite, so there is no browser to open a page
    // in. That is the honest answer and it comes before any challenge is raised.
    const response = await signin("nytimes", { url: "https://www.nytimes.com/account" });
    expect(response.statusCode).toBe(503);
    expect(response.json().error).toBe("profile_unavailable");
  });
});

/**
 * The via reading proxy, plan section 14 (M11).
 *
 * The document path needs a browser and is covered end to end elsewhere; what
 * is pinned here is everything that must be true before a page is ever fetched.
 */
describe("the via reading proxy", () => {
  /**
   * This used to include `/via/` and assert 401 on it, which is what stranded
   * the operator: the sign-in form is on `/via/`, so guarding it meant no new
   * device could ever sign in. The rule the test was reaching for was never
   * "no token, no page at `/via/`" — it was "no token, no *fetched page*", and
   * that is what is asserted now. The entry page is covered above: it comes
   * back 200 carrying the form and nothing else.
   */
  it("never fetches a page without a token", async () => {
    for (const url of ["/via?url=https://example.com/", "/via/anon?url=https://example.com/"]) {
      const response = await app.inject({ method: "GET", url });
      expect(response.statusCode, url).toBe(401);
    }
  });

  /**
   * M35 (9 October 2026): the front page's story links go through /via, and a
   * device that was not signed in got the auth hook's page, whose only link was
   * `/via/`: it signed in and then had to find the story again. The link now
   * carries the story to /via/signin, which returns to it after the sign-in.
   */
  it("sends a device that is not signed in to the sign-in with the story, not without it", async () => {
    const story = "https://www.nytimes.com/section/world?x=1&y=2";
    for (const path of ["/via", "/via/anon"]) {
      const response = await app.inject({
        method: "GET",
        url: `${path}?url=${encodeURIComponent(story)}`,
        headers: { accept: "text/html" },
      });
      expect(response.statusCode, path).toBe(401);
      expect(response.body, path).toContain(`href="/via/signin?url=${encodeURIComponent(story)}"`);
    }
  });

  it("names an asset read in the refusal it records", async () => {
    await app.inject({ method: "GET", url: "/via/anon?url=https%3A%2F%2Fexample.com%2Fpic.jpg&as=asset" });
    const refusal = registry.store
      .recentEvents(50)
      .find((e) => e.type === "auth.refused" && e.msg.includes("/via/anon (an asset)"));
    expect(refusal).toBeDefined();
  });

  it("keeps the plain sign-in link when there is no http(s) story to carry", async () => {
    for (const url of ["/via", "/via?url=javascript%3Aalert(1)", "/via?url=ftp%3A%2F%2Fexample.com%2F", "/api/status?url=https%3A%2F%2Fexample.com%2F"]) {
      const response = await app.inject({ method: "GET", url, headers: { accept: "text/html" } });
      expect(response.statusCode, url).toBe(401);
      expect(response.body, url).toContain('href="/via/"');
      expect(response.body, url).not.toContain("/via/signin?url=");
    }
  });

  it("serves an entry page a phone can bookmark", async () => {
    const response = await authed("/via/");
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/html");
    // A URL field and a profile picker; the plan asks for both.
    expect(response.body).toContain('name="url"');
    expect(response.body).toContain('name="profile"');
    expect(response.body).toContain("nytimes");
  });

  it("asks for a URL rather than guessing when none is given", async () => {
    const response = await authed("/via");
    expect(response.statusCode).toBe(400);
    expect(response.body).toContain("?url=");
  });

  it("refuses the addresses that would make it a door into the network", async () => {
    for (const target of [
      "http://192.168.1.1/",
      "http://127.0.0.1:7700/api/status",
      "http://169.254.169.254/latest/meta-data/",
      "http://100.64.0.1/",
      "http://mini.local/",
      "file:///etc/passwd",
    ]) {
      const response = await authed(`/via/anon?url=${encodeURIComponent(target)}`);
      expect(response.statusCode, target).toBe(403);
    }
  });

  /**
   * The same class boundary a session gets, on the same code path. "The
   * owner asked for it" has never let a subs profile reach Google, and a
   * reading proxy is not the place to start.
   */
  it("applies the class boundary exactly as a session does", async () => {
    const refused = await authed(`/via/nytimes?url=${encodeURIComponent("https://www.google.com/search?q=x")}`);
    expect(refused.statusCode).toBe(403);
    expect(refused.body.toLowerCase()).toContain("google");
  });

  /**
   * An asset must not become a navigation. A page with forty images would
   * otherwise be forty-one page loads and forty-one pacing slots.
   */
  it("refuses an asset by the same rules as a document", async () => {
    for (const target of ["http://192.168.1.1/logo.png", "http://127.0.0.1:7700/x.css"]) {
      const response = await authed(`/via/anon?url=${encodeURIComponent(target)}&as=asset`);
      expect(response.statusCode, target).toBe(403);
    }
  });

  it("keeps the class boundary on assets too", async () => {
    const refused = await authed(
      `/via/nytimes?url=${encodeURIComponent("https://www.google.com/logo.png")}&as=asset`,
    );
    expect(refused.statusCode).toBe(403);
  });

  it("answers an asset as text, not as an error page inside an img", async () => {
    // Nothing is attached, so this cannot be fetched; what matters is that a
    // broken image does not become a full HTML error document.
    const response = await authed(
      `/via/anon?url=${encodeURIComponent("https://example.com/x.png")}&as=asset`,
    );
    expect(response.statusCode, response.body.slice(0, 300)).toBe(503);
    expect(response.headers["content-type"]).toContain("text/plain");
  });

  it("404s a profile that does not exist", async () => {
    const response = await authed(`/via/nope?url=${encodeURIComponent("https://example.com/")}`);
    expect(response.statusCode).toBe(404);
  });

  it("says the profile is not running rather than hanging", async () => {
    // Nothing is attached in this suite, so there is no browser to fetch with.
    const response = await authed(`/via/anon?url=${encodeURIComponent("https://example.com/")}`);
    expect(response.statusCode).toBe(503);
    // eslint-disable-next-line no-console -- shown only when this fails
    expect(response.body, response.body.slice(0, 400)).toContain("anon");
  });
});

/**
 * Signing a device in for reading, plan section 14 (M11).
 *
 * A /via/ page is a top-level navigation from a home-screen shortcut, so no
 * header arrives. src/api/auth.ts already refused query tokens everywhere a
 * header is possible, and via is that rule's worst case — the token would ride
 * in every rewritten link on every page. So: a cookie, and the cookie is not
 * the token.
 */
describe("a device signed in for reading", () => {
  const signin = (payload: unknown) =>
    app.inject({ method: "POST", url: "/via/signin", payload: payload as object });

  const cookieFrom = (response: { headers: Record<string, unknown> }) =>
    String(response.headers["set-cookie"] ?? "");

  it("refuses the wrong token, and issues nothing", async () => {
    const response = await signin({ token: "not-the-xxxxn" });
    expect(response.statusCode).toBe(401);
    expect(response.headers["set-cookie"]).toBeUndefined();
  });

  it("takes the token in the body, never the query", async () => {
    // A query token would land in request logs, history and referrers, which
    // is the whole reason this is a cookie and not a query parameter.
    const viaQuery = await app.inject({ method: "POST", url: `/via/signin?token=${TOKEN}` });
    expect(viaQuery.statusCode).toBe(401);

    const viaBody = await signin({ token: TOKEN });
    expect(viaBody.statusCode).toBe(200);
  });

  /**
   * `Lax`, not `Strict`, and the change is about Android rather than taste.
   *
   * Strict was chosen on the belief that a share-sheet open or a home-screen
   * shortcut is a direct navigation and carries the cookie. On Chrome for
   * Android it is not: a navigation that begins in another app is not
   * same-site, the cookie is omitted, and the owner was told "This device is
   * not signed in" seconds after their device row had been read. What Strict
   * was protecting is now the Sec-Fetch-Site check on the fetching route, which
   * can ask instead of failing silently.
   */
  it("sets a cookie scoped to via, HttpOnly and Lax", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/via/signin",
      payload: new URLSearchParams({ token: TOKEN }).toString(),
      headers: { "content-type": "application/x-www-form-urlencoded" },
    });
    const cookie = String(response.headers["set-cookie"]);
    expect(cookie).toContain("Path=/via");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).not.toContain("SameSite=Strict");
  });

  it("is not the token, so the cookie jar never holds it", async () => {
    const header = cookieFrom(await signin({ token: TOKEN }));
    expect(header).not.toContain(TOKEN);
  });

  it("opens via, and only via", async () => {
    const header = cookieFrom(await signin({ token: TOKEN }));
    const cookie = header.split(";")[0]!;

    const read = await app.inject({ method: "GET", url: "/via/", headers: { cookie } });
    expect(read.statusCode).toBe(200);

    // The same cookie is nothing to the API or the CDP proxy. A stolen phone
    // reads pages through the profiles; it does not get a browser.
    for (const url of ["/api/status", "/api/events", "/api/profiles/anon/start"]) {
      const refused = await app.inject({ method: "GET", url, headers: { cookie } });
      expect(refused.statusCode, url).toBe(401);
    }
  });

  it("is revoked by rotating the token, without a revocation list", async () => {
    const header = cookieFrom(await signin({ token: TOKEN }));
    const cookie = header.split(";")[0]!;
    expect((await app.inject({ method: "GET", url: "/via/", headers: { cookie } })).statusCode).toBe(200);

    // A different token means a different fingerprint, and every device with it
    // stops working at once.
    const rotated = buildApp({
      logger: pino({ level: "silent" }),
      configStore: sharedConfigStore,
      registry,
      token: "a-example-token",
      version: "0.1.0",
      build: "test",
      startedAt: STARTED_AT,
    });
    await rotated.ready();

    // Prove the rotated app works before concluding anything from a 401, or
    // this test passes just as well when it is broken.
    const fresh = await rotated.inject({
      method: "POST",
      url: "/via/signin",
      payload: { token: "a-example-token" },
    });
    expect(fresh.statusCode, "the rotated app should accept its own token").toBe(200);

    // Against a route that reads, not the entry page: the form is open to
    // everyone by design, so it cannot show whether a device was revoked.
    const after = await rotated.inject({
      method: "GET",
      url: "/via?url=https://example.com/",
      headers: { cookie },
    });
    expect(after.statusCode, "the old device should be revoked").toBe(401);
    await rotated.close();
  });

  it("refuses a cookie that was never issued", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/via?url=https://example.com/",
      headers: { cookie: "onebrowser_via=made-up" },
    });
    expect(response.statusCode).toBe(401);
  });

  /**
   * The entry page is open, so it must not become a way to tell whether a
   * cookie is real: a made-up one sees the sign-in form, exactly like no
   * cookie at all.
   */
  it("shows an invented cookie the sign-in form, not a signed-in page", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/via/",
      headers: { cookie: "onebrowser_via=made-up" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('name="token"');
    expect(response.body).not.toContain("<select");
  });
});

/**
 * Entering and leaving reading mode, plan section 14 (M11).
 *
 * Per device rather than per request: the owner asked for one switch out
 * rather than pressing "open directly" on every page.
 */
describe("the via reading mode switch", () => {
  const signin = async () => {
    const response = await app.inject({
      method: "POST",
      url: "/via/signin",
      payload: { token: TOKEN },
    });
    return String(response.headers["set-cookie"] ?? "").split(";")[0]!;
  };

  it("is refused without the cookie", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/via/mode",
      payload: { mode: "direct" },
    });
    expect(response.statusCode).toBe(401);
  });

  it("is refused for a cookie that was never issued", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/via/mode",
      payload: { mode: "direct" },
      headers: { cookie: "onebrowser_via=invented" },
    });
    expect(response.statusCode).toBe(401);
  });

  it("remembers the mode against that device", async () => {
    const cookie = await signin();
    // The banner posts a form, so this does too.
    const set = await app.inject({
      method: "POST",
      url: "/via/mode",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      payload: "mode=direct",
    });
    expect(set.statusCode).toBe(303);

    const id = cookie.split("=").slice(1).join("=");
    expect(registry.store.viaDeviceMode(id)).toBe("direct");
  });

  it("only ever redirects back into via, never off the daemon", async () => {
    // A redirect target taken from a request body is the shape of an open
    // redirect; this one has to start with /via or it is ignored.
    const cookie = await signin();
    const away = await app.inject({
      method: "POST",
      url: "/via/mode",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ mode: "via", return: "https://elsewhere.example/" }).toString(),
    });
    expect(away.headers["location"]).toBe("/via/");
  });

  it("puts a device back into reading mode when it enters through /via", async () => {
    const cookie = await signin();
    const id = cookie.split("=").slice(1).join("=");
    registry.store.setViaDeviceMode(id, "direct");

    // The bookmarklet leans on this: pressing it anywhere off the daemon lands
    // on /via and reading mode comes back without a second gesture. The profile
    // is not running here, so the fetch fails — the mode reset happens first
    // and is what this pins.
    await app.inject({
      method: "GET",
      url: `/via?url=${encodeURIComponent("https://example.com/")}`,
      headers: { cookie },
    });
    expect(registry.store.viaDeviceMode(id)).toBe("via");
  });
});

describe("the ways in from a phone", () => {
  it("offers a bookmarklet pointing at the address the page was reached on", async () => {
    const response = await authed("/via/");
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("javascript:");
    expect(response.body).toContain("/via?url=");
    expect(response.body).toContain("/via/mode");
    // Both directions, decided by where it is pressed.
    expect(response.body).toContain("location.origin===");
  });

  it("says how Android actually runs a bookmarklet, which is not obvious", async () => {
    // Chrome on Android will not run one from the bookmarks list; the name has
    // to be typed into the address bar and picked from the suggestions. Someone
    // who does not know that concludes the bookmarklet is broken.
    const body = (await authed("/via/")).body;
    expect(body).toContain("address bar");
    expect(body).toContain("suggestions");
  });

  it("offers the search-keyword way in, which needs no bookmarklet", async () => {
    const body = (await authed("/via/")).body;
    expect(body).toContain("Site search");
    expect(body).toContain("/via?url=%s");
  });
});

/**
 * The web app and Android's share sheet, plan section 14 (M11).
 *
 * All of it is gated on `daemon.public_origin`, which is unset in this suite:
 * a browser will not install a web app outside a secure context, and will not
 * offer a share target for one it has not installed.
 */
describe("without an https origin", () => {
  it("does not advertise an install it cannot complete", async () => {
    const response = await app.inject({ method: "GET", url: "/manifest.webmanifest" });
    expect(response.statusCode).toBe(404);
    expect(response.body).toContain("public origin");
  });

  it("issues a cookie without Secure, which would never be sent over http", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/via/signin",
      payload: { token: TOKEN },
    });
    expect(String(response.headers["set-cookie"])).not.toContain("Secure");
  });
});

describe("what Android actually shares", () => {
  /**
   * Form-encoded, because that is what a share target and an HTML form send.
   * These tests used to pass an object, which `inject` sends as JSON — and the
   * route answered 415 to every real request while every test was green.
   */
  const share = (fields: Record<string, string>) =>
    app.inject({
      method: "POST",
      url: "/via/share",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams(fields).toString(),
    });

  it("takes the URL when the app puts it in url", async () => {
    const response = await share({ url: "https://example.com/story" });
    expect(response.statusCode).toBe(303);
    expect(String(response.headers["location"])).toContain(encodeURIComponent("https://example.com/story"));
  });

  /**
   * The case that matters. Many Android apps share "headline https://…" as one
   * string in `text` rather than filling in `url`. Handling only `url` is the
   * version that passes a test and fails from half the apps the owner would
   * actually share from.
   */
  it("finds the URL inside a shared sentence", async () => {
    const response = await share({ text: "Some headline you might like https://example.com/story" });
    expect(response.statusCode).toBe(303);
    expect(String(response.headers["location"])).toContain(encodeURIComponent("https://example.com/story"));
  });

  it("prefers text over title, which is where Android puts the link", async () => {
    // Android's share intent carries the URL in EXTRA_TEXT and the page's own
    // heading in EXTRA_SUBJECT, so a link in the title is usually the article
    // quoting another one.
    const both = await share({
      title: "mentioned https://example.com/quoted",
      text: "the thing being shared https://example.com/shared",
    });
    expect(String(both.headers["location"])).toContain(
      encodeURIComponent("https://example.com/shared"),
    );
  });

  it("falls back to the title when that is all there is", async () => {
    const only = await share({ title: "read https://example.com/from-title" });
    expect(String(only.headers["location"])).toContain(
      encodeURIComponent("https://example.com/from-title"),
    );
  });

  it("says so plainly when what was shared has no link in it", async () => {
    const response = await share({ text: "just some words" });
    expect(response.statusCode).toBe(400);
    expect(response.body).toContain("no web address");
  });

  it("keeps the URL through a sign-in rather than losing the share", async () => {
    // Not signed in: refusing here would throw away what they shared and give
    // them nothing to retry with.
    const response = await share({ url: "https://example.com/story" });
    expect(response.statusCode).toBe(303);

    const landing = await app.inject({
      method: "GET",
      url: String(response.headers["location"]),
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(landing.statusCode).toBe(200);
    expect(landing.body).toContain("finish opening that page");
    expect(landing.body).toContain("example.com");
  });
});

/**
 * The daemon's own forms, in the encoding a browser actually sends.
 *
 * Fastify parses JSON and nothing else. Every form on this daemon answered 415
 * on its first live request while its tests were green, because `inject` sends
 * an object as JSON and the tests had never spoken the client's protocol.
 */
describe("forms post form-encoded, and the daemon has to accept that", () => {
  const form = (url: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
    app.inject({
      method: "POST",
      url,
      headers: { ...headers, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams(fields).toString(),
    });

  it("signs a device in from a form", async () => {
    const response = await form("/via/signin", { token: TOKEN });
    expect(response.statusCode).toBe(200);
    expect(String(response.headers["set-cookie"])).toContain("onebrowser_via=");
  });

  it("switches mode from the banner's form", async () => {
    const cookie = String((await form("/via/signin", { token: TOKEN })).headers["set-cookie"])
      .split(";")[0]!;
    const response = await form("/via/mode", { mode: "direct" }, { cookie });
    expect(response.statusCode).toBe(303);
  });

  it("takes a share from the share sheet", async () => {
    const response = await form("/via/share", { text: "look https://example.com/x" });
    expect(response.statusCode).toBe(303);
  });
});

/**
 * The gap that stranded the operator: the sign-in form lives on `/via/`, and
 * `/via/` was guarded, so the only page that can produce a cookie sat behind
 * the cookie. From a new phone there was no way in at all — the form existed
 * and was unreachable, and every test passed because every test already had a
 * token.
 */
describe("a device that has never signed in can reach the form that signs it in", () => {
  it("serves the entry page unsigned, with the form on it", async () => {
    const res = await app.inject({ method: "GET", url: "/via/" });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('action="/via/signin"');
    expect(res.body).toContain('name="token"');
  });

  it("gives an unsigned device nothing but the form", async () => {
    const res = await app.inject({ method: "GET", url: "/via/" });
    // No profile names, and no bookmarklet handing out the origin.
    expect(res.body).not.toContain("<select");
    expect(res.body).not.toContain("javascript:");
  });

  it("shows the same form at /via/signin, for anyone who lands there directly", async () => {
    const res = await app.inject({ method: "GET", url: "/via/signin" });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('name="token"');
  });

  it("keeps a pending share across the sign-in instead of losing it", async () => {
    const res = await app.inject({ method: "GET", url: "/via/?url=https%3A%2F%2Fexample.com%2Fx" });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("example.com");
    expect(res.body).toContain('value="https://example.com/x"');
  });

  /** The route that actually fetches a page. Opening the form did not open this. */
  it("still refuses /via?url= without a cookie", async () => {
    const res = await app.inject({ method: "GET", url: "/via?url=https%3A%2F%2Fexample.com%2F" });
    expect(res.statusCode).toBe(401);
  });

  it("still refuses a named profile without a cookie", async () => {
    const res = await app.inject({ method: "GET", url: "/via/anon?url=https%3A%2F%2Fexample.com%2F" });
    expect(res.statusCode).toBe(401);
  });

  it("answers a browser with a page rather than JSON, carrying no token", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/via?url=https%3A%2F%2Fexample.com%2F",
      headers: { accept: "text/html,application/xhtml+xml" },
    });
    expect(res.statusCode).toBe(401);
    expect(res.headers["content-type"]).toContain("text/html");
    // M35: to the sign-in, carrying the page it was asked for, so it comes back to it.
    expect(res.body).toContain('href="/via/signin?url=https%3A%2F%2Fexample.com%2F"');
    expect(res.body).not.toContain("token=");
  });

  it("still answers JSON to something that did not ask for a page", async () => {
    const res = await app.inject({ method: "GET", url: "/api/status" });
    expect(res.statusCode).toBe(401);
    expect(JSON.parse(res.body).error).toBe("unauthorized");
  });
});

/**
 * The live socket's ticket.
 *
 * A browser cannot set a header when opening a WebSocket, so something travels
 * in the URL. It used to be the owner token — defensible while the daemon
 * was only on loopback, and not once `tailscale serve` began fronting it, since
 * nobody here knows what Tailscale records about proxied paths. A ticket is
 * good for thirty seconds, one profile, one connection: a logged URL holds
 * something already spent.
 */
describe("the live socket takes a ticket, not the token", () => {
  const ticketFor = async (profile: string) => {
    const response = await app.inject({
      method: "POST",
      url: "/api/live/ticket",
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: { profile },
    });
    return response;
  };

  it("issues one to the token, in a header", async () => {
    const response = await ticketFor("anon");
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(typeof body.ticket).toBe("string");
    expect(body.ticket.length).toBeGreaterThan(20);
    expect(body.expires_in_ms).toBe(30_000);
  });

  it("refuses to issue one without the token", async () => {
    const response = await app.inject({ method: "POST", url: "/api/live/ticket", payload: { profile: "anon" } });
    expect(response.statusCode).toBe(401);
  });

  it("refuses to issue one for a profile that does not exist", async () => {
    const response = await ticketFor("not-a-profile");
    expect(response.statusCode).toBe(404);
  });

  it("accepts a ticket on the socket path", async () => {
    const ticket = (await ticketFor("anon")).json().ticket;
    const response = await app.inject({ method: "GET", url: `/api/live/anon?ticket=${ticket}` });
    // Not 401: the hook let it through. The upgrade itself fails in inject,
    // which is fine — what is under test is who is allowed to try.
    expect(response.statusCode).not.toBe(401);
  });

  it("refuses the same ticket a second time", async () => {
    const ticket = (await ticketFor("anon")).json().ticket;
    await app.inject({ method: "GET", url: `/api/live/anon?ticket=${ticket}` });
    const second = await app.inject({ method: "GET", url: `/api/live/anon?ticket=${ticket}` });
    expect(second.statusCode).toBe(401);
  });

  it("refuses a ticket at a profile it was not issued for", async () => {
    const ticket = (await ticketFor("anon")).json().ticket;
    const response = await app.inject({ method: "GET", url: `/api/live/pgcmls?ticket=${ticket}` });
    expect(response.statusCode).toBe(401);
  });

  /** Presenting it at the wrong profile spends it; otherwise it is not one-time. */
  it("does not leave a misdirected ticket usable at the right profile", async () => {
    const ticket = (await ticketFor("anon")).json().ticket;
    await app.inject({ method: "GET", url: `/api/live/pgcmls?ticket=${ticket}` });
    const response = await app.inject({ method: "GET", url: `/api/live/anon?ticket=${ticket}` });
    expect(response.statusCode).toBe(401);
  });

  it("refuses something that was never a ticket", async () => {
    const response = await app.inject({ method: "GET", url: "/api/live/anon?ticket=made-up" });
    expect(response.statusCode).toBe(401);
  });

  /** The rule this whole thing exists to establish. */
  it("no longer accepts the owner token in the socket's query string", async () => {
    const response = await app.inject({ method: "GET", url: `/api/live/anon?token=${TOKEN}` });
    expect(response.statusCode).toBe(401);
  });

  it("still accepts the token in a header, for anything that can set one", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/api/live/anon",
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(response.statusCode).not.toBe(401);
  });

  /** The CDP proxy is unchanged: its clients set headers, or do not, as before. */
  it("leaves the CDP proxy's query token alone", async () => {
    const response = await app.inject({ method: "GET", url: `/api/cdp/anon/json/version?token=${TOKEN}` });
    expect(response.statusCode).not.toBe(401);
  });
});

/**
 * Never restart under a reader.
 *
 * A restart landed mid-article on the owner's phone on 7 September 2026. The
 * daemon knew it was busy and nobody asked it, so now there is something to
 * ask — and the first time I asked it, seconds after a restart, it said "safe"
 * and I restarted again. A fresh daemon cannot see what it interrupted.
 */
describe("whether the daemon is safe to stop", () => {
  it("needs the token, like everything else under /api", async () => {
    const response = await app.inject({ method: "GET", url: "/api/restart-safety" });
    expect(response.statusCode).toBe(401);
  });

  it("answers, and refuses while anything is going on", async () => {
    const response = await authed("/api/restart-safety");
    expect(response.statusCode).toBe(200);
    expect(typeof response.json().safe).toBe("boolean");
  });

  it("takes `?waiting=1` as a restart's own ask, and no other ask as one (card lw-restart-turns)", async () => {
    expect((await authed("/api/restart-safety")).json().restart_waits).toBe(false);
    expect((await authed("/api/restart-safety?waiting=1")).json().restart_waits).toBe(true);
    expect((await authed("/api/restart-safety")).json().restart_waits).toBe(true);
  });

  /**
   * The activity log lives in memory, so a restart wipes it and the next
   * question gets "nothing is happening" — true of this process, and silent
   * about the reader whose page went 503 a moment ago. Asked with a window
   * longer than this suite has been running, the daemon has to say so.
   */
  it("says it cannot see the past while it has only just started", () => {
    // Its own registry, because this suite pins startedAt two days back and the
    // rule is about a daemon that started a moment ago.
    const fresh = new Registry({
      config: sharedConfigStore.current.config,
      store: new Store(":memory:"),
      version: "0.1.0",
      build: "test",
      startedAt: new Date(),
      bindAddress: "100.101.102.103",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    const answer = fresh.restartSafety();
    expect(answer.safe).toBe(false);
    expect(answer.busy.join(" ")).toContain("cannot see what was happening before");
  });

  // The "nothing going on, so it is safe" case is in activity.test.ts, where a
  // fake clock can say so; this suite runs its own activity through the shared
  // registry, so the last minute is never empty by the time this file gets here.

  it("names what is running rather than only refusing", async () => {
    const work = registry.activity.begin("reading nytimes.com", "pgcmls");
    try {
      const body = (await authed("/api/restart-safety")).json();
      expect(body.safe).toBe(false);
      expect(String(body.busy)).toContain("reading nytimes.com");
    } finally {
      registry.activity.end(work);
    }
  });
});

/**
 * The confirm step, which is where the protection went when the cookie became
 * Lax so the owner's share sheet would work.
 */
describe("a via link that came from somebody else's page", () => {
  const read = (headers: Record<string, string>) =>
    app.inject({
      method: "GET",
      url: "/via?url=https%3A%2F%2Fexample.com%2Fx",
      headers: { authorization: `Bearer ${TOKEN}`, ...headers },
    });

  it("asks rather than fetching", async () => {
    const response = await read({ "sec-fetch-site": "cross-site", "user-agent": "Mozilla/5.0 Chrome/152" });
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("Open example.com?");
    expect(response.body).toMatch(/name="confirmed" value="[\w-]{24}"/);
  });

  it("offers to open it directly instead, which costs no profile", async () => {
    const response = await read({ "sec-fetch-site": "cross-site", "user-agent": "Mozilla/5.0 Chrome/152" });
    expect(response.body).toContain('href="https://example.com/x"');
  });

  /** The owner's own share sheet and home-screen shortcut. */
  it("fetches without asking when the owner started it", async () => {
    const response = await read({ "sec-fetch-site": "none", "user-agent": "Mozilla/5.0 Chrome/152" });
    expect(response.body).not.toContain("Open example.com?");
  });

  it("fetches a link inside a via page without asking", async () => {
    const response = await read({ "sec-fetch-site": "same-origin", "user-agent": "Mozilla/5.0 Chrome/152" });
    expect(response.body).not.toContain("Open example.com?");
  });

  it("asks a browser that sent no such header", async () => {
    const response = await read({ "user-agent": "Mozilla/5.0 Chrome/152" });
    expect(response.body).toContain("Open example.com?");
  });

  it("does not ask something that is not a browser", async () => {
    const response = await read({ "user-agent": "curl/8.7.1" });
    expect(response.body).not.toContain("Open example.com?");
  });

  it("takes the answer from its own form, once, and for that address only", async () => {
    const browser = { "user-agent": "Mozilla/5.0 Chrome/152" };
    const mark = /name="confirmed" value="([^"]+)"/.exec((await read(browser)).body)![1]!;
    const answer = (url: string) =>
      app.inject({
        method: "GET",
        url: `/via?url=${encodeURIComponent(url)}&confirmed=${mark}`,
        headers: { authorization: `Bearer ${TOKEN}`, ...browser },
      });
    expect((await answer("https://example.com/other")).body).toContain("Open example.com?");
    expect((await answer("https://example.com/x")).body).not.toContain("Open example.com?");
    expect((await answer("https://example.com/x")).body).toContain("Open example.com?");
  });

  it("is not answered by a confirmed=1 that somebody wrote into the link", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/via?url=https%3A%2F%2Fexample.com%2Fx&confirmed=1",
      headers: {
        authorization: `Bearer ${TOKEN}`,
        "sec-fetch-site": "cross-site",
        "user-agent": "Mozilla/5.0 Chrome/152",
      },
    });
    expect(response.body).toContain("Open example.com?");
  });
});



describe("putting a profile to sleep", () => {
  const sleep = (id: string) =>
    app.inject({
      method: "POST",
      url: `/api/profiles/${id}/sleep`,
      headers: { authorization: `Bearer ${TOKEN}` },
    });

  it("404s for a profile that does not exist", async () => {
    const response = await sleep("nosuch");
    expect(response.statusCode).toBe(404);
  });

  /**
   * Not "ok". A 200 here would claim this call did something, and the two ways
   * a profile can be down are not interchangeable: one wakes on the next
   * request and the other does not.
   */
  it("says which kind of down it already is, rather than claiming success", async () => {
    const response = await sleep("nytimes");
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: "not_running", sleeping: false });
    expect(response.json().detail).toContain("stays stopped");
  });

  it("needs the owner token like every other action", async () => {
    const response = await app.inject({ method: "POST", url: "/api/profiles/anon/sleep" });
    expect(response.statusCode).toBe(401);
  });
});

/**
 * Saying what a run is for, M22, is not optional.
 *
 * It was, and "did not say" silently meant work — a state with a way to say
 * itself that nobody was obliged to use, which is section 14a in the place it
 * is least visible. On 15 September a reconnaissance fetch of Wired's sign-in
 * page went out without it, rang the owner's phone, and left a row wearing
 * "Take over" for a bot check on an identity host for an account that profile
 * does not have — a wall nobody could usefully clear, asking to be cleared. The
 * machinery to make it silent and non-actionable already existed; the request
 * had simply not used it.
 *
 * Requiring it costs nothing. The route is loopback and operator-token only, no
 * script in this tree calls it, and a consuming project's request document
 * cannot carry the field at all — a consumer's request is work by definition.
 * So the only callers are people, and people can say what they meant.
 */
describe("the run route asking what this is for", () => {
  const run = (payload: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: "/api/consumers/googlong/run",
      headers: { authorization: `Bearer ${TOKEN}` },
      payload,
    });

  it("refuses a request that does not say", async () => {
    const response = await run({ route: "fetch", body: { url: "https://example.org/" } });
    expect(response.statusCode).toBe(400);
    expect(response.json().message).toContain("work");
    expect(response.json().message).toContain("investigation");
  });

  it("refuses a value that is neither", async () => {
    for (const purpose of ["", "recon", true, null, 1]) {
      const response = await run({
        route: "fetch",
        body: { url: "https://example.org/" },
        purpose,
      });
      expect(response.statusCode, `purpose: ${JSON.stringify(purpose)}`).toBe(400);
    }
  });

  /**
   * Both accepted words get past the door — `work` is not a no-op, it is the
   * caller saying which of the two this is, which is the whole point. What
   * happens after the door is the consumer's business and is not asserted here;
   * this is about the field being said.
   */
  it("accepts either word", async () => {
    for (const purpose of ["work", "investigation"]) {
      const response = await run({
        route: "fetch",
        body: { url: "https://example.org/" },
        purpose,
      });
      expect(response.statusCode, `purpose: ${purpose}`).not.toBe(400);
    }
  });
});

/**
 * The addresses a person types by hand, M25.
 *
 * The owner, blocked on their tablet, reading it off the screen verbatim:
 *
 *     {"message":"Route GET:/ui not found","error":"Not Found","statusCode":404}
 *
 * `fastifyStatic` is mounted at `prefix: "/ui/"` and the page routes carry the
 * slash, so **the one address somebody is most likely to type was the only one
 * that did not exist.** A trailing slash is not a thing anyone types on glass,
 * and Chrome does not add one to a path.
 *
 * This is a list rather than one assertion because the defect is a *class*: a
 * route registered only with its slash. Adding a page here means adding its
 * bare form, and a 404 in this list is somebody's dead end.
 */
describe("the bare forms of the addresses a person might type", () => {
  const reach = (url: string) =>
    app.inject({ method: "GET", url, headers: { authorization: `Bearer ${TOKEN}` } });

  it("sends /ui to /ui/ rather than to a JSON 404", async () => {
    const response = await reach("/ui");
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe("/ui/");
  });

  it("still serves the slashed forms it always did", async () => {
    for (const url of ["/ui/", "/ui/index.html", "/ui/live/anon"]) {
      expect((await reach(url)).statusCode, url).toBe(200);
    }
  });

  it("still sends the bare host to the dashboard", async () => {
    const response = await reach("/");
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe("/ui/");
  });

  /**
   * And nothing a person might type answers with a bare JSON 404. `/via` is
   * allowed to refuse — `/via?url=` is a real route that serves pages — but it
   * answers a readable page with a link to the entry page, which is an answer
   * rather than a dead end.
   */
  it("never answers a typed address with JSON nobody can act on", async () => {
    for (const url of ["/ui", "/", "/via"]) {
      const response = await reach(url);
      const body = response.body ?? "";
      expect(
        body.includes('"statusCode":404'),
        `${url} answered a JSON 404 at somebody holding a tablet`,
      ).toBe(false);
    }
  });
});

/**
 * A refusal leaves a trace, M25.
 *
 * On 16 September the owner's tablet raised a token form, and the daemon's
 * log had nothing to say about it: a grant writes `auth.identity`, the token
 * path writes nothing because it needs nothing, and the 401 at the end of the
 * hook wrote nothing at all. So the only evidence that a device had been turned
 * away was a photograph of a tablet — and a whole morning went into inferring
 * from a screenshot what one line would have said outright.
 *
 * A fresh app per test, because the quiet window is per-process state and a
 * shared one would make these two tests depend on their order.
 */
describe("saying out loud that a device was refused", () => {
  const freshApp = () => {
    const made = buildApp({
      logger: pino({ level: "silent" }),
      configStore: sharedConfigStore,
      registry,
      token: TOKEN,
      version: "0.1.0",
      build: "test",
      startedAt: STARTED_AT,
    });
    return made;
  };

  const refusals = () =>
    registry.store.queryEvents({ type: "auth.refused", limit: 100 }).map((event) => event.msg);

  it("writes a line saying which door was tried", async () => {
    const fresh = freshApp();
    await fresh.ready();
    const before = refusals().length;

    const response = await fresh.inject({ method: "GET", url: "/api/status" });
    expect(response.statusCode).toBe(401);

    const written = refusals().slice(0, refusals().length - before);
    expect(written).toHaveLength(1);
    expect(written[0]).toContain("/api/status");
    expect(written[0]).toContain("no token was presented");
    await fresh.close();
  });

  /**
   * And a page reconnecting on a timer is a run of lines rather than a flood
   * that buries the one line which is different.
   */
  it("does not write the same refusal again inside the quiet window", async () => {
    const fresh = freshApp();
    await fresh.ready();
    const before = refusals().length;

    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await fresh.inject({ method: "GET", url: "/api/events" })).statusCode).toBe(401);
    }
    expect(refusals().length - before).toBe(1);

    // A *different* shape is not the same refusal and is not suppressed —
    // otherwise the quiet window would hide the change of state, which is the
    // only interesting moment.
    const wrong = await fresh.inject({
      method: "GET",
      url: "/api/events",
      headers: { authorization: "Bearer not-the-xxxxn" },
    });
    expect(wrong.statusCode).toBe(401);
    expect(refusals().length - before).toBe(2);
    expect(refusals()[0]).toContain("the token presented did not match");
    await fresh.close();
  });
});
