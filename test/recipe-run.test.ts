import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import { parseConfig, type ResolvedProfile } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { renewalHeld } from "../src/recipes/renewal-hold.ts";
import { pendingChallengeFor } from "../src/challenge/pending.ts";
import {
  couldNotOpen,
  pressedWords,
  redactUrl,
  registerRecipe,
  type RecipeContext,
  type RefreshResult,
} from "../src/recipes/index.ts";
import {
  beginPress,
  nextRunAt,
  ONCE_MORE_MS,
  RefreshNotConfiguredError,
  RefreshUnavailableError,
  runRefresh,
} from "../src/recipes/run.ts";
import { endOfDayIn, parseExpiry } from "../src/recipes/expiry.ts";
import { SecretResolver } from "../src/secrets/index.ts";
import { maySleep } from "../src/chrome/sleep.ts";
import type { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const logger = pino({ level: "silent" });
let registry: Registry;
let lastContext: RecipeContext | null = null;
/** Copied inside the run, because the framework wipes the live object after. */
let secretsDuringRun: Record<string, string> = {};
let nextResult: RefreshResult = { ok: true, detail: "done" };
let pagesClosed = 0;
/** Tells the run that a site answered its tab, as Playwright's `response` does. */
let siteAnswers: () => void = () => {};
/** What the test recipe does before it answers. */
let duringRun: () => void = () => {};
/** The selectors the stub page shows as visible on the verifying visit (a sign-in run's evidence). */
let visibleSelectors = new Set<string>();

/** A recipe that answers whatever the test set, and records what it was given. */
registerRecipe({
  name: "test-recipe",
  requiredSecrets: ["library_card"],
  async run(context) {
    lastContext = context;
    secretsDuringRun = { ...context.secrets };
    duringRun();
    return nextResult;
  },
});

let secretFile = "";

function configWithRefresh(mutate: (doc: any) => void = () => {}): string {
  return configYaml((doc) => {
    doc.profiles[1].refresh = {
      recipe: "test-recipe",
      margin: "2h",
      params: { catalog_url: "http://catalog.localhost/logon" },
    };
    doc.profiles[1].secrets = { library_card: `file:${secretFile}` };
    delete doc.profiles[1].keepalive;
    mutate(doc);
  });
}

/** A supervisor whose "browser" hands out a page that records its own close. */
function supervise(id: string) {
  pagesClosed = 0;
  // The context tracks what is open, so "the run closes what the run opened"
  // is exercised rather than assumed.
  const open: unknown[] = [];
  let closed = false;
  const page = {
    isClosed: () => closed,
    // Enough of a page for the M21 candidate read: a URL, an in-page evaluate,
    // and Playwright's count. The read runs on whatever page the recipe ends on.
    url: () => "https://www.nytimes.com/account",
    async evaluate() {
      return {
        links: [{ href: "/account/profile", text: "My Account" }],
        buttons: [],
        region: "My Account Sign Out",
        body: "My Account Sign Out",
      };
    },
    async goto() {
      return null;
    },
    on(event: string, listener: () => void) {
      if (event === "response") siteAnswers = listener;
    },
    locator: (selector: string) => ({
      count: async () => (selector === 'a[href="/account/profile"]:visible' ? 1 : 0),
      first: () => ({
        waitFor: async () => {
          if (!visibleSelectors.has(selector)) throw new Error("timeout");
        },
      }),
    }),
    async close() {
      closed = true;
      pagesClosed += 1;
      const at = open.indexOf(page);
      if (at >= 0) open.splice(at, 1);
    },
  };
  // The run opens its tab in the background (chrome/background-page.ts): a
  // browser-level createTarget, then its page found by target id. There is no
  // newPage here on purpose — a run that asked for one would fail, loudly.
  const context = {
    pages: () => [...open],
    newCDPSession: async () => ({
      send: async () => ({ targetInfo: { targetId: "T-run" } }),
      detach: async () => {},
    }),
    waitForEvent: () => new Promise(() => {}),
  };
  const newBrowserCDPSession = async () => ({
    send: async (method: string) => {
      if (method !== "Target.createTarget") return {};
      closed = false;
      open.push(page);
      return { targetId: "T-run" };
    },
    detach: async () => {},
  });
  registry.attach({
    profile: registry.profile(id),
    state: "running",
    // No real process behind this stub, and saying so matters: the focus guard
    // asks the registry which pids are the daemon's, and a made-up pid sent it
    // out to AppKit twice per test for an answer that could only ever be no.
    pid: null,
    memMb: 1,
    crashLooped: false,
    on() {},
    browser: { isConnected: () => true, contexts: () => [context], newBrowserCDPSession },
  } as unknown as ChromeSupervisor);
}

let secretsDir: string;
let resolver: SecretResolver;

function build(yaml = configWithRefresh()): ResolvedProfile {
  registry = new Registry({
    config: parseConfig(yaml),
    store: new Store(":memory:"),
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7700,
      quietFile: TEST_QUIET_FILE,
  });
  supervise("nytimes");
  return registry.profile("nytimes")!;
}

beforeAll(async () => {
  secretsDir = await mkdtemp(join(tmpdir(), "onebrowser-recipe-"));
  secretFile = join(secretsDir, "card");
  await writeFile(secretFile, "21234567890123");
  resolver = new SecretResolver({ allowFile: true });
});

afterAll(async () => {
  if (secretsDir) await rm(secretsDir, { recursive: true, force: true });
});

beforeEach(() => {
  lastContext = null;
  secretsDuringRun = {};
  nextResult = { ok: true, detail: "done" };
  visibleSelectors = new Set();
  duringRun = () => {};
});

describe("what a successful run does to the challenges already open", () => {
  it("notes that a session works on this node, and a run that fails does not (card V7)", async () => {
    const profile = build();
    nextResult = { ok: false, reason: "step_failed", step: "answer", detail: "no" };
    await runRefresh(registry, profile, logger, { resolver });
    expect(registry.store.firstSignIn(profile.id).worked_at).toBeNull();
    nextResult = { ok: true, detail: "done" };
    await runRefresh(registry, profile, logger, { resolver });
    expect(registry.store.firstSignIn(profile.id).worked_at).not.toBeNull();
  });

  /**
   * Section 13, the rule the first live run made necessary: an owner who
   * signs in on the live view leaves no trace the daemon can see, so the
   * challenge that asked them to sign in would sit in attention until
   * maintenance called it abandoned. A run that walked the whole sequence is
   * the proof that the sign-in worked.
   */
  it("closes every open challenge on that profile, as auto", async () => {
    const profile = build();
    const login = registry.raiseChallenge({
      profile: "nytimes",
      kind: "login",
      url: "https://myaccount.nytimes.com/auth/login",
      reason: "the final URL matches one of the profile's login_urls",
    });
    const captcha = registry.raiseChallenge({
      profile: "nytimes",
      kind: "captcha",
      url: "https://www.nytimes.com/",
      reason: "a captcha stood in the way",
    });

    const run = await runRefresh(registry, profile, logger, { resolver });

    expect(run.ok).toBe(true);
    expect(registry.store.openChallenges("nytimes")).toEqual([]);
    for (const id of [login.id, captcha.id]) {
      expect(registry.store.challenge(id)!.resolution).toBe("auto");
    }
    expect(registry.status().attention).toEqual([]);
  });

  it("says why each one closed", async () => {
    const profile = build();
    const raised = registry.raiseChallenge({
      profile: "nytimes",
      kind: "login",
      url: "https://myaccount.nytimes.com/auth/login",
      reason: "the final URL matches one of the profile's login_urls",
    });

    await runRefresh(registry, profile, logger, { resolver });

    const resolved = registry
      .status()
      .events.filter((event) => event.type === "challenge.resolved");
    expect(resolved).toHaveLength(1);
    expect(resolved[0]!.msg).toContain(raised.id);
    expect(resolved[0]!.msg).toContain("cleared by a successful refresh");
  });

  it("leaves them open when the run fails", async () => {
    const profile = build();
    const raised = registry.raiseChallenge({
      profile: "nytimes",
      kind: "login",
      url: "https://myaccount.nytimes.com/auth/login",
      reason: "the final URL matches one of the profile's login_urls",
    });
    nextResult = { ok: false, reason: "step_failed", step: "redeem", detail: "nowhere near a redeem page" };

    const run = await runRefresh(registry, profile, logger, { resolver });

    expect(run.ok).toBe(false);
    expect(registry.store.challenge(raised.id)!.resolved_at).toBeNull();
    // And the failure raised one of its own rather than folding into that.
    expect(registry.store.openChallenges("nytimes").map((c) => c.id)).toContain(run.challenge_id);
  });
});

describe("a field that changed under the run's hands", () => {
  /**
   * A password reached the fixture catalog with a lowercase o on the end, from
   * someone touching the keyboard while a headed window had focus. The owner
   * should see that on the dashboard rather than infer it from a login that
   * failed for no reason they can name.
   */
  it("is recorded as input.focus_stolen, in lengths rather than values", async () => {
    const profile = build();
    registerRecipe({
      name: "test-recipe-disturbed",
      async run(context) {
        context.step("catalog-login");
        context.focusStolen("the password field held 22 characters at the moment of submitting, having been filled with 21");
        return { ok: false, reason: "step_failed", step: "catalog-login", detail: "not submitting" };
      },
    });
    const disturbed = build(
      configWithRefresh((doc) => (doc.profiles[1].refresh.recipe = "test-recipe-disturbed")),
    );
    supervise("nytimes");

    await runRefresh(registry, disturbed, logger, { resolver });

    const recorded = registry.status().events.filter((e) => e.type === "input.focus_stolen");
    expect(recorded).toHaveLength(1);
    expect(recorded[0]!.level).toBe("warn");
    expect(recorded[0]!.msg).toContain("22 characters");
    expect(recorded[0]!.msg).toContain("something typed into this profile's window");
  });

  it("cannot carry a secret out in its detail", async () => {
    const profile = build();
    registerRecipe({
      name: "test-recipe-disturbed-leaky",
      async run(context) {
        // A recipe that gets this wrong should still not publish the value.
        context.focusStolen(`the field held "${context.secrets["library_card"]}"`);
        return { ok: true, detail: "done" };
      },
    });
    const leaky = build(
      configWithRefresh((doc) => (doc.profiles[1].refresh.recipe = "test-recipe-disturbed-leaky")),
    );
    supervise("nytimes");

    await runRefresh(registry, leaky, logger, { resolver });

    const said = registry.status().events.map((e) => e.msg).join("\n");
    // The line is there, and the card number is not.
    expect(said).toContain("the field held");
    expect(said).not.toContain("21234567890123");
  });
});

describe("a result that would carry a secret", () => {
  /**
   * Run 7 on 6 September 2026 failed on a fill timeout, and Playwright quotes
   * the call it gave up on — argument included. That message went into the run
   * result, and a result is written to the store, shown on the dashboard and
   * returned by the API, none of which go through the redacting logger. The
   * result is redacted with the run's own secrets before it leaves the run.
   */
  it("has it redacted before the result leaves the run", async () => {
    const profile = build();
    registerRecipe({
      name: "test-recipe-leaks",
      async run(context) {
        throw new Error(`locator.fill: Timeout\n  - fill("${context.secrets["library_card"]}")`);
      },
    });
    const leaky = build(configWithRefresh((doc) => (doc.profiles[1].refresh.recipe = "test-recipe-leaks")));
    supervise("nytimes");

    const run = await runRefresh(registry, leaky, logger, { resolver });

    const detail = run.result.ok === false ? run.result.detail : "";
    expect(detail).toContain("locator.fill");
    expect(detail).not.toContain("21234567890123");
    // And the same for what was written down.
    const said = registry.status().events.map((event) => event.msg).join("\n");
    expect(said).not.toContain("21234567890123");
  });
});

describe("the URL a failure records", () => {
  /**
   * A challenge is written to the store, shown on the dashboard and put in a
   * notification, so the page a run gave up on is worth recording and the code
   * that redeems it is not.
   */
  it("blanks a redemption code in the query", () => {
    expect(redactUrl("https://www.nytimes.com/subscription/redeem?campaignid=lib&gift_code=NYT-1A2B3C4D")).toBe(
      "https://www.nytimes.com/subscription/redeem?campaignid=lib&gift_code=...",
    );
  });

  /**
   * Run 6 on 6 September 2026 stopped on a New York Times login whose
   * redirect_uri was the whole activate-access URL, access code and all.
   * Nothing at the top level is named like a secret.
   */
  it("blanks one hidden inside a redirect_uri", () => {
    const stopped =
      "https://myaccount.nytimes.com/auth/login?client_id=gftrdm&display=gift" +
      "&redirect_uri=https%3A%2F%2Fwww.nytimes.com%2Factivate-access%2Faccess-code" +
      "%3Faccess_code%3De5a66d7a1b96d1a9%26source%3Daccess_code_redemption_lp&response_type=cookie";
    const redacted = redactUrl(stopped)!;

    expect(redacted).not.toContain("e5a66d7a1b96d1a9");
    expect(decodeURIComponent(redacted)).toContain("access_code=...");
    // The rest of the page's identity survives, because that is the useful part.
    expect(redacted).toContain("myaccount.nytimes.com/auth/login");
    expect(redacted).toContain("client_id=gftrdm");
    expect(decodeURIComponent(redacted)).toContain("source=access_code_redemption_lp");
  });

  /**
   * Plan 9deba59: the redeem step's "landed" line wrote NYT's purchase confirmation whole, `prtkn=` and all. A name
   * ending in "token" or "tkn" is a secret's name too; the page's other parameters stay.
   */
  it("blanks a token whose name only ends in token or tkn", () => {
    const landed = "https://www.nytimes.com/activate-access/purchase-confirmation?prtkn=SBS_0000000&source=access_code_redemption&redirect_uri=";
    const redacted = redactUrl(landed)!;
    expect(redacted).not.toContain("SBS_0000000");
    expect(redacted).toContain("prtkn=...");
    expect(redacted).toContain("source=access_code_redemption");
    expect(redactUrl("https://a.example/p?csrf_token=abc&id=7")).toBe("https://a.example/p?csrf_token=...&id=7");
    expect(redactUrl("https://a.example/p?tokenizer=on")).toBe("https://a.example/p?tokenizer=on");
  });

  it("goes more than one level deep", () => {
    const nested =
      "https://a.example/one?next=" +
      encodeURIComponent("https://b.example/two?next=" + encodeURIComponent("https://c.example/three?token=hunter2"));

    expect(redactUrl(nested)).not.toContain("hunter2");
  });

  it("leaves a URL it cannot parse out of the record entirely", () => {
    expect(redactUrl("not a url")).toBeUndefined();
    expect(redactUrl(undefined)).toBeUndefined();
  });
});

describe("what a recipe is given", () => {
  it("gets its params, its resolved secrets, a page, and a redacting logger", async () => {
    const profile = build();
    await runRefresh(registry, profile, logger, { resolver });

    expect(lastContext!.params["catalog_url"]).toBe("http://catalog.localhost/logon");
    expect(secretsDuringRun["library_card"]).toBe("21234567890123");
    expect(typeof lastContext!.classify).toBe("function");
    expect(typeof lastContext!.logger.info).toBe("function");
  });

  it("gets the hold a stop began, whatever failed since; a run that was only held leaves its time, and a good run ends it (cards LC3, LC4)", async () => {
    const profile = build();
    const at = Date.parse("2026-12-24T22:43:00Z");
    const go = async (minute: number, result: RefreshResult) => {
      nextResult = result;
      await runRefresh(registry, profile, logger, { resolver, now: () => at + minute * 60_000 });
      return lastContext!.previous!.hold!;
    };
    const stop = { ok: false, reason: "step_failed", step: "entitlement", detail: "granted elsewhere", quiet: true } as const;
    const cut = { ok: false, reason: "step_failed", step: "catalog-login", detail: "net::ERR_CONNECTION_RESET" } as const;
    const good = { ok: true, detail: "done", expires_at: "2026-12-30T00:00:00.000Z" } as const;
    const iso = (minute: number) => new Date(at + minute * 60_000).toISOString();
    await go(0, good);
    expect(renewalHeld(await go(10, { ...stop, beginsHold: true }), undefined)).toBe(false);
    expect(renewalHeld(await go(20, cut), undefined)).toBe(true);
    expect(await go(30, cut)).toMatchObject({ ran_at: iso(0), held_since: iso(10), cleared_at: null });
    await go(40, stop);
    const held = await go(50, good);
    expect(held).toMatchObject({ ran_at: iso(0), next_due: "2026-12-29T22:00:00.000Z", held_since: iso(10) });
    expect(renewalHeld(held, undefined)).toBe(true);
    expect(renewalHeld(held, iso(35))).toBe(false);
    expect(renewalHeld(await go(60, good), undefined)).toBe(false);
  });

  it("a stop about this node's own session is kept apart from the carried hold, stays through a failure, and ends at this node's good run (card RF1)", async () => {
    const profile = build();
    const at = Date.parse("2026-12-24T22:43:00Z");
    const go = async (minute: number, result: RefreshResult) => {
      nextResult = result;
      await runRefresh(registry, profile, logger, { resolver, now: () => at + minute * 60_000 });
      return { ...lastContext!.previous!.hold! };
    };
    const stop = { ok: false, reason: "step_failed", step: "entitlement", detail: "granted elsewhere", quiet: true } as const;
    const cut = { ok: false, reason: "step_failed", step: "catalog-login", detail: "net::ERR_CONNECTION_RESET" } as const;
    const good = { ok: true, detail: "done", expires_at: "2026-12-30T00:00:00.000Z" } as const;
    const iso = (minute: number) => new Date(at + minute * 60_000).toISOString();
    await go(0, good);
    await go(10, { ...stop, beginsHold: "local" });
    const held = await go(20, cut);
    expect(held).toMatchObject({ held_since: null, local_held_since: iso(10) });
    expect(renewalHeld(held, undefined)).toBe(true);
    expect(renewalHeld(held, iso(15))).toBe(false);
    // Another node's good run, adopted here, is later than the stop and leaves it standing.
    registry.store.setRefreshGood(profile.id, iso(30), iso(300), "2026-12-31T00:00:00.000Z");
    expect(renewalHeld(await go(31, cut), undefined)).toBe(true);
    // This node's own good run ends it.
    await go(40, good);
    const ended = await go(50, good);
    expect(ended.local_held_since).toBeNull();
    expect(renewalHeld(ended, undefined)).toBe(false);
  });

  it("a good sign-in recipe's run does not end a hold about this node's own session (card RF1)", async () => {
    const profile = build();
    const at = Date.parse("2026-12-24T22:43:00Z");
    registry.store.setLocalRefreshHold(profile.id, new Date(at).toISOString());
    nextResult = { ok: true, detail: "signed in" };
    await runRefresh(registry, profile, logger, { resolver, recipe: "test-recipe", now: () => at + 60_000 });
    expect(registry.store.refreshHold(profile.id).local_held_since).toBe(new Date(at).toISOString());
    await runRefresh(registry, profile, logger, { resolver, now: () => at + 120_000 });
    expect(registry.store.refreshHold(profile.id).local_held_since).toBeNull();
  });

  it("gets the refresh state before the run, the front page's latest links in order, and no hand-off without a browse runner", async () => {
    const profile = build();
    registry.store.setKeepalive({ profile: "nytimes", mode: "recipe", last_at: "2026-11-03T12:00:00.000Z", last_result: "ok", next_at: null, expires_at: "2026-11-05T12:00:00.000Z" });
    registry.store.indexFrontPageCapture("2026-11-02", "wsj", [{ n: 1, url: "https://www.wsj.com/articles/old" }], "2026-11-02T10:00:00.000Z");
    registry.store.indexFrontPageCapture("2026-11-03", "wsj", [{ n: 2, url: "https://www.wsj.com/articles/second" }, { n: 1, url: "https://www.wsj.com/articles/first" }], "2026-11-03T10:00:00.000Z");
    await runRefresh(registry, profile, logger, { resolver });
    expect(lastContext!.previous).toMatchObject({ expires_at: "2026-11-05T12:00:00.000Z", last_at: "2026-11-03T12:00:00.000Z" });
    expect(lastContext!.frontPageLinks!("wsj")).toEqual(["https://www.wsj.com/articles/first", "https://www.wsj.com/articles/second"]);
    expect(lastContext!.frontPageLinks!("nyt")).toEqual([]);
    expect(lastContext!.browse).toBeUndefined();
  });

  it("closes the tab and wipes the secrets when the run ends", async () => {
    const profile = build();
    await runRefresh(registry, profile, logger, { resolver });

    expect(pagesClosed).toBe(1);
    // The same object the recipe held is empty afterwards.
    expect(Object.keys(lastContext!.secrets)).toEqual([]);
  });

  /**
   * This used to assert the tab was closed. Run 7 threw on a fill timeout and
   * the tab went with it, which cost the owner the page that would have
   * shown them why — so a throw is now treated like any other stop that needs
   * a hand: the page stays, and the result says which step it was in.
   */
  it("keeps the tab and the step when the recipe throws", async () => {
    const profile = build();
    registerRecipe({
      name: "test-recipe-throws",
      async run(context) {
        context.step("half-way");
        throw new Error("the page went away");
      },
    });
    const thrown = build(configWithRefresh((doc) => (doc.profiles[1].refresh.recipe = "test-recipe-throws")));
    supervise("nytimes");

    const run = await runRefresh(registry, thrown, logger, { resolver });
    expect(run.ok).toBe(false);
    expect(run.result.ok === false && run.result.detail).toBe("the page went away");
    expect(run.result.ok === false && run.result.step).toBe("half-way");
    expect(pagesClosed).toBe(0);
  });

  it("falls back to naming the run when the recipe announced no step", async () => {
    registerRecipe({
      name: "test-recipe-throws-early",
      async run() {
        throw new Error("gone before it started");
      },
    });
    const thrown = build(
      configWithRefresh((doc) => (doc.profiles[1].refresh.recipe = "test-recipe-throws-early")),
    );
    supervise("nytimes");

    const run = await runRefresh(registry, thrown, logger, { resolver });
    expect(run.result.ok === false && run.result.step).toBe("run");
  });
});

describe("a successful run", () => {
  it("records the expiry and schedules the next run at expiry minus margin", async () => {
    const profile = build();
    const expiresAt = new Date(Date.now() + 72 * 3_600_000).toISOString();
    nextResult = { ok: true, expires_at: expiresAt, detail: "redeemed" };

    const run = await runRefresh(registry, profile, logger, { resolver });

    expect(run.ok).toBe(true);
    expect(run.expires_at).toBe(expiresAt);
    const due = new Date(run.next_at!).getTime();
    expect(due).toBe(new Date(expiresAt).getTime() - 7_200_000);

    const shown = registry.status().profiles.find((p) => p.id === "nytimes")!;
    expect(shown.keepalive).toMatchObject({
      mode: "recipe",
      last_result: "ok",
      expires_at: expiresAt,
    });
    expect(shown.auth).toBe("signed_in");
    expect(registry.status().attention).toEqual([]);
  });

  it("says so in the event log", async () => {
    const profile = build();
    nextResult = { ok: true, detail: "already valid" };
    await runRefresh(registry, profile, logger, { resolver });

    const event = registry.status().events.find((e) => e.type === "refresh.completed");
    expect(event!.msg).toContain("already valid");
    expect(event!.level).toBe("info");
  });
  it("finding the access holding inside the margin, renewing nothing, comes back a minute after the expiry, not a minute on (card r1)", async () => {
    const profile = build();
    const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
    registry.store.setKeepalive({ profile: profile.id, mode: "recipe", last_at: null, last_result: null, next_at: null, expires_at: expiresAt });
    nextResult = { ok: true, expires_at: expiresAt, recheck_in_ms: 6 * 3_600_000, detail: "the pass holds" };

    const run = await runRefresh(registry, profile, logger, { resolver });

    expect(run.next_at).toBe(new Date(Date.parse(expiresAt) + 60_000).toISOString());
  });
});

describe("a failed run", () => {
  it("raises a login challenge and does not try again", async () => {
    const profile = build();
    nextResult = {
      ok: false,
      reason: "login_required",
      step: "catalog-login",
      detail: "the login form is still on screen",
    };

    const run = await runRefresh(registry, profile, logger, { resolver });

    expect(run.ok).toBe(false);
    expect(run.challenge_id).toMatch(/^ch_/);
    const challenge = registry.store.challenge(run.challenge_id!)!;
    expect(challenge.kind).toBe("login");
    expect(challenge.detected_during).toBe("refresh");
    expect(challenge.title).toContain("catalog-login");
    expect(registry.status().profiles.find((p) => p.id === "nytimes")!.auth).toBe(
      "login_required",
    );
  });

  it("raises a card on the address that did not open, so only that site waits (card LC3)", async () => {
    const profile = build();
    nextResult = couldNotOpen("catalog-login", "https://catalog.library.example/logon", new Error("page.goto: net::ERR_CONNECTION_RESET at https://catalog.library.example/logon"));
    await runRefresh(registry, profile, logger, { resolver });
    expect(registry.store.openChallenges("nytimes")).toMatchObject([{ url: "https://catalog.library.example/logon" }]);
    expect(pendingChallengeFor(registry, "nytimes", "https://www.nytimes.com/")).toBeNull();
    expect(pendingChallengeFor(registry, "nytimes", "https://catalog.library.example/")).not.toBeNull();
  });

  it("raises nothing when the site failed with nothing to sign in to, and says so in its own event (bcpl's Page not found)", async () => {
    const profile = build();
    nextResult = {
      ok: false,
      reason: "step_failed",
      step: "validation",
      detail: "WSJ's partner page answered Page not found after the library's hand-off (partner.wsj.com/p/1/error); nothing pressed",
      url: "https://partner.wsj.com/p/1/error",
      quiet: true,
    };
    const run = await runRefresh(registry, profile, logger, { resolver });
    expect(run.ok).toBe(false);
    expect(run.challenge_id).toBeNull();
    expect(registry.store.openChallenges("nytimes")).toEqual([]);
    expect(registry.status().attention).toEqual([]);
    const events = registry.status().events;
    expect(events.find((e) => e.type === "refresh.unraised")).toMatchObject({
      level: "warn",
      msg: "test-recipe stopped at validation: WSJ's partner page answered Page not found after the library's hand-off (partner.wsj.com/p/1/error); nothing pressed; not raised, since there is nothing to sign in to",
    });
    expect(events.find((e) => e.type === "refresh.completed")!.msg).toMatch(/stopped at validation: WSJ's partner page answered Page not found/);
    expect(events.some((e) => e.type === "challenge.detected")).toBe(false);
  });

  it("tells the owner once per lapse of a quiet stop that asks to, and again after a refresh that ended otherwise", async () => {
    const profile = build();
    const walled: RefreshResult = {
      ok: false,
      reason: "step_failed",
      step: "validation",
      detail: "WSJ's bot defence refused the partner page's call (partner.wsj.com/p/api/offer; ended on partner.wsj.com/p/1/fetch-user); nothing pressed",
      quiet: true,
      notifyOnce: { title: "onebrowser: WSJ through the library needs a hand", body: "renewal is not live yet", during: "WSJ's bot defence refused" },
    };
    const told = () => registry.store.queryEvents({ profile: "nytimes", type: "notify.suppressed" }).filter((e) => e.msg === "onebrowser: WSJ through the library needs a hand").length;
    const settle = () => new Promise((done) => setImmediate(done));

    nextResult = walled;
    await runRefresh(registry, profile, logger, { resolver });
    await settle();
    expect(told()).toBe(1);
    await runRefresh(registry, profile, logger, { resolver });
    await settle();
    expect(told()).toBe(1);
    expect(registry.store.openChallenges("nytimes")).toEqual([]);

    // The site's other failure ends the lapse; the bot defence again is a new one.
    nextResult = { ...walled, detail: "WSJ's partner page answered Page not found after the library's hand-off (partner.wsj.com/p/1/error); nothing pressed", notifyOnce: undefined };
    await runRefresh(registry, profile, logger, { resolver });
    nextResult = walled;
    await runRefresh(registry, profile, logger, { resolver });
    await settle();
    expect(told()).toBe(2);
  });

  it("holds the notification back in quiet hours, so the next run in the lapse sends it", async () => {
    const profile = build();
    nextResult = {
      ok: false,
      reason: "step_failed",
      step: "validation",
      detail: "WSJ's bot defence refused the partner page's call (partner.wsj.com/p/api/offer); nothing pressed",
      quiet: true,
      notifyOnce: { title: "needs a hand", body: "b", during: "WSJ's bot defence refused" },
    };
    const told = () => registry.store.queryEvents({ profile: "nytimes", type: "notify.suppressed" }).filter((e) => e.msg === "needs a hand").length;
    registry.setQuiet(60);
    await runRefresh(registry, profile, logger, { resolver });
    await new Promise((done) => setImmediate(done));
    expect(told()).toBe(0);
    registry.setQuiet(null);
    await runRefresh(registry, profile, logger, { resolver });
    await new Promise((done) => setImmediate(done));
    expect(told()).toBe(1);
  });

  it("asks the other machines first whether quiet was pressed there (card QM1)", async () => {
    const profile = build();
    nextResult = { ok: false, reason: "step_failed", step: "validation", detail: "WSJ's bot defence refused the call; nothing pressed", quiet: true, notifyOnce: { title: "needs a hand", body: "b", during: "WSJ's bot defence refused" } };
    const told = () => registry.store.queryEvents({ profile: "nytimes", type: "notify.suppressed" }).filter((e) => e.msg === "needs a hand").length;
    let elsewhere = true;
    registry.quietPeers = { fresh: async () => void (elsewhere && registry.takeQuiet({ until: new Date(Date.now() + 3_600_000).toISOString(), askedAt: new Date().toISOString(), by: "mini" })), pressed: () => undefined, elsewhere: () => [] } as never;
    await runRefresh(registry, profile, logger, { resolver });
    await new Promise((done) => setTimeout(done, 5));
    expect(told()).toBe(0);
    elsewhere = false;
    registry.setQuiet(null);
    await runRefresh(registry, profile, logger, { resolver });
    await new Promise((done) => setTimeout(done, 5));
    expect(told()).toBe(1);
  });

  it("carries the classifier's kind through when a step was blocked", async () => {
    const profile = build();
    nextResult = {
      ok: false,
      reason: "blocked",
      step: "redeem",
      kind: "captcha",
      detail: "a captcha widget outside a login form",
    };
    const run = await runRefresh(registry, profile, logger, { resolver });
    expect(registry.store.challenge(run.challenge_id!)!.kind).toBe("captcha");
  });

  it("fails at the secrets step, naming the value, without opening a tab", async () => {
    const profile = build();
    const failing = new SecretResolver({ allowFile: true, envFile: join(secretsDir, "absent") });

    const run = await runRefresh(registry, profile, logger, {
      resolver: new SecretResolver({ envFile: join(secretsDir, "absent") }),
    });
    void failing;

    expect(run.result.ok === false && run.result.step).toBe("secrets");
    expect(run.challenge_id).not.toBeNull();
    expect(pagesClosed).toBe(0);
  });

  it("keeps a future schedule rather than inventing one", async () => {
    const profile = build();
    const future = new Date(Date.now() + 3_600_000).toISOString();
    registry.store.setKeepalive({
      profile: "nytimes",
      mode: "recipe",
      last_at: null,
      last_result: null,
      next_at: future,
      expires_at: null,
    });

    nextResult = { ok: false, reason: "step_failed", step: "news-suite", detail: "no link" };
    const run = await runRefresh(registry, profile, logger, { resolver });
    expect(run.next_at).toBe(future);
  });
});

describe("a run whose request reached nobody (card LC3)", () => {
  const MIN = 60_000;
  const at = Date.parse("2026-12-24T22:43:00Z");
  const url = "https://catalog.library.example/logon";
  const failed = (word: string) => couldNotOpen("catalog-login", url, new Error(`page.goto: ${word} at ${url}`));
  const sent: string[] = [];
  const start = () => {
    const profile = build();
    sent.length = 0;
    registry.setNotifier({ name: "test", async send(n) { sent.push(n.title); } });
    registry.store.setKeepalive({ profile: "nytimes", mode: "recipe", last_at: null, last_result: "ok", next_at: new Date(at).toISOString(), expires_at: "2026-12-24T22:42:08.000Z" });
    return profile;
  };
  const go = async (profile: ResolvedProfile, minute: number, options: object = {}) => {
    const run = await runRefresh(registry, profile, logger, { resolver, now: () => at + minute * MIN, ...options });
    await new Promise((resolve) => setTimeout(resolve, 5));
    return run;
  };

  it("raises nothing, rings nobody, keeps the expiry and closes its tab, and comes once more in 15 minutes", async () => {
    const profile = start();
    nextResult = failed("net::ERR_NAME_NOT_RESOLVED");
    const run = await go(profile, 0);
    expect(run).toMatchObject({ ok: false, challenge_id: null, next_at: new Date(at + ONCE_MORE_MS).toISOString() });
    expect(ONCE_MORE_MS).toBe(15 * MIN);
    expect(registry.store.openChallenges("nytimes")).toEqual([]);
    expect(sent).toEqual([]);
    expect(pagesClosed).toBe(1);
    expect(registry.store.keepalive("nytimes")).toMatchObject({ last_result: "error", expires_at: "2026-12-24T22:42:08.000Z", next_at: run.next_at });
    expect(registry.store.queryEvents({ type: "refresh.unraised" })).toHaveLength(1);
  });

  it("is one more run and not a chain: the second such failure is an ordinary one, with its card on that site and no soon run", async () => {
    const profile = start();
    nextResult = failed("net::ERR_INTERNET_DISCONNECTED");
    await go(profile, 0);
    const second = await go(profile, 15);
    expect(second.next_at).toBeNull();
    expect(registry.store.openChallenges("nytimes")).toMatchObject([{ id: second.challenge_id, url }]);
    expect(sent).toHaveLength(1);
    // A later failure, hours on, is a new one and has its own extra run.
    expect((await go(profile, 400)).next_at).toBe(new Date(at + 415 * MIN).toISOString());
  });

  it("clears up by itself: a good second run closes what there was and goes back to the pass's own time", async () => {
    const profile = start();
    nextResult = failed("net::ERR_NAME_NOT_RESOLVED");
    await go(profile, 0);
    nextResult = { ok: true, detail: "renewed", expires_at: "2026-12-27T22:58:00.000Z" };
    expect(await go(profile, 15)).toMatchObject({ ok: true, next_at: "2026-12-27T20:58:00.000Z" });
    nextResult = failed("net::ERR_NAME_NOT_RESOLVED");
    expect((await go(profile, 5000)).challenge_id).toBeNull();
  });

  it("is as before for a reset, a timeout, TLS and a refusal, which a site may have made", async () => {
    for (const word of ["net::ERR_CONNECTION_RESET", "Timeout 30000ms exceeded.", "net::ERR_SSL_PROTOCOL_ERROR", "net::ERR_CONNECTION_REFUSED"]) {
      const profile = start();
      nextResult = failed(word);
      const run = await go(profile, 0);
      expect(run.next_at, word).toBeNull();
      expect(run.challenge_id, word).not.toBeNull();
    }
  });

  it("is as before once any site has answered the tab: something may have been typed", async () => {
    const profile = start();
    nextResult = failed("net::ERR_NAME_NOT_RESOLVED");
    duringRun = () => siteAnswers();
    const run = await go(profile, 0);
    expect(run.next_at).toBeNull();
    expect(run.challenge_id).not.toBeNull();
  });

  it("is as before for a sign-in recipe, whose one attempt it is", async () => {
    const profile = start();
    nextResult = failed("net::ERR_NAME_NOT_RESOLVED");
    expect((await go(profile, 0, { recipe: "test-recipe" })).challenge_id).not.toBeNull();
  });
});

describe("refusing to run at all", () => {
  it("400s a profile with no refresh block", async () => {
    build(configYaml());
    await expect(
      runRefresh(registry, registry.profile("nytimes")!, logger, { resolver }),
    ).rejects.toBeInstanceOf(RefreshNotConfiguredError);
  });

  it("400s a recipe name nothing implements", async () => {
    const profile = build(configWithRefresh((doc) => (doc.profiles[1].refresh.recipe = "nope")));
    await expect(runRefresh(registry, profile, logger, { resolver })).rejects.toThrow(
      /no recipe named "nope"/,
    );
  });

  it("503s when the profile's browser is not running", async () => {
    build(configWithRefresh());
    const bare = new Registry({
      config: parseConfig(configWithRefresh()),
      store: new Store(":memory:"),
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    await expect(
      runRefresh(bare, bare.profile("nytimes")!, logger, { resolver }),
    ).rejects.toBeInstanceOf(RefreshUnavailableError);
  });
});

describe("nextRunAt", () => {
  const at = Date.parse("2026-09-05T12:00:00.000Z");

  it("is the expiry minus the margin", () => {
    const profile = build();
    const expires = "2026-09-08T12:00:00.000Z";
    expect(nextRunAt(profile, expires, null, at)).toBe("2026-09-08T10:00:00.000Z");
  });

  it("takes a success's own recheck when it is sooner than the expiry less the margin (bcpl-wsj's 6 h check of a 72 h pass)", () => {
    const profile = build();
    const expires = "2026-09-08T12:00:00.000Z";
    expect(nextRunAt(profile, expires, null, at, true, 6 * 3_600_000)).toBe("2026-09-05T18:00:00.000Z");
    expect(nextRunAt(profile, "2026-09-05T15:00:00.000Z", null, at, true, 6 * 3_600_000)).toBe("2026-09-05T13:00:00.000Z");
    // A failure's expiry is not shortened by a recheck it did not earn.
    expect(nextRunAt(profile, expires, null, at, false, 6 * 3_600_000)).toBe("2026-09-08T10:00:00.000Z");
  });

  it("never lands in the past when the expiry is already inside the margin", () => {
    const profile = build();
    const soon = new Date(at + 60_000).toISOString();
    expect(new Date(nextRunAt(profile, soon, null, at)!).getTime()).toBe(at + 60_000);
  });

  it("falls back to keepalive.every when the recipe reported no expiry", () => {
    const profile = build(
      configWithRefresh((doc) => {
        doc.profiles[1].keepalive = { every: "3d", url: "http://x.localhost/account" };
      }),
    );
    expect(nextRunAt(profile, null, null, at)).toBe("2026-09-08T12:00:00.000Z");
  });

  it("comes back as soon as a successful run asked, when it had no expiry, and at the sooner of the two when there is one (3 November 2026)", () => {
    const profile = build();
    expect(nextRunAt(profile, null, null, at, true, 12 * 3_600_000)).toBe("2026-09-06T00:00:00.000Z");
    expect(nextRunAt(profile, "2026-09-08T12:00:00.000Z", null, at, true, 12 * 3_600_000)).toBe("2026-09-06T00:00:00.000Z");
    expect(nextRunAt(profile, "2026-09-06T08:00:00.000Z", null, at, true, 24 * 3_600_000)).toBe("2026-09-06T06:00:00.000Z");
    // A failed run's recheck is not one: nothing asked it.
    expect(nextRunAt(profile, null, null, at, false, 12 * 3_600_000)).toBeNull();
  });

  describe("a success inside the margin that renewed nothing (card r1, plan 01d7d55)", () => {
    const inside = "2026-09-05T13:30:00.000Z";

    it("bcpl-wsj, its pass holding: a minute after the expiry, or its recheck when sooner; never a minute on", () => {
      const profile = build();
      expect(nextRunAt(profile, inside, null, at, true, 6 * 3_600_000, inside)).toBe("2026-09-05T13:31:00.000Z");
      expect(nextRunAt(profile, inside, null, at, true, 20 * 60_000, inside)).toBe("2026-09-05T12:20:00.000Z");
      // A recheck asked for sooner than a minute keeps the minute's floor.
      expect(nextRunAt(profile, inside, null, at, true, 30_000, inside)).toBe("2026-09-05T12:01:00.000Z");
      // An expiry earlier than the one it found renewed nothing either.
      expect(nextRunAt(profile, inside, null, at, true, 6 * 3_600_000, "2026-09-05T14:00:00.000Z")).toBe("2026-09-05T13:31:00.000Z");
    });

    it("pgcmls, the access already active: the fallback stands in for a recheck it does not give", () => {
      expect(nextRunAt(build(), inside, null, at, true, undefined, inside)).toBe("2026-09-05T13:31:00.000Z");
      const sooner = build(configWithRefresh((doc) => (doc.profiles[1].refresh.fallback_every = "30m")));
      expect(nextRunAt(sooner, inside, null, at, true, undefined, inside)).toBe("2026-09-05T12:30:00.000Z");
    });

    it("an expiry already past is no reason to come back sooner than asked (plan b155a89)", () => {
      expect(nextRunAt(build(), "2026-09-05T11:00:00.000Z", null, at, true, 6 * 3_600_000, "2026-09-05T11:00:00.000Z")).toBe("2026-09-05T18:00:00.000Z");
      expect(nextRunAt(build(), "2026-09-05T11:59:30.000Z", null, at, true, undefined, "2026-09-05T11:59:30.000Z")).toBe("2026-09-08T00:00:00.000Z");
      // At the expiry itself it is past; half a minute ahead, a minute after it.
      expect(nextRunAt(build(), "2026-09-05T12:00:00.000Z", null, at, true, 6 * 3_600_000, "2026-09-05T12:00:00.000Z")).toBe("2026-09-05T18:00:00.000Z");
      expect(nextRunAt(build(), "2026-09-05T12:00:30.000Z", null, at, true, 6 * 3_600_000, "2026-09-05T12:00:30.000Z")).toBe("2026-09-05T12:01:30.000Z");
    });

    it("leaves a renewal, a first expiry and a failure as they were: a minute on", () => {
      const profile = build();
      const minute = new Date(at + 60_000).toISOString();
      expect(nextRunAt(profile, inside, null, at, true, 6 * 3_600_000, "2026-09-05T13:00:00.000Z")).toBe(minute);
      expect(nextRunAt(profile, inside, null, at, true, 6 * 3_600_000, null)).toBe(minute);
      expect(nextRunAt(profile, inside, null, at, true, 6 * 3_600_000)).toBe(minute);
      expect(nextRunAt(profile, inside, null, at, false, undefined, inside)).toBe(minute);
      // Outside the margin, the expiry less the margin as before.
      expect(nextRunAt(profile, "2026-09-05T15:00:00.000Z", null, at, true, undefined, "2026-09-05T15:00:00.000Z")).toBe("2026-09-05T13:00:00.000Z");
    });
  });

  it("leaves no schedule when there is nothing to schedule from", () => {
    const profile = build();
    expect(nextRunAt(profile, null, null, at)).toBeNull();
    expect(nextRunAt(profile, null, "2026-09-01T00:00:00.000Z", at)).toBeNull();
  });
});

describe("reading an expiry off a page", () => {
  it("takes the end of that day where the site is", () => {
    // September 8 2026 is EDT, so the day ends at 03:59:59Z on the 9th.
    expect(parseExpiry("Your access will expire on September 8, 2026")).toBe(
      "2026-09-09T03:59:59.000Z",
    );
    // January is EST, an hour further from UTC.
    expect(parseExpiry("Your access will expire on January 8, 2026")).toBe(
      "2026-01-09T04:59:59.000Z",
    );
  });

  it("reads the wordings around it", () => {
    for (const text of [
      "Your access will expire on September 8, 2026.",
      "access expires on Sep... no — expires on September 8 2026",
      "EXPIRES ON SEPTEMBER 8, 2026",
    ]) {
      expect(parseExpiry(text), text).toBe("2026-09-09T03:59:59.000Z");
    }
  });

  it("returns null rather than guessing", () => {
    for (const text of ["", "expires soon", "expire on Septembr 8, 2026", "expires on 8 September 2026"]) {
      expect(parseExpiry(text), text).toBeNull();
    }
  });

  it("handles the end of a day either side of a DST change", () => {
    expect(endOfDayIn(2026, 3, 8).toISOString()).toBe("2026-03-09T03:59:59.000Z");
    expect(endOfDayIn(2026, 11, 1).toISOString()).toBe("2026-11-02T04:59:59.000Z");
  });
});

/**
 * A recipe profile's candidates, on the page the recipe ended on, M21.
 *
 * `mode: recipe` goes through `runRefresh` and never through `runKeepalive`,
 * where the candidate read lives — so pgcmls, whose keep-alive *is* the recipe,
 * would have produced no candidates ever. I told the manager it needed nothing
 * from me and that its read would happen on its next tick. It would not have,
 * and the tick would have come and gone with no candidates and no sign that any
 * were missing, which is the failure that looks like nothing happening.
 *
 * No extra visit: this reads the page that is already open, after a run that
 * was going to happen anyway.
 */
describe("what a recipe run writes down about its own final page", () => {
  const candidates = () =>
    registry.status().events!.filter((e) => e.type === "keepalive.candidates");

  it("records candidates for a profile with no signed-in marker", async () => {
    const profile = build();
    supervise(profile.id);
    await runRefresh(registry, profile, logger, { resolver });

    const [found] = candidates();
    expect(found, "a recipe profile would otherwise never get a candidate read").toBeDefined();
    // Verified through the page, as everywhere else: only selectors Playwright
    // confirms it can find are proposed.
    expect(found!.msg).toContain('a[href="/account/profile"]:visible');
    expect(found!.msg).toContain("one side of a comparison");
  });

  // Card G2 (plan 81de816): never on the Google search profile, whose signed-in pages are the keep-alive's two counts.
  it("records none on the Google search profile, marker or not", async () => {
    const profile = { ...build(), google_product: "search" as const };
    expect(profile.class).toBe("subs");
    supervise(profile.id);
    await runRefresh(registry, profile, logger, { resolver });
    expect(candidates()).toEqual([]);
  });

  /**
   * And says nothing once the profile has a marker. The read exists to find one
   * and repeating it every run would be noise in the log the owner reads.
   */
  it("says nothing once the profile has a marker of its own", async () => {
    // `configWithRefresh` deletes the keepalive block, so this puts one back
    // with a marker in it — which is the shape of a recipe profile somebody has
    // already calibrated.
    const profile = build(
      configWithRefresh((doc) => {
        doc.profiles[1].keepalive = {
          every: "2h",
          url: "https://www.nytimes.com/account",
          signed_in_when: 'a[href="/account/profile"]',
        };
      }),
    );
    supervise(profile.id);
    await runRefresh(registry, profile, logger, { resolver });
    expect(candidates()).toEqual([]);
  });
});

/**
 * Card y3 (plan 869727b): a refresh run that signed in to nothing and found its access working, on the profile's first
 * visit since its Chrome started or woke, records `verified`, as the keep-alive's marker does; one that fails there
 * clears it. bcpl has no keep-alive, so this is its only way to earn the verdict.
 */
describe("a refresh run as the sleep-and-wake check", () => {
  const verifiedAt = () => registry.store.sleepCheck("nytimes")?.verified_at ?? null;
  /** The Chrome started a minute ago and has loaded a page since, so this run is not its first visit. */
  function visitedSinceStart() {
    (registry.supervisor("nytimes") as unknown as { startedAt: number }).startedAt = Date.now() - 60_000;
    registry.recordNavigation("nytimes", "https://www.nytimes.com/");
  }

  it("records verified when the first visit found the access working and signed in to nothing", async () => {
    const profile = build();
    nextResult = { ok: true, asFound: true, detail: "the pass holds" };
    await runRefresh(registry, profile, logger, { resolver });
    expect(verifiedAt()).not.toBeNull();
    const event = registry.status().events.find((e) => e.type === "profile.sleep_verified");
    expect(event!.msg).toContain("signing in to nothing");
    expect(maySleepReason(profile)).toBe("verified");
  });

  it("does not, when the run had to sign in on the way", async () => {
    const profile = build();
    nextResult = { ok: true, detail: "signed in to the catalog; the pass holds" };
    await runRefresh(registry, profile, logger, { resolver });
    expect(verifiedAt()).toBeNull();
  });

  it("does not, when the Chrome had already loaded a page since it started", async () => {
    const profile = build();
    visitedSinceStart();
    nextResult = { ok: true, asFound: true, detail: "the pass holds" };
    await runRefresh(registry, profile, logger, { resolver });
    expect(verifiedAt()).toBeNull();
  });

  it("clears a verification when the first visit fails", async () => {
    const profile = build();
    registry.store.recordSleepVerified("nytimes");
    // Not a login wall, which clears a verification by its own challenge: a step that failed.
    nextResult = { ok: false, reason: "step_failed", step: "entitlement", detail: "the article did not load" };
    await runRefresh(registry, profile, logger, { resolver });
    expect(verifiedAt()).toBeNull();
  });

  it("leaves it alone when a later visit fails", async () => {
    const profile = build();
    registry.store.recordSleepVerified("nytimes");
    visitedSinceStart();
    // Not a login wall, which clears a verification by its own challenge: a step that failed.
    nextResult = { ok: false, reason: "step_failed", step: "entitlement", detail: "the article did not load" };
    await runRefresh(registry, profile, logger, { resolver });
    expect(verifiedAt()).not.toBeNull();
  });
});

function maySleepReason(profile: ResolvedProfile): string {
  return maySleep(profile, registry.store.sleepCheck(profile.id)).reason;
}

describe("a sign-in run that answers a challenge closes it only on evidence", () => {
  const withMarkers = (markers: Record<string, string>) =>
    configWithRefresh((doc) => {
      doc.profiles[1].keepalive = { every: "5d", url: "https://www.nytimes.com/", ...markers };
    });
  const raise = () =>
    registry.raiseChallenge({ profile: "nytimes", kind: "login", url: "https://myaccount.nytimes.com/auth/login", reason: "the final URL matches one of the profile's login_urls" });

  it("keeps the challenge open and hands over when the recipe said ok but the signed-out marker is still there", async () => {
    const profile = build(withMarkers({ signed_out_when: "a.sign-in" }));
    const open = raise();
    visibleSelectors = new Set(["a.sign-in"]);
    nextResult = { ok: true, detail: "no select-account page; nothing pressed" };
    const run = await runRefresh(registry, profile, logger, { resolver, recipe: "test-recipe", respondingTo: open.id });
    expect(run.ok).toBe(false);
    expect(run.result).toMatchObject({ ok: false, reason: "login_required", step: "verify", detail: expect.stringContaining("the signed-out marker is still on the page") });
    expect(registry.store.challenge(open.id)!.resolved_at).toBeNull();
  });

  it("closes it when the signed-out marker is gone, or the signed-in marker is on the page", async () => {
    for (const [markers, shown] of [[{ signed_out_when: "a.sign-in" }, []], [{ signed_in_when: "a.account", signed_out_when: "a.sign-in" }, ["a.account"]]] as const) {
      const profile = build(withMarkers(markers));
      const open = raise();
      visibleSelectors = new Set(shown);
      const run = await runRefresh(registry, profile, logger, { resolver, recipe: "test-recipe", respondingTo: open.id });
      expect(run.ok).toBe(true);
      expect(registry.store.challenge(open.id)!.resolution).toBe("auto");
    }
  });

  it("says that nothing was typed only when the network failed before any site had answered, and only of a sign-in (card LC5)", async () => {
    const cut = { ok: false, reason: "step_failed", step: "check", detail: "page.goto: net::ERR_CONNECTION_TIMED_OUT at https://www.nytimes.com/" } as const;
    const signIn = async () => {
      const profile = build();
      const open = raise();
      nextResult = cut;
      return runRefresh(registry, profile, logger, { resolver, recipe: "test-recipe", respondingTo: open.id });
    };
    expect((await signIn()).untyped).toBe(true);
    duringRun = () => siteAnswers();
    expect(await signIn()).not.toHaveProperty("untyped");
    duringRun = () => {};
    const profile = build();
    expect(await runRefresh(registry, profile, logger, { resolver })).not.toHaveProperty("untyped");
  });

  it("leaves a profile that names no marker as the recipe's own proof had it", async () => {
    const profile = build();
    const open = raise();
    const run = await runRefresh(registry, profile, logger, { resolver, recipe: "test-recipe", respondingTo: open.id });
    expect(run.ok).toBe(true);
    expect(registry.store.challenge(open.id)!.resolution).toBe("auto");
  });
});

describe("a run of the pass's refresh while a wall of this node's own stands on its profile (card WR1)", () => {
  const WALL_URL = "https://www.nytimes.com/section/today";
  const blocked = (): RefreshResult => ({ ok: false, reason: "blocked", step: "entitlement", kind: "captcha", detail: "a captcha stood in the way", url: WALL_URL });
  const tripped = () => registry.store.recentEvents(200).filter((e) => e.type === "policy.breaker_tripped").length;

  it("is the ladder's try of that wall, scheduled or pressed by hand: noted on the row, and never held", async () => {
    const profile = build();
    const open = registry.raiseChallenge({ profile: "nytimes", kind: "captcha", url: WALL_URL, reason: "a bot check", during: "refresh" });
    nextResult = blocked();
    expect(registry.store.challenge(open.id)!.probes ?? 0).toBe(0);
    const run = await runRefresh(registry, profile, logger, { resolver });
    expect(run.ok).toBe(false);
    expect(registry.store.challenge(open.id)!.probes).toBe(1);
    await runRefresh(registry, profile, logger, { resolver });
    expect(registry.store.challenge(open.id)!.probes).toBe(2);
  });

  it("does not feed the breaker with the wall it was already waiting on: three failed checks of one wall are one wall", async () => {
    const profile = build();
    registry.raiseChallenge({ profile: "nytimes", kind: "captcha", url: WALL_URL, reason: "a bot check", during: "refresh" });
    nextResult = blocked();
    for (let i = 0; i < 4; i++) await runRefresh(registry, profile, logger, { resolver });
    expect(tripped()).toBe(0);
  });

  it("still feeds the breaker with a wall that was not standing, as before: three sightings trip it", async () => {
    const profile = build();
    nextResult = blocked();
    for (let i = 0; i < 3; i++) {
      for (const open of registry.store.openChallenges("nytimes")) registry.store.resolveChallenge(open.id, "auto");
      await runRefresh(registry, profile, logger, { resolver });
    }
    expect(tripped()).toBe(1);
  });

  it("gives the try back when the run never reached the site (the line down, or no page opened); a run that did reach it keeps it", async () => {
    const profile = build();
    const open = registry.raiseChallenge({ profile: "nytimes", kind: "captcha", url: WALL_URL, reason: "a bot check", during: "refresh" });
    registry.store.noteWallProbe(open.id, 1, new Date("2026-12-24T10:00:00Z"));
    const stands = () => ({ probes: registry.store.challenge(open.id)!.probes, probed_at: registry.store.challenge(open.id)!.probed_at });
    const before = stands();
    // No page of the site was opened (the recipe's own word).
    nextResult = { ok: false, reason: "step_failed", step: "entitlement", detail: "no article to check the pass with; nothing sent to WSJ", quiet: true, notReached: true };
    await runRefresh(registry, profile, logger, { resolver });
    expect(stands()).toEqual(before);
    // The line was down: no answer on the tab (card LC3's `neverLeft`).
    nextResult = couldNotOpen("catalog-login", "https://catalog.library.example/logon", new Error("page.goto: net::ERR_NAME_NOT_RESOLVED at https://catalog.library.example/logon"));
    await runRefresh(registry, profile, logger, { resolver });
    expect(stands()).toEqual(before);
    // Two runs without a network are no two tries: the ladder has not moved.
    // A run that reached the site and met the wall again is the try it is.
    nextResult = blocked();
    await runRefresh(registry, profile, logger, { resolver });
    expect(stands().probes).toBe(2);
    // And a quiet failure with nothing said about not reaching it counts too (in doubt it counts).
    registry.store.noteWallProbe(open.id, 0, new Date("2026-12-24T10:00:00Z"));
    nextResult = { ok: false, reason: "step_failed", step: "entitlement", detail: "the article did not render enough to judge the pass; nothing sent to WSJ", quiet: true };
    await runRefresh(registry, profile, logger, { resolver });
    expect(stands().probes).toBe(1);
  });

  it("notes nothing for a copy of the other node's wall, and a sign-in recipe's run is not a check of the pass", async () => {
    const profile = build();
    const copy = registry.raiseChallenge({ profile: "nytimes", kind: "captcha", url: WALL_URL, reason: "copied", during: "refresh" });
    registry.store.setCopiedFrom(copy.id, "linuxbox");
    nextResult = { ok: true, detail: "done" };
    await runRefresh(registry, profile, logger, { resolver });
    expect(registry.store.challenge(copy.id)!.probes ?? 0).toBe(0);
    const own = registry.raiseChallenge({ profile: "nytimes", kind: "rate_limit", url: "https://www.nytimes.com/other", reason: "a limit", during: "refresh" });
    await runRefresh(registry, profile, logger, { resolver, recipe: "test-recipe", respondingTo: own.id });
    expect(registry.store.challenge(own.id)!.probes ?? 0).toBe(0);
  });
});

let wr1: (context: RecipeContext) => Promise<RefreshResult> = async () => ({ ok: true, detail: "done" });
registerRecipe({ name: "wr1-recipe", passMs: 72 * 3_600_000, run: (context) => wr1(context) });

describe("a redemption the run could not confirm moves the end and nothing else (card WR1)", () => {
  const END = () => new Date(Date.now() + 72 * 3_600_000).toISOString();
  const wr1Config = () => configWithRefresh((doc) => (doc.profiles[1].refresh.recipe = "wr1-recipe"));
  const walled: RefreshResult = { ok: false, reason: "blocked", step: "entitlement", kind: "captcha", detail: "a captcha stood in the way", url: "https://www.nytimes.com/section/today" };
  const row = () => ({ keep: registry.store.keepalive("nytimes"), hold: registry.store.refreshHold("nytimes") });
  /** A good run long ago, its end passed, the next try set (as HO1 sets it when a hand-off begins). */
  const seeded = (profile: ResolvedProfile) => {
    registry.store.setKeepalive({ profile: profile.id, mode: "recipe", last_at: new Date(Date.now() - 80 * 3_600_000).toISOString(), last_result: "ok", next_at: new Date(Date.now() - 60_000).toISOString(), expires_at: new Date(Date.now() - 3_600_000).toISOString() });
    return registry.store.keepalive(profile.id);
  };

  it("a failure after the redemption keeps its step, its words and its wall, and writes the new end into the row and the document, not the last good run", async () => {
    const profile = build(wr1Config());
    const before = seeded(profile);
    const end = END();
    wr1 = async (context) => {
      context.redeemed?.(end);
      return walled;
    };
    const run = await runRefresh(registry, profile, logger, { resolver });
    expect(run.ok).toBe(false);
    expect(run.result).toMatchObject({ ok: false, reason: "blocked", step: "entitlement", kind: "captcha" });
    expect(row().keep).toMatchObject({ last_result: "error", expires_at: end });
    expect(row().hold).toMatchObject({ expires_at: end, ran_at: registry.store.refreshHold("nytimes").ran_at });
    expect(Date.parse(row().hold.ran_at!)).toBeLessThanOrEqual(Date.parse(before.last_at!));
    // The wall is raised, as for any wall; the failure is not called good.
    const open = registry.store.challenge(run.challenge_id!)!;
    expect(open).toMatchObject({ kind: "captcha", resolved_at: null });
    const said = registry.store.recentEvents(50).find((e) => e.type === "refresh.completed")!;
    expect(said.level).toBe("warn");
    expect(said.msg).toContain("redeemed in the owner's Chrome, not confirmed on nytimes: ");
    expect(said.msg).not.toContain("renewed through the owner's Chrome");
    // The next try is the wait after a failure as today: not shortened, not lengthened by this.
    expect(run.next_at === null || Date.parse(run.next_at) >= Date.now()).toBe(true);
  });

  it("a throw, or the run's own time limit, after the redemption carries the end too (the recipe then returns nothing)", async () => {
    for (const how of ["throw", "timeout"] as const) {
      const profile = build(wr1Config());
      seeded(profile);
      const end = END();
      wr1 = async (context) => {
        context.redeemed?.(end);
        if (how === "throw") throw new Error("page.goto: net::ERR_ABORTED");
        return new Promise<RefreshResult>(() => {});
      };
      const run = await runRefresh(registry, profile, logger, { resolver, runTimeoutMs: 30 });
      expect(run.ok, how).toBe(false);
      expect(row().keep.expires_at, how).toBe(end);
      expect(row().hold.expires_at, how).toBe(end);
      expect(run.result, how).toMatchObject({ ok: false, redeemed: { expires_at: end } });
    }
  });

  it("a failure before the redemption, a throw or a timeout among them, never moves the end", async () => {
    for (const how of ["fail", "throw", "timeout"] as const) {
      const profile = build(wr1Config());
      const before = seeded(profile);
      wr1 = async () => {
        if (how === "throw") throw new Error("page.goto: net::ERR_ABORTED");
        if (how === "timeout") return new Promise<RefreshResult>(() => {});
        return walled;
      };
      await runRefresh(registry, profile, logger, { resolver, runTimeoutMs: 30 });
      expect(row().keep.expires_at, how).toBe(before.expires_at);
      expect(row().hold.expires_at, how).toBe(before.expires_at);
    }
  });

  it("is told once per redemption, in plain words, kept where a restart finds it; the next run inside the pass is handed the new end", async () => {
    const profile = build(wr1Config());
    seeded(profile);
    const end = END();
    wr1 = async (context) => {
      context.redeemed?.(end);
      return walled;
    };
    // A switched-off notifier ("suppressed") is no notice told: only a sent one is marked.
    const notify = vi.spyOn(registry, "notify").mockResolvedValue("sent");
    await runRefresh(registry, profile, logger, { resolver });
    await new Promise((done) => setTimeout(done, 10));
    expect(notify.mock.calls.filter((call) => call[1].title === "onebrowser: a pass was probably renewed")).toHaveLength(1);
    notify.mockRestore();
    expect(registry.store.noticesTold().has(`redeemed:nytimes:${end}`)).toBe(true);
    // After a restart (a new registry on the same store) the next run is handed the moved end, so it is inside the pass.
    const again = new Registry({ config: parseConfig(wr1Config()), store: registry.store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    registry = again;
    const second = supervise("nytimes") as unknown;
    void second;
    let handed: string | null = null;
    wr1 = async (context) => {
      handed = context.previous?.expires_at ?? null;
      return { ok: true, detail: "done" };
    };
    await runRefresh(registry, registry.profile("nytimes")!, logger, { resolver });
    expect(handed).toBe(end);
    expect(Date.parse(handed!)).toBeGreaterThan(Date.now() + 70 * 3_600_000);
  });

  it("a teaser after the fresh sign-in is the held stop with its own notice: the end moves, but nobody is told the check could not be made", async () => {
    const profile = build(wr1Config());
    seeded(profile);
    const end = END();
    wr1 = async (context) => {
      context.redeemed?.(end);
      return { ok: false, reason: "step_failed", step: "entitlement", detail: "granted elsewhere: 0 of 9", redeemed: { expires_at: end }, quiet: true, beginsHold: true, notifyOnce: { title: "needs a hand", body: "held until you say what to do", during: "granted elsewhere" } };
    };
    const notify = vi.spyOn(registry, "notify").mockResolvedValue("sent");
    await runRefresh(registry, profile, logger, { resolver });
    await new Promise((done) => setTimeout(done, 10));
    const titles = notify.mock.calls.map((call) => call[1].title);
    notify.mockRestore();
    expect(titles).not.toContain("onebrowser: a pass was probably renewed");
    expect(titles).toContain("needs a hand");
    expect(row().keep.expires_at).toBe(end);
    expect(registry.store.refreshHold("nytimes").held_since).not.toBeNull();
  });

  it("a success answer after the time limit ended the run is written by the hook itself, and the next run is handed the end", async () => {
    const profile = build(wr1Config());
    const before = seeded(profile);
    const end = END();
    let late!: (endsAt: string) => void;
    let ended: (() => boolean) | undefined;
    wr1 = (context) => {
      late = context.redeemed!;
      ended = context.ended;
      return new Promise<RefreshResult>(() => {});
    };
    const notify = vi.spyOn(registry, "notify").mockResolvedValue("sent");
    const run = await runRefresh(registry, profile, logger, { resolver, runTimeoutMs: 30 });
    expect(run.ok).toBe(false);
    expect(row().keep.expires_at).toBe(before.expires_at);
    expect(ended!()).toBe(true);
    late(end);
    await new Promise((done) => setTimeout(done, 20));
    expect(row().keep).toMatchObject({ last_result: "error", expires_at: end });
    expect(row().hold.expires_at).toBe(end);
    const said = registry.store.recentEvents(50).filter((e) => e.type === "refresh.redeemed_late");
    expect(said).toHaveLength(1);
    expect(said[0]!.msg).toContain(end);
    expect(notify.mock.calls.filter((call) => call[1].title === "onebrowser: a pass was probably renewed")).toHaveLength(1);
    notify.mockRestore();
    // A second, earlier word never moves it back.
    late(new Date(Date.parse(end) - 3_600_000).toISOString());
    await new Promise((done) => setTimeout(done, 10));
    expect(row().keep.expires_at).toBe(end);
    let handed: string | null = null;
    wr1 = async (context) => {
      handed = context.previous?.expires_at ?? null;
      return { ok: true, detail: "done" };
    };
    await runRefresh(registry, profile, logger, { resolver });
    expect(handed).toBe(end);
  });

  it("a press told before it is made: the time is kept, the words of a failure after it say so, and a throw or the time limit say it too", async () => {
    for (const how of ["fail", "throw", "timeout"] as const) {
      const profile = build(wr1Config());
      seeded(profile);
      registry.store.clearRedeemPressed("nytimes");
      wr1 = async (context) => {
        expect(registry.store.redeemPressedAt("nytimes")).toBeNull();
        expect(await context.pressing!()).toBe(true);
        expect(registry.store.redeemPressedAt("nytimes")).not.toBeNull();
        if (how === "throw") throw new Error("page.goto: net::ERR_ABORTED");
        if (how === "timeout") return new Promise<RefreshResult>(() => {});
        return { ok: false, reason: "step_failed", step: "redeem", detail: "the page said nothing" };
      };
      const run = await runRefresh(registry, profile, logger, { resolver, runTimeoutMs: 30 });
      expect(run.ok, how).toBe(false);
      expect((run.result as { detail: string }).detail, how).toContain("pressed, no answer");
      expect(registry.store.redeemPressedAt("nytimes"), how).not.toBeNull();
      expect(registry.store.recentEvents(50).some((e) => e.type === "refresh.redeem_pressed"), how).toBe(true);
    }
  });

  it("a failure before any press says not pressed (a recipe's own words), and a run that never asked leaves no mark", async () => {
    const profile = build(wr1Config());
    seeded(profile);
    registry.store.clearRedeemPressed("nytimes");
    wr1 = async () => pressedWords({ ok: false, reason: "step_failed", step: "redeem", detail: "no REDEEM button on the redeem page" }, false);
    const run = await runRefresh(registry, profile, logger, { resolver });
    expect((run.result as { detail: string }).detail).toContain("; not pressed");
    expect((run.result as { detail: string }).detail).not.toContain("pressed, no answer");
    expect(registry.store.redeemPressedAt("nytimes")).toBeNull();
  });

  it("a press certainly not made: the mark this run made is taken back and the words say not pressed; a mark that stood before stays", async () => {
    for (const [before, left] of [[null, false], ["2026-12-25T10:00:00.000Z", true]] as const) {
      const profile = build(wr1Config());
      seeded(profile);
      registry.store.clearRedeemPressed("nytimes");
      if (before) registry.store.setRedeemPressed("nytimes", before);
      wr1 = async (context) => {
        expect(await context.pressing!()).toBe(true);
        context.unpressed!();
        return pressedWords({ ok: false, reason: "step_failed", step: "hand-off", detail: "browse is not configured" }, false);
      };
      const run = await runRefresh(registry, profile, logger, { resolver });
      expect((run.result as { detail: string }).detail).toContain("not pressed");
      expect((run.result as { detail: string }).detail).not.toContain("pressed, no answer");
      expect(registry.store.redeemPressedAt("nytimes") !== null).toBe(left);
    }
  });

  it("the next good run, or a failure that moved the end, clears it; any other failure leaves it", async () => {
    const profile = build(wr1Config());
    seeded(profile);
    const end = END();
    for (const [how, cleared] of [["good", true], ["moved", true], ["other", false]] as const) {
      registry.store.setRedeemPressed("nytimes", new Date().toISOString());
      wr1 = async (context) => {
        if (how === "good") return { ok: true, detail: "the pass holds" };
        if (how === "moved") {
          context.redeemed?.(end);
          return walled;
        }
        return walled;
      };
      await runRefresh(registry, profile, logger, { resolver });
      expect(registry.store.redeemPressedAt("nytimes") === null, how).toBe(cleared);
    }
  });

  it("a press that cannot be told in the hold document is not made, and leaves no mark of its own", async () => {
    const profile = build(wr1Config());
    const writeNow = vi.fn(async () => false);
    const stub = { store: registry.store, holds: { writeNow }, record: () => {} } as unknown as Parameters<typeof beginPress>[0];
    registry.store.clearRedeemPressed("nytimes");
    expect(await beginPress(stub, profile, "wr1-recipe", () => Date.now(), 0)).toBe(false);
    expect(writeNow).toHaveBeenCalledTimes(3);
    expect(registry.store.redeemPressedAt("nytimes")).toBeNull();
    // A mark that stood before stays.
    registry.store.setRedeemPressed("nytimes", "2026-12-25T10:00:00.000Z");
    expect(await beginPress(stub, profile, "wr1-recipe", () => Date.now(), 0)).toBe(false);
    expect(registry.store.redeemPressedAt("nytimes")).not.toBeNull();
  });

  it("a hold about this node's own session keeps the end known when it began (repair 6), once", async () => {
    const profile = build(wr1Config());
    const before = seeded(profile);
    wr1 = async () => ({ ok: false, reason: "step_failed", step: "entitlement", detail: "granted elsewhere", quiet: true, beginsHold: "local" });
    await runRefresh(registry, profile, logger, { resolver });
    expect(registry.store.refreshHold("nytimes").local_held_since).not.toBeNull();
    expect(registry.store.localHeldEnd("nytimes")).toBe(before.expires_at);
    // A later stop of the same hold, with a later end known, leaves the end it began with.
    registry.store.setKeepalive({ ...registry.store.keepalive("nytimes"), expires_at: END() });
    await runRefresh(registry, profile, logger, { resolver });
    expect(registry.store.localHeldEnd("nytimes")).toBe(before.expires_at);
  });

  it("an end the site says that cannot be true is written as said and warned about once; a later run with no end does not keep it, and one failing run does not either", async () => {
    const profile = build(wr1Config());
    seeded(profile);
    const wrong = new Date(Date.now() + 8_760 * 3_600_000).toISOString();
    wr1 = async () => ({ ok: true, detail: "done", expires_at: wrong });
    await runRefresh(registry, profile, logger, { resolver });
    expect(row().keep.expires_at).toBe(wrong);
    await runRefresh(registry, profile, logger, { resolver });
    expect(registry.store.recentEvents(100).filter((e) => e.type === "refresh.wrong_end")).toHaveLength(1);
    wr1 = async () => ({ ok: true, detail: "the access holds, its end is not known" });
    await runRefresh(registry, profile, logger, { resolver });
    expect(row().keep.expires_at).toBeNull();
    wr1 = async () => ({ ok: true, detail: "done", expires_at: wrong });
    await runRefresh(registry, profile, logger, { resolver });
    wr1 = async () => ({ ok: false, reason: "step_failed", step: "x", detail: "failed" });
    await runRefresh(registry, profile, logger, { resolver });
    expect(row().keep.expires_at).toBeNull();
  });

  it("a wrong end the site says (the shape of pgcmls: an end and no recheck) plans the next run by the fallback, not by the year; the row keeps what the site said (repair 13)", async () => {
    const profile = build(wr1Config());
    seeded(profile);
    const wrong = new Date(Date.now() + 8_760 * 3_600_000).toISOString();
    wr1 = async () => ({ ok: true, detail: "activated", expires_at: wrong });
    const before = Date.now();
    await runRefresh(registry, profile, logger, { resolver });
    expect(row().keep.expires_at).toBe(wrong);
    const planned = Date.parse(row().keep.next_at!);
    expect(planned - before).toBeLessThanOrEqual((profile as unknown as { refresh: { fallback_every_ms: number } }).refresh.fallback_every_ms + 60_000);
    expect(planned).toBeGreaterThan(before);
  });

  it("a wrong end already in the row is handed to the recipe as no end, with the hold's (repair 13)", async () => {
    const profile = build(wr1Config());
    const wrong = new Date(Date.now() + 8_760 * 3_600_000).toISOString();
    registry.store.setKeepalive({ profile: profile.id, mode: "recipe", last_at: new Date(Date.now() - 6 * 3_600_000).toISOString(), last_result: "ok", next_at: new Date(Date.now() - 60_000).toISOString(), expires_at: wrong });
    registry.store.setRefreshGood(profile.id, new Date(Date.now() - 6 * 3_600_000).toISOString(), new Date(Date.now() - 60_000).toISOString(), wrong);
    let seen: { expires: string | null | undefined; held: string | null | undefined } | null = null;
    wr1 = async (context) => {
      seen = { expires: context.previous?.expires_at, held: (context.previous?.hold as { expires_at?: string | null } | undefined)?.expires_at };
      return { ok: true, detail: "the pass holds", recheck_in_ms: 6 * 3_600_000 };
    };
    await runRefresh(registry, profile, logger, { resolver });
    expect(seen).toEqual({ expires: null, held: null });
    expect(row().keep.expires_at).toBeNull();
  });

  it("a good run that says no end does not erase a later end known here that is still ahead; one whose known end has passed leaves none", async () => {
    const profile = build(wr1Config());
    seeded(profile);
    const end = END();
    registry.store.setKeepalive({ ...registry.store.keepalive("nytimes"), expires_at: end });
    registry.store.raiseRefreshEnd("nytimes", end);
    wr1 = async () => ({ ok: true, detail: "the access holds, its end is not known" });
    await runRefresh(registry, profile, logger, { resolver });
    expect(row().keep).toMatchObject({ last_result: "ok", expires_at: end });
    expect(row().hold.expires_at).toBe(end);
    const old = build(wr1Config());
    seeded(old);
    await runRefresh(registry, old, logger, { resolver });
    expect(registry.store.keepalive("nytimes").expires_at).toBeNull();
  });

  it("a wall that cleared meanwhile is no reason to forget it: a good run after it carries its own end, as always", async () => {
    const profile = build(wr1Config());
    seeded(profile);
    const later = END();
    wr1 = async () => ({ ok: true, expires_at: later, detail: "done" });
    await runRefresh(registry, profile, logger, { resolver });
    expect(row().keep).toMatchObject({ last_result: "ok", expires_at: later });
  });
});
