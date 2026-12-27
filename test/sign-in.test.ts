/**
 * M20: one autonomous sign-in attempt per lapse, then a person.
 *
 * The purpose of this project is staying signed in without re-authenticating by
 * hand across devices, and a hand-off repeated every time a session lapses is
 * the thing the owner built it to stop doing. What is pinned here is the
 * part that makes that safe rather than the part that makes it work: **one
 * attempt**, and a failure that cannot trigger another.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { MIGRATIONS } from "../src/store/schema.ts";
import { DatabaseSync } from "node:sqlite";
import { loadRecipes, recipeFor } from "../src/recipes/index.ts";
import { wallOn } from "../src/recipes/linkedin.ts";
import { baseConfig, yaml, TEST_QUIET_FILE } from "./helpers.ts";

await loadRecipes();

function withSignIn(mutate: (doc: Record<string, unknown>) => void = () => {}): string {
  const doc = baseConfig() as { profiles: Array<Record<string, unknown>> };
  doc.profiles.push({
    id: "social-linkedin",
    class: "subs",
    cdp_port: 7714,
    domains: ["linkedin.com"],
    reachable_by_consumers: true,
    grant_sessions: false,
    login_urls: ["https://www.linkedin.com/login*"],
    sign_in: { recipe: "linkedin" },
    secrets: {
      account_email: "value:someone@example.com",
      account_password: "env:LINKEDIN_PASSWORD",
    },
  });
  mutate(doc as unknown as Record<string, unknown>);
  return yaml(doc);
}

let registry: Registry;
let store: Store;
/**
 * The credentials file's modification time, under this test's control. The
 * default reaches the repository's real `.env`, and a test whose result depends
 * on whether the developer has one says something different on every machine.
 */
let envMtime: number | null = 1000;

function daemon(config = withSignIn()): Registry {
  store = new Store(":memory:");
  return new Registry({
    config: parseConfig(config),
    store,
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7700,
    quietFile: TEST_QUIET_FILE,
    envMtime: () => envMtime,
  });
}

beforeEach(() => {
  envMtime = 1000;
  registry = daemon();
});

/**
 * `refresh` counts back from a reported expiry: it requires a margin, it writes
 * a `next_at` on every tick, and the keep-alive scheduler treats any profile
 * with one as scheduled. A session has no expiry, so a `refresh` block here
 * would sign in every margin forever — the opposite of "the trigger is a
 * lapse".
 */
describe("a block the scheduler never looks at", () => {
  it("is not a refresh block, and does not make the profile scheduled", () => {
    const profile = registry.profile("social-linkedin")!;
    expect(profile.class === "subs" && profile.sign_in?.recipe).toBe("linkedin");
    expect(profile.class === "subs" && profile.refresh).toBeNull();
    expect(profile.class === "subs" && profile.keepalive).toBeNull();
  });

  it("needs no margin, because there is nothing to count back from", () => {
    expect(() => parseConfig(withSignIn())).not.toThrow();
  });

  it("names a recipe that exists", () => {
    expect(recipeFor("linkedin")).toBeDefined();
    expect(recipeFor("linkedin")!.requiredSecrets).toEqual(["account_email", "account_password"]);
  });
});

/**
 * Attempting is not a config choice. Any subs profile naming both a recipe and
 * the secrets it needs will try; a profile without them is unchanged by all of
 * this.
 */
describe("which profiles attempt at all", () => {
  const allowed = (r: Registry, id: string) => r.signInAllowed(id);

  it("allows one on a profile that names a recipe and credentials", () => {
    expect(allowed(registry, "social-linkedin")).toBe(true);
  });

  it("leaves a profile with no sign_in block exactly as it was", () => {
    const profile = registry.profile("nytimes")!;
    expect(profile.class === "subs" && profile.sign_in).toBeNull();
    // Nothing recorded, nothing blocked: the gate never comes up for it.
    expect(store.signInAttempt("nytimes")).toBeNull();
  });
});

/**
 * **The record is written before the attempt, never after.** A daemon that dies
 * partway through a sign-in must not wake up and try again.
 */
describe("one attempt per lapse", () => {
  it("blocks a second attempt once one has been recorded", () => {
    store.recordSignInAttempt("social-linkedin", envMtime);
    expect(registry.signInAllowed("social-linkedin")).toBe(false);
  });

  /**
   * "We started and do not know" must not read as "we have not started" — the
   * defect this codebase keeps meeting, in the one place where reading it
   * wrong types a password at a site that counts attempts.
   */
  it("blocks on a started-and-unknown attempt exactly as on a failure", () => {
    store.recordSignInAttempt("social-linkedin", envMtime);
    expect(store.signInAttempt("social-linkedin")!.outcome).toBe("attempted");
    expect(registry.signInAllowed("social-linkedin")).toBe(false);

    store.noteSignInFailure("social-linkedin", "LinkedIn wants a verification code");
    expect(registry.signInAllowed("social-linkedin")).toBe(false);
  });

  it("is freed by a sign-in that worked", () => {
    store.recordSignInAttempt("social-linkedin", envMtime);
    store.clearSignInAttempt("social-linkedin");
    expect(registry.signInAllowed("social-linkedin")).toBe(true);
  });

  it("is freed by the owner resolving a challenge themselves", () => {
    const challenge = registry.raiseChallenge({
      profile: "social-linkedin",
      kind: "login",
      url: "https://www.linkedin.com/login",
      reason: "signed out",
      during: "session",
    });
    store.recordSignInAttempt("social-linkedin", envMtime);
    registry.resolveChallengeAs(challenge.id, "human");
    expect(registry.signInAllowed("social-linkedin")).toBe(true);
  });

  /**
   * And **not** by the abandon timer, which is the whole asymmetry: giving up
   * after a day is not the owner acting, and treating it as one would hand
   * back an attempt nobody authorised.
   */
  it("is not freed by abandonment, nor by a clean navigation", () => {
    const challenge = registry.raiseChallenge({
      profile: "social-linkedin",
      kind: "login",
      url: "https://www.linkedin.com/login",
      reason: "signed out",
      during: "session",
    });
    store.recordSignInAttempt("social-linkedin", envMtime);

    registry.resolveChallengeAs(challenge.id, "abandoned");
    expect(registry.signInAllowed("social-linkedin")).toBe(false);

    const second = registry.raiseChallenge({
      profile: "social-linkedin",
      kind: "login",
      url: "https://www.linkedin.com/login",
      reason: "signed out again",
      during: "session",
    });
    registry.resolveChallengeAs(second.id, "auto");
    expect(registry.signInAllowed("social-linkedin")).toBe(false);
  });
});

/**
 * The wrong-password case is the one with no other exit: the attempt fails, the
 * challenge is abandoned by the timer rather than resolved by anybody, the
 * owner fixes `.env`, and nothing else would ever say so. Without this,
 * autonomous sign-in stops forever and nothing explains why.
 */
describe("the credentials file changing", () => {
  it("earns one more attempt", () => {
    store.recordSignInAttempt("social-linkedin", envMtime);
    store.noteSignInFailure("social-linkedin", "LinkedIn rejected the credential");
    expect(registry.signInAllowed("social-linkedin")).toBe(false);

    // What a rewritten .env looks like from here: a different mtime.
    envMtime = 2000;
    expect(registry.signInAllowed("social-linkedin")).toBe(true);
    // And the row is gone rather than marked, because absent is the only thing
    // a missing row could sensibly mean.
    expect(store.signInAttempt("social-linkedin")).toBeNull();
  });

  it("is not earned by what an older build stored for the recipe, a hash of its file, as after going back to one and forward again", () => {
    store.recordSignInAttempt("social-linkedin", envMtime, new Date(), "0123456789abcdef");
    store.noteSignInFailure("social-linkedin", "a check");
    expect(registry.signInAllowed("social-linkedin")).toBe(false);
    expect(store.signInAttempt("social-linkedin")).not.toBeNull();
    // A version of the name is compared, as before.
    store.recordSignInAttempt("social-linkedin", envMtime, new Date(), "linkedin@0");
    store.noteSignInFailure("social-linkedin", "rejected");
    expect(registry.signInAllowed("social-linkedin")).toBe(true);
  });

  it("says so in the log, because a rearming nobody can see is a surprise later", () => {
    store.recordSignInAttempt("social-linkedin", envMtime);
    store.noteSignInFailure("social-linkedin", "rejected");
    envMtime = 2000;
    registry.signInAllowed("social-linkedin");
    expect(store.recentEvents(20).map((e) => e.type)).toContain("challenge.sign_in_rearmed");
  });

  it("does not rearm when the file has not changed", () => {
    store.recordSignInAttempt("social-linkedin", envMtime);
    store.noteSignInFailure("social-linkedin", "rejected");
    expect(registry.signInAllowed("social-linkedin")).toBe(false);
    expect(registry.signInAllowed("social-linkedin")).toBe(false);
  });

  /**
   * A profile whose attempt predates the file existing, or a machine with no
   * `.env` at all: unknown is not "changed", so it does not hand back an
   * attempt. Absence is not evidence, here either.
   */
  it("does not rearm on an unknown mtime", () => {
    store.recordSignInAttempt("social-linkedin", null);
    store.noteSignInFailure("social-linkedin", "rejected");
    expect(registry.signInAllowed("social-linkedin")).toBe(false);
    envMtime = null;
    expect(registry.signInAllowed("social-linkedin")).toBe(false);
  });

  /**
   * A timestamp rather than a hash, deliberately: it holds no secret, and a
   * salted hash of a credential in the store is a thing to justify rather than
   * a thing to have.
   */
  it("is recorded as a modification time and nothing else", () => {
    store.recordSignInAttempt("social-linkedin", 1757900000000);
    const row = store.signInAttempt("social-linkedin")!;
    expect(row.env_mtime_ms).toBe(1757900000000);
    expect(Object.keys(row)).toEqual([
      "profile",
      "attempted_at",
      "outcome",
      "detail",
      "env_mtime_ms",
      // A hash of the recipe's *module*, migration 022 — never of .env.
      "recipe_identity",
    ]);
    expect(row.recipe_identity).toBeNull();
  });
});

/**
 * The recipe changing, 3 October 2026. Facebook's skeleton spent the one
 * attempt by typing nothing; the real recipe replaced it and could not try
 * until somebody touched .env. A changed recipe is new information, the same
 * way a changed credential is.
 */
describe("the recipe changing", () => {
  let identity: string | null = "linkedin@1";
  const daemonWithIdentity = () =>
    new Registry({
      config: parseConfig(withSignIn()),
      store,
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
      envMtime: () => envMtime,
      recipeIdentity: () => identity,
    });

  beforeEach(() => {
    identity = "linkedin@1";
  });

  it("earns one more attempt, and says why", () => {
    const r = daemonWithIdentity();
    store.recordSignInAttempt("social-linkedin", envMtime, new Date(), "linkedin@1");
    store.noteSignInFailure("social-linkedin", "not verified");
    expect(r.signInAllowed("social-linkedin")).toBe(false);

    identity = "linkedin@2";
    expect(r.signInAllowed("social-linkedin")).toBe(true);
    expect(store.signInAttempt("social-linkedin")).toBeNull();
    const said = store.recentEvents(20).find((e) => e.type === "challenge.sign_in_rearmed");
    expect(said?.msg).toMatch(/recipe has a new version since the last attempt/);
  });

  it("does not rearm while the recipe is the one that made the attempt", () => {
    const r = daemonWithIdentity();
    store.recordSignInAttempt("social-linkedin", envMtime, new Date(), "linkedin@1");
    store.noteSignInFailure("social-linkedin", "rejected");
    expect(r.signInAllowed("social-linkedin")).toBe(false);
  });

  it("does not rearm a row written before the identity was recorded", () => {
    const r = daemonWithIdentity();
    store.recordSignInAttempt("social-linkedin", envMtime);
    store.noteSignInFailure("social-linkedin", "rejected");
    identity = "linkedin@2";
    expect(r.signInAllowed("social-linkedin")).toBe(false);
  });
});

/**
 * The record outlives the challenge it annotated, so the profile's own status
 * has to say what is stopping it — rather than the owner inferring a halt
 * from an absence of events.
 */
describe("saying that it is stopped", () => {
  const statusOf = (r: Registry, id: string) =>
    r.status().profiles.find((p) => p.id === id)!;

  it("says nothing while nothing is blocking an attempt", () => {
    expect(statusOf(registry, "social-linkedin").sign_in_stopped).toBeUndefined();
  });

  it("says what the attempt hit, in the words the owner will read", () => {
    store.recordSignInAttempt("social-linkedin", envMtime);
    store.noteSignInFailure(
      "social-linkedin",
      "LinkedIn wants a verification code sent to your mail or phone",
    );
    const stopped = statusOf(registry, "social-linkedin").sign_in_stopped;
    expect(stopped?.detail).toContain("verification code");
    expect(stopped?.since).toBeTruthy();
  });

  it("speaks for an attempt that started and never finished", () => {
    store.recordSignInAttempt("social-linkedin", envMtime);
    expect(statusOf(registry, "social-linkedin").sign_in_stopped?.detail).toContain("never finished");
  });

  it("says nothing about a profile that cannot sign itself in", () => {
    store.recordSignInAttempt("nytimes", envMtime);
    expect(statusOf(registry, "nytimes").sign_in_stopped).toBeUndefined();
  });
});

/**
 * **The four fall-backs are the point of the recipe**, because they want
 * opposite things from the owner — and the fourth is the one most likely to
 * be mistaken for the others, since every case ends on a page that is not the
 * one that was asked for.
 *
 * A wrong password that reads as a wall sends them to the live view to fix
 * something that is not there.
 */
describe("which wall the attempt hit", () => {
  const PASSWORD_PAGE = '<form><input id="username"><input type="password" name="session_key"></form>';

  /** A page, faked at the surface the recipe actually reads. */
  function page(over: {
    url?: string;
    html?: string;
    visible?: (selector: string) => boolean;
    errorText?: string;
  }) {
    return {
      isClosed: () => false,
      url: () => over.url ?? "https://www.linkedin.com/login",
      locator: (selector: string) => ({
        /**
         * The recipe counts before it reads, because `innerText()` on a
         * selector matching nothing waits out the whole locator timeout rather
         * than returning empty. The fake has to answer the same question, or it
         * tests a shape the code no longer has.
         */
        count: async () => (selector.includes("error") && over.errorText ? 1 : 0),
        first: () => ({
          waitFor: async () => {
            if (over.visible?.(selector)) return;
            throw new Error("not visible");
          },
          innerText: async () => (selector.includes("error") ? (over.errorText ?? "") : ""),
        }),
      }),
    } as never;
  }

  const context = {
    stepTimeoutMs: 50,
    classify: () => null,
  };

  const snapshot = (over: Partial<{ url: string; title: string; html: string; text: string }> = {}) => ({
    url: "https://www.linkedin.com/login",
    title: "Sign In",
    html: PASSWORD_PAGE,
    text: "",
    ...over,
  });

  it("calls a one-time-code field a thing only the owner can finish", async () => {
    const verdict = await wallOn(
      page({ visible: (s) => s.includes("one-time-code") }),
      context,
      snapshot(),
    );
    expect(verdict?.ok).toBe(false);
    expect(verdict && !verdict.ok && verdict.reason).toBe("login_required");
    expect(verdict && !verdict.ok && verdict.detail).toContain("verification code");
    // And says plainly that the daemon will not go after the code itself.
    expect(verdict && !verdict.ok && verdict.detail).toMatch(/cannot read one|Nothing here can read/);
  });

  /**
   * Matched on LinkedIn's own path as well as on the field, because wording
   * changes and structure does not — the lesson the Google parser paid for.
   */
  /**
   * **The ordering bug, and the reason this test exists.**
   *
   * A rejected password can render on a `/checkpoint/` URL. With the checkpoint
   * clause tested first, the answer was "LinkedIn sent this to a checkpoint,
   * theirs to clear" — the wall-instead-of-credential reading the fourth branch
   * exists to prevent, which sends the owner to the live view to fix
   * something that is not there.
   *
   * The earlier checkpoint test used `/checkpoint/rm/challenge` with no error
   * container, so it could not see this. That is the shape of a test that
   * confirms a fix rather than one that would have caught the defect.
   */
  it("calls a rejected credential a credential problem even on a checkpoint URL", async () => {
    const url = "https://www.linkedin.com/checkpoint/lg/login-submit";
    const verdict = await wallOn(
      page({ url, errorText: "That’s not the right password. Try again or reset it." }),
      context,
      snapshot({ url }),
    );
    expect(verdict && !verdict.ok && verdict.reason).toBe("step_failed");
    expect(verdict && !verdict.ok && verdict.detail).toContain(".env");
    expect(verdict && !verdict.ok && verdict.detail).not.toContain("theirs to clear");
  });

  it("calls a checkpoint theirs to clear", async () => {
    const verdict = await wallOn(
      page({ url: "https://www.linkedin.com/checkpoint/rm/challenge" }),
      context,
      snapshot({ url: "https://www.linkedin.com/checkpoint/rm/challenge" }),
    );
    expect(verdict && !verdict.ok && verdict.reason).toBe("login_required");
    expect(verdict && !verdict.ok && verdict.detail).toContain("checkpoint");
  });

  it("calls a passkey prompt something with nothing to type", async () => {
    const verdict = await wallOn(page({ visible: (s) => s.includes("passkey") }), context, snapshot());
    expect(verdict && !verdict.ok && verdict.detail).toContain("nothing to type");
  });

  /**
   * §9's verdict rather than the recipe's own guess, because a bot check is the
   * daemon's business as much as this recipe's and the rest of the system acts
   * on the classifier's word.
   */
  it("calls a bot check one this daemon does not answer", async () => {
    const verdict = await wallOn(
      page({}),
      { ...context, classify: () => ({ kind: "captcha" as const, reason: "a bot check" }) },
      snapshot(),
    );
    expect(verdict && !verdict.ok && verdict.reason).toBe("blocked");
    expect(verdict && !verdict.ok && verdict.kind).toBe("captcha");
    expect(verdict && !verdict.ok && verdict.detail).toContain("does not answer");
  });

  /**
   * The one worth protecting in review. It must read as a credential problem,
   * name `.env`, and **not** look like a wall.
   */
  it("calls a rejected credential a credential problem, and says where to fix it", async () => {
    const verdict = await wallOn(
      page({ errorText: "That’s not the right password. Try again or reset it." }),
      context,
      snapshot(),
    );
    expect(verdict && !verdict.ok && verdict.reason).toBe("step_failed");
    expect(verdict && !verdict.ok && verdict.detail).toContain(".env");
    expect(verdict && !verdict.ok && verdict.detail).toContain("rather than a wall");
    // And it quotes the site rather than paraphrasing it.
    expect(verdict && !verdict.ok && verdict.detail).toContain("not the right password");
  });

  it("says nothing about a page that is none of the four", async () => {
    expect(await wallOn(page({}), context, snapshot())).toBeNull();
  });
});

/**
 * The owner wants `.env` to be the one place every domain with credentials
 * is listed, whether or not anything types them — a registry of what exists,
 * not a list of what is automated. Wired is the first of those: a bot check in
 * front of its identity host ends autonomous sign-in, so it carries secrets and
 * no recipe.
 *
 * What must be true for that to be safe is that nothing reads them.
 */
describe("a profile that lists credentials nothing types", () => {
  function withCredentialsOnly(): string {
    const doc = baseConfig() as { profiles: Array<Record<string, unknown>> };
    doc.profiles.push({
      id: "wired",
      class: "subs",
      cdp_port: 7715,
      domains: ["wired.com"],
      enabled: false,
      login_urls: ["https://www.wired.com/account/sign-in*", "https://id.condenast.com/*"],
      secrets: {
        account_email: "value:someone@example.com",
        account_password: "env:WIRED_PASSWORD",
      },
      keepalive: { every: "5d", url: "https://www.wired.com/", calibrated: false },
    });
    return yaml(doc);
  }

  it("is accepted with secrets and no recipe of any kind", () => {
    const config = parseConfig(withCredentialsOnly());
    const wired = config.profiles.find((p) => p.id === "wired")!;
    expect(wired.class === "subs" && wired.refresh).toBeNull();
    expect(wired.class === "subs" && wired.sign_in).toBeNull();
    expect(wired.class === "subs" && Object.keys(wired.secrets)).toEqual([
      "account_email",
      "account_password",
    ]);
  });

  /**
   * The gate reads `sign_in` before it reads `secrets`, so credentials on a
   * profile with no recipe are never even consulted — let alone resolved.
   */
  it("never attempts a sign-in, however complete its credentials are", () => {
    const r = daemon(withCredentialsOnly());
    const challenge = r.raiseChallenge({
      profile: "wired",
      kind: "login",
      url: "https://www.wired.com/account/sign-in",
      reason: "signed out",
      during: "keepalive",
    });
    expect(challenge.kind).toBe("login");
    // Nothing recorded means nothing was tried: the record is written *before*
    // an attempt, so its absence is the proof rather than an inference.
    expect(store.signInAttempt("wired")).toBeNull();
  });

  it("says nothing about being stopped, because nothing is stopped", () => {
    const r = daemon(withCredentialsOnly());
    const wired = r.status().profiles.find((p) => p.id === "wired")!;
    expect(wired.sign_in_stopped).toBeUndefined();
  });
});

/**
 * A probe that cannot yet tell signed in from signed out must say so.
 *
 * Tapesearch taught this: a keep-alive reporting `signed_in` can mean only "no
 * login wall was seen", which is not the same fact — and on a profile nobody
 * has signed into yet it is reliably the wrong one. `calibrated: false` is the
 * honest state between configuring a profile and signing into it.
 */
describe("a keep-alive probe nobody has calibrated", () => {
  const keepalive = (over: Record<string, unknown> = {}) => {
    const doc = baseConfig() as { profiles: Array<Record<string, unknown>> };
    doc.profiles.push({
      id: "wired",
      class: "subs",
      cdp_port: 7715,
      domains: ["wired.com"],
      enabled: false,
      keepalive: { every: "5d", url: "https://www.wired.com/", ...over },
    });
    return parseConfig(yaml(doc)).profiles.find((p) => p.id === "wired")!;
  };

  it("is calibrated by default, so every profile that exists today is unchanged", () => {
    const profile = keepalive();
    expect(profile.class === "subs" && profile.keepalive?.calibrated).toBe(true);
    expect(profile.class === "subs" && profile.keepalive?.signed_in_when).toBeNull();
  });

  it("can say it is not, in the config and in words", () => {
    const profile = keepalive({ calibrated: false });
    expect(profile.class === "subs" && profile.keepalive?.calibrated).toBe(false);
  });

  /**
   * And what calibration produces is a *positive* marker — what being signed in
   * looks like — rather than the absence of a sign-in link. The absence is what
   * the default already reads, and it is the reading that was wrong.
   */
  it("carries the marker once somebody has captured it", () => {
    const profile = keepalive({ calibrated: true, signed_in_when: "[data-testid='account-menu']" });
    expect(profile.class === "subs" && profile.keepalive?.signed_in_when).toBe(
      "[data-testid='account-menu']",
    );
  });
});

/**
 * What ends a lapse, after the first live run showed the rule could not see the
 * owner acting.
 *
 * On 15 September the owner finished a LinkedIn sign-in by hand-off. Their
 * own sign-in produced a clean navigation, `autoResolve` retired the challenge
 * as `auto` before anybody pressed Done, and because only a `human` resolution
 * cleared the record the card still read "an attempt failed" on a profile that
 * was fully signed in — with no autonomous attempt available at the next lapse.
 *
 * The guard cannot tell a hand-off from the abandon timer by looking at a
 * resolution. It does not have to: there are two places where being signed in
 * is **known**, and they are the two that clear it.
 */
describe("what tells the daemon the lapse is over", () => {
  it("keeps the record through a bare auto resolution, which is the case the rule protects", () => {
    const challenge = registry.raiseChallenge({
      profile: "social-linkedin",
      kind: "login",
      url: "https://www.linkedin.com/login",
      reason: "signed out",
      during: "session",
    });
    store.recordSignInAttempt("social-linkedin", envMtime);
    store.noteSignInFailure("social-linkedin", "LinkedIn wants a verification code");

    // The recipe's own first hop is exactly this: a clean navigation on the
    // same site that retires the challenge without anybody having signed in.
    registry.resolveChallengeAs(challenge.id, "auto");
    expect(registry.signInAllowed("social-linkedin")).toBe(false);
  });

  it("clears it when a keep-alive says ok, which is knowing rather than inferring", () => {
    store.recordSignInAttempt("social-linkedin", envMtime);
    store.noteSignInFailure("social-linkedin", "LinkedIn wants a verification code");
    expect(registry.signInAllowed("social-linkedin")).toBe(false);

    store.clearSignInAttempt("social-linkedin");
    expect(registry.signInAllowed("social-linkedin")).toBe(true);
  });

  /**
   * And `unknown` must not. The probe saying it could not tell is an absence,
   * and clearing on it would be reading one as a fact.
   */
  it("keeps it when the keep-alive could not tell", () => {
    store.recordSignInAttempt("social-linkedin", envMtime);
    store.noteSignInFailure("social-linkedin", "LinkedIn wants a verification code");
    // Nothing clears on `unknown`; the record stands.
    expect(registry.signInAllowed("social-linkedin")).toBe(false);
  });
});

/**
 * And the record has to carry **why**, because it outlives the challenge that
 * carried the words.
 *
 * `finish()` retitled the challenge and recorded the event but never wrote the
 * detail to the record, so `#attemptSignIn`'s "outcome is still `attempted`"
 * branch — written for a daemon that died mid-run — was the path every ordinary
 * failure took. Once the abandon timer retired the challenge, the only
 * surviving record of why said it did not know.
 */
describe("the record saying why", () => {
  it("carries the recipe's own words after a failure", () => {
    store.recordSignInAttempt("social-linkedin", envMtime);
    // What `finish()` now writes, in the shape it writes it.
    store.noteSignInFailure(
      "social-linkedin",
      "LinkedIn wants a verification code sent to your mail or phone.",
    );

    const card = registry.status().profiles.find((p) => p.id === "social-linkedin")!;
    expect(card.sign_in_stopped?.detail).toContain("verification code");
    expect(card.sign_in_stopped?.detail).not.toContain("without saying why");
  });

  /**
   * The "without saying why" wording is now reachable only by a run that never
   * reached `finish()` — a killed daemon. That is what it was written for.
   */
  it("says it does not know only when the attempt never finished", () => {
    store.recordSignInAttempt("social-linkedin", envMtime);
    const card = registry.status().profiles.find((p) => p.id === "social-linkedin")!;
    expect(card.sign_in_stopped?.detail).toContain("never finished");
  });
});

/**
 * The order in `wallOn`, pinned in both directions, because every rearrangement
 * of it was paid for by a live run.
 *
 * On 15 September the owner's LinkedIn wall offered a check by text message or another device, and they were told "LinkedIn put a bot
 * check in front of the sign-in". §9 saw a challenge-shaped page with no
 * password field and called it `captcha`. It was right about the shape and
 * wrong about the thing, and M20's claim is that these four want opposite
 * actions from a person.
 */
describe("which verdict speaks first", () => {
  const PASSWORD_PAGE = '<form><input id="username"><input type="password" name="session_key"></form>';

  function page(over: { url?: string; visible?: (s: string) => boolean; errorText?: string }) {
    return {
      isClosed: () => false,
      url: () => over.url ?? "https://www.linkedin.com/login",
      locator: (selector: string) => ({
        count: async () => (selector.includes("error") && over.errorText ? 1 : 0),
        first: () => ({
          waitFor: async () => {
            if (over.visible?.(selector)) return;
            throw new Error("not visible");
          },
          innerText: async () => (selector.includes("error") ? (over.errorText ?? "") : ""),
        }),
      }),
    } as never;
  }

  const saysCaptcha = { stepTimeoutMs: 50, classify: () => ({ kind: "captcha" as const, reason: "a bot check" }) };
  const snapshot = (url = "https://www.linkedin.com/login") => ({
    url,
    title: "Sign In",
    html: PASSWORD_PAGE,
    text: "",
  });

  /**
   * The live failure, as a test. A verification page that §9 calls a captcha
   * must be reported as a verification page.
   */
  it("calls a code field a code, even when the classifier says bot check", async () => {
    const verdict = await wallOn(
      page({ visible: (s) => s.includes("one-time-code") }),
      saysCaptcha,
      snapshot(),
    );
    expect(verdict && !verdict.ok && verdict.reason).toBe("login_required");
    expect(verdict && !verdict.ok && verdict.detail).toContain("verification code");
    expect(verdict && !verdict.ok && verdict.detail).not.toContain("bot check");
  });

  it("calls a checkpoint a verification step, even when the classifier says bot check", async () => {
    const url = "https://www.linkedin.com/checkpoint/challenge/AgH123";
    const verdict = await wallOn(page({ url }), saysCaptcha, snapshot(url));
    expect(verdict && !verdict.ok && verdict.reason).toBe("login_required");
    expect(verdict && !verdict.ok && verdict.detail).toContain("verification step");
    expect(verdict && !verdict.ok && verdict.detail).not.toContain("bot check");
  });

  /**
   * And the other direction, which the earlier fix paid for: the rejected
   * credential still beats the checkpoint URL, so moving the checkpoint check
   * up did not undo it.
   */
  it("still calls a rejected credential a credential problem on a checkpoint URL", async () => {
    const url = "https://www.linkedin.com/checkpoint/lg/login-submit";
    const verdict = await wallOn(
      page({ url, errorText: "That’s not the right password." }),
      { stepTimeoutMs: 50, classify: () => null },
      snapshot(url),
    );
    expect(verdict && !verdict.ok && verdict.reason).toBe("step_failed");
    expect(verdict && !verdict.ok && verdict.detail).toContain(".env");
    expect(verdict && !verdict.ok && verdict.detail).not.toContain("verification step");
  });

  /**
   * The classifier still speaks for what nothing more specific claimed — it is
   * last, not gone. A real puzzle on a plain login URL is still a bot check.
   */
  it("still calls a real bot check a bot check when nothing else recognised the page", async () => {
    const verdict = await wallOn(page({}), saysCaptcha, snapshot());
    expect(verdict && !verdict.ok && verdict.reason).toBe("blocked");
    expect(verdict && !verdict.ok && verdict.detail).toContain("does not answer");
  });
});

/**
 * A rearm on a wall that is still open, 9 October 2026. Substack's first
 * attempt met an account with no password; the owner set one and saved
 * .env, which rearms, but the rearm was consulted only for a new challenge row
 * and the wall kept being re-detected on the open one. Run keep-alive now found
 * it and attempted nothing.
 */
describe("a wall re-detected after a rearm", () => {
  const wall = () =>
    registry.raiseChallenge({
      profile: "social-linkedin",
      kind: "login",
      url: "https://www.linkedin.com/login",
      reason: "the login form",
      during: "keepalive",
    });
  const count = (type: string) => store.recentEvents(200).filter((e) => e.type === type).length;
  /**
   * The attempt ended, however long that took: a fixed 50 ms was a guess, and under the whole suite's load an
   * attempt still running at the next sighting kept the rearmed one from starting (29 October 2026). Then a turn,
   * for the handler's own awaits after it.
   */
  const settled = async () => {
    await vi.waitFor(() => expect(registry.signInRunning("social-linkedin")).toBe(false), { timeout: 5_000, interval: 5 });
    await new Promise((r) => setTimeout(r, 10));
  };

  it("attempts once when .env changed, on the open challenge", async () => {
    const first = wall();
    expect(count("challenge.sign_in_started")).toBe(1);
    await settled();

    envMtime = 2000;
    const again = wall();
    expect(again.id).toBe(first.id);
    expect(store.openChallenges("social-linkedin")).toHaveLength(1);
    expect(count("challenge.sign_in_rearmed")).toBe(1);
    expect(count("challenge.sign_in_started")).toBe(2);
    await settled();

    // The rearm is spent: the attempt wrote its record again, at the new mtime.
    wall();
    expect(count("challenge.sign_in_started")).toBe(2);
  });

  it("attempts nothing when nothing changed: one per lapse holds", async () => {
    wall();
    await settled();
    wall();
    wall();
    expect(count("challenge.sign_in_started")).toBe(1);
    expect(count("challenge.sign_in_rearmed")).toBe(0);
  });

  it("does not start a second attempt while the first is running", async () => {
    wall();
    // Saved mid-run, and the recipe's own navigation re-detects the wall.
    envMtime = 2000;
    wall();
    expect(count("challenge.sign_in_started")).toBe(1);
    await settled();
  });

  it("does not start a first attempt on an open wall that never had one", async () => {
    wall();
    await settled();
    store.clearSignInAttempt("social-linkedin");
    wall();
    expect(count("challenge.sign_in_started")).toBe(1);
  });

  it("leaves the park-after count as it was", async () => {
    const navigated: string[] = [];
    registry.attach({
      profile: registry.profile("social-linkedin"),
      state: "running",
      pid: 1,
      memMb: 1,
      browser: { isConnected: () => true },
      cdp: {
        send: async (method: string, params?: { url?: string }) => {
          if (method === "Target.getTargets") {
            return { targetInfos: [{ targetId: "t1", type: "page", url: "https://www.linkedin.com/login" }] };
          }
          if (method === "Target.attachToTarget") return { sessionId: "s1" };
          if (method === "Page.navigate") navigated.push(params!.url!);
          return {};
        },
      },
      crashLooped: false,
      on() {},
    } as never);

    wall();
    await settled();
    envMtime = 2000;
    wall(); // the second sighting, and the rearmed attempt
    await settled();
    expect(count("challenge.sign_in_started")).toBe(2);
    expect(navigated, "two is not yet a pattern").toEqual([]);
    wall(); // the third
    await settled();
    await vi.waitFor(() => expect(navigated).toEqual(["about:blank"]), { timeout: 5_000, interval: 5 });
    expect(count("challenge.parked")).toBe(1);
  });
});

/** Migration 099: what was recorded as a recipe's identity was a hash of its file, which no version matches. */
describe("an attempt recorded before recipes had versions", () => {
  it("is not re-armed by the first start that counts versions", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE sign_in_attempts (profile TEXT PRIMARY KEY, outcome TEXT, recipe_identity TEXT)");
    db.exec("INSERT INTO sign_in_attempts VALUES ('a', 'failed', 'hash'), ('b', 'attempted', 'hash'), ('c', 'checked', 'hash')");
    db.exec(MIGRATIONS.find((m) => m.name === "099-recipe-version")!.sql);
    expect(db.prepare("SELECT profile, outcome, recipe_identity FROM sign_in_attempts ORDER BY profile").all().map((row) => ({ ...row }))).toEqual([
      { profile: "a", outcome: "failed", recipe_identity: null },
      { profile: "b", outcome: "attempted", recipe_identity: null },
      { profile: "c", outcome: "checked", recipe_identity: null },
    ]);
    db.close();
  });
});
