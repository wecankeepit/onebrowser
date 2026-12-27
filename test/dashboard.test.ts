/**
 * The dashboard rendered against a status document the registry actually
 * produced, rather than against a hand-written fixture. Both ends of the
 * section 6 contract are exercised by the same object: if the registry stops
 * emitting a field, this fails in the page that reads it.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import type { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import type { StatusDocument } from "../src/api/status.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const HTML = readFileSync("src/ui/index.html", "utf8");
const APP = readFileSync("src/ui/app.js", "utf8");
const CONFIG_TEXT = configYaml();

/** A running anon profile with a real pid and memory, as M2 produces. */
function runningRegistry(booted = true): Registry {
  const config = parseConfig(CONFIG_TEXT);
  const registry = new Registry({
    config,
    store: new Store(":memory:"),
    version: "0.1.0",
    startedAt: new Date(Date.now() - 3661_000),
    bindAddress: "192.168.40.201",
    port: 7700,
      quietFile: TEST_QUIET_FILE,
  });
  registry.setHomeIp("203.0.113.7");
  // A daemon that has finished its launch loop, which is what every one of
  // these assertions is about. Before that, a profile with no supervisor reads
  // `starting` rather than `stopped` — see the test below.
  if (booted) registry.markBooted();
  registry.attach({
    profile: registry.anon,
    state: "running",
    pid: 68203,
    memMb: 1089,
    browser: { isConnected: () => true },
    crashLooped: false,
    on() {},
  } as unknown as ChromeSupervisor);
  registry.recordNavigation("anon");
  registry.countSessionGrant("anon");
  registry.record({
    level: "info",
    type: "search.completed",
    profile: "anon",
    msg: '"mac mini launchd agent" in 626ms',
  });
  registry.record({
    level: "info",
    type: "policy.paced",
    profile: "anon",
    msg: "refused a search, next slot at 2026-09-05T14:09:11.027Z",
  });
  return registry;
}

let dom: JSDOM;
let calls: Array<{ path: string; method: string; body: unknown }> = [];

/**
 * The daemon stamps the build into the page it serves. The tests do the same,
 * so a page can be given a build that matches the status document or one that
 * does not — which is the whole question S1 exists to answer.
 */
function servedWith(html: string, build: string | null): string {
  return build === null
    ? html
    : html.replace("</head>", `<meta name="onebrowser-build" content="${build}">\n</head>`);
}

let confirms: string[] = [];
let answerConfirm = true;
afterEach(() => (answerConfirm = true));

async function renderDashboard(
  status: StatusDocument,
  options: { servedBuild?: string | null; token?: boolean; refuse?: boolean; parts?: string; stored?: Record<string, string> } = {},
): Promise<Document> {
  calls = [];
  const stamped = servedWith(
    HTML,
    options.servedBuild === undefined
      ? `${status.service.build}:${status.service.started_at}`
      : options.servedBuild,
  );
  dom = new JSDOM(stamped, {
    url: "http://127.0.0.1:7700/ui/",
    pretendToBeVisual: true,
    // "outside-only" gives the window a working eval without letting the page's
    // own <script src> tags load anything.
    runScripts: "outside-only",
  });
  const { window } = dom;
  // Card W5: what the browser's own question said, and what was answered.
  confirms = [];
  Object.defineProperty(window, "confirm", { configurable: true, value: (said: string) => (confirms.push(said), answerConfirm) });

  // The token dialog is not the subject here, and jsdom's dialog support is not
  // worth depending on.
  window.HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  if (options.token !== false) window.localStorage.setItem("onebrowser.token", "a-token");
  for (const [key, value] of Object.entries(options.stored ?? {})) window.localStorage.setItem(key, value);
  if (options.parts !== undefined) window.document.head.insertAdjacentHTML("beforeend", `<meta name="onebrowser-parts" content="${options.parts}">`);

  const respond = (body: unknown) => ({
    ok: true,
    status: 200,
    json: async () => body,
  });
  Object.defineProperty(window, "fetch", {
    configurable: true,
    value: async (path: string, init?: { method?: string; body?: string }) => {
      const method = init?.method ?? "GET";
      calls.push({
        path,
        method,
        body: init?.body ? JSON.parse(init.body) : undefined,
      });
      if (options.refuse) return { ok: false, status: 401, json: async () => ({}) };
      if (method === "POST") return respond({ ok: true });
      return respond(
        path.startsWith("/api/config")
          ? {
              file: "/Users/me/.config/onebrowser/profiles.yaml",
              loaded_at: new Date().toISOString(),
              text: CONFIG_TEXT,
              profiles: [],
            }
          : status,
      );
    },
  });

  window.eval(APP);
  // Two polls' worth of microtasks: status, then config.
  await new Promise((resolve) => setTimeout(resolve, 50));
  return window.document;
}

afterEach(() => {
  dom?.window.close();
});

let status: StatusDocument;

beforeAll(() => {
  status = runningRegistry().status();
});

describe("not working for days (card QF1)", () => {
  const item = { kind: "page-source", name: "front:youtube", label: "YouTube on the front page", good_at: new Date(Date.now() - 30.5 * 86_400_000).toISOString(), first_at: null, began_at: null, said_at: null, why: "signed out", unconfirmed: false, challenge: "chl_1" };

  it("is hidden when nothing is", async () => {
    const document = await renderDashboard(status);
    expect((document.getElementById("not-working-section") as HTMLElement).hidden).toBe(true);
  });

  it("shows a line each, with no button to read it away", async () => {
    const document = await renderDashboard({ ...status, not_working: [item, { ...item, label: "The sign-in to theverge", unconfirmed: true, challenge: null, why: "the page did not show whether it is signed in" }] });
    const section = document.getElementById("not-working-section") as HTMLElement;
    expect(section.hidden).toBe(false);
    const lines = [...section.querySelectorAll("li")].map((li) => li.textContent!);
    expect(lines[0]).toMatch(/^YouTube on the front pagelast good .*, 30 days ago: signed out\. Its card is under Attention$/);
    expect(lines[1]).toMatch(/^The sign-in to thevergenot confirmed since .*, 30 days ago: the page did not show whether it is signed in$/);
    expect(section.querySelectorAll("button")).toHaveLength(0);
  });

  it("the pages' AI is said in its own words, which name the day (card PA1)", async () => {
    const why = "its prepaid credit at Google is used up; no stories were sorted on 26 December. Add credit there, then press Refresh on the page";
    const document = await renderDashboard({ ...status, not_working: [{ ...item, kind: "page-model", name: "front_page", label: "The front page's AI", good_at: null, first_at: new Date().toISOString(), challenge: null, why }] });
    expect(document.querySelector("#not-working-section li")!.textContent).toBe(`The front page's AI${why}.`);
  });

  it("an older daemon's answer without the list shows nothing", async () => {
    const { not_working: _gone, ...older } = status;
    const document = await renderDashboard(older as StatusDocument);
    expect((document.getElementById("not-working-section") as HTMLElement).hidden).toBe(true);
  });
});

describe("the dashboard against a real status document", () => {
  it("shows the service header", async () => {
    const document = await renderDashboard(status);
    expect(document.getElementById("service-state")!.textContent).toBe("running");
    expect(document.getElementById("service-version")!.textContent).toBe("v0.1.0");
    expect(document.getElementById("service-bind")!.textContent).toBe("192.168.40.201:7700");
    expect(document.getElementById("service-uptime")!.textContent).toBe("1h 1m");
    expect(document.getElementById("service-home-ip")!.textContent).toBe("203.0.113.7");
  });

  it("shows the anon profile running with its real pid and memory", async () => {
    const document = await renderDashboard(status);
    const cards = [...document.querySelectorAll(".profile")];
    const anon = cards.find((card) => card.textContent?.includes("anon"))!;

    expect(anon.querySelector(".dot")!.getAttribute("data-state")).toBe("running");
    expect(anon.querySelector(".profile-state")!.textContent).toBe("running");
    // The card shows footprint, not RSS. This fixture has no footprint sample
    // yet, which is the state every profile is in for its first five minutes.
    expect(anon.textContent).toContain("68203 (measuring…)");
    expect(anon.textContent).toContain("0 now, 1 today");
  });

  it("shows a configured but unlaunched subs profile as stopped", async () => {
    const document = await renderDashboard(status);
    const cards = [...document.querySelectorAll(".profile")];
    const nytimes = cards.find((card) => card.textContent?.includes("nytimes"))!;

    expect(nytimes.querySelector(".profile-state")!.textContent).toBe("stopped");
    expect(nytimes.textContent).toContain("none");
    expect(nytimes.textContent).toContain("every 3d");
  });

  /**
   * The same absence, two meanings, M21.
   *
   * The API now answers before the launch loop has run, so a caller can see a
   * profile the daemon has simply not reached yet. "Stopped" would be a lie
   * that invites them to press Start on something already on its way up.
   */
  it("shows a profile the daemon has not reached yet as starting, not stopped", async () => {
    const booting = runningRegistry(false);
    // No `markBooted()`: this is the window between the API listening and the
    // launch loop finishing.
    expect(booting.status().profiles.find((p) => p.id === "nytimes")!.state).toBe("starting");
    booting.markBooted();
    expect(booting.status().profiles.find((p) => p.id === "nytimes")!.state).toBe("stopped");
  });

  it("hides the attention section when nothing needs attention", async () => {
    const document = await renderDashboard(status);
    expect((document.getElementById("attention-section") as HTMLElement).hidden).toBe(true);
  });

  it("lists the events newest first and offers both filters", async () => {
    const document = await renderDashboard(status);
    const events = [...document.querySelectorAll(".event")];
    expect(events[0]!.textContent).toContain("refused a search");
    expect(events[1]!.textContent).toContain("mac mini launchd agent");

    const types = [...document.querySelectorAll("#filter-type option")].map((o) => o.textContent);
    expect(types).toEqual(["all", "policy.paced", "search.completed"]);
  });

  it("shows the loaded config read-only with its path", async () => {
    const document = await renderDashboard(status);
    expect(document.getElementById("config-path")!.textContent).toBe(
      "/Users/me/.config/onebrowser/profiles.yaml",
    );
    expect(document.getElementById("config-text")!.textContent).toContain("cdp_port: 7710");
  });
});

describe("the dashboard when a profile is crash looping", () => {
  it("names the crash loop rather than offering to take over a page", async () => {
    const registry = runningRegistry();
    registry.attach({
      profile: registry.anon,
      state: "crashed",
      pid: null,
      memMb: null,
      browser: null,
      crashLooped: true,
      on() {},
    } as unknown as ChromeSupervisor);

    const status = registry.status();
    expect(status.attention).toEqual([
      {
        id: "crashloop:anon",
        type: "crashloop",
        profile: "anon",
        since: expect.any(String),
        action: "acknowledge",
        kind: null,
        url: null,
        live_url: null,
        until: null,
        ask: expect.stringMatching(/^The anon profile's Chrome kept crashing on .+ and is no longer restarted by itself\. Press Restart on its card when you want it back, and Acknowledge to clear this row\.$/),
        resolved_at: null,
        resolution: null,
        detected_during: null,
      },
    ]);

    const document = await renderDashboard(status);
    const section = document.getElementById("attention-section") as HTMLElement;
    expect(section.hidden).toBe(false);
    expect(section.textContent).toContain("anon: crash loop, not being restarted");
    // No page to take over, so the row gets Acknowledge instead.
    expect(section.querySelector("a.button")).toBeNull();
    expect(section.querySelector("button")!.textContent).toBe("Acknowledge");
  });

  it("names the row of a page made late, in its own title and with the reason (card HB4)", async () => {
    const status = runningRegistry().status();
    const row = (profile: string) => ({ id: `page:late:${profile}`, type: "page", profile, since: "2026-12-25T12:00:00.000Z", action: "acknowledge", kind: null, url: null, live_url: null, until: null, detail: "The other machine never published it; the published copy could not be read here (the store refused).", ask: "The other machine never published it; the published copy could not be read here (the store refused). The row goes when the page is made; Acknowledge clears it now.", resolved_at: null, resolution: null, detected_during: null });
    const document = await renderDashboard({ ...status, attention: [row("front"), row("localnews")] as never });
    const li = [...document.querySelectorAll("#attention-section li")];
    expect(li[0]!.querySelector(".row-title")!.textContent).toBe("The front page is missing sources");
    expect(li[1]!.querySelector(".row-title")!.textContent).toBe("The localnews page is missing sources");
    expect(li[0]!.querySelector(".row-sub")!.textContent).toContain("the published copy could not be read here (the store refused)");
  });

  it("renders a challenge row with a Take over link", async () => {
    const registry = runningRegistry();
    registry.store.insertChallenge({
      id: "ch_test",
      profile: "nytimes",
      kind: "login",
      url: "https://myaccount.nytimes.com/auth/login?redirect=%2Faccount",
      title: "Log in",
      detected_at: new Date().toISOString(),
      detected_during: "keepalive",
      session_id: null,
      handler: "notify",
      resolved_at: null,
      resolution: null,
      resolve_seconds: null,
      acknowledged_at: null,
    });

    const status = registry.status();
    expect(status.attention[0]).toMatchObject({
      id: "ch_test",
      type: "challenge",
      action: "takeover",
      kind: "login",
      // The link carries the challenge, M25: coming **from this row** is a
      // request to be shown this wall, and opening the live view for any other
      // reason is not. Without the id the daemon cannot tell them apart, and
      // every connection to a profile with an open challenge navigates it to
      // that challenge's page.
      live_url: "/ui/live/nytimes?challenge=ch_test",
      until: null,
    });
    expect(status.profiles.find((p) => p.id === "nytimes")!.pending_challenge).toBe("ch_test");

    const document = await renderDashboard(status);
    const section = document.getElementById("attention-section") as HTMLElement;
    // Said in words (29 Oct): open, who asked what, and what to do; the host, the full address behind "details".
    const day = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short" });
    // The daemon's own sentence (`ask`, plan 29 October 2026), which the row prefers to its own.
    expect(section.querySelector(".row-title")!.textContent).toBe(`Open: myaccount.nytimes.com asked the nytimes profile to sign in on ${day}. Take over opens the live view: sign in yourself, then press Done there. Resolved says it is done, if you already have.`);
    expect(section.querySelector(".row-sub")!.textContent).toMatch(/^nytimes · a sign-in asked for · myaccount\.nytimes\.com · since /);
    expect(section.querySelector(".row-details p")!.textContent).toBe("https://myaccount.nytimes.com/auth/login?redirect=%2Faccount");
    // And the rendered link carries it too, which is the end the owner taps.
    expect(section.querySelector("a.button")!.getAttribute("href")).toBe(
      "/ui/live/nytimes?challenge=ch_test",
    );
  });
});

/**
 * The attention box in words (29 Oct: "bcpl: login" and a URL never said what happened or what to do).
 * The rows as the box held them before they were dismissed: over (abandoned by the day's sweep), open on a signed-in
 * profile, and open where the daemon was sent to look.
 */
describe("the attention box, in words", () => {
  const challenge = (over: Record<string, unknown>) => ({ type: "challenge", until: null, live_url: `/ui/live/${String(over["profile"])}?challenge=${String(over["id"])}`, ...over });
  const rows = (document: Document) => [...document.querySelectorAll("#attention-section li")].map((li) => ({
    said: li.querySelector(".row-title")!.textContent,
    buttons: [...li.querySelectorAll(".actions a, .actions button")].map((b) => b.textContent),
  }));
  const ITEMS = [
    challenge({ id: "ch_peabody", profile: "anon", kind: "captcha", url: "https://www.peabodyheightsbrewery.com/events/", since: "2026-10-23T18:04:00.000Z", action: "acknowledge", resolved_at: "2026-10-24T18:05:00.000Z", resolution: "abandoned", detected_during: "work" }),
    challenge({ id: "ch_wsj", profile: "nytimes", kind: "login", url: "https://sso.accounts.dowjones.com/login-page?client_id=x&state=y", since: "2026-10-07T12:00:00.000Z", action: "acknowledge", resolved_at: "2026-10-08T12:01:00.000Z", resolution: "abandoned", detected_during: "keepalive" }),
    challenge({ id: "ch_google", profile: "nytimes", kind: "login", url: "https://myaccount.google.com/", since: "2026-10-21T09:00:00.000Z", action: "takeover", resolved_at: null, resolution: null, detected_during: "keepalive" }),
    challenge({ id: "ch_look", profile: "anon", kind: "cf_challenge", url: "https://www.bizjournals.com/baltimore/event", since: "2026-10-29T15:00:00.000Z", action: "acknowledge", resolved_at: null, resolution: null, detected_during: "investigation" }),
  ];

  it("says whether each is over or open, what was met where and when, and what to do; the buttons to match", async () => {
    const status = runningRegistry().status();
    const document = await renderDashboard({ ...status, attention: ITEMS as never });
    expect(rows(document)).toEqual([
      { said: "Over: a CAPTCHA met on an anonymous read of peabodyheightsbrewery.com on 23 Oct; the daemon gave up after a day. Dismiss — hides this row.", buttons: ["Dismiss"] },
      { said: "Over: a sign-in asked for met on the nytimes profile at sso.accounts.dowjones.com on 7 Oct; the daemon gave up after a day. Dismiss — hides this row.", buttons: ["Dismiss"] },
      { said: "Open: myaccount.google.com asked the nytimes profile to sign in on 21 Oct. Take over — opens the live view; sign in yourself, then press Done.", buttons: ["Take over", "Resolved"] },
      { said: "Open: a Cloudflare check met on an anonymous read of bizjournals.com on 29 Oct, where the daemon was sent to look; nothing for you to do. Dismiss — hides this row.", buttons: ["Look", "Nobody can clear this", "Dismiss"] },
    ]);
    // Card W5: Dismiss asks once more, naming the site from the row's data, and a no sends nothing.
    answerConfirm = false;
    click(document.querySelector("#attention-section li")!, "Dismiss");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(posts()).toEqual([]);
    expect(confirms).toEqual([expect.stringContaining("peabodyheightsbrewery.com")]);
    answerConfirm = true;
    // Dismiss hides the row and leaves the challenge as it is: the acknowledge route.
    click(document.querySelector("#attention-section li")!, "Dismiss");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(posts().map((c) => c.path)).toEqual(["/api/challenges/ch_peabody/acknowledge"]);
  });

  it("gives the row of two configs that disagree its own title, and its sentence under it (card TM1); the bridge's lost identity keeps its own", async () => {
    const registry = runningRegistry();
    registry.notePrefer("linuxbox", "This machine and linuxbox don't agree on which machine normally does what: job-front-page (mini here, no machine on linuxbox)");
    const status = registry.status();
    const item = status.attention.find((row) => row.id === "holds:prefer:linuxbox")!;
    expect(item).toMatchObject({ type: "bridge", profile: "linuxbox" });
    const document = await renderDashboard({ ...status, attention: [item, { ...item, id: "bridge:lost", profile: "bridge", detail: "its sign-in was refused", ask: "The bloomwinnow bridge lost its identity." }] as never });
    const li = [...document.querySelectorAll("#attention-section li")];
    expect(li[0]!.querySelector(".row-title")!.textContent).toBe("This machine and linuxbox disagree on which machine does what");
    expect(li[0]!.querySelector(".row-sub")!.textContent).toContain("don't agree on which machine normally does what: job-front-page (mini here, no machine on linuxbox)");
    expect(li[0]!.querySelector(".row-sub")!.textContent).toContain("The row goes by itself once they agree");
    expect(li[1]!.querySelector(".row-title")!.textContent).toBe("bridge: bridge");
    expect(li[1]!.querySelector(".row-sub")!.textContent).not.toContain("lost its identity");
  });

  it("says why everything waits when an open wall has no address of its own, and nothing of it otherwise (card LC3)", async () => {
    const status = runningRegistry().status();
    const wide = "No address known, so every site on this profile waits.";
    const waits = async (over: object) => ((await renderDashboard({ ...status, attention: [{ ...ITEMS[2], ...over }] as never })).querySelector("#attention-section li")!.textContent ?? "").includes(wide);
    for (const url of ["", "about:blank", "chrome-error://chromewebdata/"]) expect(await waits({ url }), url).toBe(true);
    expect(await waits({})).toBe(false);
    expect(await waits({ url: "", resolved_at: "2026-10-22T09:00:00.000Z", action: "acknowledge" })).toBe(false);
  });

  it("says the daemon's own sentence when it gives one, and, from a daemon that does not say whether it is over, nothing it cannot know", async () => {
    const status = runningRegistry().status();
    const said = await renderDashboard({ ...status, attention: [{ ...ITEMS[2], ask: "Open: Google wants the google profile signed in again." }] as never });
    expect(rows(said)[0]!.said).toBe("Open: Google wants the google profile signed in again.");
    // Today's rows carry no resolved_at: an acknowledge row is not said to be over, nor asked of anyone.
    const { resolved_at: _r, resolution: _s, detected_during: _d, ...bare } = ITEMS[0] as Record<string, unknown>;
    const unsaid = await renderDashboard({ ...status, attention: [bare] as never });
    expect(rows(unsaid)).toEqual([{ said: "A CAPTCHA met on an anonymous read of peabodyheightsbrewery.com on 23 Oct; not waiting on you. Dismiss — hides this row.", buttons: ["Look", "Nobody can clear this", "Dismiss"] }]);
  });
});

/** Click a button by its visible label inside a container. */
function click(root: ParentNode, label: string): HTMLButtonElement {
  const button = [...root.querySelectorAll("button")].find((b) => b.textContent === label);
  if (!button) {
    throw new Error(
      `no "${label}" button; found: ${[...root.querySelectorAll("button")].map((b) => b.textContent).join(", ")}`,
    );
  }
  (button as HTMLButtonElement).click();
  return button as HTMLButtonElement;
}

const posts = () => calls.filter((c) => c.method === "POST");

describe("a dashboard page that is out of date", () => {
  /**
   * The failure this exists for. On 6 September 2026 the owner answered a
   * rehearsal on a tab loaded before two daemon restarts: it polled, it looked
   * healthy, it accepted a tap, and nothing reached the daemon. A page that
   * cannot act should say so rather than look like it can.
   */
  it("says so, and disables everything except reloading", async () => {
    const document = await renderDashboard(status, { servedBuild: "old-build:2026-09-06T09:00:00.000Z" });

    const banner = document.querySelector("#stale") as HTMLElement;
    expect(banner.hidden).toBe(false);
    expect(banner.textContent).toContain("has been updated since this page loaded");

    const buttons = [...document.querySelectorAll("button")] as HTMLButtonElement[];
    const reload = document.querySelector("#reload") as HTMLButtonElement;
    expect(reload.disabled).toBe(false);
    expect(buttons.filter((b) => b !== reload).every((b) => b.disabled)).toBe(true);
  });

  it("says nothing when the page and the daemon agree", async () => {
    const document = await renderDashboard(status);

    expect((document.querySelector("#stale") as HTMLElement).hidden).toBe(true);
    expect((document.querySelector("#reload") as HTMLButtonElement).disabled).toBe(false);
    const profileButton = document.querySelector(".profile button") as HTMLButtonElement;
    expect(profileButton.disabled).toBe(false);
  });

  /**
   * A restart on the same code counts. The owner's stale tab was served by a
   * daemon that had since restarted twice, and its build hash would have been
   * identical after the first of those — the start time is what caught it.
   */
  it("counts a restart on the same code as out of date", async () => {
    const document = await renderDashboard(status, {
      servedBuild: `${status.service.build}:2026-09-06T09:00:00.000Z`,
    });

    expect((document.querySelector("#stale") as HTMLElement).hidden).toBe(false);
  });

  it("says nothing at all when the page was never stamped", async () => {
    // An old page, or one opened from the filesystem: no claim either way is
    // better than a false alarm.
    const document = await renderDashboard(status, { servedBuild: null });

    expect((document.querySelector("#stale") as HTMLElement).hidden).toBe(true);
  });

  it("shows when the daemon was last heard from", async () => {
    const document = await renderDashboard(status);
    const contact = document.querySelector("#service-contact") as HTMLElement;

    expect(contact.textContent).toMatch(/just now|s ago/);
    expect(contact.dataset["state"]).toBe("ok");
  });
});

describe("the dashboard's quiet control", () => {
  it("offers 15, 30 and 60 minutes when the daemon is working normally", async () => {
    const document = await renderDashboard({ ...status, quiet_until: null });
    const quiet = document.querySelector("#quiet")!;

    expect([...quiet.querySelectorAll("button[data-minutes]")].map((b) => b.textContent)).toEqual([
      "15m",
      "30m",
      "60m",
    ]);
    expect((quiet as HTMLElement).hidden).toBe(false);
    expect((document.querySelector("#quiet-on") as HTMLElement).hidden).toBe(true);
  });

  it("posts the minutes when one is pressed", async () => {
    const document = await renderDashboard({ ...status, quiet_until: null });
    click(document.querySelector("#quiet")!, "30m");
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(posts().map((c) => c.path)).toEqual(["/api/quiet"]);
    expect(posts()[0]!.body).toEqual({ minutes: 30 });
  });

  /**
   * The end is the point. An owner who has asked for their desk back wants to
   * know how long they have it for; a button marked "Quiet" with no end in
   * sight is a switch nobody trusts.
   */
  it("says until when while quiet, and offers a way out", async () => {
    const until = new Date(Date.now() + 42 * 60_000).toISOString();
    const document = await renderDashboard({ ...status, quiet_until: until });
    const top = document.querySelector("#quiet-on") as HTMLElement;

    expect(top.hidden).toBe(false);
    expect(top.closest("details")).toBeNull();
    expect(top.querySelector("#quiet-label")!.textContent).toMatch(/^Quiet until (?:[A-Z][a-z]{2} \d{1,2}, )?\d{1,2}:\d\d/); // with the day, where 42 minutes from now is tomorrow
    expect(top.querySelector("#quiet-end")!.textContent).toBe("End quiet");
    // Nothing to switch on while it is on.
    expect((document.querySelector("#quiet") as HTMLElement).hidden).toBe(true);
  });

  it("says where it was pressed, and which machines it hasn't reached (card QM1)", async () => {
    const until = new Date(Date.now() + 42 * 60_000).toISOString();
    const words = (document: Document) => [document.querySelector("#quiet-label")!.textContent, (document.querySelector("#quiet-elsewhere") as HTMLElement).hidden ? null : document.querySelector("#quiet-elsewhere")!.textContent];
    const there = words(await renderDashboard({ ...status, quiet_until: until, quiet_by: "mini", quiet_elsewhere: [{ node: "macbook", state: "unknown" }, { node: "studio", state: "silent" }] } as never));
    expect(there[0]).toMatch(/^Quiet until .*, pressed on mini$/);
    expect(there[1]).toBe("macbook doesn't know yet; studio is silent");
    const here = words(await renderDashboard({ ...status, quiet_until: until, quiet_by: null, quiet_elsewhere: [] } as never));
    expect(here[0]).not.toContain("pressed");
    expect(here[1]).toBeNull();
    const off = words(await renderDashboard({ ...status, quiet_until: null, quiet_by: null, quiet_elsewhere: [{ node: "macbook", state: "unknown" }] } as never));
    expect(off).toEqual(["Quiet", null]);
  });

  it("treats a quiet that has already passed as no quiet at all", async () => {
    const past = new Date(Date.now() - 1000).toISOString();
    const document = await renderDashboard({ ...status, quiet_until: past });

    expect(document.querySelector("#quiet-label")!.textContent).toBe("Quiet");
  });
});

describe("the dashboard's runtime actions", () => {
  it("posts the right path for every profile button", async () => {
    const document = await renderDashboard(status);
    const cards = [...document.querySelectorAll(".profile")];
    const anon = cards.find((c) => c.textContent?.includes("anon"))!;
    const nytimes = cards.find((c) => c.textContent?.includes("nytimes"))!;

    // Card W5: Reset is asked once more, and a no sends nothing; Stop and Restart are not.
    answerConfirm = false;
    click(anon, "Reset");
    expect(confirms).toEqual([expect.stringContaining("Reset the anon profile?")]);
    answerConfirm = true;
    click(anon, "Stop");
    click(anon, "Restart");
    click(anon, "Reset");
    // nytimes is stopped in this document, so it offers Start rather than Stop.
    click(nytimes, "Start");
    click(nytimes, "Keep-alive now");
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(posts().map((c) => c.path)).toEqual([
      "/api/profiles/anon/stop",
      "/api/profiles/anon/restart",
      "/api/profiles/anon/reset",
      "/api/profiles/nytimes/start",
      "/api/profiles/nytimes/keepalive",
    ]);
  });

  it("offers Reset on anon only, and Keep-alive on subs only", async () => {
    const document = await renderDashboard(status);
    const cards = [...document.querySelectorAll(".profile")];
    const labels = (card: Element) =>
      [...card.querySelectorAll("button")].map((b) => b.textContent);

    expect(labels(cards.find((c) => c.textContent?.includes("anon"))!)).toContain("Reset");
    expect(labels(cards.find((c) => c.textContent?.includes("anon"))!)).not.toContain(
      "Keep-alive now",
    );
    expect(labels(cards.find((c) => c.textContent?.includes("nytimes"))!)).not.toContain("Reset");
  });

  /**
   * The button that was missing, M21.
   *
   * A hand-off had no ending on this page at all. The owner could start one
   * from here and then had to reach for curl, because the two controls that
   * looked like endings each did half the job — and the half the challenge row
   * offered left the daemon's Chrome stopped on a card that looked settled.
   */
  it("offers Done, and only Done, while the owner has the browser", async () => {
    const handed = {
      ...status,
      profiles: status.profiles.map((p) => (p.id === "nytimes" ? { ...p, handoff: true } : p)),
    };
    const document = await renderDashboard(handed);
    const nytimes = [...document.querySelectorAll(".profile")].find((c) =>
      c.textContent?.includes("nytimes"),
    )!;
    const labels = [...nytimes.querySelectorAll("button")].map((b) => b.textContent);

    expect(labels).toEqual(["Done"]);
    // Everything else on this card would start a second Chrome on a profile
    // directory the owner's Chrome is already holding open.
    expect(labels).not.toContain("Restart");
    expect(labels).not.toContain("Hand off");
    // And the live view link goes: that browser has no debugging port.
    expect(nytimes.querySelector("a.button")).toBeNull();

    click(nytimes, "Done");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(posts().map((c) => c.path)).toEqual(["/api/profiles/nytimes/handoff/done"]);
  });

  /**
   * Stop and Sleep sit side by side, M21, because they are not the same thing:
   * a stopped profile stays stopped until somebody starts it, and a sleeping
   * one wakes on the next request. The owner's Stop still means stop.
   */
  it("offers Sleep only where the verdict already says the profile may", async () => {
    const may = {
      ...status,
      profiles: status.profiles.map((p) =>
        p.id === "anon"
          ? { ...p, state: "running" as const, sleep: { may_sleep: true, reason: "nothing_to_lose", detail: "x" } }
          : { ...p, state: "running" as const, sleep: { may_sleep: false, reason: "cookies_at_risk", detail: "y" } },
      ),
    };
    const document = await renderDashboard(may);
    const cards = [...document.querySelectorAll(".profile")];
    const labels = (card: Element) => [...card.querySelectorAll("button")].map((b) => b.textContent);

    const anon = cards.find((c) => c.textContent?.includes("anon"))!;
    expect(labels(anon)).toContain("Sleep");
    // Stop is still there: sleeping does not replace stopping.
    expect(labels(anon)).toContain("Stop");

    const nytimes = cards.find((c) => c.textContent?.includes("nytimes"))!;
    expect(labels(nytimes)).not.toContain("Sleep");

    click(anon, "Sleep");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(posts().map((c) => c.path)).toEqual(["/api/profiles/anon/sleep"]);
  });

  /**
   * The number the owner compares against their own `ps`, and it says which
   * number it is.
   *
   * It said "MB RSS" for about an hour on 15 September, which was honest and
   * still the wrong figure: summed RSS reads 1145 MB where the footprint is
   * 402, and it falls under memory pressure rather than rising. The card shows
   * footprint now and says so.
   */
  it("labels the memory figure as footprint, and says measuring before the first sample", async () => {
    const withSample = {
      ...status,
      profiles: status.profiles.map((p) =>
        p.id === "anon" ? { ...p, footprint_mb: 402 } : p,
      ),
    };
    const document = await renderDashboard(withSample);
    const anon = [...document.querySelectorAll(".profile")].find((c) =>
      c.textContent?.includes("anon"),
    )!;
    expect(anon.textContent).toContain("402 MB footprint");
    expect(anon.textContent).not.toContain("MB RSS");
  });

  /**
   * "may sleep" from a jar read before the browser loaded a page is not the
   * same claim as "may sleep" from one read after, M21, and on 15 September
   * nobody could tell those apart without going through the event log.
   */
  it("says which kind of reading the sleep verdict rests on", async () => {
    const doc = {
      ...status,
      profiles: status.profiles.map((p) =>
        p.id === "anon"
          ? {
              ...p,
              sleep: {
                may_sleep: false,
                reason: "not_checked",
                detail: "read before a page was loaded",
                reading: "before any navigation" as const,
              },
            }
          : p,
      ),
    };
    const document = await renderDashboard(doc);
    const anon = [...document.querySelectorAll(".profile")].find((c) =>
      c.textContent?.includes("anon"),
    )!;
    expect(anon.textContent).toContain("stays up");
    expect(anon.textContent).toContain("read before any navigation");
  });

  it("disables a button while its request is in flight", async () => {
    const document = await renderDashboard(status);
    const anon = [...document.querySelectorAll(".profile")].find((c) =>
      c.textContent?.includes("anon"),
    )!;
    const button = click(anon, "Stop");
    expect(button.disabled).toBe(true);
  });

  it("posts resolve with the owner's resolution from a challenge row", async () => {
    const registry = runningRegistry();
    registry.store.insertChallenge({
      id: "ch_open",
      profile: "nytimes",
      kind: "login",
      url: "https://myaccount.nytimes.com/auth/login",
      title: "Log in",
      detected_at: new Date().toISOString(),
      detected_during: "keepalive",
      session_id: null,
      handler: "notify",
      resolved_at: null,
      resolution: null,
      resolve_seconds: null,
      acknowledged_at: null,
    });

    const document = await renderDashboard(registry.status());
    const section = document.getElementById("attention-section")!;
    answerConfirm = false;
    click(section, "Resolved");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(posts()).toEqual([]);
    expect(confirms).toEqual([expect.stringContaining("Say you cleared")]);
    answerConfirm = true;
    click(section, "Resolved");
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(posts()).toEqual([
      {
        path: "/api/challenges/ch_open/resolve",
        method: "POST",
        body: { resolution: "human" },
      },
    ]);
  });

  it("posts breaker/close from a breaker row", async () => {
    const registry = runningRegistry();
    const breaker = registry.breaker("anon");
    for (let i = 0; i < breaker.config.trip_after; i++) breaker.record();

    const document = await renderDashboard(registry.status());
    const section = document.getElementById("attention-section") as HTMLElement;
    expect(section.hidden).toBe(false);
    expect(section.textContent).toContain("anon: breaker open");

    // Card W5: asked once more by the browser itself, naming the profile; a no sends nothing.
    answerConfirm = false;
    click(section, "Close breaker");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(posts()).toEqual([]);
    expect(confirms).toEqual([expect.stringContaining("the anon profile")]);
    // A no that came back at once is the browser hiding the question, and the page says so.
    const note = document.getElementById("question-hidden")!;
    expect(note.hidden).toBe(false);
    // A no that took a person's time says nothing.
    const window = document.defaultView!;
    const mock = window.confirm;
    Object.defineProperty(window, "confirm", { configurable: true, value: () => { const until = Date.now() + 80; while (Date.now() < until); return false; } });
    click(section, "Close breaker");
    expect(note.hidden).toBe(true);
    expect(posts()).toEqual([]);
    Object.defineProperty(window, "confirm", { configurable: true, value: mock });
    answerConfirm = true;
    click(section, "Close breaker");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(posts().map((c) => c.path)).toEqual(["/api/profiles/anon/breaker/close"]);
  });

  it("posts acknowledge from a crash-loop row", async () => {
    const registry = runningRegistry();
    registry.attach({
      profile: registry.anon,
      state: "crashed",
      pid: null,
      memMb: null,
      browser: null,
      crashLooped: true,
      on(event: string, listener: (state: string) => void) {
        if (event === "state") listener("crashed");
      },
    } as unknown as ChromeSupervisor);

    const document = await renderDashboard(registry.status());
    const section = document.getElementById("attention-section")!;
    click(section, "Acknowledge");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(posts().map((c) => c.path)).toEqual(["/api/challenges/crashloop%3Aanon/acknowledge"]);
  });
});

/**
 * A shared-session profile's sites, nested in its card, M22.
 *
 * Nested and not promoted. A site has no Chrome, no port, no breaker and no
 * sleep verdict, and a card is the shape this dashboard uses for something
 * that has all four — a `google` profile with 55 sites rendered as 56 cards
 * would say at a glance, and wrongly, that the daemon is running 56 browsers.
 */
describe("the sites under a profile that shares one session", () => {
  function withSitesStatus(): StatusDocument {
    const config = parseConfig(
      configYaml((doc: any) => {
        doc.profiles.push({
          id: "google",
          class: "subs",
          cdp_port: 7717,
          login: "google",
          domains: ["myaccount.google.com.invalid"],
          secrets: { account_email: "env:GOOGLE_EMAIL" },
          sites: [
            {
              id: "runpod",
              domains: ["runpod.io"],
              keepalive: {
                every: "5d",
                url: "https://www.runpod.io/console/home",
                calibrated: false,
              },
            },
            { id: "figma", domains: ["figma.com"], keepalive: { every: "3d", url: "https://www.figma.com/files" } },
          ],
        });
      }),
    );
    const registry = new Registry({
      config,
      store: new Store(":memory:"),
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    registry.markBooted();
    registry.store.setSiteKeepalive({
      profile: "google",
      site: "figma",
      last_at: new Date().toISOString(),
      last_result: "login_required",
      next_at: new Date(Date.now() + 3600_000).toISOString(),
    });
    return registry.status();
  }

  it("puts every site inside the profile's card and adds no cards", () => {
    const before = runningRegistry().status().profiles.length;
    const status = withSitesStatus();
    return renderDashboard(status).then((document) => {
      const cards = document.querySelectorAll("#profiles .profile");
      // One card more than before, for the profile — not three.
      expect(cards.length).toBe(before + 1);

      const card = [...cards].find((c) => c.querySelector(".profile-id")?.textContent === "google")!;
      const sites = card.querySelectorAll(".sites li");
      expect([...sites].map((li) => li.querySelector(".site-id")?.textContent)).toEqual([
        "runpod",
        "figma",
      ]);
      expect(card.querySelector(".sites h3")?.textContent).toBe("sites (2)");
    });
  });

  /**
   * And a site's sign-out is a site's. It is shown on the site's row and the
   * profile's `auth` is untouched, which is the display half of the rule that
   * keeps a site's `login_required` out of the profile's keep-alive row.
   */
  it("shows a signed-out site without saying the profile is signed out", async () => {
    const status = withSitesStatus();
    const google = status.profiles.find((p) => p.id === "google")!;
    expect(google.auth).not.toBe("login_required");

    const document = await renderDashboard(status);
    const card = [...document.querySelectorAll("#profiles .profile")].find(
      (c) => c.querySelector(".profile-id")?.textContent === "google",
    )!;
    const figma = [...card.querySelectorAll(".sites li")].find(
      (li) => li.querySelector(".site-id")?.textContent === "figma",
    )!;
    expect(figma.querySelector(".site-result")?.getAttribute("data-result")).toBe("login_required");
    // Card GS1: the card says what to do, not the word the store keeps.
    expect(figma.querySelector(".site-result")?.textContent).toBe("every 3d, sign in");
  });

  /**
   * An uncalibrated site says so, rather than leaving `unknown` beside a site
   * name to be read as something wrong with the site. It is not: nobody has
   * told it what being signed in looks like.
   */
  it("names an uncalibrated site as uncalibrated", async () => {
    const document = await renderDashboard(withSitesStatus());
    const card = [...document.querySelectorAll("#profiles .profile")].find(
      (c) => c.querySelector(".profile-id")?.textContent === "google",
    )!;
    const runpod = [...card.querySelectorAll(".sites li")].find(
      (li) => li.querySelector(".site-id")?.textContent === "runpod",
    )!;
    expect(runpod.querySelector(".site-note")?.textContent).toBe("not calibrated");
  });

  /**
   * And a profile with no sites gets no section at all. An empty "Sites"
   * heading on ten cards is worse than the feature not existing.
   */
  /**
   * Card SO1: the card that said "signed out" was closed after a day, and nothing said so since.
   */
  it("says signed out since a date, with no attempt open, and counts them above the cards", async () => {
    const lapsed: StatusDocument = structuredClone(runningRegistry().status());
    const nytimes = lapsed.profiles.find((profile) => profile.id === "nytimes")!;
    nytimes.signed_out = { since: "2026-12-20T09:00:00.000Z" };
    const document = await renderDashboard(lapsed);
    const card = [...document.querySelectorAll(".profile")].find((c) => c.textContent?.includes("nytimes"))!;
    expect(card.textContent).toMatch(/signed out\s*since .*20.*; no attempt is open/);
    expect(document.querySelector("#signed-out-count")!.textContent).toBe("1 signed out, no attempt open: nytimes");
    expect((document.querySelector("#signed-out-count") as HTMLElement).hidden).toBe(false);
    // And a daemon that says nothing of the kind shows nothing of the kind.
    const clean = await renderDashboard(runningRegistry().status());
    expect((clean.querySelector("#signed-out-count") as HTMLElement).hidden).toBe(true);
    expect(clean.querySelector("#profiles")!.textContent).not.toContain("no attempt is open");
  });

  /**
   * Card TK1: the box accepts the owner's Tailscale login without a token, and the page asked for one before trying anything.
   */
  it("tries one request before it asks for the token, and asks only when it is refused", async () => {
    const accepted = await renderDashboard(status, { token: false });
    expect(calls.map((call) => call.path)).toContain("/api/status");
    expect((accepted.querySelector("#token-dialog") as HTMLDialogElement).open).toBe(false);
    expect(accepted.querySelector(".profile")).not.toBeNull();
    const refused = await renderDashboard(status, { token: false, refuse: true });
    expect(calls.map((call) => call.path)).toContain("/api/status");
    expect((refused.querySelector("#token-dialog") as HTMLDialogElement).open).toBe(true);
    expect(refused.querySelector("#banner")!.textContent).toContain("This page isn't signed in yet");
  });

  it("shows a link at the top only where what it opens is set up", async () => {
    const hidden = (document: Document) => ["link-front", "link-payments", "link-keys"].map((id) => (document.getElementById(id) as HTMLElement).hidden);
    const stamped = (parts: string) => renderDashboard(status, { parts });
    expect(hidden(await stamped(""))).toEqual([true, true, true]);
    expect(hidden(await stamped("front"))).toEqual([false, true, true]);
    expect(hidden(await stamped("bridge catalog payments"))).toEqual([true, false, false]);
    // A page served without the line shows them all, as before.
    expect(hidden(await renderDashboard(status))).toEqual([false, false, false]);
  });

  it("says a program's sign-in ending once: under Attention with its command, then under Accounts once that row is acknowledged", async () => {
    const words = "Claude Code's sign-in on mini ends on December 28 at 12:10 AM. Sign in again in a terminal with claude auth login.";
    const item = { id: "program:signin:claude-code", type: "program", profile: "claude-code", since: "2026-12-21T05:10:00.000Z", action: "acknowledge", kind: null, url: null, live_url: null, until: "2026-12-28T05:10:00.000Z", detail: words, ask: `${words} Acknowledge hides this row.` };
    const accounts = [{ words, command: "claude auth login" }];
    const commands = (document: Document) => ["#attention-section", "#accounts-section"].map((id) => [...document.querySelectorAll(`${id} code`)].map((c) => c.textContent));
    const both = await renderDashboard({ ...status, attention: [item], accounts } as never);
    expect(commands(both)).toEqual([["claude auth login"], []]);
    expect((both.querySelector("#accounts-section") as HTMLElement).hidden).toBe(true);
    const acknowledged = await renderDashboard({ ...status, attention: [], accounts } as never);
    expect(commands(acknowledged)).toEqual([[], ["claude auth login"]]);
  });

  it("adds nothing to a card for a profile with no sites", async () => {
    const document = await renderDashboard(runningRegistry().status());
    expect(document.querySelectorAll("#profiles .sites").length).toBe(0);
  });
});

describe("the first page's two parts (card w1-first-page)", () => {
  const details = (document: Document) => document.getElementById("details") as HTMLDetailsElement;

  it("keeps what needs the person outside Details, and everything else inside, closed", async () => {
    const document = await renderDashboard(status);
    expect(details(document).open).toBe(false);
    for (const id of ["link-front", "link-payments", "link-keys", "quiet-on", "seats-claim", "attention-section", "accounts-section", "not-working-section", "signed-out-count", "banner", "stale", "ask-section", "places-section", "phone-section", "connect-section", "seats-pair"])
      expect(details(document).contains(document.getElementById(id)), id).toBe(false);
    for (const id of ["service-bind", "service-home-ip", "quiet", "remember-reading", "profiles", "seats-section", "feeds-section", "events", "config-text"])
      expect(details(document).contains(document.getElementById(id)), id).toBe(true);
  });

  it("opens Details as this browser left it, and notes each opening and closing", async () => {
    const document = await renderDashboard(status, { stored: { "onebrowser.details": "open" } });
    const window = document.defaultView!;
    expect(details(document).open).toBe(true);
    for (const [open, kept] of [[false, "closed"], [true, "open"]] as const) {
      details(document).open = open;
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(window.localStorage.getItem("onebrowser.details")).toBe(kept);
    }
  });
});
