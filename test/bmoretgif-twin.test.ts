/**
 * M40: bmoreTGIF's hosted twin, the mirror's second tab (4b800b6). The
 * daemon's page script runs there against Firestore's copy through two
 * hooks; pinned here, in jsdom, without Firebase:
 *
 * - the copy's documents made into the page's state (bmoretgif-state.js): the
 *   weekend asked for or the latest, the issue parsed, pictures as data:
 *   addresses only when they are pictures;
 * - the page on the copy: no buttons, no call to the daemon, what was left
 *   out shown, pictures from the copy (a missing one a placeholder), the
 *   earlier weekends linked, the curators counted with the questionable said;
 * - the twin's markup the daemon page's, its files in the build, and the tab
 *   bar on both of the mirror's pages.
 */
import { readFileSync, readdirSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";
import { fridayToShow, hasPicture, issueOf, pictureUrl, previewFrom, previewPageUrl, requestSaid, runRequestFrom, sourcesRequestFrom, sourcesSaid, stateFrom } from "../hosting/bmoretgif-state.js";
import { absent } from "./docs-here.ts";

const TWIN = readFileSync("hosting/bmoretgif.html", "utf8");
const DAEMON_PAGE = readFileSync("src/ui/bmoretgif.html", "utf8");
const APP = readFileSync("src/ui/bmoretgif.js", "utf8");
/** The filter module the pages load first (plan 5c7455f). */
const FILTER = readFileSync("src/ui/bmoretgif-filter.js", "utf8");

const ISSUE = {
  weekend: { fri: "2026-10-23", sat: "2026-10-24", sun: "2026-10-25" },
  assembledAt: "2026-10-23T12:49:48.000Z",
  sources: [
    { id: "bmoreart", label: "BmoreArt", url: "https://bmoreart.test/events", state: "ok" },
    { id: "cards", label: "Code Cards", url: "https://cards.test/", state: "ok", curated: "questionable" },
  ],
  happenings: [
    { id: "2026-10-23-a", title: "A show", start: "2026-10-23T19:00", dayLabel: "Fri 7p", venue: "Hall", mapUrl: null, primaryUrl: "https://hall.test/a", secondary: [], image: { width: 1000, height: 750 }, blurb: "Six printmakers.", sources: ["bmoreart", "cards"], section: "one-weekend" },
    { id: "2026-10-24-b", title: "B show", start: "2026-10-24T19:00", dayLabel: "Sat 7p", venue: null, mapUrl: null, primaryUrl: null, secondary: [], image: { width: 800, height: 600 }, blurb: "", sources: ["bmoreart"], section: "one-weekend" },
  ],
  excluded: [
    { title: "Meetup night", reason: "uncurated", why: "no curated source highlighted it", start: "2026-10-24T18:00", sources: ["cards"] },
    { title: "Photograph 51", reason: "outside-city", why: "its place is outside Baltimore City", start: "2026-10-23T19:00", sources: ["bmoreart"], url: "https://www.ccbc.test/p51", place: { name: "F. Scott Black Theatre at CCBC Essex", address: "7201 Rossville Blvd, Baltimore, MD 21237", mapsUrl: "https://maps.google.com/?cid=1" } },
  ],
};
const META = { latest: "2026-10-23", fridays: ["2026-10-23", "2026-10-16"], publishedAt: "2026-10-23T13:05:00.000Z" };
const WEEKEND_DOC = { friday: "2026-10-23", issue: JSON.stringify(ISSUE), counts: { happenings: 2 }, pictures: ["2026-10-23-a"], publishedAt: "2026-10-23T13:05:00.000Z" };
const JPEG = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAEBAQ==";

describe("the copy's documents, as the page's state", () => {
  it("shows the weekend asked for when the copy holds it, else the latest", () => {
    expect(fridayToShow("?friday=2026-10-16", META)).toBe("2026-10-16");
    expect(fridayToShow("?friday=2026-10-09", META)).toBe("2026-10-23");
    expect(fridayToShow("?friday=../x", META)).toBe("2026-10-23");
    expect(fridayToShow("", { fridays: ["2026-10-16"] })).toBe("2026-10-16");
    expect(fridayToShow("", {})).toBeNull();
  });

  it("answers as the daemon does, with no run, no doc, and the copy's flag", () => {
    const state = stateFrom(META, WEEKEND_DOC, META.fridays);
    expect(state.issue).toEqual(ISSUE);
    expect(state).toMatchObject({ enabled: true, weekend: ISSUE.weekend, operator: false, mirror: true, fridays: META.fridays, status: { running: false } });
    expect(state.latest).toMatchObject({ friday: "2026-10-23", state: "ok", finished: ISSUE.assembledAt, doc_url: null, pdf_url: null, counts: { happenings: 2 } });
    expect(stateFrom(META, null).issue).toBeNull();
    // The Make tab's sources, from the copy's meta as the daemon lists them; none when the meta has none.
    const listed = [{ id: "bmoreart", label: "BmoreArt", kind: "page", lastRead: "https://bmoreart.test/events", lastReadAt: "2026-10-30T09:58:03.000Z", lastReadRun: 46, enabled: true, starred: false }];
    expect(stateFrom({ ...META, sources: [...listed, null as never] }, WEEKEND_DOC).sources).toEqual(listed);
    expect(stateFrom(META, WEEKEND_DOC)).not.toHaveProperty("sources");
    // Plan 87860cc: a degraded run set aside on this weekend is said; another weekend's, or an ok one, is not.
    const latestRun = { id: 8, friday: "2026-10-23", state: "degraded", finished: "2026-10-23T19:47:04.000Z", read: 5, sources: 13, reason: "read 5 of 13 sources" };
    expect(stateFrom({ ...META, latestRun }, WEEKEND_DOC).setAside).toEqual({ finished: "2026-10-23T19:47:04.000Z", read: 5, sources: 13, reason: "read 5 of 13 sources" });
    // Plan 2f92b11: its reason rides with it, so the copy's line can say the model refused it.
    const refused = { ...latestRun, read: 13, reason: "the model refused 87 of 91 checks (402, credits depleted)" };
    expect(stateFrom({ ...META, latestRun: refused }, WEEKEND_DOC).setAside).toMatchObject({ read: 13, reason: "the model refused 87 of 91 checks (402, credits depleted)" });
    expect(stateFrom({ ...META, latestRun: { ...latestRun, friday: "2026-10-16" } }, WEEKEND_DOC).setAside).toBeNull();
    expect(stateFrom({ ...META, latestRun: { ...latestRun, state: "ok" } }, WEEKEND_DOC).setAside).toBeNull();
    expect(stateFrom(META, WEEKEND_DOC).setAside).toBeNull();
    expect(issueOf({ issue: "{not json" })).toBeNull();
    expect(issueOf({ issue: { happenings: [] } })).toBeNull();
    expect(issueOf({ issue: ISSUE })).toEqual(ISSUE);
  });

  it("makes a published picture a data: address only when it is a picture", () => {
    expect(pictureUrl({ contentType: "image/jpeg", base64: JPEG })).toBe(`data:image/jpeg;base64,${JPEG}`);
    expect(pictureUrl({ contentType: "text/html", base64: JPEG })).toBeNull();
    expect(pictureUrl({ contentType: "image/svg+xml", base64: JPEG })).toBeNull();
    expect(pictureUrl({ contentType: "image/jpeg", base64: 'x"><script>' })).toBeNull();
    expect(pictureUrl(null)).toBeNull();
    expect(hasPicture(WEEKEND_DOC, "2026-10-23-a")).toBe(true);
    expect(hasPicture(WEEKEND_DOC, "2026-10-24-b")).toBe(false);
  });

  /** Plan 316f530: Publish's preview, as the daemon's route answers it, from the weekend document's summary. */
  it("answers the newest preview from the weekend's summary, and a page only when it is that preview's picture", () => {
    const preview = { n: 3, at: "2026-10-25T17:05:00.000Z", pages: 2, current: true, published: null };
    expect(previewFrom({ ...WEEKEND_DOC, preview })).toEqual({ friday: "2026-10-23", preview });
    expect(previewFrom({ ...WEEKEND_DOC, preview: { ...preview, current: "yes" } })!.preview.current).toBe(false);
    for (const bad of [null, { ...preview, n: 0 }, { ...preview, pages: "2" }, { ...preview, n: 1.5 }]) expect(previewFrom({ ...WEEKEND_DOC, preview: bad as never })).toBeNull();
    expect(previewFrom({ ...WEEKEND_DOC, friday: "../x", preview })).toBeNull();
    // Plan ef71ef8: its card pages kept, each a page and an id, so Publish filters here; none when the mirror sent none.
    const cards = [{ page: 3, id: "2026-10-23-a" }, { page: 0, id: "x" }, { page: 4.5, id: "y" }, { page: 4, id: "" }, null, { page: 5, id: "2026-10-24-b", extra: 1 }];
    expect(previewFrom({ ...WEEKEND_DOC, preview: { ...preview, cards } })!.preview.cards).toEqual([{ page: 3, id: "2026-10-23-a" }, { page: 5, id: "2026-10-24-b" }]);
    expect(previewFrom({ ...WEEKEND_DOC, preview: { ...preview, cards: [] } })!.preview.cards).toEqual([]);
    expect(previewFrom({ ...WEEKEND_DOC, preview: { ...preview, cards: "3" } })!.preview).not.toHaveProperty("cards");
    expect(previewFrom(null)).toBeNull();
    expect(previewPageUrl({ n: 3, k: 1, contentType: "image/jpeg", base64: JPEG }, 3)).toBe(`data:image/jpeg;base64,${JPEG}`);
    // An older preview's page left behind, or one that is not a picture.
    expect(previewPageUrl({ n: 2, k: 1, contentType: "image/jpeg", base64: JPEG }, 3)).toBeNull();
    expect(previewPageUrl({ n: 3, k: 1, contentType: "text/html", base64: JPEG }, 3)).toBeNull();
    expect(previewPageUrl(null, 3)).toBeNull();
  });
});

let dom: JSDOM;
afterEach(() => dom?.window.close());

async function openTwin(pictures: Record<string, string | null>, meta: typeof META & { latestRun?: unknown } = META, weekendDoc: typeof WEEKEND_DOC = WEEKEND_DOC) {
  dom = new JSDOM(TWIN, { url: "https://app.example.org/bmoretgif.html", pretendToBeVisual: true, runScripts: "outside-only" });
  const { window } = dom;
  const fetched: string[] = [];
  Object.defineProperty(window, "fetch", { configurable: true, value: async (path: string) => (fetched.push(path), { ok: false, status: 599, json: async () => ({}) }) });
  const asked: string[] = [];
  // What bmoretgif-mirror.js sets, once signed in.
  Object.assign(window, {
    bmoretgifBackend: async (path: string, method = "GET") => {
      asked.push(`${method} ${path}`);
      const body = path === "/api/bmoretgif" ? stateFrom(meta as never, weekendDoc, meta.fridays) : { error: "not_here" };
      return { ok: path === "/api/bmoretgif", status: path === "/api/bmoretgif" ? 200 : 404, json: async () => body };
    },
    bmoretgifPicture: async (_friday: string, id: string) => pictures[id] ?? null,
  });
  window.document.body.dataset.gate = "in";
  window.eval(FILTER);
  window.eval(APP);
  for (let i = 0; i < 6; i++) await new Promise((resolve) => window.setTimeout(resolve, 0));
  return { window, fetched, asked };
}

/** Plans 289b728, d4ec37c: a run asked for from the copy, as a request the daemon answers. */
describe("a run asked for from the copy", () => {
  it("is the request's fields as the rules take them, all sources as null", () => {
    expect(runRequestFrom({ friday: "2026-10-23", fresh: 1, pictures: "later", extra: "x" } as never, "uid-1", "TS")).toEqual({ friday: "2026-10-23", sources: null, fresh: true, pictures: "later", at: "TS", by: "uid-1" });
    expect(runRequestFrom({ friday: "2026-10-30", sources: ["beat", 3], pictures: "soon" } as never, "uid-1", "TS")).toEqual({ friday: "2026-10-30", sources: ["beat"], fresh: false, pictures: "now", at: "TS", by: "uid-1" });
  });

  it("says the daemon's answer", () => {
    expect(requestSaid(undefined)).toBe("Asked for. Waiting for the daemon…");
    expect(requestSaid({ status: "queued" })).toBe("Queued: the daemon will start it.");
    expect(requestSaid({ status: "running", runId: 14 })).toBe("Running: run 14.");
    expect(requestSaid({ status: "done", runId: 14 })).toBe("Done: run 14. Drafts are on the tailnet page.");
    expect(requestSaid({ status: "refused", message: "expired while the daemon was away" })).toBe("Refused: expired while the daemon was away.");
  });

  it("is offered to an account the requests' rules admit, writes through the copy's backend, and follows the request", async () => {
    dom = new JSDOM(TWIN, { url: "https://app.example.org/bmoretgif.html#make", pretendToBeVisual: true, runScripts: "outside-only" });
    const { window } = dom;
    const asked: unknown[] = [];
    Object.assign(window, {
      bmoretgifCanRequest: true,
      bmoretgifBackend: async (path: string, method = "GET", body?: unknown) => {
        asked.push([method, path, body]);
        if (path.split("?")[0] === "/api/bmoretgif") return { ok: true, status: 200, json: async () => stateFrom(META as never, WEEKEND_DOC, META.fridays) };
        return { ok: true, status: 202, json: async () => ({ started: false, request: "req-1" }) };
      },
      bmoretgifPicture: async () => null,
      bmoretgifWatchRequest: (id: string, said: (text: string) => void) => said(`watching ${id}: ${requestSaid({ status: "running", runId: 14 })}`),
    });
    window.document.body.dataset.gate = "in";
    window.eval(FILTER);
    window.eval(APP);
    for (let i = 0; i < 6; i++) await new Promise((resolve) => window.setTimeout(resolve, 0));
    const doc = window.document;
    expect(doc.getElementById("run")!.hidden).toBe(false);
    expect(doc.getElementById("shell")!.hidden).toBe(false);
    // The owner chooses the weekend in the header: no line of them besides.
    expect(doc.getElementById("weekends")).toBeNull();
    // Drafts are never copied here.
    expect(doc.getElementById("run-drafts")!.hidden).toBe(true);
    (doc.getElementById("run-start") as HTMLButtonElement).click();
    for (let i = 0; i < 6; i++) await new Promise((resolve) => window.setTimeout(resolve, 0));
    // No `by`: the copy's request is the daemon's to name (plan 3d9f028).
    expect(asked.at(-1)).toEqual(["POST", "/api/bmoretgif/assemble", { friday: "2026-10-23", fresh: false, pictures: "now" }]);
    expect(doc.getElementById("run-status")!.textContent).toBe("watching req-1: Running: run 14.");
  });
});

/** The owner's ask (30 October): the Make tab's sources saved from the copy, as `bmoretgif/sourcesRequest`. */
describe("the sources saved from the copy", () => {
  it("writes the request whole, the three lists of ids and who asked, and says the daemon's answer", () => {
    expect(sourcesRequestFrom({ order: ["a", "b", 3], enabled: ["a"], starred: [] }, "uid-1", "AT")).toEqual({ order: ["a", "b"], enabled: ["a"], starred: [], at: "AT", by: "uid-1" });
    // Every list there, empty when the body has none: the rules take all three.
    expect(sourcesRequestFrom({ order: ["a"] }, "uid-1", "AT")).toEqual({ order: ["a"], enabled: [], starred: [], at: "AT", by: "uid-1" });
    expect(sourcesSaid({ status: "applied" })).toEqual({ said: "Saved by the daemon: the next make reads the ticked sources in this order.", refused: false });
    expect(sourcesSaid({ status: "refused", message: '"enabled" must tick at least one source' })).toEqual({ said: 'Not saved, the daemon refused it: "enabled" must tick at least one source.', refused: true });
    expect(sourcesSaid(undefined)).toEqual({ said: "Asked for. Waiting for the daemon…", refused: false });
  });

  /** Plan 08259fa (1): the copy's Make tab says where to ask a source for a listing, from the mirror's list. */
  it("ends a source's background with its Submit line, as the daemon's page does", async () => {
    dom = new JSDOM(TWIN, { url: "https://app.example.org/bmoretgif.html#make", pretendToBeVisual: true, runScripts: "outside-only" });
    const { window } = dom;
    const sources = [
      { id: "bmoreart", label: "BmoreArt", kind: "page", submit: "https://bmoreart.test/submit-events", enabled: true, starred: false },
      { id: "cards", label: "Code Cards", kind: "page", submit: "none (automated crawl)", enabled: true, starred: false },
    ];
    Object.assign(window, {
      bmoretgifCanRequest: true,
      bmoretgifBackend: async (path: string) => ({ ok: true, status: 200, json: async () => stateFrom({ ...META, sources } as never, WEEKEND_DOC, META.fridays) }),
      bmoretgifPicture: async () => null,
    });
    window.document.body.dataset.gate = "in";
    window.eval(FILTER);
    window.eval(APP);
    for (let i = 0; i < 6; i++) await new Promise((resolve) => window.setTimeout(resolve, 0));
    const said = [...window.document.querySelectorAll("#run-source-list .submit")].map((line) => [line.textContent, line.querySelector("a")?.getAttribute("href") ?? null]);
    expect(said).toEqual([["Submit: https://bmoreart.test/submit-events", "https://bmoreart.test/submit-events"], ["Submit: none (automated crawl)", null]]);
  });

  it("saves a tick, a star or a move through the copy's backend, follows the daemon's answer, and goes back when refused", async () => {
    dom = new JSDOM(TWIN, { url: "https://app.example.org/bmoretgif.html#make", pretendToBeVisual: true, runScripts: "outside-only" });
    const { window } = dom;
    const asked: unknown[] = [];
    let answer: { status?: string; message?: string } = { status: "applied" };
    const sources = [
      { id: "bmoreart", label: "BmoreArt", kind: "page", lastRead: "https://bmoreart.test/events", lastReadAt: "2026-10-23T09:58:00.000Z", lastReadRun: 46, enabled: true, starred: false },
      { id: "cards", label: "Code Cards", kind: "page", lastRead: null, lastReadAt: null, lastReadRun: null, enabled: true, starred: true },
    ];
    Object.assign(window, {
      bmoretgifCanRequest: true,
      bmoretgifBackend: async (path: string, method = "GET", body?: unknown) => {
        asked.push([method, path, body]);
        if (path.split("?")[0] === "/api/bmoretgif") return { ok: true, status: 200, json: async () => stateFrom({ ...META, sources } as never, WEEKEND_DOC, META.fridays) };
        return { ok: true, status: 202, json: async () => ({ request: "sourcesRequest" }) };
      },
      bmoretgifPicture: async () => null,
      bmoretgifWatchSources: (said: (text: string, refused: boolean) => void) => {
        const got = sourcesSaid(answer);
        said(got.said, got.refused);
      },
    });
    window.document.body.dataset.gate = "in";
    window.eval(FILTER);
    window.eval(APP);
    for (let i = 0; i < 6; i++) await new Promise((resolve) => window.setTimeout(resolve, 0));
    const doc = window.document;
    // The same list as the daemon's page: handles, ticks and stars, and the last-read line.
    expect(doc.querySelectorAll("#run-source-list .handle")).toHaveLength(2);
    expect(doc.querySelector('#run-source-list .source[data-id="cards"] .star')!.getAttribute("aria-pressed")).toBe("true");
    expect(doc.querySelector('#run-source-list .source[data-id="bmoreart"] .reads')!.textContent).toBe("page · https://bmoreart.test/events · read Oct 23 09:58Z, run 46");
    const star = doc.querySelector('#run-source-list .source[data-id="bmoreart"] .star') as HTMLButtonElement;
    star.click();
    for (let i = 0; i < 6; i++) await new Promise((resolve) => window.setTimeout(resolve, 0));
    expect(asked.at(-1)).toEqual(["PUT", "/api/bmoretgif/sources/order", { order: ["bmoreart", "cards"], enabled: ["bmoreart", "cards"], starred: ["bmoreart", "cards"] }]);
    expect(doc.getElementById("run-sources-status")!.textContent).toBe("Saved by the daemon: the next make reads the ticked sources in this order.");
    // Refused by the daemon: said, and the page back as last saved.
    answer = { status: "refused", message: "unknown source" };
    (doc.querySelector('#run-source-list .source[data-id="cards"] input') as HTMLInputElement).click();
    for (let i = 0; i < 6; i++) await new Promise((resolve) => window.setTimeout(resolve, 0));
    expect(doc.getElementById("run-sources-status")!.textContent).toBe("Not saved, the daemon refused it: unknown source.");
    expect((doc.querySelector('#run-source-list .source[data-id="cards"] input') as HTMLInputElement).checked).toBe(true);
  });
});

describe("the page on the copy", () => {
  it("says a later run was set aside, naming the issue shown by when it was assembled", async () => {
    const latestRun = { id: 8, friday: "2026-10-23", state: "degraded", finished: "2026-10-23T19:47:04.000Z", read: 5, sources: 13, reason: "read 5 of 13 sources" };
    const { window } = await openTwin({}, { ...META, latestRun });
    expect(window.document.getElementById("assembled")!.textContent).toMatch(/^A copy of the edition assembled .+: 2 happenings\. The last run \(.+\) read 5 of 13 sources and was set aside; this is the edition assembled .+\.$/);
    // Plan 2f92b11: one the model refused says so.
    const refused = await openTwin({}, { ...META, latestRun: { ...latestRun, read: 13, reason: "the model refused 87 of 91 checks (402, credits depleted)" } });
    expect(refused.window.document.getElementById("assembled")!.textContent).toMatch(/The last run \(.+\) was set aside: the model refused 87 of 91 checks \(402, credits depleted\); this is the edition assembled .+\.$/);
  });

  it("says who started the make when the weekend's document says it (ab27e3b), and nothing when it does not", async () => {
    const { window } = await openTwin({}, META, { ...WEEKEND_DOC, startedBy: "operator:twin" } as typeof WEEKEND_DOC);
    expect(window.document.getElementById("assembled")!.textContent).toMatch(/^A copy of the edition assembled .+ by you \(twin\): 2 happenings\.$/);
    expect(stateFrom(META, { ...WEEKEND_DOC, startedBy: 7 } as never).latest!.startedBy).toBeNull();
    expect(stateFrom(META, WEEKEND_DOC).latest!.startedBy).toBeNull();
  });

  /** Plan f3b1b78 (c4fba3d): the copy names its run from the weekend document's runId, and says when it was copied. */
  it("opens Review and Publish with the run, when it was assembled and by whom, and when it was copied here", async () => {
    const when = (iso: string) => `${new Date(iso).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }).replace(",", "")}, ${new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
    const doc = { ...WEEKEND_DOC, runId: 51, startedBy: "manager" } as typeof WEEKEND_DOC;
    expect(stateFrom(META, doc).latest!.id).toBe(51);
    const { window } = await openTwin({}, META, doc);
    const said = `Run 51, assembled ${when(ISSUE.assembledAt)} by the manager (test), copied here ${when(WEEKEND_DOC.publishedAt)}; 2 happenings`;
    expect(window.document.getElementById("review-version")!.textContent).toBe(said);
    expect(window.document.getElementById("publish-version")!.textContent).toBe(said);
    // An older document, no runId (or not a number): "A run".
    for (const older of [WEEKEND_DOC, { ...WEEKEND_DOC, runId: "51" }] as (typeof WEEKEND_DOC)[]) {
      expect(stateFrom(META, older).latest!.id).toBeNull();
      const copy = await openTwin({}, META, older);
      expect(copy.window.document.getElementById("review-version")!.textContent).toBe(`A run, assembled ${when(ISSUE.assembledAt)}, copied here ${when(WEEKEND_DOC.publishedAt)}; 2 happenings`);
    }
  });

  it("has no buttons and never calls the daemon; it shows what was left out, and the copy's pictures", async () => {
    const { window, fetched, asked } = await openTwin({ "2026-10-23-a": `data:image/jpeg;base64,${JPEG}`, "2026-10-24-b": "javascript:alert(1)" });
    const doc = window.document;
    expect(fetched).toEqual([]);
    expect(asked).toEqual(["GET /api/bmoretgif"]);
    expect(doc.getElementById("actions")!.hidden).toBe(true);
    expect(doc.getElementById("shell")!.hidden).toBe(true);
    expect(doc.getElementById("assembled")!.textContent).toMatch(/^A copy of the edition assembled .+: 2 happenings\.$/);
    expect(doc.getElementById("left-out")!.hidden).toBe(false);
    expect(doc.querySelector("#excluded li")!.textContent).toBe("Meetup night — no curated source highlighted it (via Code Cards)");
    // Where the city test was decided, linked to its page and its Maps place, for the owner to judge.
    const outside = doc.querySelectorAll("#excluded li")[1]!;
    expect(outside.textContent).toBe("Photograph 51 — its place is outside Baltimore City: F. Scott Black Theatre at CCBC Essex, 7201 Rossville Blvd, Baltimore, MD 21237 (via BmoreArt)");
    expect([...outside.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["https://www.ccbc.test/p51", "https://maps.google.com/?cid=1"]);
    const cards = [...doc.querySelectorAll("#happenings .happening")];
    expect((cards[0]!.querySelector("img.picture") as HTMLImageElement).getAttribute("src")).toBe(`data:image/jpeg;base64,${JPEG}`);
    // Not a picture: a placeholder, never the address.
    expect(cards[1]!.querySelector("img")).toBeNull();
    expect(cards[1]!.querySelector(".picture.none")).not.toBeNull();
    // The curators at the card's foot, the questionable one dimmed (0860600).
    expect([...cards[0]!.querySelectorAll(".foot .icon")].map((i) => [i.textContent, i.classList.contains("dim")])).toEqual([["B", false], ["CC", true]]);
    // The earlier weekends, each its own link; the one shown is not a link.
    expect(doc.getElementById("weekends")!.textContent).toBe("weekends: 2026-10-23 · 2026-10-16");
    expect([...doc.querySelectorAll("#weekends a")].map((a) => a.getAttribute("href"))).toEqual(["?friday=2026-10-16"]);
  });

  /** 3eaf3eb: the copy shows the standing happenings this weekend too, after sold out, compact. */
  it("lists the standing happenings this weekend on the copy, after sold out", async () => {
    const standing = [{ title: "Lithuanian Hall", venue: null, words: "weekly Fri 5p", links: ["https://lithuanianhall.test/"], starts: ["2026-10-23T17:00"], lastSeen: "2026-03-27", from: "record" }];
    const { window } = await openTwin({}, META, { ...WEEKEND_DOC, issue: JSON.stringify({ ...ISSUE, standing }) });
    const doc = window.document;
    expect(doc.getElementById("sold-out")!.nextElementSibling!.id).toBe("standing");
    expect([...doc.querySelectorAll("#standing-list > li")].map((li) => li.textContent)).toEqual(["Lithuanian Hall — weekly Fri 5p lithuanianhall.test (last seen Mar 27)"]);
    expect(doc.querySelector("#standing-list a")!.getAttribute("href")).toBe("https://lithuanianhall.test/");
    expect([...doc.querySelectorAll(".contents li a")].map((a) => a.getAttribute("href"))).toContain("#standing");
  });

  /** d8ed815: on the copy too, a questionable source's uncurated listings are one counted line, opened on demand, and no include. */
  it("collapses a source's uncurated listings into one counted line on the copy", async () => {
    const meetup = (title: string) => ({ title, reason: "uncurated", why: "no curated source highlighted it", start: "2026-10-24T18:00", sources: ["cards"], group: "uncurated", id: title, registryId: 1 });
    const issue = { ...ISSUE, excluded: [meetup("Meetup night"), ISSUE.excluded[1]!, meetup("Meetup day")] };
    const { window } = await openTwin({}, META, { ...WEEKEND_DOC, issue: JSON.stringify(issue) });
    const top = [...window.document.querySelectorAll("#excluded > li")];
    expect(top.map((li) => (li.classList.contains("group") ? li.querySelector("summary")!.textContent : li.firstElementChild!.textContent))).toEqual(["Photograph 51", "Code Cards: 2 listings no curated source highlighted"]);
    expect([...top[1]!.querySelectorAll("details li")].map((li) => li.textContent)).toEqual(["Meetup night", "Meetup day"]);
    expect(window.document.querySelector("#excluded button")).toBeNull();
  });

  /** 6a7c4df (2): the copy's card links a curator's mark to its own page for the happening, as the mini's does. */
  it("links a foot mark to the curator's own page for the happening when the copy's card carries one", async () => {
    const issue = { ...ISSUE, happenings: [{ ...ISSUE.happenings[0]!, curatorPages: [{ source: "cards", url: "https://cards.test/e/a-show" }] }, ...ISSUE.happenings.slice(1)] };
    const { window } = await openTwin({}, META, { ...WEEKEND_DOC, issue: JSON.stringify(issue) });
    const foot = window.document.querySelector("#happenings .happening .foot")!;
    expect([...foot.children].map((c) => [c.tagName, c.getAttribute("href"), c.getAttribute("target"), c.getAttribute("rel"), c.getAttribute("title")])).toEqual([
      ["SPAN", null, null, null, "BmoreArt"],
      ["A", "https://cards.test/e/a-show", "_blank", "noopener", "Code Cards"],
    ]);
  });
});

/** Plan 08259fa (3): the copy cannot publish, so its Publish says where that is done; its Review leads there. */
describe("where publishing happens, on the copy", () => {
  it("says the mini's own page publishes, naming no host, and ends Review with Next: Publish for an account that may ask", async () => {
    dom = new JSDOM(TWIN, { url: "https://app.example.org/bmoretgif.html#publish", pretendToBeVisual: true, runScripts: "outside-only" });
    const { window } = dom;
    Object.assign(window, {
      bmoretgifCanRequest: true,
      bmoretgifBackend: async (path: string) => ({ ok: path.split("?")[0] === "/api/bmoretgif", status: path.split("?")[0] === "/api/bmoretgif" ? 200 : 404, json: async () => (path.split("?")[0] === "/api/bmoretgif" ? stateFrom(META as never, WEEKEND_DOC, META.fridays) : { error: "not_here" }) }),
      bmoretgifPicture: async () => null,
    });
    window.document.body.dataset.gate = "in";
    window.eval(FILTER);
    window.eval(APP);
    for (let i = 0; i < 6; i++) await new Promise((resolve) => window.setTimeout(resolve, 0));
    const doc = window.document;
    const where = doc.getElementById("publish-where")!;
    expect(where.hidden).toBe(false);
    expect(where.textContent).toBe("Publishing happens on onebrowser's own page, with Tailscale on.");
    expect(where.querySelector("a")).toBeNull();
    expect(doc.getElementById("publishing")!.firstElementChild!.id).toBe("publish-version");
    expect(doc.getElementById("review-next")!.hidden).toBe(false);
    // An account the requests' rules do not admit sees the issue alone: no steps, so no Next.
    const { window: reader } = await openTwin({});
    expect(reader.document.getElementById("review-next")!.hidden).toBe(true);
  });

  it("says on Review that cards are edited on the mini's page, linking nothing (plan 1a65511)", async () => {
    for (const admitted of [true, false]) {
      dom = new JSDOM(TWIN, { url: "https://app.example.org/bmoretgif.html#review", pretendToBeVisual: true, runScripts: "outside-only" });
      const { window } = dom;
      Object.assign(window, {
        bmoretgifCanRequest: admitted,
        bmoretgifBackend: async (path: string) => ({ ok: path.split("?")[0] === "/api/bmoretgif", status: path.split("?")[0] === "/api/bmoretgif" ? 200 : 404, json: async () => (path.split("?")[0] === "/api/bmoretgif" ? stateFrom(META as never, WEEKEND_DOC, META.fridays) : { error: "not_here" }) }),
        bmoretgifPicture: async () => null,
      });
      window.document.body.dataset.gate = "in";
      window.eval(FILTER);
      window.eval(APP);
      for (let i = 0; i < 6; i++) await new Promise((resolve) => window.setTimeout(resolve, 0));
      const where = window.document.getElementById("review-where")!;
      expect([where.hidden, where.textContent, where.querySelector("a")]).toEqual([false, "Cards are edited on onebrowser's own page.", null]);
      expect(where.closest("[data-view]")!.getAttribute("data-view")).toBe("review");
    }
  });
});

describe("Publish on the copy", () => {
  it("shows the operator the preview's pages the copy holds, and no button that needs the daemon", async () => {
    dom = new JSDOM(TWIN, { url: "https://app.example.org/bmoretgif.html#publish", pretendToBeVisual: true, runScripts: "outside-only" });
    const { window } = dom;
    const asked: string[] = [];
    const preview = { n: 3, at: "2026-10-25T17:05:00.000Z", pages: 2, current: false, published: null };
    Object.assign(window, {
      bmoretgifCanRequest: true,
      bmoretgifBackend: async (path: string, method = "GET") => {
        asked.push(`${method} ${path}`);
        if (path.split("?")[0] === "/api/bmoretgif") return { ok: true, status: 200, json: async () => stateFrom(META as never, WEEKEND_DOC, META.fridays) };
        if (path === "/api/bmoretgif/2026-10-23/preview") return { ok: true, status: 200, json: async () => previewFrom({ ...WEEKEND_DOC, preview }) };
        return { ok: false, status: 404, json: async () => ({ error: "not_here" }) };
      },
      bmoretgifPicture: async () => null,
      bmoretgifPreviewPage: async (_friday: string, k: number) => (k === 1 ? `data:image/jpeg;base64,${JPEG}` : null),
    });
    window.document.body.dataset.gate = "in";
    window.eval(FILTER);
    window.eval(APP);
    for (let i = 0; i < 8; i++) await new Promise((resolve) => window.setTimeout(resolve, 0));
    const doc = window.document;
    expect(doc.getElementById("publishing")!.hidden).toBe(false);
    expect(doc.getElementById("actions")!.hidden).toBe(true);
    // The publishes are the daemon's: not asked here, and not shown.
    expect(asked.filter((a) => a.includes("publishes"))).toEqual([]);
    expect(doc.getElementById("history-block")!.hidden).toBe(true);
    expect(doc.getElementById("preview-state")!.textContent).toMatch(/^Preview 3, made .+: 2 pages\. The edition has changed since/);
    expect((doc.querySelector("#pages img") as HTMLImageElement).getAttribute("src")).toBe(`data:image/jpeg;base64,${JPEG}`);
    expect(doc.querySelector("#pages .page.none")!.textContent).toBe("Page 2 was not copied here.");
  });

  it("filters the preview's pages by its cards, as the mini's page does (plan ef71ef8)", async () => {
    const issue = { ...ISSUE, happenings: ISSUE.happenings.map((h) => ({ ...h, starts: [h.start] })) };
    const weekend = { ...WEEKEND_DOC, issue: JSON.stringify(issue) };
    const preview = { n: 3, at: "2026-10-25T17:05:00.000Z", pages: 4, current: true, published: null, cards: [{ page: 3, id: "2026-10-23-a" }, { page: 4, id: "2026-10-24-b" }] };
    dom = new JSDOM(TWIN, { url: "https://app.example.org/bmoretgif.html?days=sat#publish", pretendToBeVisual: true, runScripts: "outside-only" });
    const { window } = dom;
    Object.assign(window, {
      bmoretgifCanRequest: true,
      bmoretgifBackend: async (path: string) => {
        if (path.split("?")[0] === "/api/bmoretgif") return { ok: true, status: 200, json: async () => stateFrom(META as never, weekend, META.fridays) };
        if (path === "/api/bmoretgif/2026-10-23/preview") return { ok: true, status: 200, json: async () => previewFrom({ ...weekend, preview }) };
        return { ok: false, status: 404, json: async () => ({ error: "not_here" }) };
      },
      bmoretgifPicture: async () => null,
      bmoretgifPreviewPage: async (_friday: string, k: number) => `data:image/jpeg;base64,${JPEG}#${k}`,
    });
    window.document.body.dataset.gate = "in";
    window.eval(FILTER);
    window.eval(APP);
    for (let i = 0; i < 8; i++) await new Promise((resolve) => window.setTimeout(resolve, 0));
    const doc = window.document;
    expect(doc.getElementById("preview-state")!.textContent).toMatch(/ Showing 3 of its 4 pages with the filter\.$/);
    expect(doc.getElementById("pages")!.children).toHaveLength(3);
  });

  it("says when no preview has been copied here", async () => {
    dom = new JSDOM(TWIN, { url: "https://app.example.org/bmoretgif.html#publish", pretendToBeVisual: true, runScripts: "outside-only" });
    const { window } = dom;
    Object.assign(window, {
      bmoretgifCanRequest: true,
      bmoretgifBackend: async (path: string) =>
        path.split("?")[0] === "/api/bmoretgif" ? { ok: true, status: 200, json: async () => stateFrom(META as never, WEEKEND_DOC, META.fridays) } : { ok: false, status: 404, json: async () => ({ error: "no_preview" }) },
      bmoretgifPicture: async () => null,
      bmoretgifPreviewPage: async () => null,
    });
    window.document.body.dataset.gate = "in";
    window.eval(FILTER);
    window.eval(APP);
    for (let i = 0; i < 8; i++) await new Promise((resolve) => window.setTimeout(resolve, 0));
    expect(window.document.getElementById("preview-state")!.textContent).toBe("No preview of this weekend has been copied here.");
    expect(window.document.querySelectorAll("#pages img")).toHaveLength(0);
  });

  it("filters as the daemon's page does, the copy's ?friday= kept beside the filter (plan ef71ef8)", async () => {
    const issue = { ...ISSUE, happenings: ISSUE.happenings.map((h) => ({ ...h, starts: [h.start] })) };
    const doc = { ...WEEKEND_DOC, issue: JSON.stringify(issue) };
    dom = new JSDOM(TWIN, { url: "https://app.example.org/bmoretgif.html?friday=2026-10-23&days=sat#review", pretendToBeVisual: true, runScripts: "outside-only" });
    const { window } = dom;
    Object.assign(window, {
      bmoretgifCanRequest: true,
      bmoretgifBackend: async (path: string) =>
        path.split("?")[0] === "/api/bmoretgif" ? { ok: true, status: 200, json: async () => stateFrom(META as never, doc, META.fridays) } : { ok: false, status: 404, json: async () => ({ error: "no_preview" }) },
      bmoretgifPicture: async () => null,
      bmoretgifPreviewPage: async () => null,
    });
    window.document.body.dataset.gate = "in";
    window.eval(FILTER);
    window.eval(APP);
    for (let i = 0; i < 8; i++) await new Promise((resolve) => window.setTimeout(resolve, 0));
    expect(window.document.getElementById("filter")!.hidden).toBe(false);
    expect(window.document.getElementById("filter-summary")!.textContent).toBe("Showing 1 of 2 · filter ▾");
    expect([...window.document.querySelectorAll("#happenings article")].map((a) => a.id)).toEqual(["h-2026-10-24-b"]);
    const friday = window.document.querySelector('#filter-days input[value="fri"]') as HTMLInputElement;
    friday.checked = true;
    friday.dispatchEvent(new window.Event("change", { bubbles: true }));
    expect(window.location.search).toBe("?friday=2026-10-23&days=fri,sat");
    expect(window.document.querySelectorAll("#happenings article")).toHaveLength(2);
  });
});

describe("the twin's markup and build", () => {
  const between = (html: string, from: string, to: string) => html.slice(html.indexOf(from), html.indexOf(to)).replace(/\s+/g, " ");

  it("is the daemon page's header, contents and sections", () => {
    expect(between(TWIN, '<header class="shell"', "</main>")).toBe(between(DAEMON_PAGE, '<header class="shell"', "</main>"));
    expect(between(TWIN, '<header class="shell"', "</main>")).toContain('<header class="masthead">');
    for (const id of ["token-dialog", "token-form", "token-input", "token-cancel", "gate", "sign-in", "account", "sign-out"]) expect(TWIN).toContain(`id="${id}"`);
  });

  /** Plan 40e2dc3: /frontpage and /bmoretgif are separate apps; / and the old addresses lead there. */
  it.skipIf(absent(".firebaserc"))("serves the two apps at their own addresses, and leads the old ones there", () => {
    // Since a7023a3, two sites: the owner's app, and the readers' (tgif.example.org, plan 359c0b6) apart from it.
    type Site = { target?: string; site?: string; public?: string; redirects?: { source: string; destination: string; type: number }[]; rewrites?: { source: string; destination: string }[]; trailingSlash?: boolean };
    const sites = JSON.parse(readFileSync("firebase.json", "utf8")).hosting as Site[];
    const hosting = sites.find((s) => s.target === "app")!;
    const readers = sites.find((s) => s.target === "tgif")!;
    // Each by its target, its site named in .firebaserc (3ddfa42): the readers' is bmoretgif, the owner's app onebrowser.
    const named = JSON.parse(readFileSync(".firebaserc", "utf8")).targets.onebrowser.hosting as Record<string, string[]>;
    expect(named).toMatchObject({ app: ["onebrowser"], tgif: ["bmoretgif"] });
    expect(readers.public).not.toBe(hosting.public);
    // Plan 5c7455f: an issue's own page, one file for every /<YYYY-MM-DD>.
    expect(readers.rewrites).toEqual([{ regex: "^/\\d{4}-\\d{2}-\\d{2}/?$", destination: "/issue.html" }]);
    expect(readers.redirects ?? []).toEqual([]);
    expect(hosting.rewrites).toEqual(
      expect.arrayContaining([
        { source: "/frontpage", destination: "/index.html" },
        { source: "/bmoretgif", destination: "/bmoretgif.html" },
      ]),
    );
    // Another of the daemon's pages (plan 6ad784c: /localnews) is the front page's shell, never a file of its own.
    for (const rewrite of hosting.rewrites ?? []) expect(["/index.html", "/bmoretgif.html"]).toContain(rewrite.destination);
    for (const [from, to] of [["/", "/frontpage"], ["/index.html", "/frontpage"], ["/bmoretgif.html", "/bmoretgif"], ["/bmoreTGIF.html", "/bmoretgif"], ["/bmoreTGIF", "/bmoretgif"]]) expect(hosting.redirects).toContainEqual({ source: from, destination: to, type: 301 });
    // Each app's files by "./": an address with no trailing slash keeps them at the root, where they are built.
    expect(hosting.trailingSlash).toBe(false);
  });

  /**
   * Plan b5fb33b: what the hosting builds ship is fetched by anyone (the copy's sign-in is the page's own), so no file
   * either build copies names a tailnet host: scripts/build-hosting.mjs's inputs and scripts/build-tgif.mjs's
   * (hosting/tgif and the shared filter).
   */
  it("ships no tailnet hostname in any file the app or the public site is built from", () => {
    const build = readFileSync("scripts/build-hosting.mjs", "utf8");
    const app = [...build.matchAll(/^\s*\["([^"]+)", "[^"]+"\],$/gm)].map((m) => m[1]!);
    expect(app.length).toBeGreaterThanOrEqual(15);
    expect(app).toEqual(expect.arrayContaining(["hosting/bmoretgif.html", "src/ui/bmoretgif.js", "src/ui/bmoretgif-filter.js"]));
    const site = [...readdirSync("hosting/tgif").map((name) => `hosting/tgif/${name}`), "src/ui/bmoretgif-filter.js"];
    const named = [...app, ...site].filter((file) => /[a-z0-9-]+\.ts\.net\b/i.test(readFileSync(file, "utf8")));
    expect(named).toEqual([]);
  });

  it("ships every file the twin loads, and neither app carries a tab bar to the other", () => {
    const build = readFileSync("scripts/build-hosting.mjs", "utf8");
    const loaded = [...TWIN.matchAll(/(?:href|src)="\.\/([^"]+)"/g)].map((m) => m[1]!).filter((f) => f !== "" && f !== "bmoretgif.html");
    expect(loaded.sort()).toEqual(["bmoretgif-card.css", "bmoretgif-filter.js", "bmoretgif-mirror.css", "bmoretgif-mirror.js", "bmoretgif.css", "bmoretgif.js"]);
    for (const file of [...loaded, "bmoretgif.html", "bmoretgif-state.js"]) expect(build).toContain(`"${file}"]`);
    const front = readFileSync("hosting/index.html", "utf8");
    for (const page of [front, TWIN]) {
      expect(page).not.toContain('class="tabs"');
      expect(page).not.toContain("tabs.css");
    }
    expect(build).not.toContain("tabs.css");
  });
});
