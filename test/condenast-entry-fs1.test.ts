/**
 * Card FS1 (23 December 2026): wired's first sign-in without the owner's hand. Measured that day on the mini's own `wired` profile (nothing typed): the
 * home page stays, and the site's own sign-in link (`/auth/initiate?redirectURL=%2F&source=VERSO_NAVIGATION`) lands on Condé Nast's select-account
 * page with its one "Continue with same account" button. So the recipe goes to that link's address once and presses that button once; the password
 * form is only the fall-through where that page does not come and both secrets are named.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import type { RecipeContext } from "../src/recipes/index.ts";

const formRuns: unknown[] = [];
vi.mock("../src/recipes/password-form.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/recipes/password-form.ts")>();
  return { ...actual, passwordFormSignIn: (spec: unknown) => ({ name: "x", run: async () => { formRuns.push(spec); return { ok: true as const, detail: "the form ran" }; } }) };
});
const { condeNastContinue, WIRED } = await import("../src/recipes/condenast.ts");
const { sameSiteAddress, passwordFormSignIn: realFormRecipe } = await vi.importActual<typeof import("../src/recipes/password-form.ts")>("../src/recipes/password-form.ts");

const HOME = "https://www.wired.com/";
const LINK = "/auth/initiate?redirectURL=%2F&source=VERSO_NAVIGATION";
const SELECT = "https://id.condenast.com/interaction/abc/select-account?scope=openid";

interface Site {
  /** What the sign-in link's href says on the home page; null for no link. */
  link: string | null;
  /** Where the link's address leads. */
  entry: "select" | "stays" | "form";
  /** Whether pressing the button signs the site in. */
  takes: boolean;
  /** What the home page itself does: stay (the default), send the visit to select-account, or show a password box. */
  home?: "stays" | "select" | "password";
}

function fake(site: Site) {
  const log = { goto: [] as string[], clicks: 0, fills: 0 };
  let url = "about:blank";
  let signedIn = false;
  const onSelect = () => url.startsWith("https://id.condenast.com/interaction/");
  const atHome = () => url.startsWith("https://www.wired.com/") && !url.includes("/auth/initiate");
  const locator = (sel: string) => {
    const self: any = {
      first: () => self,
      filter: () => self,
      count: async () => {
        if (/password/i.test(sel)) return site.home === "password" && atHome() ? 1 : 0;
        if (sel.startsWith("a[href^=")) return atHome() && site.link ? 1 : 0;
        if (sel.includes("account/profile")) return atHome() && signedIn ? 1 : 0;
        return 0;
      },
      getAttribute: async () => (atHome() ? site.link : null),
      waitFor: async () => {
        if (!(atHome() && signedIn)) throw new Error("timeout");
      },
    };
    return self;
  };
  const button = {
    count: async () => (onSelect() ? 1 : 0),
    getAttribute: async () => "",
    innerText: async () => "Continue with same account",
    click: async () => {
      log.clicks++;
      if (site.takes) signedIn = true;
      url = HOME;
    },
  };
  const page: any = {
    isClosed: () => false,
    goto: async (to: string) => {
      log.goto.push(to);
      if (to === HOME && site.home === "select" && log.goto.length === 1) {
        url = SELECT;
        return null;
      }
      url = to.includes("/auth/initiate") ? (site.entry === "select" ? SELECT : site.entry === "form" ? "https://id.condenast.com/interaction/abc/login" : HOME) : to;
      if (site.entry === "form" && to.includes("/auth/initiate")) url = "https://id.condenast.com/login/form";
      return null;
    },
    url: () => url,
    waitForURL: async (predicate: (u: URL) => boolean) => {
      if (!predicate(new URL(url))) throw new Error("timeout");
    },
    waitForLoadState: async () => {},
    title: async () => (onSelect() ? "Select an account" : "WIRED"),
    content: async () => "",
    locator,
    getByRole: () => button,
  };
  return { page, log };
}

function context(page: unknown, over: Partial<RecipeContext> = {}) {
  return { page, params: {}, secrets: {}, classify: () => null, logger: pino({ level: "silent" }), step: () => {}, focusStolen: () => {}, stepTimeoutMs: 50, ...over } as unknown as RecipeContext;
}

beforeEach(() => {
  formRuns.length = 0;
});

describe("wired's home stays: its own sign-in link is the way to the select-account page", () => {
  it("goes to the link's address once, presses the one button once, confirms on the site's own page, and types nothing", async () => {
    const { page, log } = fake({ link: LINK, entry: "select", takes: true });
    const steps: string[] = [];
    const result = await condeNastContinue().run(context(page, { step: (name: string) => steps.push(name) }));
    expect(result).toMatchObject({ ok: true });
    expect((result as { detail: string }).detail).toContain("shows a[href=\"/account/profile\"]:visible");
    expect(log.goto).toEqual([HOME, "https://www.wired.com/auth/initiate?redirectURL=%2F&source=VERSO_NAVIGATION", HOME]);
    expect(log.clicks).toBe(1);
    expect(log.fills).toBe(0);
    expect(steps).toEqual(["check", "entry", "select-account", "answer"]);
    expect(formRuns).toEqual([]);
  });

  it("does not call a press that the site did not take a sign-in: the marker is not on the home page after it", async () => {
    const { page, log } = fake({ link: LINK, entry: "select", takes: false });
    const result = await condeNastContinue().run(context(page));
    expect(result).toMatchObject({ ok: false, reason: "login_required", step: "answer", detail: expect.stringMatching(/shows no a\[href="\/account\/profile"\]:visible, so the site did not take it/) });
    expect(log.clicks).toBe(1);
  });

  it("a home that itself sends the visit to select-account is pressed there, with no entry", async () => {
    const { page, log } = fake({ link: LINK, entry: "select", takes: true, home: "select" });
    const result = await condeNastContinue().run(context(page));
    expect(result).toMatchObject({ ok: true });
    expect(log.goto[0]).toBe(HOME);
    expect(log.goto).not.toContain("https://www.wired.com/auth/initiate?redirectURL=%2F&source=VERSO_NAVIGATION");
    expect(log.clicks).toBe(1);
  });

  it("a home that already asks for a password is handed over, and no link is followed", async () => {
    const { page, log } = fake({ link: LINK, entry: "select", takes: true, home: "password" });
    const result = await condeNastContinue().run(context(page));
    expect(result).toMatchObject({ ok: false, reason: "login_required", step: "check", detail: expect.stringContaining("asked for a password") });
    expect(log.goto).toEqual([HOME]);
  });

  it("with no sign-in link on the page it hands over as before, having pressed and gone to nothing", async () => {
    const { page, log } = fake({ link: null, entry: "select", takes: true });
    const result = await condeNastContinue().run(context(page));
    expect(result).toMatchObject({ ok: false, reason: "login_required", step: "check", detail: expect.stringMatching(/stayed at www\.wired\.com\/.*nothing was pressed/) });
    expect(log.goto).toEqual([HOME]);
    expect(log.clicks).toBe(0);
  });

  it("goes only to an address on the site itself: a link to anywhere else is not followed", async () => {
    const { page, log } = fake({ link: "https://evil.example/auth/initiate", entry: "select", takes: true });
    const result = await condeNastContinue().run(context(page));
    expect(result).toMatchObject({ ok: false, reason: "login_required" });
    expect(log.goto).toEqual([HOME]);
    expect(log.clicks).toBe(0);
  });

  it("is for the home it was written for: another home (a profile's param) enters by no link unless it names one", async () => {
    const { page, log } = fake({ link: LINK, entry: "select", takes: true });
    const result = await condeNastContinue().run(context(page, { params: { home: "https://www.wired.com/" } }));
    expect(result).toMatchObject({ ok: false, step: "check" });
    expect(log.goto).toEqual([HOME]);
    const named = fake({ link: LINK, entry: "select", takes: true });
    const second = await condeNastContinue().run(context(named.page, { params: { home: HOME, signin_link: 'a[href^="/auth/initiate"]' } }));
    expect(second).toMatchObject({ ok: true });
    expect(named.log.clicks).toBe(1);
  });
});

describe("where the link does not lead to the select-account page: the password form, only with both names and a marker", () => {
  it("falls through to the form with the site's link, its marker and the invisible badge allowed, when both names are there", async () => {
    const { page, log } = fake({ link: LINK, entry: "form", takes: false });
    const result = await condeNastContinue().run(context(page, { secrets: { account_email: "a@b.example", account_password: "pw" } }));
    expect(result).toEqual({ ok: true, detail: "the form ran" });
    expect(log.clicks).toBe(0);
    expect(formRuns).toEqual([
      expect.objectContaining({ home: HOME, signInLink: WIRED.signInLink, signedInSelector: WIRED.signedIn, invisibleRecaptcha: true, name: "condenast" }),
    ]);
  });

  it("hands over where either name is missing, or no marker is known", async () => {
    for (const secrets of [{}, { account_email: "a@b.example" }, { account_password: "pw" }] as Record<string, string>[]) {
      const { page } = fake({ link: LINK, entry: "form", takes: false });
      const result = await condeNastContinue().run(context(page, { secrets }));
      expect(result, JSON.stringify(Object.keys(secrets))).toMatchObject({ ok: false, reason: "login_required" });
    }
    const { page } = fake({ link: LINK, entry: "form", takes: false });
    const noMarker = await condeNastContinue({ ...WIRED, signedIn: undefined }).run(context(page, { secrets: { account_email: "a@b.example", account_password: "pw" } }));
    expect(noMarker).toMatchObject({ ok: false, reason: "login_required" });
    expect(formRuns).toEqual([]);
  });

  it("is not reached when the select-account page comes", async () => {
    const { page } = fake({ link: LINK, entry: "select", takes: true });
    await condeNastContinue().run(context(page, { secrets: { account_email: "a@b.example", account_password: "pw" } }));
    expect(formRuns).toEqual([]);
  });

  it("the recipe names both secrets as optional, so a profile without them still runs the press", () => {
    expect(condeNastContinue().optionalSecrets).toEqual(["account_email", "account_password"]);
    expect(condeNastContinue().requiredSecrets).toBeUndefined();
  });
});

describe("password-form's sign-in link", () => {
  it("accepts an address on the site, from a path or a full address, and nothing else", () => {
    expect(sameSiteAddress("/auth/initiate?x=1", HOME, HOME)).toBe("https://www.wired.com/auth/initiate?x=1");
    expect(sameSiteAddress("https://www.wired.com/a", HOME, HOME)).toBe("https://www.wired.com/a");
    expect(sameSiteAddress("https://id.condenast.com/x", HOME, HOME)).toBeNull();
    expect(sameSiteAddress("javascript:alert(1)", HOME, HOME)).toBeNull();
    expect(sameSiteAddress("http://[bad", HOME, HOME)).toBeNull();
  });

  describe("the form step", () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ["Date"] }));
    afterEach(() => vi.useRealTimers());
    it("goes to nothing and hands over where the page shows no such link", async () => {
      const goto: string[] = [];
      const page: any = {
        isClosed: () => false,
        goto: async (to: string) => void goto.push(to),
        url: () => HOME,
        evaluate: async () => [],
        waitForTimeout: async (ms: number) => void vi.setSystemTime(Date.now() + ms),
        locator: () => ({ first: () => ({ getAttribute: async () => null }), count: async () => 0 }),
      };
      const result = await realFormRecipe({ name: "x", site: "Condé Nast", home: HOME, signIn: HOME, signInLink: "a.signin", signedIn: /(?!)/, signedInSelector: "a.me" }).run(
        context(page, { secrets: { account_email: "a@b.example", account_password: "pw" } }),
      );
      expect(result).toMatchObject({ ok: false, reason: "login_required", step: "form", detail: expect.stringContaining("shows no sign-in link (a.signin)") });
      expect(goto).toEqual([HOME]);
    });
  });
});
