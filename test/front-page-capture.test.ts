/**
 * M30 (b) without a browser: the Node half of a capture — redaction, the cap
 * at a link boundary — and the runner's outcomes, with §4.8's read and the
 * registry faked. The in-page half is front-page-extract.e2e.test.ts.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CUT_MARKER, finishCapture, FURNITURE, FURNITURE_HOSTS, mergeExtracted, scrubEmails, type Extracted } from "../src/front-page/extract.ts";
import { backgroundText } from "../src/front-page/model.ts";
import { captureSource, outcomeOf, ownDomains } from "../src/front-page/capture.ts";
import { FrontPageFiles } from "../src/front-page/files.ts";
import type { FrontPageConfig } from "../src/config/schema.ts";
import type { Registry } from "../src/registry/index.ts";

const extracted = (text: string, n = 3): Extracted => ({
  title: "The Daily Example",
  finalUrl: "https://www.example.test/",
  text,
  links: Array.from({ length: n }, (_, i) => ({ n: i + 1, url: `https://www.example.test/2026/10/04/story-${i + 1}`, text: `Story ${i + 1}` })),
});

describe("finishing a capture", () => {
  it("redacts every occurrence, in any case, in the text and in the links' words", () => {
    const out = finishCapture(
      { ...extracted("Hi, Ada Testperson. ⟦1⟧ Story 1 — ada testperson recommends"), links: [{ n: 1, url: "https://x.test/a-b-c", text: "For ADA TESTPERSON" }] },
      ["Ada Testperson"],
      10_000,
    );
    expect(out.text).toBe("Hi, [reader]. ⟦1⟧ Story 1 — [reader] recommends");
    expect(out.links[0]!.text).toBe("For [reader]");
  });

  it("cuts a long page before the last link that would not fit whole, says so, and keeps only the numbers still shown", () => {
    const text = "intro ".repeat(20) + "⟦1⟧ Story 1 " + "body ".repeat(20) + "⟦2⟧ Story 2 " + "tail ".repeat(200) + "⟦3⟧ Story 3";
    const limit = Buffer.byteLength(text.slice(0, text.indexOf("⟦2⟧") + 6), "utf8");
    const out = finishCapture(extracted(text), [], limit);
    expect(out.truncated).toBe(true);
    expect(out.text.endsWith(CUT_MARKER)).toBe(true);
    expect(out.text).toContain("⟦1⟧ Story 1");
    expect(out.text).not.toContain("⟦2⟧");
    expect(out.links.map((l) => l.n)).toEqual([1]);
    expect(out.bytes).toBe(Buffer.byteLength(out.text, "utf8"));
  });

  it("leaves a page inside the cap whole", () => {
    const out = finishCapture(extracted("⟦1⟧ a ⟦2⟧ b ⟦3⟧ c"), [], 10_000);
    expect(out).toMatchObject({ truncated: false, text: "⟦1⟧ a ⟦2⟧ b ⟦3⟧ c" });
    expect(out.links).toHaveLength(3);
  });
});

/** Measured on the first live run, 4 October 2026: furniture the first filter numbered as stories. */
describe("furniture by address", () => {
  const isFurniture = (url: string) => {
    const u = new URL(url);
    return new RegExp(FURNITURE_HOSTS, "i").test(u.hostname) || new RegExp(FURNITURE, "i").test(u.pathname.replace(/\/+$/, "") || "/");
  };

  it.each([
    "https://help.nytimes.com/hc/en-us/articles/115014893428-Terms-of-Example",
    "https://support.theatlantic.com/hc/en-us/articles/360049974014-Exampleions-to-reprint",
    "https://helpcenter.washingtonpost.com/hc/en-us/articles/115003675928-Submit-a-exampleion",
    "https://www.theatlantic.com/terms-and-conditions/",
    "https://www.washingtonpost.com/terms-of-service/",
    "https://www.washingtonpost.com/about-the-post/",
    "https://www.thebanner.com/sponsored-content/private-school-guide-2026-EXAMPLEJ",
  ])("is furniture: %s", (url) => expect(isFurniture(url)).toBe(true));

  it.each([
    "https://www.nytimes.com/2026/10/04/arts/television/snl-offers-midterm-promo-help-to-trump.html",
    "https://www.nytimes.com/athletic/7656743/2026/10/04/mlb-division-series-results-highlights",
    "https://cooking.nytimes.com/recipes/1027000-sheet-pan-chicken",
    "https://www.washingtonpost.com/health/2026/10/04/how-patient-advocate-could-help-you",
    "https://www.theverge.com/policy/1003426/nyc-click-to-cancel-subscriptions-rule",
    "https://www.wired.com/story/a-story-about-terms-of-service/",
  ])("is a story: %s", (url) => expect(isFurniture(url)).toBe(false));

  // Plan 6ad784c: worker two's measurement on the local sites, 34 furniture links of 541 and no story.
  it.each([
    "https://www.baltimoremagazine.com/category/food-drink/",
    "https://baltimorebrew.com/categories/neighborhoods",
    "https://www.baltimoremagazine.com/section/artsentertainment/",
    "https://www.afro.com/sections/baltimore",
    "https://www.example.org/special-series/the-water-we-drink",
    "https://marylandmatters.org/advertise-with-us/",
    "https://www.example.org/advertising-rates/",
    "https://www.example.org/event/",
    "https://baltimorebeat.com/donate/",
    "https://www.example.org/donation-form/",
    "https://www.example.org/ways-to-give/",
    "https://www.example.org/more-ways-to-give/",
    "https://www.example.org/promotion/",
    "https://www.example.org/promotions/fall-sale",
    "https://www.example.org/company/",
    "https://www.example.org/companies/acme",
    "https://latinopinionbaltimore.com/politica-de-privacidad/",
    "https://www.example.org/digital-accessibility/",
    "https://www.example.org/accessibility/",
  ])("is furniture: %s", (url) => expect(isFurniture(url)).toBe(true));

  it.each([
    "https://www.baltimoremagazine.com/section/artsentertainment/a-mural-goes-up-on-charles-street/",
    "https://www.example.org/eventful-night-at-the-park-ends-late/",
    "https://www.example.org/company-town-votes-on-rezoning/",
    "https://www.example.org/2026/10/29/donations-pour-in-after-the-fire/",
    "https://www.example.org/news/city-improves-accessibility-at-stations/",
  ])("is a story: %s", (url) => expect(isFurniture(url)).toBe(false));

  // The patterns read a path's first segment whole, so a story whose own one-segment slug starts so is taken as
  // furniture: the ruling's price, measured at none of 541 on the local sites.
  it.each([
    "https://www.example.org/donations-pour-in-after-the-fire/",
    "https://www.example.org/advertising-ban-passes-council/",
    "https://www.example.org/city-improves-station-accessibility/",
  ])("is furniture, though a story: %s", (url) => expect(isFurniture(url)).toBe(true));
});

describe("anyone's email address", () => {
  it("is scrubbed from today's text and links, and from yesterday's background", () => {
    expect(scrubEmails("write to a.b-c+d@mail.example.co.example or X@Y.EXAMPLE")).toBe("write to [email] or [email]");
    const out = finishCapture(
      { ...extracted("Invited (guest@example.test) ⟦1⟧ Story 1"), links: [{ n: 1, url: "https://x.test/a-b-c", text: "mail guest@example.test" }] },
      [],
      10_000,
    );
    expect(out.text).toBe("Invited ([email]) ⟦1⟧ Story 1");
    expect(out.links[0]!.text).toBe("mail [email]");
    const old = { source: "x", url: "u", finalUrl: "u", title: "t", capturedAt: "c", text: "stored before the rule: guest@example.test ⟦3⟧ s", links: [], bytes: 1, truncated: false, scroll: { steps: 0, settled: true } };
    expect(backgroundText(old, 10_000)).toBe("stored before the rule: [email] • s");
  });
});

describe("a failed read, as the page will say it", () => {
  it.each([
    ["challenge", "walled"],
    ["auth_required", "walled"],
    ["rate_limited", "skipped"],
    ["upstream", "failed"],
    ["blocked_by_policy", "failed"],
  ])("%s is %s, with its message", (code, state) => {
    expect(outcomeOf({ ok: false, error: { code, message: "why" } } as never)).toEqual({
      state,
      reason: state === "skipped" ? "paced: why" : "why",
    });
  });
});

const BLOCK = {
  enabled: true,
  hour: 5,
  timezone: "America/New_York",
  model: "gemini-2.5-flash",
  api_key: "env:GEMINI_API_KEY",
  thinking_budget: 1024,
  max_input_bytes: 300_000,
  background_bytes: 60_000,
  retention_days: 7,
  redact: ["Ada Testperson"],
  sources: [],
} as unknown as FrontPageConfig;
const SOURCE = { id: "example", label: "The Daily Example", profile: "example", url: "https://www.example.test/" };

/** A registry with one profile, asleep or awake, that wakes when read and records a sleep. */
function fakeRegistry(opts: { awake: boolean; enabled?: boolean; busy?: string | null; maySleepClass?: "anon" | "subs" }) {
  let running = opts.awake;
  const slept: string[] = [];
  const registry = {
    profile: () =>
      opts.enabled === false
        ? { enabled: false }
        : { id: "example", enabled: true, class: opts.maySleepClass ?? "anon", domains: ["example.test"], sleep: "auto" },
    supervisor: () => ({ state: running ? "running" : "stopped", browser: running ? { isConnected: () => true } : null }),
    busyForSleep: () => opts.busy ?? null,
    readCookieShape: async () => null,
    sleepProfile: async (id: string) => {
      slept.push(id);
      running = false;
    },
  } as unknown as Registry;
  return { registry, slept, wake: () => (running = true) };
}

describe("reading one source", () => {
  let root: string;
  let files: FrontPageFiles;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "front-capture-"));
    files = new FrontPageFiles(join(root, "front-page"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const success = (text: string) =>
    ({ ok: true, engine: "fetch", finalUrl: SOURCE.url, title: "x", warnings: [], extracted: extracted(text) }) as never;

  it("tells the reader whether it ended well (card WL2): says so for a page with story links and for a page with PDFs, and not for one without", async () => {
    const judged = async (source: typeof SOURCE) => {
      const fake = fakeRegistry({ awake: true });
      let readWell: ((extracted: unknown) => boolean) | undefined;
      await captureSource({ registry: fake.registry, files, read: async (_r, _p, _u, _s, options) => ((readWell = options?.readWell), success("⟦1⟧ a")) }, BLOCK, source, "2026-10-04");
      return readWell!;
    };
    const page = await judged(SOURCE);
    const extracted = (success("⟦1⟧ a") as unknown as { extracted: { links: unknown[] } }).extracted;
    expect(page(extracted)).toBe(extracted.links.length > 0);
    expect(page({ ...extracted, links: [{ n: 1, url: "https://a.example/1", text: "a" }] })).toBe(true);
    expect(page({ ...extracted, links: [] })).toBe(false);
    expect(page(null)).toBe(false);
    const paper = await judged({ ...SOURCE, read: "latest-pdf" } as typeof SOURCE);
    expect(paper({ pdfs: [{ url: "https://a.example/2026/12/x.pdf", text: "x" }] })).toBe(true);
    expect(paper({ pdfs: [] })).toBe(false);
    expect(paper(null)).toBe(false);
  });

  it("writes a redacted capture, asks §4.8 for a scroll with the extraction, and puts a profile it woke back to sleep", async () => {
    const fake = fakeRegistry({ awake: false });
    const asked: unknown[] = [];
    const out = await captureSource(
      {
        registry: fake.registry,
        files,
        read: async (_r, profile, url, settle, options) => {
          asked.push({ profile, url, settle, extract: typeof options?.extract, budget: options?.budgetMs });
          fake.wake();
          return success("Hi, Ada Testperson ⟦1⟧ Story 1 ⟦2⟧ Story 2 ⟦3⟧ Story 3");
        },
      },
      BLOCK,
      SOURCE,
      "2026-10-04",
    );
    expect(asked).toEqual([{ profile: "example", url: SOURCE.url, settle: "scroll", extract: "string", budget: 90_000 }]);
    expect(out).toMatchObject({ state: "ok", reason: null, woke: true });
    expect(files.readCapture("2026-10-04", "example")!.text).toBe("Hi, [reader] ⟦1⟧ Story 1 ⟦2⟧ Story 2 ⟦3⟧ Story 3");
    expect(fake.slept).toEqual(["example"]);
  });

  it("asks every read as a standby's visit when it is one (card RS1), and no read otherwise", async () => {
    const asked: Array<{ url: string; standby: unknown }> = [];
    const read = (async (_r: unknown, _profile: string, url: string, _settle: unknown, options?: { standby?: boolean }) => {
      asked.push({ url, standby: options?.standby });
      return success("⟦1⟧ a");
    }) as never;
    const also = { ...SOURCE, also: ["https://www.example.test/more"] };
    await captureSource({ registry: fakeRegistry({ awake: true }).registry, files, read }, BLOCK, also, "2026-10-04", { standby: true });
    expect(asked.map((a) => a.standby)).toEqual([true, true]);
    asked.length = 0;
    await captureSource({ registry: fakeRegistry({ awake: true }).registry, files, read }, BLOCK, also, "2026-10-04");
    expect(asked.map((a) => a.standby)).toEqual([undefined, undefined]);
    asked.length = 0;
    await captureSource({ registry: fakeRegistry({ awake: true }).registry, files, read }, BLOCK, { ...SOURCE, google_surface: "youtube" }, "2026-10-04", { standby: true });
    expect(asked.map((a) => a.standby)).toEqual([true]);
  });

  it("records the scroll as §4.8 reports it", async () => {
    const fake = fakeRegistry({ awake: true });
    await captureSource(
      { registry: fake.registry, files, read: async () => ({ ...(success("⟦1⟧ a") as object), scroll: { steps: 7, settled: true } }) as never },
      BLOCK,
      SOURCE,
      "2026-10-04",
    );
    expect(files.readCapture("2026-10-04", "example")!.scroll).toEqual({ steps: 7, settled: true });
  });

  it("leaves a profile that was already awake as it was", async () => {
    const fake = fakeRegistry({ awake: true });
    const out = await captureSource({ registry: fake.registry, files, read: async () => success("⟦1⟧ a") }, BLOCK, SOURCE, "2026-10-04");
    expect(out).toMatchObject({ state: "ok", woke: false });
    expect(fake.slept).toEqual([]);
  });

  it("puts it back after a wall too, and says walled with the reason", async () => {
    const fake = fakeRegistry({ awake: false });
    const out = await captureSource(
      {
        registry: fake.registry,
        files,
        read: async () => {
          fake.wake();
          return { ok: false, error: { code: "challenge", message: "a captcha on example.test" } } as never;
        },
      },
      BLOCK,
      SOURCE,
      "2026-10-04",
    );
    expect(out).toMatchObject({ state: "walled", reason: "a captcha on example.test", woke: true, capture: null });
    expect(fake.slept).toEqual(["example"]);
    expect(files.readCapture("2026-10-04", "example")).toBeNull();
  });

  it("does not put a profile to sleep that is busy, or one maySleep keeps up", async () => {
    for (const fake of [fakeRegistry({ awake: false, busy: "a live view is open" }), fakeRegistry({ awake: false, maySleepClass: "subs" })]) {
      const out = await captureSource(
        { registry: fake.registry, files, read: async () => (fake.wake(), success("⟦1⟧ a")) },
        BLOCK,
        SOURCE,
        "2026-10-04",
      );
      expect(out.woke).toBe(true);
      expect(fake.slept).toEqual([]);
    }
  });

  it("is failed, not ok, when the page had no story links, and keeps the capture to look at", async () => {
    const fake = fakeRegistry({ awake: true });
    const out = await captureSource(
      { registry: fake.registry, files, read: async () => ({ ok: true, engine: "fetch", finalUrl: SOURCE.url, title: "x", warnings: [], extracted: { ...extracted("nothing", 0) } }) as never },
      BLOCK,
      SOURCE,
      "2026-10-04",
    );
    expect(out).toMatchObject({ state: "failed", reason: "no story links were found on the page" });
    expect(files.readCapture("2026-10-04", "example")).not.toBeNull();
  });

  it("skips a disabled profile without reading anything, and fails a thrown read with its message", async () => {
    let reads = 0;
    const off = await captureSource(
      { registry: fakeRegistry({ awake: false, enabled: false }).registry, files, read: async () => (reads++, success("x")) },
      BLOCK,
      SOURCE,
      "2026-10-04",
    );
    expect(off).toMatchObject({ state: "skipped" });
    expect(reads).toBe(0);
    const thrown = await captureSource(
      { registry: fakeRegistry({ awake: true }).registry, files, read: async () => { throw new Error("the tab crashed"); } },
      BLOCK,
      SOURCE,
      "2026-10-04",
    );
    expect(thrown).toMatchObject({ state: "failed", reason: "the tab crashed" });
  });
});

/** M32: Longreads' picks then its features, one capture; The Morning News on anon, links outbound. */
describe("several pages as one, and a page read signed in to nothing", () => {
  const page = (base: string, urls: string[]): Extracted => ({
    title: base,
    finalUrl: `https://longreads.example/${base}/`,
    text: urls.map((u, i) => `⟦${i + 1}⟧ ${u}`).join(" "),
    links: urls.map((u, i) => ({ n: i + 1, url: `https://longreads.example/${u}`, text: u })),
  });

  it("runs the numbers on, keeps a story's first number, and names each later page", () => {
    const merged = mergeExtracted([
      { url: "https://longreads.example/picks/", extracted: page("picks", ["a", "b"]) },
      { url: "https://longreads.example/features/", extracted: page("features", ["c", "a", "d"]) },
    ]);
    expect(merged.links.map((l) => [l.n, l.text])).toEqual([[1, "a"], [2, "b"], [3, "c"], [4, "d"]]);
    expect(merged.text).toBe("⟦1⟧ a ⟦2⟧ b\n\n— the next page, https://longreads.example/features/ —\n\n⟦3⟧ c ⟦1⟧ a ⟦4⟧ d");
    expect(merged.finalUrl).toBe("https://longreads.example/picks/");
  });

  it("says a later page could not be read, and keeps the rest", () => {
    const merged = mergeExtracted([
      { url: "https://longreads.example/picks/", extracted: page("picks", ["a"]) },
      { url: "https://longreads.example/features/", failed: "a captcha" },
    ]);
    expect(merged.links).toHaveLength(1);
    expect(merged.text).toBe("⟦1⟧ a\n\n— the next page, https://longreads.example/features/ —\n\n[this page could not be read: a captcha]");
  });

  it("reads each page in turn, asks for outbound links when the source says so, and uses the page's own site on anon", async () => {
    const root = mkdtempSync(join(tmpdir(), "front-capture-"));
    try {
      const files = new FrontPageFiles(join(root, "front-page"));
      const registry = {
        profile: () => ({ id: "anon", enabled: true, class: "anon", domains: [], sleep: "auto" }),
        supervisor: () => ({ state: "running", browser: { isConnected: () => true } }),
      } as unknown as Registry;
      const asked: { url: string; extract: string }[] = [];
      const source = { id: "longreads", label: "Longreads", profile: "anon", url: "https://longreads.example/picks/", also: ["https://longreads.example/features/"], links: "outbound" as const };
      const out = await captureSource(
        {
          registry,
          files,
          read: async (_r, _p, url, _s, options) => {
            asked.push({ url, extract: String(options?.extract) });
            const base = url.includes("picks") ? "picks" : "features";
            return { ok: true, engine: "fetch", finalUrl: url, title: base, warnings: [], scroll: { steps: 3, settled: true }, extracted: page(base, base === "picks" ? ["a"] : ["b"]) } as never;
          },
        },
        BLOCK,
        source,
        "2026-10-05",
      );
      expect(asked.map((a) => a.url)).toEqual(["https://longreads.example/picks/", "https://longreads.example/features/"]);
      expect(asked[0]!.extract).toContain('"domains":["longreads.example"]');
      expect(asked[0]!.extract).toContain('"outbound":true');
      expect(asked[1]!.extract).toContain('"landing":"https://longreads.example/features/"');
      expect(out.state).toBe("ok");
      const capture = files.readCapture("2026-10-05", "longreads")!;
      expect(capture.links.map((l) => l.n)).toEqual([1, 2]);
      expect(capture.scroll).toEqual({ steps: 6, settled: true });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

/** M32: which domains are the publication's own, for telling its stories from links elsewhere. */
describe("a source's own domains", () => {
  it("is the profile's when they cover the page, a site's when one does, and the page's own site on anon", () => {
    expect(ownDomains({ domains: ["pgcmls.info", "nytimes.com"] }, "https://www.nytimes.com/")).toEqual(["pgcmls.info", "nytimes.com"]);
    const google = { domains: ["myaccount.google.com"], sites: [{ domains: ["runpod.io"] }, { domains: ["newscientist.com"] }] };
    expect(ownDomains(google, "https://www.newscientist.com/")).toEqual(["newscientist.com"]);
    expect(ownDomains({ domains: [] }, "https://longreads.com/picks/")).toEqual(["longreads.com"]);
  });
});
