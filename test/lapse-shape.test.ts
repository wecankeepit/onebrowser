/**
 * What the sign-in page looked like, recorded at the only moment it matters.
 *
 * "Plain form or bot check" decides whether a site can ever have an autonomous
 * sign-in recipe. The plan's answer was four investigations on `anon`; they
 * could not run, because every one of those login URLs is on a domain its own
 * subs profile claims and `anon` is refused `claimed_by_other` — section 7
 * working, since the claims were written after the plan assigned the look.
 *
 * So the lapse is the look. When a `login` wall is raised during a keep-alive,
 * the daemon is already standing on that site's sign-in page in a browser that
 * is genuinely signed out. It costs nothing until then and it is a recording of
 * the real page rather than a guess from memory.
 */
import { describe, expect, it } from "vitest";
import {
  captureSignIn,
  describeSignIn,
  signInPathIsSafe,
  summariseSignIn,
  verdictOf,
  type RawSignIn,
} from "../src/keepalive/lapse-shape.ts";

const raw = (over: Partial<RawSignIn> = {}): RawSignIn => ({
  password_fields: 0,
  identity_fields: 0,
  visible_password_fields: 0,
  visible_identity_fields: 0,
  bot_check: null,
  cf_marker: false,
  form_action: null,
  submits: [],
  ...over,
});

const plainForm = raw({
  password_fields: 1,
  identity_fields: 1,
  visible_password_fields: 1,
  visible_identity_fields: 1,
  form_action: "/auth/login",
  submits: ["Sign in"],
});

describe("what the page would let a recipe do", () => {
  it("calls a visible email and password field a plain form", () => {
    expect(verdictOf(plainForm)).toBe("a plain form");
  });

  /**
   * A bot check wins over a form, and the order is the point. A form behind a
   * check is not a form this daemon will ever fill — §13, and the reason Wired
   * and the New Yorker are hand-offs — so a page with both is reported as the
   * thing that stops it, not as the thing that would have worked.
   */
  it("reports the check, not the form, when both are there", () => {
    expect(verdictOf({ ...plainForm, bot_check: "Cloudflare Turnstile" })).toBe(
      "a bot check in the way",
    );
    expect(verdictOf({ ...plainForm, cf_marker: true })).toBe("a bot check in the way");
  });

  /**
   * A password field with nowhere to put the address is a two-step flow — the
   * site asks for the address first — and that is a different recipe, so it is
   * not a plain form. Same for the reverse.
   */
  it("needs both halves visible", () => {
    expect(verdictOf({ ...plainForm, visible_identity_fields: 0 })).toBe("no form on this page");
    expect(verdictOf({ ...plainForm, visible_password_fields: 0 })).toBe("no form on this page");
  });

  /**
   * And a field that is in the DOM but not on the screen is not a field. Sites
   * ship hidden honeypot inputs and pre-rendered flows; counting those would
   * report a form on a page that shows none.
   */
  it("does not count a field the page is not showing", () => {
    expect(verdictOf(raw({ password_fields: 3, identity_fields: 3 }))).toBe("no form on this page");
  });
});

/**
 * The redaction, which is where this kind of code has failed before.
 *
 * On 15 September a selector built from an aria-label printed the owner's
 * account identifier verbatim while the *text* beside it was withheld: two
 * fields describing one element, one of them guarded. A sign-in page is the
 * most likely place for that to happen again — a "signed in as" line, a
 * remembered address on a returning visitor's form.
 */
describe("what never reaches the event log", () => {
  it("withholds a submit control's name when it is not safe to print", () => {
    const shape = summariseSignIn("https://example.test/login", {
      submits: ["Sign in", "Continue as someone@example.com"],
    });
    const line = describeSignIn(shape, "example");
    expect(line).toContain("Sign in");
    expect(line).not.toContain("someone@example.com");
  });

  /**
   * A form action can carry a session token, a return URL with an account in
   * it, or a per-user endpoint, so it goes through the same furniture test a
   * link's path does.
   */
  it("withholds a per-account form action", () => {
    const withAccount = summariseSignIn("https://example.test/login", {
      form_action: "/account/12345/authenticate",
    });
    expect(withAccount.raw.form_action).toBe("(withheld)");
    expect(describeSignIn(withAccount, "example")).not.toContain("12345");
  });

  /** And keeps an ordinary one, or the field would say nothing on any page. */
  it("keeps a form action that is site furniture", () => {
    expect(summariseSignIn("https://example.test/login", { form_action: "/auth/login" }).raw
      .form_action).toBe("/auth/login");
  });

  /**
   * The query is dropped with it. `?next=/my/account/name` is a path inside a
   * query, and a furniture test on the path alone would wave the whole thing
   * through.
   */
  it("keeps only the path, never the query", () => {
    const shape = summariseSignIn("https://example.test/login", {
      form_action: "/auth/login?next=%2Faccount%2Fsomebody",
    });
    expect(shape.raw.form_action).toBe("/auth/login");
    expect(describeSignIn(shape, "example")).not.toContain("somebody");
  });

  /**
   * Three outcomes, three different facts. "No form at all" and "a form whose
   * action is per-account" must not look the same, or a page with a per-user
   * endpoint reads as a page with no form on it — an absence standing in for a
   * fact, which is the mistake this codebase keeps making.
   */
  it("says there is a form even when it cannot say where it posts", () => {
    const hidden = summariseSignIn("https://example.test/login", {
      ...plainForm,
      form_action: "/account/12345/authenticate",
    });
    expect(describeSignIn(hidden, "example")).toContain("per-account and not written down");
    const none = summariseSignIn("https://example.test/login", { ...plainForm, form_action: null });
    expect(describeSignIn(none, "example")).not.toContain("form posts to");
    expect(describeSignIn(none, "example")).not.toContain("per-account");
  });
});

/**
 * The signed-out comparison, taken for free.
 *
 * Owed for The Atlantic and the Banner: both markers were read off a signed-in
 * page that also carries a "Sign Up" button and a "login" button, and a marker
 * that matches in both states is worse than none. This is the one moment the
 * daemon is standing on a page where the profile is demonstrably signed out.
 */
describe("the profile's own marker, counted on a signed-out page", () => {
  const page = (matches: number) => ({
    url: () => "https://example.test/login",
    evaluate: async () => ({ ...plainForm }),
    count: async () => matches,
  });

  it("says the marker holds when it matches nothing here", async () => {
    const shape = await captureSignIn(page(0), 'role=link[name="my account" i]');
    expect(shape.marker).toEqual({ selector: 'role=link[name="my account" i]', matches: 0 });
    expect(describeSignIn(shape, "theatlantic")).toContain("which is the signed-out comparison and it holds");
  });

  /** And says so loudly when it does not, because that marker is worthless. */
  it("says the marker is worthless when it matches here too", async () => {
    const shape = await captureSignIn(page(2), 'role=link[name="my account" i]');
    const line = describeSignIn(shape, "theatlantic");
    expect(line).toContain("still matches 2 element(s) on this signed-out page");
    expect(line).toContain("wants replacing");
  });

  /** A profile with no marker gets no marker sentence, rather than a false one. */
  it("says nothing about a marker the profile does not have", async () => {
    const shape = await captureSignIn(page(0), null);
    expect(shape.marker).toBeNull();
    expect(describeSignIn(shape, "x")).not.toContain("marker");
  });
});

/**
 * And it never throws. A keep-alive that failed because its note-taking failed
 * would be a worse daemon than one that takes no notes — a wall is being raised
 * either way, and that is the part that matters.
 */
describe("a page that will not be read", () => {
  it("answers an empty shape rather than throwing", async () => {
    const shape = await captureSignIn(
      {
        url: () => "https://example.test/login",
        evaluate: async () => {
          throw new Error("Target page, context or browser has been closed");
        },
      },
      null,
    );
    expect(shape.verdict).toBe("no form on this page");
    expect(shape.raw.password_fields).toBe(0);
  });

  /** A marker count that fails leaves the shape rather than losing it. */
  it("keeps the page's shape when only the marker count fails", async () => {
    const shape = await captureSignIn(
      {
        url: () => "https://example.test/login",
        evaluate: async () => ({ ...plainForm }),
        count: async () => {
          throw new Error("bad selector");
        },
      },
      "role=link[name=x]",
    );
    expect(shape.verdict).toBe("a plain form");
    expect(shape.marker).toBeNull();
  });
});

/** The whole sentence, once, so the shape of what lands in the log is pinned. */
describe("the line the owner reads", () => {
  it("says what stood there, and that nothing was touched", async () => {
    const shape = await captureSignIn(
      {
        url: () => "https://accounts.example.test/login",
        evaluate: async () => ({ ...plainForm, bot_check: "Cloudflare Turnstile" }),
        count: async () => 0,
      },
      'a[href="/my-account/"]:visible',
    );
    const line = describeSignIn(shape, "baltimorebanner");
    expect(line).toContain("baltimorebanner hit a sign-in wall at https://accounts.example.test/login");
    expect(line).toContain("1 visible email or username field(s)");
    expect(line).toContain("1 visible password field(s)");
    expect(line).toContain("Cloudflare Turnstile on the page");
    expect(line).toContain("a bot check in the way");
    expect(line).toContain("Nothing was typed and nothing was clicked.");
  });
});

/**
 * The sign-in vocabulary, both ways.
 *
 * `pathIsFurniture` is account-link vocabulary and knows nothing about sign-in
 * URLs, so on its own it withholds `/auth/login`, `/signin` and `/session` —
 * nearly every login form action there is. A guard that withholds everything
 * guards by never speaking, which is the failure this list exists to avoid; the
 * one it must not cause is letting an identifier through.
 */
describe("which sign-in paths may be written down", () => {
  const kept = [
    "/auth/login",
    "/signin",
    "/session/new",
    "/api/v1/auth",
    "/users/sign_in",
    "/account/login",
    "/oauth/authorize",
  ];
  const withheld = [
    "/account/12345/authenticate",
    "/u/9f3a2b/login",
    "/auth/token/eyJhbGciOiJIUzI1NiJ9",
    "/session/someone@example.com",
    "/login/resume/abc-def-ghi",
  ];

  it("keeps the ordinary shapes, or the field says nothing on any page", () => {
    for (const path of kept) {
      expect(signInPathIsSafe(path), path).toBe(true);
    }
  });

  it("withholds anything carrying something that could be an identifier", () => {
    for (const path of withheld) {
      expect(signInPathIsSafe(path), path).toBe(false);
    }
  });

  /**
   * The digit rule, stated on its own because it is the half that actually
   * catches an identifier, and because `signInPathIsSafe` repeats it rather
   * than inheriting it — a repeated rule is a rule that can drift.
   */
  it("treats a digit anywhere in a segment as an identifier", () => {
    expect(signInPathIsSafe("/auth/login2")).toBe(false);
    expect(signInPathIsSafe("/auth/7/login")).toBe(false);
    // Except the two version segments the list names whole, which are matched
    // before the digit rule and are not identifiers in any API anywhere.
    expect(signInPathIsSafe("/api/v2/session")).toBe(true);
  });
});
