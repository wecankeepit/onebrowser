/**
 * Facebook's and Instagram's sign-in, against a page that plays each ending.
 *
 * No real site is touched: the page is a script. What is pinned is the shape
 * of the run — one attempt, the two secrets and nothing else, every ending
 * that is not a confirmed session handed to the owner with where it landed,
 * and Instagram's "Log in with Facebook" never pressed.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { loadRecipes, recipeFor, type RecipeContext } from "../src/recipes/index.ts";
import { FACEBOOK, INSTAGRAM, landing, type MetaSignIn } from "../src/recipes/social-sign-in.ts";

beforeAll(async () => {
  await loadRecipes();
});

const EMAIL = "fixture-user@example.test";
const PASSWORD = "fixture-xxxx-not-real";

interface Script {
  /** Where home lands before the run signs in. */
  homeLandsOn: string;
  /** Is a password box on the page home landed on? */
  homeShowsSignIn: boolean;
  /** Where the click takes it, and what that page shows. */
  submitLandsOn: string;
  afterShows?: string[];
  /** Where home lands once signed in, if the run goes back to check. */
  homeAfter?: string;
  homeAfterShowsSignIn?: boolean;
  /** The control: how many are named exactly, and what it says. */
  controls?: number;
  controlText?: string;
  captchaAfter?: boolean;
  /** A redirect that lands this many page-milliseconds after the click. */
  redirect?: { afterMs: number; to: string };
  stepTimeoutMs?: number;
}

function fakePage(spec: MetaSignIn, script: Script) {
  const visible = new Set<string>();
  const filled = new Map<string, string>();
  const log: string[] = [];
  let url = "about:blank";
  let clicked = 0;
  let signedIn = false;
  let clock = 0;
  let clickedAt = -1;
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
    count: async () => script.controls ?? 1,
    getAttribute: async () => null,
    innerText: async () => script.controlText ?? spec.page.submit!,
    focus: async () => {},
    click: async () => {
      clicked += 1;
      clickedAt = clock;
      log.push("click");
      url = script.submitLandsOn;
      show(script.afterShows ?? []);
      signedIn = true;
    },
  };
  const page = {
    url: () => url,
    isClosed: () => false,
    goto: async (to: string) => {
      log.push(`goto ${to}`);
      if (to === spec.home) {
        url = signedIn && script.homeAfter ? script.homeAfter : script.homeLandsOn;
        const asking = signedIn ? (script.homeAfterShowsSignIn ?? false) : script.homeShowsSignIn;
        show(asking ? [spec.page.identifier!, spec.page.password!] : []);
      } else {
        url = to;
        show([spec.page.identifier!, spec.page.password!]);
      }
    },
    locator,
    getByRole: () => control,
    waitForLoadState: async () => {},
    waitForTimeout: async (ms: number) => {
      clock += ms;
      if (script.redirect && clickedAt >= 0 && clock - clickedAt >= script.redirect.afterMs && url !== script.redirect.to) {
        url = script.redirect.to;
        show(script.afterShows ?? []);
      }
    },
    title: async () => "",
    content: async () => (script.captchaAfter && clicked ? "<div class='g-recaptcha'></div>" : "<html></html>"),
    evaluate: async () => {},
  };
  return { page, log, clicks: () => clicked, filled };
}

async function run(spec: MetaSignIn, script: Script) {
  const fake = fakePage(spec, script);
  const steps: string[] = [];
  const context = {
    page: fake.page as never,
    params: {},
    secrets: { account_email: EMAIL, account_password: PASSWORD },
    classify: (snapshot: { html: string }) =>
      snapshot.html.includes("g-recaptcha") ? ({ kind: "captcha", reason: "recaptcha" } as never) : null,
    logger: { info() {}, warn() {}, debug() {}, error() {} } as never,
    step: (name: string) => steps.push(name),
    focusStolen() {},
    stepTimeoutMs: script.stepTimeoutMs ?? 1_000,
  } as unknown as RecipeContext;
  const result = await recipeFor(spec.page.recipe)!.run(context);
  // Whatever happened, no secret is in what the run says.
  expect(JSON.stringify(result)).not.toContain(PASSWORD);
  expect(JSON.stringify(result)).not.toContain(EMAIL);
  return { result, steps, ...fake };
}

const FB_LOGIN = "https://www.facebook.com/login/";
const IG_LOGIN = "https://www.instagram.com/accounts/login/";

describe.each([
  ["facebook", FACEBOOK, FB_LOGIN, "https://www.facebook.com/checkpoint/1501092823525282/"],
  ["instagram", INSTAGRAM, IG_LOGIN, "https://www.instagram.com/challenge/AXH1/"],
] as const)("%s", (_name, spec, login, challengeUrl) => {
  it("does nothing when the session was not lapsed after all", async () => {
    const { result, clicks, filled } = await run(spec, { homeLandsOn: spec.home, homeShowsSignIn: false, submitLandsOn: spec.home });
    expect(result).toMatchObject({ ok: true });
    expect(clicks()).toBe(0);
    expect(filled.size).toBe(0);
  });

  it("fills the two measured fields with the two secrets, clicks once, and checks home", async () => {
    const { result, clicks, filled, log } = await run(spec, {
      homeLandsOn: login,
      homeShowsSignIn: true,
      submitLandsOn: spec.home,
      homeAfter: spec.home,
    });
    expect(result).toMatchObject({ ok: true });
    expect(clicks()).toBe(1);
    expect([...filled.entries()]).toEqual([
      [spec.page.identifier, EMAIL],
      [spec.page.password, PASSWORD],
    ]);
    // Both fields before the click, and nothing typed after it.
    expect(log.indexOf("click")).toBeGreaterThan(log.lastIndexOf(`fill ${spec.page.password}`));
    expect(log.slice(log.indexOf("click")).some((l) => l.startsWith("fill"))).toBe(false);
  });

  it("hands a checkpoint or challenge to the owner, with where it landed, and does not try again", async () => {
    const { result, clicks } = await run(spec, { homeLandsOn: login, homeShowsSignIn: true, submitLandsOn: challengeUrl });
    expect(result).toMatchObject({ ok: false, reason: "login_required", step: "answer" });
    expect(JSON.stringify(result)).toContain(challengeUrl);
    expect(clicks()).toBe(1);
  });

  it("hands a code, device or phone step to the owner", async () => {
    const { result } = await run(spec, {
      homeLandsOn: login,
      homeShowsSignIn: true,
      submitLandsOn: `${spec.home}some/step/`,
      afterShows: ['input[autocomplete="one-time-code"]'],
    });
    expect(result).toMatchObject({ ok: false, reason: "login_required" });
    expect(JSON.stringify(result)).toMatch(/code, a device or a phone/);
  });

  it("hands a CAPTCHA to the owner rather than answering it", async () => {
    const { result } = await run(spec, {
      homeLandsOn: login,
      homeShowsSignIn: true,
      submitLandsOn: `${spec.home}x/`,
      captchaAfter: true,
    });
    expect(result).toMatchObject({ ok: false, reason: "login_required" });
    expect(JSON.stringify(result)).toContain("captcha");
  });

  it("hands the sign-in page coming back to the owner: a rejected password, or something unknown", async () => {
    const { result, clicks } = await run(spec, {
      homeLandsOn: login,
      homeShowsSignIn: true,
      submitLandsOn: `${login}?error=1`,
      afterShows: [spec.page.identifier!, spec.page.password!],
    });
    expect(result).toMatchObject({ ok: false, reason: "login_required" });
    expect(JSON.stringify(result)).toMatch(/sign-in page came back/);
    expect(clicks()).toBe(1);
  });

  it("does not call it signed in when home still asks", async () => {
    const { result } = await run(spec, {
      homeLandsOn: login,
      homeShowsSignIn: true,
      submitLandsOn: `${spec.home}somewhere/`,
      homeAfter: login,
      homeAfterShowsSignIn: true,
    });
    expect(result).toMatchObject({ ok: false, reason: "login_required" });
  });

  it("presses nothing when the named control is not exactly one", async () => {
    const { result, clicks, filled } = await run(spec, {
      homeLandsOn: login,
      homeShowsSignIn: true,
      submitLandsOn: spec.home,
      controls: 2,
    });
    expect(result).toMatchObject({ ok: false, reason: "login_required", step: "sign-in" });
    expect(clicks()).toBe(0);
    expect(filled.size).toBe(0);
  });
});

describe("a submission that answers through a redirect", () => {
  /**
   * The first live Facebook run: the click landed on /login/ and, a moment
   * later, Facebook moved it to /two_step_verification/. Read two seconds in,
   * that was reported as "the sign-in page came back". The landing is judged
   * where it comes to rest.
   */
  it("waits for the redirect and names the verification step, not a returned sign-in page", async () => {
    const { result } = await run(FACEBOOK, {
      homeLandsOn: FB_LOGIN,
      homeShowsSignIn: true,
      submitLandsOn: `${FB_LOGIN}?attempt=1`,
      afterShows: [FACEBOOK.page.identifier!, FACEBOOK.page.password!],
      redirect: { afterMs: 3_000, to: "https://www.facebook.com/two_step_verification/authentication/?encrypted_context=x" },
      stepTimeoutMs: 15_000,
    });
    expect(result).toMatchObject({ ok: false, reason: "login_required", step: "answer" });
    expect(JSON.stringify(result)).toContain("/two_step_verification/authentication/");
    expect(JSON.stringify(result)).not.toMatch(/sign-in page came back/);
  });

  it("still calls a sign-in page that stays put a sign-in page that came back, after the wait", async () => {
    const { result } = await run(FACEBOOK, {
      homeLandsOn: FB_LOGIN,
      homeShowsSignIn: true,
      submitLandsOn: `${FB_LOGIN}?attempt=1`,
      afterShows: [FACEBOOK.page.identifier!, FACEBOOK.page.password!],
      stepTimeoutMs: 15_000,
    });
    expect(JSON.stringify(result)).toMatch(/sign-in page came back/);
  });
});

describe("Instagram's other button", () => {
  it("is never pressed: a control that mentions Facebook is refused before anything is typed", async () => {
    const { result, clicks, filled } = await run(INSTAGRAM, {
      homeLandsOn: IG_LOGIN,
      homeShowsSignIn: true,
      submitLandsOn: INSTAGRAM.home,
      controlText: "Log in with Facebook",
    });
    expect(result).toMatchObject({ ok: false, reason: "login_required" });
    expect(JSON.stringify(result)).toMatch(/mentions Facebook/);
    expect(clicks()).toBe(0);
    expect(filled.size).toBe(0);
  });

  it("counts the 'save your login info' page as signed in, and presses nothing on it", async () => {
    const { result, clicks } = await run(INSTAGRAM, {
      homeLandsOn: IG_LOGIN,
      homeShowsSignIn: true,
      submitLandsOn: "https://www.instagram.com/accounts/onetap/?next=%2F",
      homeAfter: INSTAGRAM.home,
    });
    expect(result).toMatchObject({ ok: true });
    expect(clicks()).toBe(1);
  });
});

describe("where a URL leaves a sign-in", () => {
  it.each([
    [FACEBOOK, "https://www.facebook.com/checkpoint/123/", "challenge"],
    [FACEBOOK, "https://www.facebook.com/two_step_verification/two_factor/", "challenge"],
    [FACEBOOK, "https://www.facebook.com/login/?privacy_mutation_token=x", "sign-in"],
    [FACEBOOK, "https://www.facebook.com/login/save-device/", "after-sign-in"],
    [FACEBOOK, "https://www.facebook.com/", "elsewhere"],
    [INSTAGRAM, "https://www.instagram.com/challenge/AXH1/", "challenge"],
    [INSTAGRAM, "https://www.instagram.com/accounts/login/two_factor?next=%2F", "challenge"],
    [INSTAGRAM, "https://www.instagram.com/accounts/login/", "sign-in"],
    [INSTAGRAM, "https://www.instagram.com/accounts/onetap/?next=%2F", "after-sign-in"],
    [INSTAGRAM, "https://www.instagram.com/", "elsewhere"],
  ] as const)("%#: %s is %s", (spec, url, expected) => {
    expect(landing(spec, url)).toBe(expected);
  });
});

describe("what a recipe is, for re-arming", () => {
  /** A change in a recipe's file is not a change of version: only a raised number re-arms a failed sign-in. */
  it("is its name and the version its writer gave it, the same whatever the file holds", async () => {
    const { recipeFor, recipeIdentity, registerRecipe } = await import("../src/recipes/index.ts");
    for (const name of ["facebook", "instagram", "linkedin"]) expect(recipeIdentity(name)).toBe(`${name}@${recipeFor(name)!.version ?? 1}`);
    expect(recipeIdentity("nobody")).toBeNull();
    const was = recipeFor("linkedin")!;
    registerRecipe({ ...was, version: (was.version ?? 1) + 1 });
    expect(recipeIdentity("linkedin")).toBe(`linkedin@${(was.version ?? 1) + 1}`);
    registerRecipe(was);
  });
});
