/**
 * TikTok's, Threads' and Nextdoor's sign-in, against a page that plays each
 * ending — the same shape as meta-sign-in.test.ts, with the one thing these
 * three add: a signed-out home page that shows no password box, so a session is
 * confirmed only by its cookie.
 *
 * No real site is touched, and no account exists for any of the three yet.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { beforeAll, describe, expect, it } from "vitest";
import { loadRecipes, recipeFor, type RecipeContext } from "../src/recipes/index.ts";
import { landing, NEXTDOOR, THREADS, TIKTOK, TYPING, type MetaSignIn } from "../src/recipes/social-sign-in.ts";

beforeAll(async () => {
  await loadRecipes();
});

const EMAIL = "fixture-user@example.test";
const PASSWORD = "fixture-xxxx-not-real";

interface Script {
  /** Does the browser already hold the session cookie? */
  cookieBefore: boolean;
  /** Where the click takes it, and does the session cookie arrive? */
  submitLandsOn: string;
  cookieAfter?: boolean;
  afterShows?: string[];
  controlText?: string;
}

function fakePage(spec: MetaSignIn, script: Script) {
  const visible = new Set<string>();
  const filled = new Map<string, string>();
  const log: string[] = [];
  let url = "about:blank";
  let clicked = 0;
  let cookie = script.cookieBefore;
  const show = (selectors: string[]) => {
    visible.clear();
    for (const s of selectors) visible.add(s);
  };
  const isVisible = (selector: string) => selector.split(",").some((s) => visible.has(s.trim()));
  const locator = (selector: string) => {
    const self = {
      first: () => self,
      waitFor: async () => {
        if (!isVisible(selector)) throw new Error("not visible");
      },
      fill: async (value: string) => {
        log.push(`fill ${selector}`);
        filled.set(selector, value);
      },
      inputValue: async () => filled.get(selector) ?? "",
      count: async () => (isVisible(selector) ? 1 : 0),
    };
    return self;
  };
  const control = {
    count: async () => 1,
    getAttribute: async () => null,
    innerText: async () => script.controlText ?? spec.page.submit!,
    focus: async () => {},
    click: async () => {
      clicked += 1;
      log.push("click");
      url = script.submitLandsOn;
      show(script.afterShows ?? []);
      cookie = script.cookieAfter ?? false;
    },
  };
  const page = {
    url: () => url,
    isClosed: () => false,
    goto: async (to: string) => {
      log.push(`goto ${to}`);
      // Home is browsable signed out: no password box either way.
      url = to;
      show(to === spec.home ? [] : [spec.page.identifier!, spec.page.password!]);
    },
    context: () => ({
      cookies: async () => (cookie ? [{ name: spec.sessionCookie!, value: "s3ss10n" }] : [{ name: "unrelated", value: "x" }]),
    }),
    locator,
    getByRole: () => control,
    waitForLoadState: async () => {},
    waitForTimeout: async () => {},
    title: async () => "",
    content: async () => "<html></html>",
    evaluate: async () => {},
  };
  return { page, log, clicks: () => clicked, filled };
}

async function run(spec: MetaSignIn, script: Script) {
  const fake = fakePage(spec, script);
  const context = {
    page: fake.page as never,
    params: {},
    secrets: { account_email: EMAIL, account_password: PASSWORD },
    classify: () => null,
    logger: { info() {}, warn() {}, debug() {}, error() {} } as never,
    step: () => {},
    focusStolen() {},
    stepTimeoutMs: 1_000,
  } as unknown as RecipeContext;
  const result = await recipeFor(spec.page.recipe)!.run(context);
  expect(JSON.stringify(result)).not.toContain(PASSWORD);
  expect(JSON.stringify(result)).not.toContain(EMAIL);
  return { result, ...fake };
}

describe("which recipes type", () => {
  it("is Facebook, Instagram, TikTok, Threads and Nextdoor — and not X, FamilySearch or ResearchGate", () => {
    expect([...TYPING.keys()].sort()).toEqual(["facebook", "instagram", "nextdoor", "threads", "tiktok"]);
  });
});

describe.each([
  ["tiktok", TIKTOK, "https://www.tiktok.com/login/2sv/abc"],
  ["threads", THREADS, "https://www.threads.com/challenge/AXH1/"],
  ["nextdoor", NEXTDOOR, "https://nextdoor.com/login/verify/"],
] as const)("%s", (_name, spec, challengeUrl) => {
  it("names a session cookie, because its signed-out home shows no password box", () => {
    expect(spec.sessionCookie).toBeTruthy();
  });

  /** The case the cookie is for: without it, a browsable signed-out home would read as signed in. */
  it("does not take a signed-out home for a session: no cookie, so it signs in", async () => {
    const { result, clicks, filled } = await run(spec, { cookieBefore: false, submitLandsOn: spec.home, cookieAfter: true });
    expect(result).toMatchObject({ ok: true });
    expect(clicks()).toBe(1);
    expect([...filled.entries()]).toEqual([
      [spec.page.identifier, EMAIL],
      [spec.page.password, PASSWORD],
    ]);
  });

  it("does nothing when the session cookie is there and home asks for nothing", async () => {
    const { result, clicks, filled } = await run(spec, { cookieBefore: true, submitLandsOn: spec.home });
    expect(result).toMatchObject({ ok: true });
    expect(clicks()).toBe(0);
    expect(filled.size).toBe(0);
  });

  it("hands over when home loads after the submit but no session cookie arrived, and does not try again", async () => {
    const { result, clicks } = await run(spec, { cookieBefore: false, submitLandsOn: spec.home, cookieAfter: false });
    expect(result).toMatchObject({ ok: false, reason: "login_required", step: "answer" });
    expect(JSON.stringify(result)).toMatch(/home still asks to sign in/);
    expect(clicks()).toBe(1);
  });

  it("hands a verification step to the owner, with where it landed", async () => {
    expect(landing(spec, challengeUrl)).toBe("challenge");
    const { result, clicks } = await run(spec, { cookieBefore: false, submitLandsOn: challengeUrl });
    expect(result).toMatchObject({ ok: false, reason: "login_required", step: "answer" });
    expect(JSON.stringify(result)).toContain(challengeUrl);
    expect(clicks()).toBe(1);
  });

  it("hands a code, device or phone step to the owner", async () => {
    const { result } = await run(spec, {
      cookieBefore: false,
      submitLandsOn: `${spec.home}some/step/`,
      afterShows: ['input[autocomplete="one-time-code"]'],
    });
    expect(result).toMatchObject({ ok: false, reason: "login_required" });
    expect(JSON.stringify(result)).toMatch(/code, a device or a phone/);
  });

  it("hands the sign-in page coming back to the owner", async () => {
    const back = spec.page.requested.replace(/\/?$/, "/") + "?error=1";
    expect(landing(spec, back)).toBe("sign-in");
    const { result, clicks } = await run(spec, { cookieBefore: false, submitLandsOn: back, afterShows: [spec.page.password!] });
    expect(result).toMatchObject({ ok: false, reason: "login_required" });
    expect(clicks()).toBe(1);
  });

  it.each(["Continue with Instagram", "Continue with Google", "Log in with phone", "Sign in with Apple"])(
    "never presses a control that says %s, and types nothing when that is the one found",
    async (text) => {
      const { result, clicks, filled } = await run(spec, { cookieBefore: false, submitLandsOn: spec.home, controlText: text });
      expect(result).toMatchObject({ ok: false, reason: "login_required", step: "sign-in" });
      expect(JSON.stringify(result)).toMatch(/is never pressed/);
      expect(clicks()).toBe(0);
      expect(filled.size).toBe(0);
    },
  );
});

/** X stays a skeleton; this is the measurement that keeps it one (3 October 2026). */
describe("x, measured and not typing", () => {
  const html = () => readFileSync("test/fixtures/tier2-login/x.html", "utf8");
  const doc = () => new JSDOM(html()).window.document;

  it("is not among the recipes that type", () => {
    expect(TYPING.has("x")).toBe(false);
  });

  it("has one form with both boxes and no submit control at all", () => {
    const forms = [...doc().forms].filter((f) => f.querySelector('input[name="username_or_email"]'));
    expect(forms).toHaveLength(1);
    const form = forms[0]!;
    expect(form.querySelectorAll('input[name="username_or_email"]')).toHaveLength(1);
    expect(form.querySelectorAll('input[name="password"][type="password"]')).toHaveLength(1);
    // Its buttons are all type="button": none submits the form.
    expect(form.querySelectorAll('input[type="submit"], input[type="image"]')).toHaveLength(0);
    const buttons = [...form.querySelectorAll("button")];
    expect(buttons.map((b) => b.getAttribute("type"))).toEqual(buttons.map(() => "button"));
    const labels = buttons.map((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").replace(/\s+/g, " ").trim());
    expect(labels.filter((l) => /phone/i.test(l))).toHaveLength(1);
    expect(labels.filter((l) => /apple/i.test(l))).toHaveLength(1);
  });

  it("says Continue only in text that no control holds", () => {
    const continues = [...doc().querySelectorAll("p")].filter((p) => (p.textContent ?? "").trim() === "Continue");
    expect(continues.length).toBeGreaterThan(0);
    for (const text of continues) {
      expect(text.closest('button, a[href], [role="button"], [role="link"]')).toBeNull();
      // The only ancestor with a tabindex is the dialog itself, at -1: not a control.
      let node = text.parentElement;
      while (node) {
        if (node.hasAttribute("tabindex")) expect(Number(node.getAttribute("tabindex"))).toBeLessThan(0);
        node = node.parentElement;
      }
    }
  });

  it("offers Google's and Apple's sign-ins beside it", () => {
    expect(html()).toMatch(/Continue with Google/);
    expect(html()).toMatch(/Continue with Apple/);
  });
});

describe("what is not measured yet", () => {
  it.each([TIKTOK, THREADS, NEXTDOOR])("is marked unmeasured in $page.recipe's note, cookie by name", (spec) => {
    expect(spec.page.note).toMatch(/Unmeasured until the first live run/);
    expect(spec.page.note).toContain(`\`${spec.sessionCookie}\``);
  });
});
