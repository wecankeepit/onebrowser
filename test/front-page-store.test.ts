/**
 * The front page's ground floor, M30 (a): the config block and its rules, the
 * model key as the daemon's own secret reference, the dated files, and the
 * store's record of each attempt. Nothing here navigates or calls a model.
 */
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, chmodSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { secretsPresence } from "../src/api/secrets-presence.ts";
import { daemonSecretRefs } from "../src/api/server.ts";
import { SecretResolver } from "../src/secrets/index.ts";
import { renderLedger } from "../src/ledger.ts";
import { Store } from "../src/store/index.ts";
import { dayBefore, dayIn, FrontPageFiles, hourIn, nextRunAt, type Capture, type Output } from "../src/front-page/files.ts";
import { FRONT_PAGE_DIR, DATA_DIR } from "../src/paths.ts";
import { baseConfig, yaml } from "./helpers.ts";

const KEY_CANARY = "zz-gemini-leak-canary-7Q";

function withFrontPage(mutate: (block: Record<string, unknown>) => void = () => {}) {
  const doc = baseConfig() as Record<string, any>;
  const block: Record<string, unknown> = {
    api_key: "env:GEMINI_API_KEY",
    sources: [{ id: "nytimes", label: "The New York Times", profile: "nytimes", url: "https://www.nytimes.com/" }],
  };
  mutate(block);
  doc["front_page"] = block;
  return yaml(doc);
}

describe("the front_page block", () => {
  it("is optional, and null when absent", () => {
    expect(parseConfig(yaml(baseConfig())).front_page).toBeNull();
  });

  it("takes the plan's defaults: off, 05:00 New York, gemini-2.5-flash, a bounded thinking budget and input, seven days", () => {
    expect(parseConfig(withFrontPage()).front_page).toMatchObject({
      enabled: false,
      hour: 5,
      timezone: "America/New_York",
      model: "gemini-2.5-flash",
      thinking_budget: 1024,
      max_input_bytes: 300_000,
      background_bytes: 60_000,
      retention_days: 7,
      redact: [],
    });
  });

  it("refuses the model key written as a literal", () => {
    expect(() => parseConfig(withFrontPage((b) => (b["api_key"] = "value:AIzaSomething")))).toThrow(/front_page\.api_key/);
  });

  it("refuses a source on a profile that does not exist, or a page outside the profile's domains", () => {
    const source = (over: Record<string, unknown>) =>
      withFrontPage((b) => (b["sources"] = [{ id: "x", label: "X", profile: "nytimes", url: "https://www.nytimes.com/", ...over }]));
    expect(() => parseConfig(source({ profile: "nobody" }))).toThrow(/no profile "nobody"/);
    expect(() => parseConfig(source({ url: "https://www.washingtonpost.com/" }))).toThrow(/not one of nytimes's domains/);
    expect(() => parseConfig(source({ url: "https://cooking.nytimes.com/" }))).not.toThrow();
    // M32: every further page is held to the same domains.
    expect(() => parseConfig(source({ also: ["https://www.nytimes.com/section/world", "https://www.wsj.com/"] }))).toThrow(/sources\.0\.also\.1.*not one of nytimes's domains/s);
    expect(() => parseConfig(source({ links: "everything" }))).toThrow();
  });

  /** M32: New Scientist signs in through Google, as a site of the google profile; its domains are the site's. */
  it("accepts a source on a site's domain of a shared-session profile, and still refuses one nobody there claims", () => {
    const withGoogle = (url: string) => {
      const doc = baseConfig() as Record<string, any>;
      doc["profiles"].push({
        id: "google",
        class: "subs",
        cdp_port: 7717,
        login: "google",
        domains: ["myaccount.google.com"],
        secrets: { account_email: "env:GOOGLE_EMAIL" },
        sites: [{ id: "newscientist", domains: ["newscientist.com"], login_urls: ["https://www.newscientist.com/login*"], keepalive: { every: "5d", url: "https://www.newscientist.com/", calibrated: false } }],
      });
      doc["front_page"] = { api_key: "env:GEMINI_API_KEY", sources: [{ id: "newscientist", label: "New Scientist", profile: "google", url }] };
      return yaml(doc);
    };
    expect(parseConfig(withGoogle("https://www.newscientist.com/")).front_page!.sources[0]!.profile).toBe("google");
    expect(() => parseConfig(withGoogle("https://www.scientificamerican.com/"))).toThrow(/not one of google's domains/);
  });

  /** M32: the one Google consumer surface a signed-in profile may open, and only as the front page's own read. */
  it("accepts YouTube's home page only as a google_surface source on a login: google profile", () => {
    const withSource = (over: Record<string, unknown>) => {
      const doc = baseConfig() as Record<string, any>;
      doc["profiles"].push({ id: "google", class: "subs", cdp_port: 7717, login: "google", domains: ["myaccount.google.com"], secrets: { account_email: "env:GOOGLE_EMAIL" } });
      doc["front_page"] = { api_key: "env:GEMINI_API_KEY", sources: [{ id: "youtube", label: "YouTube", profile: "google", url: "https://www.youtube.com/", google_surface: "youtube", ...over }] };
      return yaml(doc);
    };
    const block = parseConfig(withSource({})).front_page!;
    expect(block.sources[0]).toMatchObject({ profile: "google", google_surface: "youtube" });
    // youtube.com is still nobody's domain on the profile.
    expect(parseConfig(withSource({})).profiles.find((p) => p.id === "google")!.domains).toEqual(["myaccount.google.com"]);
    // The refusal names the policy it is the one exception to.
    expect(() => parseConfig(withSource({ profile: "nytimes" }))).toThrow(/Google's consumer surfaces are reached only by anon, signed in to nothing;.*"nytimes" is not one/s);
    expect(() => parseConfig(withSource({ profile: "anon" }))).toThrow(/reached only by anon, signed in to nothing/);
    for (const url of ["https://www.youtube.com/feed/subscriptions", "https://m.youtube.com/", "https://www.youtube.com/?app=desktop", "http://www.youtube.com/"]) {
      expect(() => parseConfig(withSource({ url })), url).toThrow(/reads https:\/\/www\.youtube\.com\/ and nothing else/);
    }
    expect(() => parseConfig(withSource({ also: ["https://www.youtube.com/"] }))).toThrow(/no also, no links/);
    // Without the flag, the same source is refused as any page outside the profile's domains.
    expect(() => parseConfig(withSource({ google_surface: undefined }))).toThrow(/not one of google's domains/);
    expect(() => parseConfig(withSource({ google_surface: "search" }))).toThrow();
  });

  /** M32: a page with no sign-in is read on anon, signed in to nothing, anywhere. */
  it("accepts a source on anon, with further pages and outbound links", () => {
    const block = parseConfig(
      withFrontPage((b) => (b["sources"] = [
        { id: "longreads", label: "Longreads", profile: "anon", url: "https://longreads.com/picks/", also: ["https://longreads.com/features/"] },
        { id: "themorningnews", label: "The Morning News", profile: "anon", url: "https://themorningnews.org/", links: "outbound" },
      ])),
    ).front_page!;
    expect(block.sources[0]).toMatchObject({ profile: "anon", also: ["https://longreads.com/features/"] });
    expect(block.sources[0]!.links).toBeUndefined();
    expect(block.sources[1]!.links).toBe("outbound");
  });

  it("refuses a source listed twice, a bad time zone and a bad hour", () => {
    expect(() =>
      parseConfig(
        withFrontPage((b) => {
          const one = { id: "nytimes", label: "A", profile: "nytimes", url: "https://www.nytimes.com/" };
          b["sources"] = [one, { ...one }];
        }),
      ),
    ).toThrow(/listed twice/);
    expect(() => parseConfig(withFrontPage((b) => (b["timezone"] = "Mars/Olympus")))).toThrow(/IANA time zone/);
    expect(() => parseConfig(withFrontPage((b) => (b["hour"] = 24)))).toThrow();
  });

  it("is in the example config, off, with the seven publications", () => {
    const block = parseConfig(readFileSync("config/profiles.example.yaml", "utf8")).front_page!;
    expect(block.enabled).toBe(false);
    expect(block.api_key).toBe("env:GEMINI_API_KEY");
    expect(block.sources.map((s) => `${s.id}:${s.profile}`)).toEqual([
      "nytimes:pgcmls",
      "theverge:theverge",
      "theatlantic:theatlantic",
      "washingtonpost:washingtonpost",
      "wired:wired",
      "newyorker:newyorker",
      "baltimorebanner:baltimorebanner",
    ]);
  });
});

describe("the model key, the daemon's own secret reference", () => {
  let dir: string;
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "front-key-"))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("is listed by the presence route under front_page, as a name and a boolean only", async () => {
    const envFile = join(dir, ".env");
    writeFileSync(envFile, `GEMINI_API_KEY=${KEY_CANARY}\n`);
    chmodSync(envFile, 0o600);
    const config = parseConfig(withFrontPage());
    const presence = await secretsPresence(config.profiles, new SecretResolver({ envFile }), daemonSecretRefs(config));
    expect(presence.keys.find((k) => k.name === "GEMINI_API_KEY")).toEqual({ name: "GEMINI_API_KEY", present: true, profiles: ["front_page"] });
    expect(JSON.stringify(presence).includes(KEY_CANARY)).toBe(false);
  });

  it("is in the ledger's front page section, by name, and refused there if it is not an env: reference", () => {
    const config = parseConfig(withFrontPage());
    const ledger = renderLedger({ intro: "x", profiles: config.profiles, engines: [], recipes: [], source: "test", frontPage: config.front_page, presence: { GEMINI_API_KEY: false } });
    expect(ledger).toContain("## Front page");
    expect(ledger).toContain("`GEMINI_API_KEY` **missing**");
    expect(ledger).toContain("| `nytimes` | The New York Times | `nytimes` | https://www.nytimes.com/ |");
    expect(() =>
      renderLedger({ intro: "x", profiles: config.profiles, engines: [], recipes: [], source: "test", frontPage: { ...config.front_page!, api_key: "file:/tmp/k" } }),
    ).toThrow(/front_page: api_key is not an env: reference/);
  });
});

describe("the day, in the block's time zone", () => {
  it("is New York's date and hour, not the machine's", () => {
    // 03:30 UTC on the 4th is 23:30 on the 3rd in New York (EDT).
    const at = new Date("2026-10-04T03:30:00Z");
    expect(dayIn("America/New_York", at)).toBe("2026-10-03");
    expect(hourIn("America/New_York", at)).toBe(23);
    expect(dayIn("UTC", at)).toBe("2026-10-04");
    expect(dayBefore("2026-03-01")).toBe("2026-02-28");
  });

  /** M31 piece 4: a picked comparison date lasts until the next run's hour, local, across a clock change. */
  it("answers when the next daily run's hour begins", () => {
    // 06:00 EDT on the 4th: the next 05:00 is tomorrow's, 09:00 UTC.
    expect(nextRunAt(5, "America/New_York", new Date("2026-10-04T10:00:00Z"))).toBe("2026-10-05T09:00:00.000Z");
    // 04:59 EDT: still today's.
    expect(nextRunAt(5, "America/New_York", new Date("2026-10-04T08:59:00Z"))).toBe("2026-10-04T09:00:00.000Z");
    // The clocks go back on 1 November: that morning's 05:00 is EST, 10:00 UTC.
    expect(nextRunAt(5, "America/New_York", new Date("2026-10-31T12:00:00Z"))).toBe("2026-11-01T10:00:00.000Z");
  });
});

const capture = (source: string, text = "today ⟦1⟧ A story"): Capture => ({
  source,
  url: "https://www.example.test/",
  finalUrl: "https://www.example.test/",
  title: "Example",
  capturedAt: "2026-10-04T09:00:00.000Z",
  text,
  links: [{ n: 1, url: "https://www.example.test/2026/10/04/a-story", text: "A story" }],
  bytes: text.length,
  truncated: false,
  scroll: { steps: 4, settled: true },
});
const output = (source: string): Output => ({
  source,
  model: "gemini-2.5-flash",
  thinkingBudget: 1024,
  generatedAt: "2026-10-04T09:01:00.000Z",
  articles: [{ n: 1, line: "A story about something." }],
  drudge: { splash: [{ n: 1, headline: "A STORY" }], rows: [], singles: [] },
});

describe("the files", () => {
  let root: string;
  let files: FrontPageFiles;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "front-files-"));
    files = new FrontPageFiles(join(root, "front-page"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("writes a day's capture and output owner-only, and reads them back", () => {
    files.writeCapture("2026-10-04", capture("nytimes"));
    files.writeOutput("2026-10-04", output("nytimes"));
    expect(files.readCapture("2026-10-04", "nytimes")!.links[0]!.n).toBe(1);
    expect(files.readOutput("2026-10-04", "nytimes")!.articles).toHaveLength(1);
    for (const path of [files.dir, join(files.dir, "2026-10-04"), join(files.dir, "2026-10-04", "nytimes")]) {
      expect(statSync(path).mode & 0o777, path).toBe(0o700);
    }
    for (const name of ["capture.json", "output.json"]) {
      expect(statSync(join(files.dir, "2026-10-04", "nytimes", name)).mode & 0o777).toBe(0o600);
    }
  });

  it("finds the latest output on or before a day, for a source not read today", () => {
    files.writeOutput("2026-10-02", output("nytimes"));
    files.writeOutput("2026-10-03", output("nytimes"));
    files.writeOutput("2026-10-05", output("nytimes"));
    expect(files.latestOutput("nytimes", "2026-10-04")!.day).toBe("2026-10-03");
    expect(files.latestOutput("theverge", "2026-10-04")).toBeNull();
  });

  /** M31: captures go after the retention; the outputs are the archive and stay. */
  it("deletes captures past the retention and keeps every output as the archive", () => {
    for (const day of ["2026-09-26", "2026-09-27", "2026-10-03", "2026-10-04"]) {
      files.writeCapture(day, capture("nytimes"));
      files.writeOutput(day, output("nytimes"));
    }
    expect(files.prune("2026-10-04", 7)).toBe(1);
    expect(files.readCapture("2026-09-26", "nytimes")).toBeNull();
    expect(files.readOutput("2026-09-26", "nytimes")).not.toBeNull();
    expect(files.readCapture("2026-09-27", "nytimes")).not.toBeNull();
    expect(files.days()).toEqual(["2026-10-04", "2026-10-03", "2026-09-27", "2026-09-26"]);
  });

  it("prunes outputs too only when archive_days says so, and an emptied day goes with them", () => {
    for (const day of ["2026-08-01", "2026-10-04"]) {
      files.writeCapture(day, capture("nytimes"));
      files.writeOutput(day, output("nytimes"));
    }
    expect(files.prune("2026-10-04", 7, 30)).toBe(2);
    expect(files.days()).toEqual(["2026-10-04"]);
  });

  it("refuses a day or a source id that could leave its directory", () => {
    expect(() => files.writeOutput("../x", output("nytimes"))).toThrow(/not a day/);
    expect(() => files.writeOutput("2026-10-04", output("../etc"))).toThrow(/not a source id/);
    expect(existsSync(join(root, "etc"))).toBe(false);
  });

  it("lives under the data directory, never under the repository", () => {
    expect(FRONT_PAGE_DIR).toBe(join(DATA_DIR, "front-page"));
    expect(FRONT_PAGE_DIR.startsWith(process.cwd())).toBe(false);
  });
});

describe("the archive's index", () => {
  it("keeps each address's first sighting per day, so a second read or a second backfill adds nothing", () => {
    const store = new Store(":memory:");
    const links = [{ n: 1, url: "https://x.test/a" }, { n: 2, url: "https://x.test/b" }];
    expect(store.indexFrontPageCapture("2026-10-04", "nytimes", links, "2026-10-04T09:00:00.000Z")).toBe(2);
    expect(store.indexFrontPageCapture("2026-10-04", "nytimes", links, "2026-10-04T15:00:00.000Z")).toBe(0);
    expect(store.indexFrontPageCapture("2026-10-04", "nytimes", [...links, { n: 3, url: "https://x.test/c" }], "2026-10-04T15:00:00.000Z")).toBe(1);
    expect([...store.frontPageIndexed("nytimes", "2026-10-04")].sort()).toEqual(["https://x.test/a", "https://x.test/b", "https://x.test/c"]);
    expect(store.frontPageFirstSeen("nytimes", ["https://x.test/a", "https://x.test/c", "https://x.test/none"])).toEqual(
      new Map([["https://x.test/a", "2026-10-04T09:00:00.000Z"], ["https://x.test/c", "2026-10-04T15:00:00.000Z"]]),
    );
    store.close();
  });

  it("finds the latest indexed day before a day, per source", () => {
    const store = new Store(":memory:");
    store.indexFrontPageCapture("2026-10-01", "nytimes", [{ n: 1, url: "u" }], "t");
    store.indexFrontPageCapture("2026-10-03", "nytimes", [{ n: 1, url: "u" }], "t");
    store.indexFrontPageCapture("2026-10-04", "wired", [{ n: 1, url: "u" }], "t");
    expect(store.frontPageIndexedBefore("nytimes", "2026-10-04")).toBe("2026-10-03");
    expect(store.frontPageIndexedBefore("nytimes", "2026-10-01")).toBeNull();
    expect(store.frontPageIndexedBefore("wired", "2026-10-04")).toBeNull();
    store.close();
  });
});

describe("a device's visits", () => {
  /** M31's thirty-minute rule: a load is a new visit only after half an hour away. */
  it("counts a new visit only after thirty minutes, and answers the visit before the current one", () => {
    const store = new Store(":memory:");
    const load = (at: string) => store.recordFrontPageLoad("phone-0001", at).previousVisitAt;
    expect(load("2026-10-04T09:00:00.000Z")).toBeNull();
    expect(load("2026-10-04T09:10:00.000Z")).toBeNull(); // a reload, not a visit
    expect(load("2026-10-04T09:50:00.000Z")).toBe("2026-10-04T09:00:00.000Z"); // 40 min after the last load
    expect(load("2026-10-04T10:00:00.000Z")).toBe("2026-10-04T09:00:00.000Z"); // still that visit
    expect(load("2026-10-05T07:00:00.000Z")).toBe("2026-10-04T09:50:00.000Z");
    expect(store.frontPageVisitBefore("phone-0001")).toBe("2026-10-04T09:50:00.000Z");
    // Another device has its own.
    expect(store.recordFrontPageLoad("desk-0002", "2026-10-05T07:00:00.000Z").previousVisitAt).toBeNull();
    store.close();
  });

  it("keeps a reload's visit even when reloads come every twenty minutes for hours", () => {
    const store = new Store(":memory:");
    let at = Date.parse("2026-10-04T09:00:00.000Z");
    store.recordFrontPageLoad("tablet-03", new Date(at).toISOString());
    for (let i = 0; i < 9; i++) {
      at += 20 * 60_000;
      expect(store.recordFrontPageLoad("tablet-03", new Date(at).toISOString()).previousVisitAt).toBeNull();
    }
    store.close();
  });
});

describe("the store's record of each attempt", () => {
  it("starts running, finishes with what it measured, and answers the page's questions", () => {
    const store = new Store(":memory:");
    expect(store.frontPageAttempted("2026-10-04")).toBe(false);
    const id = store.startFrontPageRun("nytimes", "2026-10-04", "2026-10-04T09:00:00.000Z", "gemini-2.5-flash");
    expect(store.latestFrontPageRun("nytimes", "2026-10-04")).toMatchObject({ state: "running", woke: false });
    expect(store.frontPageAttempted("2026-10-04")).toBe(true);
    store.finishFrontPageRun(id, {
      state: "ok",
      finished_at: "2026-10-04T09:01:00.000Z",
      woke: true,
      input_bytes: 120_000,
      background_bytes: 60_000,
      prompt_tokens: 31_000,
      output_tokens: 2_400,
      thinking_tokens: 900,
      latency_ms: 18_500,
    });
    expect(store.latestFrontPageRun("nytimes", "2026-10-04")).toMatchObject({
      state: "ok",
      woke: true,
      prompt_tokens: 31_000,
      latency_ms: 18_500,
      model: "gemini-2.5-flash",
    });
    store.close();
  });

  it("marks an attempt a stopped daemon left running as failed, so the page never shows it forever", () => {
    const store = new Store(":memory:");
    store.startFrontPageRun("wired", "2026-10-04", "2026-10-04T09:00:00.000Z", null);
    expect(store.abandonFrontPageRuns("2026-10-04T10:00:00.000Z")).toBe(1);
    expect(store.latestFrontPageRun("wired", "2026-10-04")).toMatchObject({ state: "failed", reason: "the daemon stopped during the run" });
    store.close();
  });
});
