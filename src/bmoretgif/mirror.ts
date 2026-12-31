/**
 * bmoreTGIF on the hosted mirror, M40 (23 October 2026): every assembled
 * weekend published to the mirror's Firestore, beside the front page's, for
 * the mirror's second tab (worker two's twin, hosting/bmoretgif.html). M34's
 * path: the same service account, the same writer, the same "write only what
 * changed". Publishing to Drive stays the owner's button.
 *
 *   bmoretgif/meta                     { latest, fridays, latestRun, sources, order, enabled, starred }, newest first
 *   bmoretgif/{friday}                 { friday, issue: JSON, counts, startedBy, pictures }
 *   bmoretgif/{friday}/pictures/{id}   { contentType, base64, width, height }
 *
 * The issue is the one Drive is sent (issuePayload): the issue file as collated, its
 * excluded happenings and their reasons included when it carries them, with
 * no local paths, its pictures read from the weekend's own folder only. A
 * picture's id is its happening's; `pictures` lists the ids published, since a
 * picture over Firestore's document cap is left out and counted. Collation
 * saved each at ≤1000 px, so nothing is re-encoded here.
 *
 * A republish of a Friday overwrites its documents and deletes the pictures it
 * no longer has. Every Friday folder with an issue is published, so the
 * weekends assembled before this existed reach the mirror on the first pass.
 * Card V6: the meta is merged with the published one, since another node may have made weekends this one does not have (`mergeMeta`).
 * It never holds a run up: a failure is a warn event and the next pass tries
 * again.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { RecordedEvent } from "../registry/index.ts";
import type { Store } from "../store/index.ts";
import { nextTurn, Stretches } from "../loop-turn.ts";
import { SLOW_UNIT_MS, type PublishedDoc, type PublishWriter } from "../front-page/publish.ts";
import { withCoords, withStarts } from "./fill.ts";
import { issuePayload } from "./google.ts";
import { isCurrent, latestPreview, previewPagePath } from "./preview.ts";
import type { ListedSource } from "./source-settings.ts";

const FRIDAY = /^\d{4}-\d{2}-\d{2}$/;
/** What Firestore takes as a document id here: no slash, no dot, no `__` names. */
const DOC_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/;
/**
 * Firestore's document cap is 1 MiB; a picture's base64 is kept under 900 KB,
 * leaving its other fields room. Collation's ≤1000 px JPEGs run near 100 KB.
 */
export const MIRROR_PICTURE_MAX_BASE64 = 900_000;
/** The issue's own document, by the same reasoning: an issue near this is a fault, not a weekend. */
const ISSUE_MAX_CHARS = 900_000;

export interface MirrorDeps {
  /** `<data>/bmoretgif`: one folder per Friday. */
  dir: string;
  /** Its runs; and its stored places, for the coords a card made before cards carried them lacks (plan e057b71). */
  store: Pick<Store, "latestOkBmoretgifRun" | "latestBmoretgifRun" | "bmoretgifPlacesWithCoordinates">;
  /** The front page's writer: Firestore, or why the mirror is off. */
  writer: () => Promise<PublishWriter | { off: string }>;
  record: (event: RecordedEvent) => void;
  /** `<dir>/mirror-published.json`: each document's last published hash. */
  stateFile: string;
  /** The Make tab's sources for meta (29 October 2026): each listed whole, in the curator order, and the ticked ids. */
  sources?: () => { sources: ListedSource[]; order: string[]; enabled: string[]; starred: string[] };
  now?: () => Date;
  /** Card S1/A: how the mirror gives the event loop back between one Friday's documents and the next (default `setImmediate`). A test counts it. */
  yieldToLoop?: () => Promise<void>;
  /** Card S1b: told the name and longest stretch (ms, the waiting for files left out) of a unit in which one took `SLOW_UNIT_MS` or more. */
  slow?: (unit: string, ms: number) => void;
  /** The threshold for `slow`, ms; tests lower it. Default `SLOW_UNIT_MS`. */
  slowMs?: number;
  /** Card V5: why this node does not write the mirror now (another node holds `job-bmoretgif`), or null; absent, never blocked. */
  blocked?: () => string | null;
}

export interface MirrorOutcome {
  written: number;
  unchanged: number;
  removed: number;
  /** Pictures over the document cap, left out. */
  dropped: number;
  skipped?: string;
}

/** How long after the owner's last edit the mirror passes once (plan 7e02b60). */
export const MIRROR_EDIT_DEBOUNCE_MS = 60_000;
/** How often a weekend whose files change while they are read is read again before it is read in one stretch, as they all once were. */
const READ_AGAIN = 2;
/** How many stored places are read before the loop is given back. */
const PLACES_BATCH = 50;
/** Card V5: how often a pass held back by the job's hold asks again. */
export const MIRROR_HELD_RETRY_MS = 30_000;

const hashOf = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex").slice(0, 32);

const META = "bmoretgif/meta";
/** The same data whatever order its keys come back in, without the time of its write. */
function canonical(data: Record<string, unknown>): string {
  const sorted = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(sorted)
      : typeof value === "object" && value !== null
        ? Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, sorted(v)]))
        : value;
  const { publishedAt: _at, ...rest } = data;
  return JSON.stringify(sorted(rest));
}

/**
 * Card V6: this node's meta with the published one's weekends kept. A node that takes `job-bmoretgif` over has only the weekends it made itself; its
 * own list alone would hide the newer ones another node published. A published weekend is dropped only where this node published it (`mine`) and
 * no longer has it. The last run is the newest weekend's; of two runs of the same weekend, the one that finished later.
 */
export function mergeMeta(own: Record<string, unknown>, published: Record<string, unknown> | null, mine: (friday: string) => boolean): Record<string, unknown> {
  const here = own["fridays"] as string[];
  const there = Array.isArray(published?.["fridays"]) ? published["fridays"].filter((f): f is string => typeof f === "string" && FRIDAY.test(f)) : [];
  const fridays = [...new Set([...here, ...there.filter((friday) => !mine(friday))])].sort().reverse();
  const latest = fridays[0]!;
  const runs = [own["latestRun"], published?.["latestRun"]].filter(
    (run): run is Record<string, unknown> => typeof run === "object" && run !== null && (run as Record<string, unknown>)["friday"] === latest,
  );
  const latestRun = runs.sort((a, b) => String(b["finished"] ?? "").localeCompare(String(a["finished"] ?? "")))[0] ?? null;
  return { ...own, latest, fridays, latestRun };
}

/** Card V5: the hold the mirror's writes follow. */
export const BMORETGIF_JOB = "bmoretgif";

/**
 * Card V5: the mirror, written by `job-bmoretgif`'s holder alone, as the front page's is by its job's. The one place that names the job, so a test sees
 * which job's gate the daemon gives it (main.ts asks this, with its own job gate).
 */
export function gatedMirror(deps: Omit<MirrorDeps, "blocked">, gate: (job: string) => string | null): BmoretgifMirror {
  return new BmoretgifMirror({ ...deps, blocked: () => gate(BMORETGIF_JOB) });
}

export class BmoretgifMirror {
  readonly #deps: MirrorDeps;
  #running: Promise<MirrorOutcome> | null = null;
  #again = false;
  #soon: ReturnType<typeof setTimeout> | null = null;
  #held: ReturnType<typeof setInterval> | null = null;

  constructor(deps: MirrorDeps) {
    this.#deps = deps;
  }

  /** Publish whatever changed; a call while one runs asks for one more pass after it. */
  async publish(why: string): Promise<MirrorOutcome> {
    if (this.#running) {
      this.#again = true;
      return this.#running;
    }
    this.#running = this.#publishOnce(why).finally(() => {
      this.#running = null;
      if (this.#again) {
        this.#again = false;
        void this.publish(why);
      }
    });
    return this.#running;
  }

  /**
   * One pass this long after the last call (plan 7e02b60): the owner's
   * edits come in bursts, and the twin follows a burst with one pass. The
   * timer never holds the daemon open.
   */
  publishSoon(why: string, delayMs = MIRROR_EDIT_DEBOUNCE_MS): void {
    if (this.#soon) clearTimeout(this.#soon);
    this.#soon = setTimeout(() => {
      this.#soon = null;
      void this.publish(why);
    }, delayMs);
    this.#soon.unref?.();
  }

  /**
   * Card V5: a pass was held back; make it once the gate opens (a restart's pass comes before the hold does). Only on a node that has published
   * before: its record of what it published keeps the later pass to what changed here since, so what another holder wrote meanwhile is not written
   * over. A node that never published would send every old issue it has, so it waits for its own next make or edit.
   */
  #owe(why: string): void {
    if (this.#held || Object.keys(this.#readState()).length === 0) return;
    this.#held = setInterval(() => {
      if (this.#deps.blocked?.() != null) return;
      clearInterval(this.#held!);
      this.#held = null;
      void this.publish(why);
    }, MIRROR_HELD_RETRY_MS);
    this.#held.unref?.();
  }

  /** The Fridays with an issue to publish, newest first. */
  fridays(): string[] {
    let names: string[];
    try {
      names = readdirSync(this.#deps.dir);
    } catch {
      return [];
    }
    return names.filter((name) => FRIDAY.test(name) && existsSync(join(this.#deps.dir, name, "issue.json"))).sort().reverse();
  }

  /** Every document the mirror should hold now, and how many pictures were too large to. */
  async documents(): Promise<{ docs: PublishedDoc[]; dropped: number }> {
    const docs: PublishedDoc[] = [];
    let dropped = 0;
    for await (const unit of this.#units()) {
      docs.push(...unit.docs);
      dropped += unit.dropped;
    }
    return { docs, dropped };
  }

  /**
   * Card S1/A: the documents one Friday at a time, then the meta, in the order they were always in. `publish` hashes each unit as it comes and gives
   * the loop back before the next; within a Friday the loop turns while each picture and page is read.
   */
  async *#units(stretches = new Stretches()): AsyncGenerator<{ name: string; docs: PublishedDoc[]; dropped: number }> {
    const published: string[] = [];
    for (const friday of this.fridays()) {
      let unit = null;
      for (let left = READ_AGAIN; unit === null && left > 0; left--) unit = await this.#weekend(friday, stretches);
      yield { name: `weekend ${friday}`, ...(unit ?? (await this.#weekend(friday, null))!) };
      published.push(friday);
    }
    if (published.length > 0) {
      const docs: PublishedDoc[] = [];
      docs.push({ path: "bmoretgif/meta", data: { latest: published[0]!, fridays: published, latestRun: this.#latestRun(published[0]!), ...(this.#deps.sources?.() ?? {}) } });
      yield { name: "meta", docs, dropped: 0 };
    }
  }

  /**
   * One Friday's documents. After a start none of its files is in the system's cache, and some 260 pictures and pages read one after another held
   * the loop for seconds: they are read with the loop turning. What is made of them is made in one stretch at the end, and only if every file is
   * still the one that was read: an edit or a run in between would leave a weekend half from before it. Null then (or where a read failed): again.
   * Without `stretches` everything is read in one stretch, and nothing can come between.
   */
  async #weekend(friday: string, stretches: Stretches | null): Promise<{ docs: PublishedDoc[]; dropped: number } | null> {
    const { dir, store } = this.#deps;
    const stamp = (path: string): string => {
      const { mtimeNs, size } = statSync(path, { bigint: true });
      return `${mtimeNs}:${size}`;
    };
    const held = new Map<string, { bytes: Buffer; stamp: string }>();
    const read = async (path: string): Promise<Buffer> => {
      const had = held.get(path);
      if (had) return had.bytes;
      const before = stamp(path);
      const bytes = stretches ? await stretches.wait(() => readFile(path)) : readFileSync(path);
      held.set(path, { bytes, stamp: before });
      return bytes;
    };
    try {
      const payload = await issuePayload(dir, friday, null, read);
      const preview = latestPreview(dir, friday);
      const pages: (string | null)[] = [];
      for (let k = 1; k <= (preview?.pages ?? 0); k++) {
        const path = previewPagePath(dir, friday, preview!.n, k);
        pages.push(path && (await read(path)).toString("base64"));
      }
      if (stretches) {
        // The places, scattered in the store's file, are asked for below in one stretch: read here a few at a time, they are then in SQLite's cache.
        for (let after = 0, rows; (rows = store.bmoretgifPlacesWithCoordinates(after, PLACES_BATCH)).length > 0; after = rows.at(-1)!.id) await stretches.wait(nextTurn);
        // From here to the end nothing is waited for.
        for (const [path, was] of held) if (stamp(path) !== was.stamp) return null;
        if (JSON.stringify(latestPreview(dir, friday)) !== JSON.stringify(preview)) return null;
      }
      const docs: PublishedDoc[] = [];
      let dropped = 0;
      // Its cards' starts and coords as GET fills them (plans ef71ef8, e057b71), for the hosted copy's filters on an
      // issue made before its cards carried them; in the document only, the issue file never written.
      const issue = JSON.stringify(withCoords(withStarts(payload.issue, friday), () => store.bmoretgifPlacesWithCoordinates()));
      if (issue.length > ISSUE_MAX_CHARS) throw new Error(`the issue of ${friday} is ${issue.length} characters, over the mirror's ${ISSUE_MAX_CHARS}`);
      const pictures: string[] = [];
      for (const [id, picture] of Object.entries(payload.images)) {
        if (!DOC_ID.test(id) || picture.base64.length > MIRROR_PICTURE_MAX_BASE64) {
          dropped += 1;
          continue;
        }
        pictures.push(id);
        docs.push({ path: `bmoretgif/${friday}/pictures/${id}`, data: { contentType: picture.contentType, base64: picture.base64, width: picture.width, height: picture.height } });
      }
      // Publish's preview (plan 316f530): the newest one's pages, for the twin's Publish, operators only by the rules.
      let previewSummary: Record<string, unknown> | null = null;
      if (preview) {
        let shown = 0;
        for (let k = 1; k <= preview.pages; k++) {
          const base64 = pages[k - 1];
          if (!base64 || base64.length > MIRROR_PICTURE_MAX_BASE64) {
            dropped += 1;
            continue;
          }
          shown += 1;
          docs.push({ path: `bmoretgif/${friday}/preview/${k}`, data: { n: preview.n, k, contentType: "image/jpeg", base64 } });
        }
        // Each card's page (plan ef71ef8), so the hosted copy's Publish shows a filter's pages as the mini's does; null
        // when the PDF's pages are not the doc's, or a page was left out over the cap, or the preview is older.
        previewSummary = { n: preview.n, at: preview.at, pages: shown, current: isCurrent(dir, preview, (path) => held.get(realpathSync(path))?.bytes ?? readFileSync(path)), published: preview.published, cards: shown === preview.pages ? (preview.cards ?? null) : null };
      }
      // The counts of the run issue.json is from: a degraded run since leaves both.
      const run = store.latestOkBmoretgifRun(friday);
      docs.push({ path: `bmoretgif/${friday}`, data: { friday, issue, counts: run?.counts ?? null, runId: run?.id ?? null, startedBy: run?.started_by ?? null, pictures: pictures.sort(), preview: previewSummary } });
      return { docs, dropped };
    } catch (error) {
      if (stretches) return null;
      throw error;
    }
  }

  /**
   * The latest weekend's last finished run, ok or set aside as degraded, for
   * the twin to say so (plan 87860cc); a run still going is not news yet.
   */
  #latestRun(friday: string): Record<string, unknown> | null {
    const latest = this.#deps.store.latestBmoretgifRun(friday);
    const run = latest && (latest.state === "ok" || latest.state === "degraded") ? latest : this.#deps.store.latestOkBmoretgifRun(friday);
    if (!run) return null;
    return { id: run.id, friday: run.friday, state: run.state, finished: run.finished, read: run.counts?.read ?? null, sources: run.counts?.sources ?? null, reason: run.reason, startedBy: run.started_by ?? null };
  }

  async #publishOnce(why: string): Promise<MirrorOutcome> {
    const failed = (msg: string, unchanged = 0): MirrorOutcome => {
      this.#deps.record({ level: "warn", type: "bmoretgif.mirror_failed", msg });
      return { written: 0, unchanged, removed: 0, dropped: 0, skipped: msg };
    };
    let writer: PublishWriter | { off: string };
    try {
      writer = await this.#deps.writer();
    } catch (error) {
      return failed(`the mirror could not start: ${(error as Error).message}`);
    }
    // Off: the front page's publisher says so, once; nothing more here.
    if ("off" in writer) return { written: 0, unchanged: 0, removed: 0, dropped: 0, skipped: writer.off };

    // Card S1/A: one Friday at a time, each document hashed as it is built and dropped unless it changed, and the loop given back between Fridays.
    const state = this.#readState();
    const changed: { doc: PublishedDoc; hash: string }[] = [];
    const live = new Set<string>();
    let meta: PublishedDoc | null = null;
    let total = 0;
    let dropped = 0;
    const yieldToLoop = this.#deps.yieldToLoop ?? nextTurn;
    try {
      const stretches = new Stretches();
      await stretches.wait(yieldToLoop);
      stretches.take();
      for await (const unit of this.#units(stretches)) {
        dropped += unit.dropped;
        for (const doc of unit.docs) {
          const hash = hashOf(doc.data);
          total += 1;
          live.add(doc.path);
          if (doc.path === META) meta = doc;
          if (state[doc.path] !== hash) changed.push({ doc, hash });
        }
        const took = Math.round(stretches.take());
        if (took >= (this.#deps.slowMs ?? SLOW_UNIT_MS)) this.#deps.slow?.(unit.name, took);
        await stretches.wait(yieldToLoop);
      }
    } catch (error) {
      return failed(`nothing published (${why}): ${(error as Error).message}`);
    }
    // Card V5: asked just before the write. Quiet when blocked, as the other jobs' gates are: nothing is written, recorded or forgotten.
    const blocked = this.#deps.blocked?.();
    if (blocked != null) {
      this.#owe(why);
      return { written: 0, unchanged: 0, removed: 0, dropped, skipped: blocked };
    }
    // Card V6: the meta is not this node's alone. Read here, after the gate, and written when the published one is not what it should be.
    if (meta && writer.read) {
      try {
        const published = await writer.read(META);
        const data = mergeMeta(meta.data, published, (friday) => state[`bmoretgif/${friday}`] !== undefined);
        const index = changed.findIndex((row) => row.doc.path === META);
        if (index >= 0) changed.splice(index, 1);
        if (published === null || canonical(published) !== canonical(data)) changed.push({ doc: { path: META, data }, hash: hashOf(data) });
      } catch (error) {
        return failed(`nothing published (${why}): the published list of weekends could not be read: ${(error as Error).message}`);
      }
    }
    // A republished Friday's pictures it no longer has, and a preview's pages a newer one does not have.
    const stale = Object.keys(state).filter((path) => (path.includes("/pictures/") || path.includes("/preview/")) && !live.has(path));
    if (changed.length === 0 && stale.length === 0) {
      // A pass that found nothing to write says so, as the front page's does, so it is not mistaken for one that never ran.
      this.#deps.record({ level: "info", type: "bmoretgif.mirrored", msg: `0 documents written, ${total} unchanged, 0 removed (${why}); 0 weekends` });
      return { written: 0, unchanged: total, removed: 0, dropped };
    }
    try {
      const publishedAt = (this.#deps.now ?? (() => new Date()))().toISOString();
      if (changed.length > 0) await writer.write(changed.map(({ doc }) => ({ path: doc.path, data: { ...doc.data, publishedAt } })));
      if (stale.length > 0) {
        if (!writer.remove) throw new Error("the writer cannot delete");
        await writer.remove(stale);
      }
    } catch (error) {
      return failed(`${changed.length} documents not published (${why}): ${(error as Error).message}`, total - changed.length);
    }
    for (const { doc, hash } of changed) state[doc.path] = hash;
    for (const path of stale) delete state[path];
    this.#writeState(state);
    const fridays = new Set(changed.filter(({ doc }) => doc.path !== "bmoretgif/meta").map(({ doc }) => doc.path.split("/")[1]));
    this.#deps.record({
      level: "info",
      type: "bmoretgif.mirrored",
      msg:
        `${changed.length} documents written, ${total - changed.length} unchanged, ${stale.length} removed (${why}); ` +
        `${fridays.size} ${fridays.size === 1 ? "weekend" : "weekends"}` +
        (dropped > 0 ? `; ${dropped} picture(s) over the cap left out` : ""),
    });
    return { written: changed.length, unchanged: total - changed.length, removed: stale.length, dropped };
  }

  #readState(): Record<string, string> {
    try {
      return JSON.parse(readFileSync(this.#deps.stateFile, "utf8")) as Record<string, string>;
    } catch {
      return {};
    }
  }

  #writeState(state: Record<string, string>): void {
    writeFileSync(this.#deps.stateFile, JSON.stringify(state), { mode: 0o600 });
  }
}
