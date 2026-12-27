/**
 * Keep-alive end to end against a local fixture server.
 *
 * This launches a real headed Chrome under a real onebrowser profile directory
 * and drives it through the daemon's own CDP connection, exactly as the daemon
 * does. What it does not do is touch a real subscription site: the fixture
 * serves an account page that can be flipped to a login wall, which is the whole
 * of what the M3 classifier has to tell apart.
 */
import { createServer, type Server } from "node:http";
import { rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pino } from "pino";
import { parseConfig, type ResolvedProfile } from "../src/config/load.ts";
import { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { NavigationWatcher } from "../src/policy/navigation-watch.ts";
import { FIRST_VISIT_MS, KeepaliveScheduler, runKeepalive } from "../src/keepalive/index.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { buildApp } from "../src/api/server.ts";
import { ConfigStore } from "../src/config/store.ts";
import { profileDataDir } from "../src/paths.ts";
import { removeTestProfileDir, TEST_HEADLESS, refuseIfQuiet, TEST_QUIET_FILE } from "./helpers.ts";
import type { StatusDocument } from "../src/api/status.ts";
import { yaml, baseConfig } from "./helpers.ts";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A cdp port inside the reserved range that the running daemon does not use. */
const CDP_PORT = 7918;
const PROFILE_ID = "e2ekeepalive";
const TOKEN = "e2e-xxxxn";

const SIGNED_IN = `<!doctype html><html><head><title>Your account</title></head>
  <body><h1>Your account</h1><p>Subscription active.</p>
  <a href="/account/profile">My Account</a></body></html>`;

/**
 * A client-rendered account page: the document that arrives says nothing, and
 * the content appears a moment later. Tapesearch is built this way, which is
 * how a probe can decide a good session is a login wall on the strength of an
 * empty div.
 */
const LATE = `<!doctype html><html><head><title>Loading</title></head>
  <body><div id="app"></div><script>
    setTimeout(() => {
      document.title = "Your account";
      document.getElementById("app").innerHTML =
        '<h1 class="account">Your account</h1><p>Subscription active.</p>' +
        // The marker arrives with the rest of the page, which is the point of
        // this fixture: a client-rendered header is exactly where a marker
        // lives and exactly what a document-only read cannot see.
        '<a href="/account/profile">My Account</a>';
    }, 1200);
  </script></body></html>`;

const LOGIN = `<!doctype html><html><head><title>Sign in</title></head>
  <body><form method="post"><input name="email"><input type="password" name="password">
  <button>Sign in</button></form></body></html>`;

let server: Server;
let origin: string;
let mode: "signed_in" | "logged_out" = "signed_in";

let store: Store;
let registry: Registry;
let supervisor: ChromeSupervisor;
let watcher: NavigationWatcher;
let profile: ResolvedProfile;
let configDir: string;

const logger = pino({ level: "silent" });

function fixtureConfig(): string {
  const doc = baseConfig() as any;
  doc.profiles = [
    doc.profiles[0],
    {
      id: PROFILE_ID,
      class: "subs",
      cdp_port: CDP_PORT,
      domains: ["127.0.0.1"],
      login_urls: [`${origin}/login*`],
      keepalive: {
        every: "1d",
        url: `${origin}/account`,
        // A marker, so the sleep-and-wake verification has something to find.
        // Without one a profile can only ever answer "no login wall appeared",
        // which is a weaker fact and cannot verify anything.
        signed_in_when: 'a[href="/account/profile"]',
      },
    },
    // Claims signin.test, so the keep-alive profile is refused it (claimed_by_other): a .test host, never reachable.
    { id: "e2eclaimer", class: "subs", cdp_port: 7919, domains: ["signin.test"] },
  ];
  return yaml(doc);
}

beforeAll(async () => {
  refuseIfQuiet();
  server = createServer((request, response) => {
    const path = (request.url ?? "/").split("?")[0];
    if (path === "/account" && mode === "signed_in") {
      response.writeHead(200, { "content-type": "text/html" }).end(SIGNED_IN);
      return;
    }
    if (path === "/account") {
      // A session that has expired: the site bounces to its login page.
      response.writeHead(302, { location: "/login?redirect=%2Faccount" }).end();
      return;
    }
    if (path === "/public") {
      // M32: a public page that is the same signed in or out but for a SIGN IN button, as Aeon's is.
      const button = mode === "signed_in" ? "" : "<button>SIGN IN</button>";
      response.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><title>Essays</title><header>${button}</header><main>Essays</main>`);
      return;
    }
    if (path === "/denied-signin" || path === "/denied-elsewhere") {
      // 29 October 2026: the google profile signed out, redirected to a host the policy refuses it.
      const to = path === "/denied-signin" ? "/signin?continue=account" : "/elsewhere";
      response.writeHead(302, { location: `http://signin.test${to}` }).end();
      return;
    }
    if (path === "/late") {
      response.writeHead(200, { "content-type": "text/html" }).end(LATE);
      return;
    }
    if (path === "/login") {
      response.writeHead(200, { "content-type": "text/html" }).end(LOGIN);
      return;
    }
    response.writeHead(404).end("not found");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const config = parseConfig(fixtureConfig());
  profile = config.profiles.find((p) => p.id === PROFILE_ID)!;

  store = new Store(":memory:");
  registry = new Registry({
    config,
    store,
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7957,
      quietFile: TEST_QUIET_FILE,
  });

  supervisor = new ChromeSupervisor({ profile, logger, windowIndex: 3, headless: TEST_HEADLESS });
  registry.attach(supervisor);
  await supervisor.start();

  // The watch is what counts navigations, so a test that asserts on counts has
  // to run with one attached, exactly as the daemon does.
  watcher = new NavigationWatcher({ registry, profile, logger, daemonOrigin: () => registry.daemonOriginFor(profile.id), });
  await watcher.start(supervisor.cdp!);
}, 60_000);

afterAll(async () => {
  await watcher?.stop();
  await supervisor?.stop();
  store?.close();
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  await removeTestProfileDir(profileDataDir(PROFILE_ID));
  if (configDir) await rm(configDir, { recursive: true, force: true });
}, 30_000);

describe("a subs profile that is signed in", () => {
  it("launches its own Chrome under the onebrowser profile root", () => {
    expect(supervisor.state).toBe("running");
    expect(supervisor.pid).toBeGreaterThan(0);
    expect(supervisor.userDataDir).toBe(profileDataDir(PROFILE_ID));
  });

  it("records ok, sets the auth state, and schedules the next visit", async () => {
    mode = "signed_in";
    const visit = await runKeepalive(registry, profile, { settleMs: 100 });

    expect(visit.result).toBe("ok");
    expect(visit.url).toBe(`${origin}/account`);
    expect(visit.title).toBe("Your account");
    expect(visit.challenge_id).toBeNull();
    expect(new Date(visit.next_at).getTime()).toBeGreaterThan(Date.now());

    const status = registry.status();
    const shown = status.profiles.find((p) => p.id === PROFILE_ID)!;
    expect(shown.auth).toBe("signed_in");
    expect(shown.auth_checked_at).not.toBeNull();
    expect(shown.keepalive).toMatchObject({ every: "1d", last_result: "ok" });
    expect(shown.navigations_today).toBeGreaterThanOrEqual(1);
    expect(status.attention).toEqual([]);

    expect(status.events[0]).toMatchObject({
      type: "keepalive.completed",
      profile: PROFILE_ID,
      level: "info",
    });
  }, 30_000);
});

describe("a subs profile whose session has expired", () => {
  it("records login_required, raises a challenge, and shows it in attention", async () => {
    mode = "logged_out";
    const visit = await runKeepalive(registry, profile, { settleMs: 100 });

    expect(visit.result).toBe("login_required");
    expect(visit.url).toContain("/login");
    expect(visit.challenge_id).toMatch(/^ch_/);

    const challenge = store.challenge(visit.challenge_id!)!;
    expect(challenge).toMatchObject({
      profile: PROFILE_ID,
      kind: "login",
      detected_during: "keepalive",
      handler: "notify",
      resolved_at: null,
    });

    const status = registry.status();
    expect(status.attention).toHaveLength(1);
    expect(status.attention[0]).toMatchObject({
      id: challenge.id,
      type: "challenge",
      profile: PROFILE_ID,
      action: "takeover",
      kind: "login",
      // M25: the link carries the challenge, so the live view can tell somebody
      // who came **for this wall** from anyone else connecting — the reopen is
      // an action, and an attach is not a request for it.
      live_url: `/ui/live/${PROFILE_ID}?challenge=${challenge.id}`,
      until: null,
    });

    const shown = status.profiles.find((p) => p.id === PROFILE_ID)!;
    expect(shown.auth).toBe("login_required");
    expect(shown.pending_challenge).toBe(challenge.id);
    expect(shown.keepalive!.last_result).toBe("login_required");

    expect(status.events.map((e) => e.type)).toContain("challenge.detected");
  }, 30_000);

  it("stops raising a second challenge once the owner resolves the first", async () => {
    const open = store.openChallenges(PROFILE_ID);
    expect(open).toHaveLength(1);
    store.resolveChallenge(open[0]!.id, "human");

    expect(registry.status().attention).toEqual([]);
    expect(store.challenge(open[0]!.id)!.resolution).toBe("human");
  });
});

describe("the scheduler", () => {
  it("schedules a first visit rather than running one the moment the daemon starts", async () => {
    const fresh = new Store(":memory:");
    const quiet = new Registry({
      config: registry.config,
      store: fresh,
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7958,
      quietFile: TEST_QUIET_FILE,
    });
    const scheduler = new KeepaliveScheduler({ registry: quiet, logger, random: () => 0 });

    expect(await scheduler.tick()).toEqual([]);
    const state = fresh.keepalive(PROFILE_ID);
    expect(state.next_at).not.toBeNull();
    expect(new Date(state.next_at!).getTime()).toBeGreaterThan(Date.now());
    // M32: soon, not a whole interval (1d here) away — ten minutes, plus the jitter (0 here).
    expect(new Date(state.next_at!).getTime()).toBeLessThanOrEqual(Date.now() + FIRST_VISIT_MS);
    fresh.close();
  });

  it("visits a profile whose next_at has passed", async () => {
    mode = "signed_in";
    store.setKeepalive({
      profile: PROFILE_ID,
      mode: "interval",
      expires_at: null,
      last_at: null,
      last_result: null,
      next_at: new Date(Date.now() - 1000).toISOString(),
    });

    const scheduler = new KeepaliveScheduler({ registry, logger });
    expect(await scheduler.tick()).toEqual([PROFILE_ID]);
    expect(store.keepalive(PROFILE_ID).last_result).toBe("ok");
  }, 30_000);
});

describe("POST /api/profiles/:id/keepalive", () => {
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    configDir = await mkdtemp(join(tmpdir(), "onebrowser-e2e-"));
    const file = join(configDir, "profiles.yaml");
    await writeFile(file, fixtureConfig());
    const configStore = new ConfigStore(file);
    await configStore.load();
    app = buildApp({ logger, configStore, registry, token: TOKEN, version: "0.1.0",
    build: "test", startedAt: new Date() });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
  });

  const trigger = (id: string) =>
    app.inject({
      method: "POST",
      url: `/api/profiles/${id}/keepalive`,
      headers: { authorization: `Bearer ${TOKEN}` },
    });

  it("needs a token", async () => {
    const response = await app.inject({
      method: "POST",
      url: `/api/profiles/${PROFILE_ID}/keepalive`,
    });
    expect(response.statusCode).toBe(401);
  });

  it("404s for a profile that is not in the config", async () => {
    const response = await trigger("nope");
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: "no_such_profile", profile: "nope" });
  });

  it("400s for a profile with no keepalive block", async () => {
    const response = await trigger("anon");
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe("keepalive_not_configured");
  });

  it("runs a visit now and reports the result", async () => {
    mode = "signed_in";
    const response = await trigger(PROFILE_ID);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      profile: PROFILE_ID,
      result: "ok",
      title: "Your account",
      challenge_id: null,
    });

    const status = (await app.inject({
      method: "GET",
      url: "/api/status",
      headers: { authorization: `Bearer ${TOKEN}` },
    })).json() as StatusDocument;
    expect(status.profiles.find((p) => p.id === PROFILE_ID)!.auth).toBe("signed_in");
  }, 30_000);
});

/**
 * A page that is not there yet.
 *
 * Tapesearch renders its pages on the client, so the document the probe reads
 * is a shell. Judging it means judging a page that has not happened, and the
 * cost of getting that wrong is a challenge raised and an owner woken about
 * a session that was fine all along.
 */
/** M32: a public page signed out is the same page with a SIGN IN button, so the button is the wall. */
describe("a keep-alive with a signed-out marker", () => {
  const onPublic = () =>
    ({ ...profile, keepalive: { ...profile.keepalive!, url: `${origin}/public`, signed_in_when: null, signed_out_when: 'button:text-is("SIGN IN"):visible' } }) as ResolvedProfile;

  it("reads the marker as a sign-in wall: login_required and a login challenge", async () => {
    mode = "logged_out";
    const visit = await runKeepalive(registry, onPublic(), { settleMs: 0 });
    expect(visit.result).toBe("login_required");
    const challenge = store.challenge(visit.challenge_id!)!;
    expect(challenge).toMatchObject({ kind: "login", detected_during: "keepalive" });
    // The reason is the marker, in the event the challenge raised.
    const detected = registry.events.find((e) => e.type === "challenge.detected" && e.profile === PROFILE_ID)!;
    expect(detected.msg).toMatch(/button:text-is\("SIGN IN"\):visible is on the page, which it is only when signed out/);
    store.resolveChallenge(challenge.id, "human");
  }, 30_000);

  it("is signed in when the marker is not there", async () => {
    mode = "signed_in";
    const visit = await runKeepalive(registry, onPublic(), { settleMs: 0 });
    expect(visit.result).toBe("ok");
    expect(visit.challenge_id).toBeNull();
  }, 30_000);
});

/**
 * 29 October 2026: the google profile's keep-alive, signed out, was redirected to www.google.com/account/about/,
 * which the policy refuses it, and ended as an error with no row. A refused redirect to a sign-in page is the wall.
 */
describe("a keep-alive whose redirect the policy refuses", () => {
  const via = (path: string) =>
    ({ ...profile, login_urls: [...profile.login_urls, "http://signin.test/signin*"], keepalive: { ...profile.keepalive!, url: `${origin}${path}`, signed_in_when: null } }) as ResolvedProfile;

  it("reads a refused redirect to a sign-in page as login_required, with a login challenge on that page", async () => {
    const visit = await runKeepalive(registry, via("/denied-signin"), { settleMs: 0 });
    expect(registry.events.some((e) => e.type === "policy.denied" && e.profile === PROFILE_ID && e.msg.includes("signin.test"))).toBe(true);
    expect(visit.result).toBe("login_required");
    expect(visit.url).toBe("http://signin.test/signin?continue=account");
    const challenge = store.challenge(visit.challenge_id!)!;
    expect(challenge).toMatchObject({ kind: "login", detected_during: "keepalive", url: visit.url });
    store.resolveChallenge(challenge.id, "human");
  }, 30_000);

  it("leaves a refused redirect anywhere else an error, with no challenge", async () => {
    const visit = await runKeepalive(registry, via("/denied-elsewhere"), { settleMs: 0 });
    expect(visit.result).toBe("error");
    expect(visit.challenge_id).toBeNull();
  }, 30_000);
});

describe("a keep-alive on a client-rendered page", () => {
  it("waits for the page to render, then reports it signed in", async () => {
    const withWait: ResolvedProfile = {
      ...profile,
      keepalive: { ...profile.keepalive!, url: `${origin}/late`, wait_for: "h1.account" },
    } as ResolvedProfile;

    const result = await runKeepalive(registry, withWait, { settleMs: 0 });
    expect(result.result).toBe("ok");
    expect(result.title).toBe("Your account");
  }, 40_000);

  it("reports unknown, not login_required, when it never renders", async () => {
    const wrongSelector: ResolvedProfile = {
      ...profile,
      keepalive: { ...profile.keepalive!, url: `${origin}/late`, wait_for: "h1.never-appears" },
    } as ResolvedProfile;

    const result = await runKeepalive(registry, wrongSelector, { settleMs: 0, waitForMs: 2500 });

    // The session is probably fine; what failed is this probe's ability to have
    // an opinion. Saying login_required would wake the owner over nothing.
    expect(result.result).toBe("unknown");
    expect(result.challenge_id).toBeNull();

    // And it says which selector it waited for, so the next person does not
    // have to guess why the probe declined to answer.
    const events = registry.status().events ?? [];
    expect(events.some((e) => e.msg.includes("never-appears"))).toBe(true);

    // "unknown" reaches the dashboard as unknown, not as a lost session.
    const found = registry.status().profiles.find((p) => p.id === PROFILE_ID)!;
    expect(found.auth).toBe("unknown");
  }, 40_000);

  /**
   * The important one. A site that has signed the profile out redirects to its
   * login page, where the marker will never appear either — so a naive wait
   * would report `unknown` and quietly swallow the one thing the keep-alive
   * exists to catch. The classifier still gets to speak.
   */
  it("is not a way to miss a real logout", async () => {
    mode = "logged_out";
    const withWait: ResolvedProfile = {
      ...profile,
      keepalive: { ...profile.keepalive!, wait_for: "h1.account" },
    } as ResolvedProfile;

    const result = await runKeepalive(registry, withWait, { settleMs: 0, waitForMs: 2500 });

    expect(result.result).toBe("login_required");
    expect(result.challenge_id).not.toBeNull();
    mode = "signed_in";
  }, 40_000);
});

/**
 * The sleep-and-wake check, taken where it already happens, M21.
 *
 * A profile that shows its own signed-in marker on the **first** visit after
 * its Chrome started has proved the session survived a dead process — the
 * cookie jar can only guess at that, and on `wired` it guessed wrong in both
 * directions within ten minutes.
 *
 * It was "after a sleep" until the physics was looked at: a restart kills the
 * process and its session cookies exactly as a sleep does. Narrowing it to
 * sleeps left a circle — a profile with session cookies could never be slept,
 * so could never earn the verification that would let it sleep — whose only
 * escapes were sleeping something on a guess or building a route that exists
 * to take a risk.
 */
describe("what a marker on the first visit after a start proves", () => {
  it("records the verification, and says which kind of start it followed", async () => {
    mode = "signed_in";
    store.clearSleepVerified(PROFILE_ID);
    // A fresh Chrome, and no keep-alive since it started.
    await supervisor.stop();
    await supervisor.start();

    const visit = await runKeepalive(registry, profile);
    expect(visit.result).toBe("ok");

    const check = store.sleepCheck(PROFILE_ID);
    expect(check?.verified_at).not.toBeNull();
    const event = registry.status().events!.find((e) => e.type === "profile.sleep_verified");
    expect(event!.msg).toContain("first visit after a stop");
    expect(event!.msg).toContain("survives a dead process");
  }, 90_000);

  /**
   * The second visit of the same Chrome proves nothing new. A marker found then
   * says the session was there at some point since the start, and anything in
   * between — a recipe, the owner in the live view — could have put it
   * there. Two readings that look identical and mean different things.
   */
  it("does not re-verify on a later visit of the same Chrome", async () => {
    mode = "signed_in";
    await supervisor.stop();
    await supervisor.start();
    await runKeepalive(registry, profile);
    store.clearSleepVerified(PROFILE_ID);

    await runKeepalive(registry, profile);
    expect(store.sleepCheck(PROFILE_ID)?.verified_at ?? null).toBeNull();
  }, 90_000);

  /** And a lapse retires it, because it was evidence about that session. */
  it("is cleared by a keep-alive that does not answer ok", async () => {
    mode = "signed_in";
    await supervisor.stop();
    await supervisor.start();
    await runKeepalive(registry, profile);
    expect(store.sleepCheck(PROFILE_ID)?.verified_at).not.toBeNull();

    mode = "logged_out";
    await runKeepalive(registry, profile);
    expect(store.sleepCheck(PROFILE_ID)?.verified_at ?? null).toBeNull();
    mode = "signed_in";
  }, 90_000);
});
