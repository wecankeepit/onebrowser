/**
 * The Tier 2 sign-in recipes: the page half, held to the captured pages, and
 * the promise that until a recipe is verified it submits nothing.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { beforeAll, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { loadRecipes, recipeFor } from "../src/recipes/index.ts";
import { LOGIN_PAGES, TYPING } from "../src/recipes/social-sign-in.ts";
import { expectNoVisitor } from "./people-fixtures.ts";

beforeAll(async () => {
  await loadRecipes();
});

const DIR = "test/fixtures/tier2-login";
const EXAMPLE = parseConfig(readFileSync("config/profiles.example.yaml", "utf8"));
const measured = LOGIN_PAGES.filter((page) => page.fixture !== null);
const doc = (file: string) => new JSDOM(readFileSync(`${DIR}/${file}`, "utf8")).window.document;
const siteOf = (host: string) => host.split(".").slice(-2).join(".");
/** sign_in and domains live on the subscription branch of a resolved profile. */
const subs = (profile: unknown) =>
  profile as { id: string; sign_in?: { recipe: string } | null; domains: string[] };

describe("each login page, as captured", () => {
  for (const page of measured) {
    it(`${page.recipe}: one identifier box and one password box, where the recipe says`, () => {
      const d = doc(page.fixture!);
      expect(d.querySelectorAll(page.identifier!).length, page.identifier!).toBe(1);
      expect(d.querySelectorAll(page.password!).length, page.password!).toBe(1);
      expect(d.querySelector(page.password!)!.getAttribute("type")).toBe("password");
      // The two boxes are in the same form: Nextdoor's second form is a pixel.
      expect(d.querySelector(page.identifier!)!.closest("form")).toBe(d.querySelector(page.password!)!.closest("form"));
    });

    if (page.submit !== null) {
      it(`${page.recipe}: one control labelled exactly "${page.submit}"`, () => {
        const labels = [...doc(page.fixture!).querySelectorAll('button, [role="button"], input[type="submit"]')].map(
          (el) => (el.getAttribute("aria-label") ?? (el as HTMLInputElement).value ?? el.textContent ?? "").replace(/\s+/g, " ").trim()
            || (el.textContent ?? "").replace(/\s+/g, " ").trim(),
        );
        expect(labels.filter((label) => label === page.submit)).toHaveLength(1);
      });
    }

    it(`${page.recipe}: carries nobody who made the capture`, () => {
      expectNoVisitor(readFileSync(`${DIR}/${page.fixture}`, "utf8"), siteOf(new URL(page.landed).hostname));
    });
  }

  it("records X's submit as no control at all, measured, rather than guessing one", () => {
    const x = LOGIN_PAGES.find((page) => page.recipe === "x")!;
    expect(x.submit).toBeNull();
    expect(x.note).toMatch(/accessibility tree/);
  });

  /** ResearchGate, ruled by hand: nothing in .env, and a recipe that never types whatever it is given. */
  it("keeps ResearchGate by hand: no secrets on the profile, none asked for by the recipe", () => {
    const profile = EXAMPLE.profiles.find((p) => p.id === "social-researchgate")! as unknown as { secrets?: Record<string, unknown> };
    expect(Object.keys(profile.secrets ?? {})).toEqual([]);
    expect(recipeFor("researchgate")!.requiredSecrets ?? []).toEqual([]);
  });

  it("records ResearchGate as unmeasured, with why", () => {
    const page = LOGIN_PAGES.find((p) => p.recipe === "researchgate")!;
    expect(page.fixture).toBeNull();
    expect(page.note).toMatch(/Cloudflare interstitial/);
  });
});

describe("the recipes and the config agree", () => {
  it("gives every Tier 2 profile node2bio named, shipped off and never granted a session", () => {
    const ids = EXAMPLE.profiles.map((p) => p.id);
    for (const page of LOGIN_PAGES) {
      expect(ids, page.profile).toContain(page.profile);
      const profile = subs(EXAMPLE.profiles.find((p) => p.id === page.profile)!) as ReturnType<typeof subs> & {
        enabled: boolean;
        grant_sessions: boolean;
      };
      expect(profile.enabled, page.profile).toBe(false);
      expect(profile.grant_sessions, page.profile).toBe(false);
      expect(profile.sign_in?.recipe, page.profile).toBe(page.recipe);
    }
  });

  it("names a recipe that exists for every profile's sign_in", () => {
    for (const profile of EXAMPLE.profiles.map(subs)) {
      if (profile.sign_in) expect(recipeFor(profile.sign_in.recipe), profile.id).toBeDefined();
    }
  });

  /**
   * The seam a redirect opens: the page a recipe signs in on must be a host its
   * profile claims, or the sign-in runs on a profile that cannot reach it.
   * threads.net redirected to threads.com and FamilySearch signs in on a
   * subdomain; both are held here.
   */
  it("claims the host each login page actually landed on", () => {
    for (const page of LOGIN_PAGES) {
      const profile = subs(EXAMPLE.profiles.find((p) => p.id === page.profile)!);
      expect(profile.domains, page.profile).toContain(siteOf(new URL(page.landed).hostname));
    }
  });
});

describe("a recipe that has not been verified", () => {
  /**
   * The promise: nothing is typed, nothing is submitted. The page is a proxy
   * that fails the test if the recipe touches it at all.
   */
  for (const page of LOGIN_PAGES.filter((p) => !TYPING.has(p.recipe))) {
    it(`${page.recipe}: touches no page, and asks the owner`, async () => {
      const untouchable = new Proxy({}, {
        get(_, key) {
          throw new Error(`the ${page.recipe} skeleton used page.${String(key)}`);
        },
      });
      const steps: string[] = [];
      const result = await recipeFor(page.recipe)!.run({
        page: untouchable as never,
        params: {},
        secrets: { account_email: "xxxxr-typed@example.test", account_password: "xxxxr-typed" },
        classify: () => null,
        logger: { info() {}, warn() {}, debug() {}, error() {} } as never,
        step: (name) => steps.push(name),
        focusStolen() {},
        stepTimeoutMs: 1_000,
      });
      expect(result).toMatchObject({ ok: false, reason: "login_required", step: page.byHand ? "by hand" : "not verified" });
      expect(JSON.stringify(result)).not.toContain("xxxxr-typed");
    });
  }
});
