/**
 * M21: may this profile be stopped to give its memory back?
 *
 * Sleeping keeps what is on disk and loses what is in memory. Measured against
 * a real Chrome: a **persistent** cookie survives a sleep and a wake, a
 * **session** cookie does not. So a subscription whose sign-in lives in a
 * session cookie would be signed out by an idle timer — silently, every night.
 *
 * That makes this a fact about each profile rather than a global switch, and it
 * is the rule the idle timer will consult before stopping anything. It is a
 * pure function of the config and one stored fact so that it can be read and
 * tested as a rule rather than as a behaviour.
 */
import { describe, expect, it } from "vitest";
import { parseConfig, type ResolvedProfile } from "../src/config/load.ts";
import { maySleep, onOwnDomain, shapeOf, type CookieShape } from "../src/chrome/sleep.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { baseConfig, yaml, TEST_QUIET_FILE } from "./helpers.ts";

function profiles(mutate: (doc: Record<string, unknown>) => void = () => {}): ResolvedProfile[] {
  const doc = baseConfig() as { profiles: Array<Record<string, unknown>> };
  mutate(doc as unknown as Record<string, unknown>);
  return parseConfig(yaml(doc)).profiles;
}

const of = (id: string, mutate?: (doc: Record<string, unknown>) => void) =>
  profiles(mutate).find((p) => p.id === id)!;

/**
 * A reading taken after the browser had been somewhere, which is the only kind
 * that can say anything about session cookies. Override `after_navigation` to
 * get a blind one; see the tests at the bottom for why that matters.
 */
const cookies = (over: Partial<CookieShape> = {}): CookieShape => ({
  checked_at: "2026-09-15T13:00:00.000Z",
  total: 4,
  session: 0,
  verified_at: null,
  after_navigation: true,
  ...over,
});

describe("the owner's own word", () => {
  it("wins over everything, including a profile that could heal itself", () => {
    const profile = of("nytimes", (doc) => {
      const p = (doc as never as { profiles: Array<Record<string, unknown>> }).profiles[1]!;
      p["sleep"] = "never";
      p["refresh"] = { recipe: "pgcmls-nytimes", margin: "6h" };
      p["secrets"] = { library_card: "env:PGCMLS_CARD" };
    });
    const verdict = maySleep(profile, cookies());
    expect(verdict.may_sleep).toBe(false);
    expect(verdict.reason).toBe("operator_said_never");
  });

  /**
   * And there is deliberately no `always`. A profile that cannot be shown safe
   * should not be made to sleep by writing a word in a file; if the rule says
   * no and that is wrong, the fix is to let the rule see why.
   */
  it("has no way to force the other direction", () => {
    expect(() =>
      parseConfig(
        yaml(
          (() => {
            const doc = baseConfig() as { profiles: Array<Record<string, unknown>> };
            doc.profiles[1]!["sleep"] = "always";
            return doc;
          })(),
        ),
      ),
    ).toThrow();
  });
});

describe("the three ways a profile is safe to sleep", () => {
  it("has nothing to lose: the anonymous profile is signed in to nothing", () => {
    const verdict = maySleep(of("anon"), null);
    expect(verdict.may_sleep).toBe(true);
    expect(verdict.reason).toBe("nothing_to_lose");
  });

  /**
   * **Being able to heal itself is not permission to sleep**, and this is the
   * revision the live table forced.
   *
   * A self-healing profile whose session is a session cookie would lapse on
   * every sleep and sign in again on every wake. Both sites count: LinkedIn
   * restricts accounts that sign in repeatedly, and the library burns card
   * attempts and 72-hour codes. A recipe is the safety net for an *unplanned*
   * lapse, not a plan to lapse nightly.
   */
  it("does not sleep merely because it could sign itself back in", () => {
    const withRecipe = of("nytimes", (doc) => {
      const p = (doc as never as { profiles: Array<Record<string, unknown>> }).profiles[1]!;
      p["sign_in"] = { recipe: "linkedin" };
      p["secrets"] = { account_password: "env:LINKEDIN_PASSWORD" };
    });
    expect(maySleep(withRecipe, null).may_sleep).toBe(false);
    expect(maySleep(withRecipe, cookies({ total: 5, session: 2 })).may_sleep).toBe(false);
  });

  /**
   * It is worth saying, though: the owner should be able to see that being
   * wrong here costs a sign-in rather than a locked-out account. So the recipe
   * is named in the refusal and changes no verdict.
   */
  it("says the recipe would catch it, in the refusal, and still refuses", () => {
    const withRecipe = of("nytimes", (doc) => {
      const p = (doc as never as { profiles: Array<Record<string, unknown>> }).profiles[1]!;
      p["sign_in"] = { recipe: "linkedin" };
      p["secrets"] = { account_password: "env:LINKEDIN_PASSWORD" };
    });
    for (const shape of [null, cookies({ total: 5, session: 2 })]) {
      const verdict = maySleep(withRecipe, shape);
      expect(verdict.may_sleep).toBe(false);
      expect(verdict.detail).toContain("linkedin");
      expect(verdict.detail).toContain("not free");
    }
    // Signed in to nothing, it has no sign-in for the recipe to repeat.
    const empty = maySleep(withRecipe, cookies({ total: 0, session: 0 }));
    expect(empty).toMatchObject({ may_sleep: true, reason: "nothing_to_lose" });
    expect(empty.detail).not.toContain("not free");
  });

  /**
   * And a measured profile sleeps whether or not it has a recipe — the
   * measurement is what grants it, so the recipe cannot change that either way.
   */
  it("sleeps on the measurement alone, recipe or no recipe", () => {
    const plain = of("nytimes");
    const withRecipe = of("nytimes", (doc) => {
      const p = (doc as never as { profiles: Array<Record<string, unknown>> }).profiles[1]!;
      p["sign_in"] = { recipe: "linkedin" };
      p["secrets"] = { account_password: "env:LINKEDIN_PASSWORD" };
    });
    for (const profile of [plain, withRecipe]) {
      expect(maySleep(profile, cookies({ total: 6, session: 0 })).may_sleep).toBe(true);
      expect(maySleep(profile, cookies({ session: 3, verified_at: "2026-09-15T12:00:00.000Z" })).may_sleep).toBe(true);
    }
  });

  it("was verified by a sleep and a wake, which is the actual experiment", () => {
    const verdict = maySleep(of("nytimes"), cookies({ session: 3, verified_at: "2026-09-15T12:00:00.000Z" }));
    expect(verdict.may_sleep).toBe(true);
    expect(verdict.reason).toBe("verified");
    // Strong enough to outrank the cookie reading, because it is the thing the
    // reading is only evidence about.
    expect(verdict.checked_at).toBe("2026-09-15T12:00:00.000Z");
  });

  /**
   * Weaker than the experiment and still sound in the direction that matters:
   * if nothing is a session cookie, nothing is lost with the process.
   */
  it("holds only cookies that outlive the browser", () => {
    const verdict = maySleep(of("nytimes"), cookies({ total: 7, session: 0 }));
    expect(verdict.may_sleep).toBe(true);
    expect(verdict.reason).toBe("cookies_persist");
    expect(verdict.detail).toContain("7");
  });
});

describe("and the ways it is not", () => {
  it("holds session cookies, and nothing can say which one is the sign-in", () => {
    const verdict = maySleep(of("nytimes"), cookies({ total: 9, session: 2 }));
    expect(verdict.may_sleep).toBe(false);
    expect(verdict.reason).toBe("session_cookies");
    expect(verdict.detail).toContain("2 of 9");
  });

  it("has not been looked at", () => {
    const verdict = maySleep(of("nytimes"), null);
    expect(verdict.may_sleep).toBe(false);
    expect(verdict.reason).toBe("not_checked");
  });

  /**
   * **No cookies on its own sites is signed in to nothing**, 12 October 2026.
   * This was "not_calibrated, stays up", and chatgpt, claude and gemini sat up
   * at about 450 MB each for a week on it, holding no cookie at all (their
   * cookie stores measured empty), until the mini ran out of memory. Every
   * decision takes a fresh reading, so a sign-in since is what it sees; and the
   * zero needs no navigation, since persistent cookies come back from disk at
   * start and a session cookie needs a navigation to exist.
   */
  it("holds no cookies on its own sites, so it has nothing to lose, read before a navigation or after", () => {
    for (const after_navigation of [true, false, null]) {
      const verdict = maySleep(of("nytimes"), cookies({ total: 0, session: 0, after_navigation }));
      expect(verdict.may_sleep, String(after_navigation)).toBe(true);
      expect(verdict.reason).toBe("nothing_to_lose");
      expect(verdict.detail).toContain("the first sign-in changes that");
    }
  });

  it("stops having nothing to lose at the first cookie its site sets", () => {
    expect(maySleep(of("nytimes"), cookies({ total: 1, session: 1 }))).toMatchObject({ may_sleep: false, reason: "session_cookies" });
    expect(maySleep(of("nytimes"), cookies({ total: 1, session: 0, after_navigation: null }))).toMatchObject({ may_sleep: false, reason: "not_checked" });
    expect(maySleep(of("nytimes"), cookies({ total: 1, session: 0, after_navigation: true }))).toMatchObject({ may_sleep: true, reason: "cookies_persist" });
  });

  it("still never sleeps when the owner said never, cookies or none", () => {
    const profile = of("nytimes", (doc) => {
      (doc as never as { profiles: Array<Record<string, unknown>> }).profiles[1]!["sleep"] = "never";
    });
    expect(maySleep(profile, cookies({ total: 0, session: 0 })).reason).toBe("operator_said_never");
  });

  it("says why in words, in every case, because the card shows the words", () => {
    for (const shape of [null, cookies({ total: 0, session: 0 }), cookies({ total: 3, session: 1 })]) {
      const verdict = maySleep(of("nytimes"), shape);
      expect(verdict.detail.length, verdict.reason).toBeGreaterThan(20);
    }
  });
});

/**
 * **Names, domains, and whether each outlives the browser. Never values.** A
 * cookie value is the session itself: one written to a log or a row would hand
 * the owner's subscription to the dashboard and to every error message that
 * quotes it.
 */
describe("what is read off a profile's cookies", () => {
  const raw = [
    { name: "sid", domain: ".nytimes.com", value: "SECRET-SESSION", expires: -1 },
    { name: "keep", domain: "www.nytimes.com", value: "SECRET-PERSIST", expires: 1_800_000_000 },
    { name: "elsewhere", domain: ".example.org", value: "NOT-OURS", expires: 1_800_000_000 },
  ];

  it("keeps no value anywhere in what it returns", () => {
    const shape = shapeOf(raw, ["nytimes.com"]);
    expect(JSON.stringify(shape)).not.toContain("SECRET");
    expect(JSON.stringify(shape)).not.toContain("NOT-OURS");
  });

  it("counts only the profile's own domains, subdomains and leading dots included", () => {
    const shape = shapeOf(raw, ["nytimes.com"]);
    expect(shape.total).toBe(2);
    expect(shape.session).toBe(1);
    expect(shape.facts.map((f) => f.name).sort()).toEqual(["keep", "sid"]);
  });

  it("treats a missing expiry as a session cookie, which is the safe reading", () => {
    // Some builds omit `expires` rather than reporting -1. Reading that as
    // persistent would say a profile may sleep when nobody knows.
    const shape = shapeOf([{ name: "x", domain: "nytimes.com" }], ["nytimes.com"]);
    expect(shape.session).toBe(1);
  });

  it("matches a domain the way a cookie is actually scoped", () => {
    expect(onOwnDomain(".nytimes.com", ["nytimes.com"])).toBe(true);
    expect(onOwnDomain("www.nytimes.com", ["nytimes.com"])).toBe(true);
    expect(onOwnDomain("nytimes.com.evil.example", ["nytimes.com"])).toBe(false);
    expect(onOwnDomain("example.org", ["nytimes.com"])).toBe(false);
  });

  /**
   * A domain cookie on a parent is sent to the profile's site, so it is the
   * site's: Google's sign-in lives on `.google.com` and gemini claims only
   * `gemini.google.com`. Uncounted, a signed-in gemini would read zero and be
   * slept out of its session by the nothing-to-lose clause.
   */
  it("counts a domain cookie on a parent of the profile's site, and not a host-only one", () => {
    expect(onOwnDomain(".google.com", ["gemini.google.com"])).toBe(true);
    expect(onOwnDomain("google.com", ["gemini.google.com"])).toBe(false);
    expect(onOwnDomain(".oogle.com", ["gemini.google.com"])).toBe(false);
    expect(onOwnDomain(".com", ["gemini.google.com"])).toBe(false);
    expect(onOwnDomain(".accounts.google.com", ["gemini.google.com"])).toBe(false);
    const signedIn = shapeOf(
      [
        { name: "SID", domain: ".google.com", expires: 1_900_000_000 },
        { name: "__Secure-1PSIDTS", domain: ".google.com", expires: -1 },
      ],
      ["gemini.google.com"],
    );
    expect(signedIn).toMatchObject({ total: 2, session: 1 });
  });
});

/**
 * The verdict has to reach the card for every profile, and the one it did not
 * reach was the anonymous profile — which is the profile the whole feature
 * exists to save memory on. The rule had an answer; the status never asked for
 * it, because the assignment sat below the early return for `anon`.
 *
 * Found by reading the live status after a restart rather than by a test. This
 * is the test.
 */
describe("the verdict reaching the card", () => {
  it("is there for every profile, anonymous included", () => {
    const registry = new Registry({
      config: parseConfig(yaml(baseConfig())),
      store: new Store(":memory:"),
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    for (const card of registry.status().profiles) {
      expect(card.sleep, card.id).toBeDefined();
      expect(card.sleep!.detail.length, card.id).toBeGreaterThan(20);
    }
    const anon = registry.status().profiles.find((p) => p.id === "anon")!;
    expect(anon.sleep!.may_sleep).toBe(true);
    expect(anon.sleep!.reason).toBe("nothing_to_lose");
  });
});

/**
 * The zero that meant nothing, 15 September 2026.
 *
 * `cookies_persist` carried a claim in its comment: "it cannot be wrong in the
 * dangerous direction: if nothing is a session cookie, nothing is lost with the
 * process." The reasoning was sound. The premise was not, because the reading
 * it rested on could be taken from a browser that had never been anywhere.
 *
 * Session cookies do not exist until a navigation sets them. On a Chrome that
 * has just started, the persistent cookies are restored from disk and the
 * session ones have not been created — so the jar is not empty, nothing looks
 * wrong, and the count of session cookies is zero for a reason that has nothing
 * to do with the session.
 *
 * Measured on `wired`. Read 84 seconds after a start with no page loaded: 62
 * cookies, 0 session, may sleep. Read two seconds after a keep-alive actually
 * visited the site: 66 cookies, **4** session, stays up. Nothing about the
 * profile changed in between, and a Sleep pressed on the first reading would
 * have dropped a real session.
 *
 * This is section 14a once more: an absence with no way to say itself, answered
 * by the neighbouring state that was in reach.
 */
describe("a cookie reading taken before the browser went anywhere", () => {
  /**
   * Card y (plan d0132e2): it is never `cookies_persist`, a standing claim about
   * the profile; but it is a true reading of this Chrome, which has loaded
   * nothing and so holds no session cookie a sleep could drop. Every caller
   * decides on a fresh read, or at boot with no Chrome running at all.
   */
  it("grants sleep as nothing_loaded, never as cookies_persist", () => {
    const verdict = maySleep(of("nytimes"), cookies({ total: 62, session: 0, after_navigation: false }));
    expect(verdict.may_sleep).toBe(true);
    expect(verdict.reason).toBe("nothing_loaded");
    // And it says which zero this is.
    expect(verdict.detail).toContain("loaded no page since it started");
  });

  /**
   * `null` is every row written before migration 017, and every reading the old
   * code took. Those zeros cannot be told apart from blind ones, so they are
   * treated as blind.
   */
  it("treats a reading that does not know as one that did not look", () => {
    expect(maySleep(of("nytimes"), cookies({ total: 62, session: 0, after_navigation: null })).may_sleep).toBe(
      false,
    );
  });

  it("grants it once the same jar has been read after a page load", () => {
    const verdict = maySleep(of("nytimes"), cookies({ total: 62, session: 0, after_navigation: true }));
    expect(verdict).toMatchObject({ may_sleep: true, reason: "cookies_persist" });
  });

  /**
   * The refusals are unaffected: a session cookie found before any navigation
   * is still a session cookie, and a profile with nothing to lose still has
   * nothing to lose. Only the grant needed evidence it did not have.
   */
  it("still refuses on session cookies, and still frees the anonymous profile", () => {
    expect(
      maySleep(of("nytimes"), cookies({ total: 66, session: 4, after_navigation: false })).reason,
    ).toBe("session_cookies");
    expect(maySleep(of("anon"), cookies({ after_navigation: false })).reason).toBe("nothing_to_lose");
  });
});

/**
 * The wake is the answer the jar was only ever guessing at, M21.
 *
 * `wired` holds four session cookies — analytics, set on every visit — and was
 * measured sleeping, waking, and still signed in against its own marker. The
 * cookie count would refuse it for ever on a guess about which cookie holds the
 * sign-in. The experiment settles the question the count approximates, so it
 * outranks the count in both directions.
 */
describe("a profile that has actually been slept and woken", () => {
  it("may sleep even with session cookies in the jar", () => {
    const verdict = maySleep(
      of("nytimes"),
      cookies({ total: 66, session: 4, verified_at: "2026-09-15T19:20:00.000Z" }),
    );
    expect(verdict).toMatchObject({ may_sleep: true, reason: "verified" });
    // The card's words, with the date, so it is a fact and not a mood.
    expect(verdict.detail).toContain("2026-09-15");
    expect(verdict.detail).toContain("own marker");
  });

  /**
   * And it outranks a blind reading too. The evidence is about the session, not
   * about the jar, so it does not care when the jar was last looked at.
   */
  it("does not need the jar reading to have seen a page", () => {
    expect(
      maySleep(
        of("nytimes"),
        cookies({ total: 0, session: 0, after_navigation: false, verified_at: "2026-09-15T19:20:00.000Z" }),
      ).reason,
    ).toBe("verified");
  });

  /**
   * A verification is about the session that was there. Once it lapses, the
   * evidence is about something that no longer exists — and the daemon clears
   * `verified_at` on a login wall or a keep-alive that answers anything but ok.
   */
  it("goes back to the jar's answer once the verification is cleared", () => {
    const verdict = maySleep(of("nytimes"), cookies({ total: 66, session: 4, verified_at: null }));
    expect(verdict).toMatchObject({ may_sleep: false, reason: "session_cookies" });
  });
});

/**
 * The fresh reading dropped the verification, 16 September 2026.
 *
 * `maySleep` puts `verified_at` above the jar deliberately and in both
 * directions: the sleep-and-wake experiment outranks a guess about which cookie
 * holds the sign-in, which is why `wired` — four session analytics cookies,
 * measured sleeping and waking still signed in — may sleep at all.
 *
 * The rule was right. Two of its three callers could not see the fact it turns
 * on. The card reads the **stored** shape, which carries `verified_at`; the
 * sleep route and the idle timer both read `readCookieShape`, which returned
 * `verified_at: null` hardcoded. So a verified profile with session cookies
 * answered `verified / may sleep` on the card and `409 stays_up /
 * session_cookies` to the button, at the same moment, about the same profile.
 *
 * What it cost: with the machine at 1.8 GB of swap in use, seven profiles
 * showing `verified` refused the owner's Sleep, and **no profile in the
 * daemon's history had ever slept by timer** — the timer's final re-ask goes
 * down the same path. The verification was in the store the whole time;
 * `recordSleepCheck`'s upsert never touched that column. Nothing read it back.
 *
 * Tested through all three callers on one registry, because the defect was
 * precisely that they disagreed.
 */
/**
 * A supervisor whose browser holds these cookies, so `readCookieShape` has
 * something to read. Playwright reports a session cookie as `expires: -1` and
 * some builds omit the field, which is why one of these has no `expires`.
 */
function attachBrowserHolding(
  registry: Registry,
  jar: Array<{ name: string; domain: string; expires?: number }>,
): void {
  registry.attach({
    profile: registry.profile("nytimes")!,
    state: "running",
    pid: 4242,
    memMb: 400,
    startedAt: Date.now() - 60_000,
    browser: {
      isConnected: () => true,
      contexts: () => [{ cookies: async () => jar }],
    },
    crashLooped: false,
    on() {},
  } as unknown as Parameters<Registry["attach"]>[0]);
}

describe("a verified profile whose jar is full of session cookies", () => {
  const VERIFIED = "2026-09-15T23:56:00.000Z";

  function registryWithVerifiedNytimes(): Registry {
    const store = new Store(":memory:");
    const registry = new Registry({
      config: parseConfig(yaml(baseConfig())),
      store,
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    // The jar the profile actually has: session cookies present, read after a
    // real navigation. On its own this is `session_cookies` — stays up.
    store.recordSleepCheck("nytimes", {
      checked_at: "2026-09-15T23:55:00.000Z",
      total: 66,
      session: 4,
      after_navigation: true,
    });
    store.recordSleepVerified("nytimes", new Date(VERIFIED));
    return registry;
  }

  /** Caller one: the card. This one was always right, which is what hid it. */
  it("says verified on the card", () => {
    const registry = registryWithVerifiedNytimes();
    const card = registry.status().profiles.find((p) => p.id === "nytimes")!;
    expect(card.sleep!.may_sleep).toBe(true);
    expect(card.sleep!.reason).toBe("verified");
  });

  /**
   * Callers two and three: the sleep route and the idle timer, both of which
   * ask `readCookieShape` for the reading they judge on. Asserted on the shape
   * that function returns, since that is the object `maySleep` is handed and
   * the single thing that was wrong.
   */
  it("keeps the verification in the reading the route and the timer judge on", async () => {
    const registry = registryWithVerifiedNytimes();
    // A browser holding the jar the profile really has: persistent cookies plus
    // four session ones, which is `wired`'s measured shape. Without a browser
    // `readCookieShape` answers null and this would pass by not running.
    attachBrowserHolding(registry, [
      { name: "keep", domain: ".nytimes.com", expires: 4102444800 },
      { name: "a", domain: ".nytimes.com" },
      { name: "b", domain: ".nytimes.com" },
      { name: "c", domain: ".nytimes.com" },
      { name: "d", domain: ".nytimes.com" },
    ]);
    registry.recordNavigation("nytimes");

    const fresh = (await registry.readCookieShape("nytimes"))!;
    expect(fresh, "no browser attached; this test would pass by not running").not.toBeNull();
    expect(fresh.session, "the fresh count really does see session cookies").toBe(4);
    expect(fresh.verified_at, "the reading the route and the timer judge on").toBe(VERIFIED);
    expect(maySleep(of("nytimes"), fresh).reason).toBe("verified");
    expect(maySleep(of("nytimes"), fresh).may_sleep).toBe(true);
  });

  /**
   * And the jar reading that would refuse it, proving the test is not passing
   * because the profile is easy. Strip the verification and the same profile,
   * the same jar, stays up.
   */
  it("would stay up on the jar alone, which is what makes verified worth having", () => {
    const registry = registryWithVerifiedNytimes();
    const stored = registry.store.sleepCheck("nytimes")!;
    const withoutIt = maySleep(of("nytimes"), { ...stored, verified_at: null });
    expect(withoutIt.may_sleep).toBe(false);
    expect(withoutIt.reason).toBe("session_cookies");
  });

  /**
   * A fresh count never demotes a verified profile, whatever it finds — the
   * blind reading included.
   *
   * A blind read is the weakest reading there is: session cookies do not exist
   * until a navigation sets them, so a Chrome that has just started shows a
   * clean jar for a reason that has nothing to do with the session. It must not
   * grant sleep on its own, and it must not take it away from a profile that
   * earned it by experiment.
   */
  it("is unmoved by a blind reading in either direction", () => {
    const verified = { verified_at: VERIFIED };
    const blindAndClean = cookies({ ...verified, total: 62, session: 0, after_navigation: false });
    const blindAndDirty = cookies({ ...verified, total: 62, session: 9, after_navigation: false });
    expect(maySleep(of("nytimes"), blindAndClean).reason).toBe("verified");
    expect(maySleep(of("nytimes"), blindAndDirty).reason).toBe("verified");

    // And without the verification, the blind clean reading is only ever
    // `nothing_loaded` (card y), never the standing `cookies_persist`.
    expect(maySleep(of("nytimes"), cookies({ total: 62, session: 0, after_navigation: false })).reason)
      .toBe("nothing_loaded");
  });

  /**
   * The store's upsert must go on leaving `verified_at` alone. This is the
   * column the whole fix depends on surviving a fresh count, and it survives
   * only because of one `ON CONFLICT` clause that names three fields and not
   * that one.
   */
  it("keeps the verification when a later count is recorded over it", () => {
    const registry = registryWithVerifiedNytimes();
    registry.store.recordSleepCheck("nytimes", {
      checked_at: "2026-09-16T00:30:00.000Z",
      total: 70,
      session: 9,
      after_navigation: true,
    });
    expect(registry.store.sleepCheck("nytimes")!.verified_at).toBe(VERIFIED);
  });
});

/**
 * A profile whose latest keep-alive read it as signed out, 5 December 2026.
 *
 * `google` and `social-linkedin` answered `login_required` and held session
 * cookies with no `verified_at`, so the jar rule kept them awake to protect a
 * session that was not there. The keep-alive's reading is the daemon's own
 * word that nothing is signed in, so a stop costs nothing.
 */
describe("a profile whose keep-alive says it is signed out", () => {
  const signedOut = (over: Partial<CookieShape> = {}) =>
    cookies({ total: 12, session: 12, keepalive_result: "login_required", ...over });

  it("may sleep, as signed_out, even with session cookies in the jar", () => {
    const verdict = maySleep(of("nytimes"), signedOut());
    expect(verdict.may_sleep).toBe(true);
    expect(verdict.reason).toBe("signed_out");
    expect(verdict.detail).toContain("does not sign it in");
  });

  it("is refused on the same jar when the keep-alive said anything else, or nothing", () => {
    for (const result of ["ok", "unknown", "error", "", null, undefined]) {
      const verdict = maySleep(of("nytimes"), signedOut({ keepalive_result: result }));
      expect(verdict.may_sleep, `keepalive_result ${String(result)}`).toBe(false);
      expect(verdict.reason, `keepalive_result ${String(result)}`).toBe("session_cookies");
    }
  });

  it("does not need the jar to have been read after a navigation", () => {
    for (const after_navigation of [true, false, null]) {
      expect(maySleep(of("nytimes"), signedOut({ after_navigation })).reason).toBe("signed_out");
    }
  });

  it("never outranks the owner's word", () => {
    const profile = of("nytimes", (doc) => {
      (doc as never as { profiles: Array<Record<string, unknown>> }).profiles[1]!["sleep"] = "never";
    });
    const verdict = maySleep(profile, signedOut());
    expect(verdict.may_sleep).toBe(false);
    expect(verdict.reason).toBe("operator_said_never");
  });

  it("leaves the anonymous and verified branches ahead of it, with their own reasons", () => {
    expect(maySleep(of("anon"), signedOut()).reason).toBe("nothing_to_lose");
    expect(maySleep(of("nytimes"), signedOut({ verified_at: "2026-09-15T12:00:00.000Z" })).reason).toBe("verified");
  });

  it("is not reached without a jar reading at all", () => {
    expect(maySleep(of("nytimes"), null).reason).toBe("not_checked");
  });

  it("goes back to the ordinary path the moment a keep-alive reads ok", () => {
    const registry = new Registry({
      config: parseConfig(yaml(baseConfig())),
      store: new Store(":memory:"),
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    registry.store.recordSleepCheck("nytimes", {
      checked_at: "2026-12-05T12:00:00.000Z",
      total: 12,
      session: 12,
      after_navigation: true,
    });
    const keepalive = (last_result: "ok" | "login_required") =>
      registry.store.setKeepalive({
        profile: "nytimes",
        mode: "interval",
        last_at: "2026-12-05T11:00:00.000Z",
        last_result,
        next_at: null,
        expires_at: null,
      });
    const card = () => registry.status().profiles.find((p) => p.id === "nytimes")!.sleep!;

    // The card judges the stored shape.
    expect(card().reason, "no keep-alive has run").toBe("session_cookies");
    keepalive("login_required");
    expect(card().reason).toBe("signed_out");
    expect(card().may_sleep).toBe(true);
    keepalive("ok");
    expect(card().reason, "signed in again: the jar rule judges it as before").toBe("session_cookies");
    expect(card().may_sleep).toBe(false);
  });

  it("is in the fresh reading the sleep route and the idle timer judge on", async () => {
    const registry = new Registry({
      config: parseConfig(yaml(baseConfig())),
      store: new Store(":memory:"),
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    attachBrowserHolding(registry, [
      { name: "a", domain: ".nytimes.com" },
      { name: "b", domain: ".nytimes.com" },
    ]);
    registry.recordNavigation("nytimes");
    registry.store.setKeepalive({
      profile: "nytimes",
      mode: "interval",
      last_at: "2026-12-05T11:00:00.000Z",
      last_result: "login_required",
      next_at: null,
      expires_at: null,
    });

    const fresh = (await registry.readCookieShape("nytimes"))!;
    expect(fresh, "no browser attached; this test would pass by not running").not.toBeNull();
    expect(fresh.session).toBe(2);
    expect(fresh.keepalive_result).toBe("login_required");
    expect(maySleep(of("nytimes"), fresh).reason).toBe("signed_out");

    registry.store.setKeepalive({
      profile: "nytimes",
      mode: "interval",
      last_at: "2026-12-05T12:00:00.000Z",
      last_result: "ok",
      next_at: null,
      expires_at: null,
    });
    const again = (await registry.readCookieShape("nytimes"))!;
    expect(again.keepalive_result).toBe("ok");
    expect(maySleep(of("nytimes"), again).may_sleep).toBe(false);
  });
});
