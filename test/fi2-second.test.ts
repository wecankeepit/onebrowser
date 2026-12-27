/** Second reading of card FI2 (24 December 2026): only one of a source's two documents can't be compared. Made-up data, a fake writer. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { FrontPageConfig } from "../src/config/schema.ts";
import { FrontPageFiles, type Capture } from "../src/front-page/files.ts";
import { FrontPagePublisher, PUBLISH_RETRY_MS } from "../src/front-page/publish.ts";
import { Store } from "../src/store/index.ts";

const DAY = "2026-12-24";
const BLOCK = { enabled: true, hour: 5, timezone: "America/New_York", sources: ["alpha", "beta"].map((id) => ({ id, label: id, profile: id, url: `https://${id}.example.test/` })) } as unknown as FrontPageConfig;

for (const failing of ["day", "index"] as const)
  it(`R1 (${failing} unreadable): the other source goes out whole, the one kept back goes at the next try, and nothing older is left`, async () => {
    const root = mkdtempSync(join(tmpdir(), "fi2s-"));
    const store = new Store(":memory:");
    const files = new FrontPageFiles(join(root, "front-page"));
    const hosted = new Map<string, Record<string, unknown>>();
    let clock = Date.parse(`${DAY}T20:00:00Z`);
    const doc = { day: (s: string) => `days/${DAY}/sources/${s}`, index: (s: string) => `index/${s}__${DAY}` };
    let fail: string | null = doc[failing]("alpha");
    for (const s of ["alpha", "beta"]) {
      const at = `${DAY}T18:00:00.000Z`;
      const c: Capture = { source: s, url: `https://${s}.example.test/`, finalUrl: `https://${s}.example.test/`, title: s, capturedAt: at, text: "⟦1⟧ story", links: [{ n: 1, url: `https://${s}.example.test/new`, text: "story" }], bytes: 9, truncated: false, scroll: { steps: 1, settled: true } };
      files.writeCapture(DAY, c);
      files.writeOutput(DAY, { source: s, model: "m", thinkingBudget: 0, generatedAt: at, articles: [{ n: 1, line: "new" }], links: c.links, drudge: { splash: [], rows: [], singles: [] }, narrative: { paragraphs: [] } } as never);
      store.indexFrontPageCapture(DAY, s, c.links, at);
      hosted.set(doc.index(s), { source: s, day: DAY, urls: ["old"], readAt: `${DAY}T10:00:00.000Z` });
      hosted.set(doc.day(s), { day: DAY, source: s, page: JSON.stringify({ id: s, readAt: `${DAY}T10:00:00.000Z`, articles: [] }), firstSeen: "{}" });
    }
    const p = new FrontPagePublisher({
      page: { files, store, block: () => BLOCK },
      writer: async () => ({
        write: async (docs) => void docs.forEach((d) => hosted.set(d.path, d.data)),
        read: async (path) => {
          if (path === fail) throw new Error("UNAVAILABLE");
          return hosted.get(path) ?? null;
        },
      }),
      record: () => undefined,
      stateFile: join(root, "published.json"),
      now: () => new Date(clock),
      yieldToLoop: async () => undefined,
    });
    const fresh = (s: string) => ({ day: JSON.stringify(hosted.get(doc.day(s))).includes("/new"), index: JSON.stringify(hosted.get(doc.index(s))).includes("/new") });
    try {
      expect(await p.publish("the job came here")).toMatchObject({ owed: true });
      expect(fresh("beta")).toEqual({ day: true, index: true });
      expect(fresh("alpha")).toEqual({ day: failing !== "day", index: failing !== "index" });
      fail = null;
      clock += PUBLISH_RETRY_MS[0] + 1_000;
      expect(await p.tryOwed()!).not.toHaveProperty("owed");
      expect(fresh("alpha")).toEqual({ day: true, index: true });
      expect(p.owed()).toBe(false);
    } finally {
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
