/**
 * Publish's preview, M40 phase 3 (plan 316f530): the issue made in a private
 * Drive folder as publishing makes it, its PDF's pages kept here, and Publish
 * publishing that very preview. A stand-in stands for Drive; the rasteriser
 * is poppler's pdftoppm, run for real when it is installed.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import { ConfigStore } from "../src/config/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { buildApp } from "../src/api/server.ts";
import { forgetIdentities } from "../src/api/identity.ts";
import { BmoretgifRunner } from "../src/bmoretgif/runner.ts";
import {
  isCurrent,
  issueHash,
  latestPreview,
  makePreview,
  PREVIEW_KEEP_MS,
  previewPagePath,
  previewPages,
  pdftoppmBin,
  previewsOf,
  publishThroughPreview,
  type PreviewDeps,
} from "../src/bmoretgif/preview.ts";
import { blankPdf, configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const FRIDAY = "2026-10-23";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bmoretgif-preview-"));
  mkdirSync(join(dir, FRIDAY, "images"), { recursive: true });
  writeFileSync(join(dir, FRIDAY, "images", "a.jpg"), "picture a");
  writeFileSync(join(dir, FRIDAY, "issue.json"), JSON.stringify({ happenings: [{ id: "a", image: { path: join(dir, FRIDAY, "images", "a.jpg") } }] }));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Where the stand-in's doc prints its cards: twelve pages, the front, key and three section pages among them. */
const CARDS = [
  { page: 4, id: "a" },
  { page: 5, id: "b" },
];

/** Drive's stand-in and a rasteriser that writes pdftoppm's names (padded by the page count). */
function deps(over: { pages?: number; printedPages?: number; now?: () => Date; failRaster?: boolean; docs?: PreviewDeps["google"]["docs"]; failTrash?: boolean } = {}) {
  const calls: { op: string; args: unknown[] }[] = [];
  let n = 0;
  const d: PreviewDeps = {
    dir,
    now: over.now,
    google: {
      preview: async (friday) => {
        calls.push({ op: "preview", args: [friday] });
        const pdf = Buffer.from(`%PDF preview ${++n}`);
        return { docId: `doc${n}`, pdf, pdfBytes: pdf.length, exported: "export" as const, images: 1, imagesDropped: 0, imageBytes: 9, descriptionsCut: 0, picturesCroppedAtPrint: 0, picturesScaledAtPrint: 0, cards: CARDS, printedPages: over.printedPages ?? over.pages ?? 12 };
      },
      publish: async (friday, preview) => (calls.push({ op: "publish", args: [friday, preview] }), { docUrl: `https://docs.google.com/document/d/${preview.docId}/edit`, pdfUrl: "https://drive.google.com/file/d/pdf/view" }),
      trash: async (ids) => {
        calls.push({ op: "trash", args: [ids] });
        if (over.failTrash) throw new Error("Drive answered 500");
      },
      ...(over.docs ? { docs: over.docs } : {}),
    },
    run: async (_bin, args) => {
      if (over.failRaster) throw new Error("pdftoppm: Syntax Error");
      const pages = over.pages ?? 12;
      const width = String(pages).length;
      for (let k = 1; k <= pages; k++) writeFileSync(`${args.at(-1)}-${String(k).padStart(width, "0")}.jpg`, `page ${k}`);
    },
  };
  return { d, calls };
}

describe("the issue's hash", () => {
  it("changes with issue.json and with a printed picture's bytes, and is null without an issue", () => {
    const first = issueHash(dir, FRIDAY);
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    expect(issueHash(dir, FRIDAY)).toBe(first);
    writeFileSync(join(dir, FRIDAY, "images", "a.jpg"), "picture a, edited");
    const second = issueHash(dir, FRIDAY);
    expect(second).not.toBe(first);
    writeFileSync(join(dir, FRIDAY, "issue.json"), JSON.stringify({ happenings: [] }));
    expect(issueHash(dir, FRIDAY)).not.toBe(second);
    expect(issueHash(dir, "2026-10-30")).toBeNull();
    expect(issueHash(dir, "../x")).toBeNull();
  });
});

describe("a preview", () => {
  it("is made in Drive, its PDF and pages kept here, numbered, and current until the issue changes", async () => {
    const { d, calls } = deps({ now: () => new Date("2026-10-25T12:00:00Z") });
    const { meta, cleaned, orphans } = await makePreview(d, FRIDAY);
    expect(meta).toEqual({ friday: FRIDAY, n: 1, at: "2026-10-25T12:00:00.000Z", docId: "doc1", issueHash: issueHash(dir, FRIDAY), pages: 12, images: 1, imagesDropped: 0, imageBytes: 9, pdfBytes: 14, exported: "export", descriptionsCut: 0, picturesCroppedAtPrint: 0, picturesScaledAtPrint: 0, cards: CARDS, published: null });
    expect([cleaned, orphans]).toEqual([0, 0]);
    expect(calls.map((c) => c.op)).toEqual(["preview"]);
    const folder = join(dir, FRIDAY, "preview", "1");
    expect(readFileSync(join(folder, "preview.pdf"), "utf8")).toBe("%PDF preview 1");
    // pdftoppm's names, padded by the page count, made three digits.
    expect(readdirSync(folder).filter((f) => f.endsWith(".jpg")).sort().slice(0, 2)).toEqual(["page-001.jpg", "page-002.jpg"]);
    expect(readFileSync(previewPagePath(dir, FRIDAY, 1, 12)!, "utf8")).toBe("page 12");
    expect(previewPagePath(dir, FRIDAY, 1, 13)).toBeNull();
    expect(previewPagePath(dir, FRIDAY, 1, 0)).toBeNull();
    expect(isCurrent(dir, meta)).toBe(true);
    writeFileSync(join(dir, FRIDAY, "images", "a.jpg"), "picture a, changed");
    expect(isCurrent(dir, meta)).toBe(false);
    expect((await makePreview(d, FRIDAY)).meta.n).toBe(2);
    expect(latestPreview(dir, FRIDAY)!.n).toBe(2);
  });

  it("cleans up previews over seven days old but the newest: their unpublished docs trashed, a published one kept in Drive", async () => {
    let now = new Date("2026-10-01T12:00:00Z");
    const { d, calls } = deps({ now: () => now });
    await makePreview(d, FRIDAY);
    const second = (await makePreview(d, FRIDAY)).meta;
    // The second was published: its doc is the published one now.
    writeFileSync(join(dir, FRIDAY, "preview", "2", "meta.json"), JSON.stringify({ ...second, published: { at: "x", docUrl: "d", pdfUrl: "p" } }));
    now = new Date(Date.parse("2026-10-01T12:00:00Z") + PREVIEW_KEEP_MS - 1000);
    await makePreview(d, FRIDAY);
    expect(previewsOf(dir, FRIDAY).map((m) => m.n)).toEqual([1, 2, 3]);
    now = new Date(Date.parse("2026-10-01T12:00:00Z") + PREVIEW_KEEP_MS + 1000);
    const { cleaned } = await makePreview(d, FRIDAY);
    expect(cleaned).toBe(2);
    expect(previewsOf(dir, FRIDAY).map((m) => m.n)).toEqual([3, 4]);
    expect(calls.filter((c) => c.op === "trash").map((c) => c.args[0])).toEqual([["doc1"]]);
  });

  it("keeps each card's page only when the PDF has the doc's pages, so no page is matched to the wrong card (plan ef71ef8)", async () => {
    // A card that ran onto a second page: 13 pages printed where the doc lays out 12.
    const spilled = deps({ pages: 13, printedPages: 12 });
    expect((await makePreview(spilled.d, FRIDAY)).meta.cards).toBeNull();
    expect((await makePreview(deps().d, FRIDAY)).meta.cards).toEqual(CARDS);
  });

  it("trashes the weekend's preview docs in Drive that no preview here claims, as a failed export left them (plan 99b79c6)", async () => {
    // As the night of 5 November: two docs of the weekend in the previews folder, made by presses whose export failed.
    const asked: string[] = [];
    const { d, calls } = deps({ docs: async (friday) => (asked.push(friday), ["lost1", "doc1", "lost2"]) });
    const { meta, orphans } = await makePreview(d, FRIDAY);
    expect([meta.docId, orphans]).toEqual(["doc1", 2]);
    expect(asked).toEqual([FRIDAY]);
    expect(calls.filter((c) => c.op === "trash").map((c) => c.args[0])).toEqual([["lost1", "lost2"]]);
    // Once they are trashed Drive no longer lists them, and the previews here are claimed: nothing more.
    const again = deps({ docs: async () => ["doc1"] });
    await makePreview(again.d, FRIDAY);
    expect(again.calls.filter((c) => c.op === "trash")).toEqual([]);
  });

  it("makes previews one at a time, so a Publish's and a press's never share a number and neither trashes the other's doc", async () => {
    const { d, calls } = deps();
    const made: string[] = [];
    const preview = d.google.preview;
    // Drive lists a doc from the moment it is made, a while before its preview is kept here.
    d.google.preview = async (friday) => {
      const previewed = await preview(friday);
      made.push(previewed.docId);
      await new Promise((done) => setTimeout(done, 20));
      return previewed;
    };
    d.google.docs = async () => [...made];
    const both = await Promise.all([makePreview(d, FRIDAY), makePreview(d, FRIDAY)]);
    expect(both.map((one) => [one.meta.n, one.meta.docId, one.orphans])).toEqual([
      [1, "doc1", 0],
      [2, "doc2", 0],
    ]);
    expect(calls.filter((c) => c.op === "trash")).toEqual([]);
    // A preview that failed does not stop the next.
    const failing = deps({ failRaster: true });
    const [failed, next] = await Promise.allSettled([makePreview(failing.d, FRIDAY), makePreview(d, FRIDAY)]);
    expect([failed.status, next.status]).toEqual(["rejected", "fulfilled"]);
  });

  it("makes the preview whether or not the orphans could be listed or trashed, and counts only what was trashed", async () => {
    const unlisted = deps({ docs: async () => Promise.reject(new Error("Drive answered 500")) });
    expect((await makePreview(unlisted.d, FRIDAY)).orphans).toBe(0);
    const untrashed = deps({ docs: async () => ["lost1"], failTrash: true });
    const made = await makePreview(untrashed.d, FRIDAY);
    expect([made.meta.n, made.orphans]).toEqual([2, 0]);
  });

  it("is taken back whole when the rasteriser fails: no folder, its doc trashed, the error thrown", async () => {
    const { d, calls } = deps({ failRaster: true });
    await expect(makePreview(d, FRIDAY)).rejects.toThrow(/Syntax Error/);
    expect(existsSync(join(dir, FRIDAY, "preview", "1"))).toBe(false);
    expect(calls.filter((c) => c.op === "trash").map((c) => c.args[0])).toEqual([["doc1"]]);
    await expect(makePreview(deps().d, "2026-10-30")).rejects.toThrow(/no issue of 2026-10-30/);
  });

  it.runIf(existsSync(pdftoppmBin()))("has its pages rasterised by poppler for real, 1000 px wide", async () => {
    writeFileSync(join(dir, "t.pdf"), blankPdf(3));
    mkdirSync(join(dir, "pages"));
    expect(await previewPages(join(dir, "t.pdf"), join(dir, "pages"))).toBe(3);
    const page = readFileSync(join(dir, "pages", "page-001.jpg"));
    expect([page[0], page[1]]).toEqual([0xff, 0xd8]);
    expect(readdirSync(join(dir, "pages")).sort()).toEqual(["page-001.jpg", "page-002.jpg", "page-003.jpg"]);
  });
});

describe("publishing through the preview", () => {
  it("publishes the current preview byte for byte, and makes one first when there is none current", async () => {
    const { d, calls } = deps();
    const made = (await makePreview(d, FRIDAY)).meta;
    const first = await publishThroughPreview(d, FRIDAY);
    expect(first.madePreview).toBe(false);
    expect(first.meta).toMatchObject({ n: made.n, published: { docUrl: "https://docs.google.com/document/d/doc1/edit" } });
    const sent = calls.find((c) => c.op === "publish")!.args[1] as { docId: string; pdf: Buffer };
    expect([sent.docId, sent.pdf.toString()]).toEqual(["doc1", "%PDF preview 1"]);
    // Published already: a new preview, then its publish.
    const second = await publishThroughPreview(d, FRIDAY);
    expect([second.madePreview, second.meta.n]).toEqual([true, 2]);
    // The issue changed since the newest: a new one again.
    writeFileSync(join(dir, FRIDAY, "issue.json"), JSON.stringify({ happenings: [] }));
    expect((await publishThroughPreview(d, FRIDAY)).meta.n).toBe(3);
    expect(calls.filter((c) => c.op === "preview")).toHaveLength(3);
  });
});

describe("the routes", () => {
  const TOKEN = "test-token-examplevvvvvvvvvvvvvvvvv";
  const bearer = { authorization: `Bearer ${TOKEN}` };
  const reader = { "x-forwarded-for": "100.84.65.35", "tailscale-user-login": "reader@example.com" };

  it("previews held as a run, answers the newest and whether it is current, serves its pages to the owner, and keeps the publish history", async () => {
    const store = new Store(":memory:");
    const configFile = join(dir, "profiles.yaml");
    writeFileSync(configFile, configYaml((doc: any) => (doc.readers = ["reader@example.com"])));
    const configStore = new ConfigStore(configFile);
    await configStore.load();
    const registry = new Registry({ config: configStore.current.config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const schedule = () => ({ enabled: false, hour: 4, timezone: "America/New_York" });
    const runner = new BmoretgifRunner({ registry, schedule, now: () => new Date("2026-10-21T12:00:00-04:00"), assemble: async () => ({ counts: {} }) });
    store.finishBmoretgifRun(store.startBmoretgifRun(FRIDAY, "assemble"), { state: "ok", counts: {} });
    const { d } = deps();
    const edited: (string | undefined)[] = [];
    const app = buildApp({
      logger: pino({ level: "silent" }),
      configStore,
      registry,
      token: TOKEN,
      version: "0.1.0",
      build: "test",
      startedAt: new Date(),
      whois: async () => null,
      bmoretgif: {
        registry,
        runner,
        schedule,
        dir,
        edited: (why?: string) => edited.push(why),
        makePreview: (friday: string) => makePreview(d, friday),
        publish: async (friday: string) => {
          const { meta, published } = await publishThroughPreview(d, friday);
          return { ...published, images: meta.images, imagesDropped: meta.imagesDropped, imageBytes: meta.imageBytes, issueHash: meta.issueHash, previewN: meta.n };
        },
      },
    });
    await app.ready();
    try {
      const get = (url: string, headers: Record<string, string> = bearer) => app.inject({ method: "GET", url, headers });
      const post = (url: string) => app.inject({ method: "POST", url, headers: bearer });
      expect((await get(`/api/bmoretgif/${FRIDAY}/preview`)).json()).toMatchObject({ error: "no_preview", failed: null });
      // A press that failed with no preview at all (the night of 5 November): the 404 stays, and says why.
      registry.record({ level: "warn", type: "bmoretgif.failed", msg: `${FRIDAY} (preview): Drive answered 403 exportSizeLimitExceeded: Request failed with status code 403` });
      registry.record({ level: "warn", type: "bmoretgif.failed", msg: "2026-10-30 (preview): another weekend's" });
      registry.record({ level: "warn", type: "bmoretgif.failed", msg: `${FRIDAY} (undo 3): not this one` });
      const none = await get(`/api/bmoretgif/${FRIDAY}/preview`);
      expect([none.statusCode, none.json()]).toEqual([404, { error: "no_preview", message: `there is no preview of ${FRIDAY}`, failed: { at: expect.any(String), msg: "Drive answered 403 exportSizeLimitExceeded: Request failed with status code 403" } }]);
      await new Promise((done) => setTimeout(done, 5));
      expect((await app.inject({ method: "POST", url: `/api/bmoretgif/${FRIDAY}/preview`, headers: bearer, payload: { by: "nobody" } })).statusCode).toBe(400);
      const started = await post(`/api/bmoretgif/${FRIDAY}/preview`);
      expect([started.statusCode, started.json()]).toEqual([202, { started: true, friday: FRIDAY }]);
      await vi.waitFor(() => expect(runner.status.running).toBe(false));
      expect(store.recentEvents(5).find((e) => e.type === "bmoretgif.previewed")!.msg).toBe(`${FRIDAY}: preview 1, 12 page(s), 1 image(s)`);
      expect(edited).toEqual(["preview"]);
      // The preview made since: the older failure is not said.
      expect((await get(`/api/bmoretgif/${FRIDAY}/preview`)).json()).toEqual({ friday: FRIDAY, preview: { n: 1, at: expect.any(String), pages: 12, issueHash: issueHash(dir, FRIDAY), published: null, current: true, cards: CARDS }, failed: null });
      await new Promise((done) => setTimeout(done, 5));
      registry.record({ level: "warn", type: "bmoretgif.failed", msg: `${FRIDAY} (preview): the preview's PDF has no pages` });
      expect((await get(`/api/bmoretgif/${FRIDAY}/preview`)).json()).toMatchObject({ preview: { n: 1 }, failed: { msg: "the preview's PDF has no pages" } });
      const page = await get(`/api/bmoretgif/${FRIDAY}/preview/pages/3.jpg`);
      expect([page.statusCode, page.headers["content-type"], page.body]).toEqual([200, "image/jpeg", "page 3"]);
      for (const file of ["13.jpg", "0.jpg", "x.jpg", "..%2F1.jpg"]) expect((await get(`/api/bmoretgif/${FRIDAY}/preview/pages/${file}`)).statusCode, file).toBe(404);
      forgetIdentities();
      expect((await get(`/api/bmoretgif/${FRIDAY}/preview/pages/3.jpg`, reader)).statusCode).toBe(401);
      expect((await get(`/api/bmoretgif/${FRIDAY}/preview`, reader)).statusCode).toBe(401);
      expect((await post("/api/bmoretgif/2026-10-30/preview")).json()).toMatchObject({ error: "no_issue" });

      // Publish: the current preview, and the history kept.
      const published = await app.inject({ method: "POST", url: "/api/bmoretgif/publish", headers: bearer, payload: { friday: FRIDAY } });
      expect(published.json()).toMatchObject({ friday: FRIDAY, docUrl: "https://docs.google.com/document/d/doc1/edit" });
      expect((await get(`/api/bmoretgif/publishes?friday=${FRIDAY}`)).json()).toEqual({
        publishes: [{ id: 1, friday: FRIDAY, at: expect.any(String), doc_url: "https://docs.google.com/document/d/doc1/edit", pdf_url: "https://drive.google.com/file/d/pdf/view", issue_hash: issueHash(dir, FRIDAY), preview_n: 1 }],
      });
      expect((await get(`/api/bmoretgif/${FRIDAY}/preview`)).json().preview.published).toMatchObject({ docUrl: "https://docs.google.com/document/d/doc1/edit" });
      expect((await get("/api/bmoretgif/publishes?friday=Friday")).statusCode).toBe(400);
    } finally {
      await app.close();
      store.close();
    }
  });
});
