/**
 * The standing seed's steps after the record is read (record.ts) (archive.ts readStandingRecord; the manager's ruling 3eaf3eb):
 * each row's title, read once from its page's picture by the image model, and its repeat rule in the shape the store
 * keeps (BmoretgifRepeat, migration 044): day names, its dates resolved against the issue's Friday, the months it
 * skips, and its words as written.
 */
import { guardedExecFile as execFile } from "../spawn-guard.ts";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { registrableOf } from "../policy/resolve.ts";
import { BMORETGIF_WEEKDAYS, type BmoretgifHappening, type BmoretgifRepeat, type BmoretgifWeekday, type Store } from "../store/index.ts";
import { readStandingRecord, type RecordRow } from "./archive.ts";
import { type Ask, EVENTS_LINK, sameHost, withoutTracking } from "./collate.ts";
import { titleKey } from "./issue.ts";
import type { PlaceLookup } from "./places.ts";
import { onTicketHost } from "./soldout.ts";
import { onUgcHost } from "./sources.ts";
import { popplerBin } from "./preview.ts";

/** A record row with its title as its picture writes it (null when it shows none). */
export interface TitledRow extends RecordRow {
  title: string | null;
}

/** A record row's repeat rule as the store keeps it (BmoretgifRepeat), before it is a happening's: its id, link check and who decided it. */
export type SeedRepeat = Pick<BmoretgifRepeat, "recurs" | "weekdays" | "ordinal" | "time" | "since" | "through" | "except" | "words">;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthOf = (word: string): number => MONTHS.findIndex((m) => m.toLowerCase() === word.slice(0, 3).toLowerCase());
const SUNDAY_FIRST: BmoretgifWeekday[] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** The months a span names, first to last, wrapping the year ("Jan-Mar", "Jan & Feb", "Nov through Feb"). */
function monthsIn(words: string): number[] {
  const named = [...words.matchAll(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?/gi)].map((m) => monthOf(m[1]!));
  if (named.length === 2 && /-|–|through|to/i.test(words)) {
    const out: number[] = [];
    for (let m = named[0]!; ; m = (m + 1) % 12) {
      out.push(m);
      if (m === named[1]) break;
    }
    return out;
  }
  return named;
}

/** The next date on or after the issue's Friday with that month and day ("Oct 28"); a month alone is its last day. */
function nextDate(words: string, friday: string): string | null {
  const m = /^([A-Za-z]{3,9})\.?(?:\s+(\d{1,2}))?$/.exec(words.trim());
  const month = m ? monthOf(m[1]!) : -1;
  if (month < 0) return null;
  const year = Number(friday.slice(0, 4));
  const on = (y: number) => {
    const day = m![2] ? Number(m![2]) : new Date(Date.UTC(y, month + 1, 0)).getUTCDate();
    return `${y}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  };
  return on(year) >= friday ? on(year) : on(year + 1);
}

/**
 * A row's rule in the store's shape. A "through" with a day is its last date, the next such after the issue's Friday;
 * two months with no day ("Sep through Apr", "Jan through Jun") are a season, held every year, so the months outside
 * it are skipped; "except" months are skipped as written. Null for a row whose repeat line was not read.
 */
export function seedRepeat(row: RecordRow, friday: string): SeedRepeat | null {
  const r = row.repeat;
  if (!r) return null;
  const season = /\b([A-Za-z]{3,9})\s+through\s+([A-Za-z]{3,9})\b(?!\s+\d)/i.exec(row.repeatLine);
  const seasonal = season && monthOf(season[1]!) >= 0 && monthOf(season[2]!) >= 0 ? monthsIn(`${season[1]} through ${season[2]}`) : null;
  const skipped = new Set<number>([...(seasonal ? MONTHS.map((_, k) => k).filter((k) => !seasonal.includes(k)) : []), ...(r.except ? monthsIn(r.except) : [])]);
  const through = !seasonal && r.through ? nextDate(r.through, friday) : null;
  return {
    recurs: r.recurs,
    weekdays: r.weekdays.map((d) => SUNDAY_FIRST[d]!).sort((a, b) => BMORETGIF_WEEKDAYS.indexOf(a) - BMORETGIF_WEEKDAYS.indexOf(b)),
    ordinal: r.ordinal,
    time: r.time,
    since: null,
    through,
    except: skipped.size ? [...skipped].sort((a, b) => a - b).map((k) => MONTHS[k]).join(",") : null,
    words: row.repeatLine,
  };
}

export const TITLE_SCHEMA = {
  type: "OBJECT",
  properties: { title: { type: "STRING", nullable: true, description: "the happening's name as the picture writes it, its words alone; null when the picture names none" } },
  required: ["title"],
};

/** A page of the record rendered as a PNG, by poppler's pdftoppm (72 dpi, enough to read a title). */
async function renderPage(pdf: string, page: number): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "bmoretgif-record-"));
  try {
    await promisify(execFile)(popplerBin("pdftoppm"), ["-f", String(page), "-l", String(page), "-png", "-r", "72", "-singlefile", pdf, join(dir, "page")]);
    return readFileSync(join(dir, "page.png")).toString("base64");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Each row's title from its page's picture, the image model asked once a row (its words, never a guess); a row asked
 * before keeps its title (`kept`, by page). `render` and `ask` injected in tests.
 */
export async function titleRecordRows(rows: readonly RecordRow[], pdf: string, deps: { ask: Ask; render?: (pdf: string, page: number) => Promise<string>; kept?: ReadonlyMap<number, string | null> }): Promise<{ rows: TitledRow[]; asked: number; failed: number }> {
  const render = deps.render ?? renderPage;
  const out: TitledRow[] = [];
  let asked = 0;
  let failed = 0;
  for (const row of rows) {
    if (deps.kept?.has(row.page)) {
      out.push({ ...row, title: deps.kept.get(row.page) ?? null });
      continue;
    }
    let title: string | null = null;
    try {
      asked++;
      const answer = (await deps.ask({
        system: "You read one row of a weekly guide's standing section: a picture whose words name a recurring happening, beside its link and its repeat line. Give the happening's name exactly as the picture writes it, its words alone, never the venue's unless the picture names nothing else; null when the picture names nothing.",
        user: [`Repeat line: ${row.repeatLine}`, `Links: ${row.links.join(" ")}`, ...(row.sentence ? [`Its words: ${row.sentence}`] : [])].join("\n"),
        schema: TITLE_SCHEMA,
        images: [{ mimeType: "image/png", base64: await render(pdf, row.page) }],
        stage: "standing-title",
      })) as { title?: unknown } | null;
      title = typeof answer?.title === "string" && answer.title.trim() ? answer.title.replace(/\s+/g, " ").trim().slice(0, 160) : null;
    } catch {
      failed++;
    }
    out.push({ ...row, title });
  }
  return { rows: out, asked, failed };
}

/**
 * What one read's envelope through the daemon's anon path (readAsOperator's answer) says of a link: read; gone, a 404
 * or 410; unresolved, a name that does not resolve or an address unreachable; null for anything else, a wall, a
 * timeout or a 403, which says nothing of the page.
 */
export function linkAnswer(envelope: unknown): "read" | "gone" | "unresolved" | null {
  if (!envelope || typeof envelope !== "object") return null;
  if ((envelope as { ok?: unknown }).ok === true) return "read";
  const error = (envelope as { error?: { code?: string; message?: string } }).error;
  const said = `${error?.code ?? ""} ${error?.message ?? ""}`;
  if (/ERR_NAME_NOT_RESOLVED|ENOTFOUND|getaddrinfo|ERR_ADDRESS_UNREACHABLE/i.test(said)) return "unresolved";
  return /\bnot_found\b|answered (?:404|410)\b/i.test(said) ? "gone" : null;
}

/** Whether a link answered: alive when read, dead when gone or unresolved, unknown (null) for anything else. */
export function linkAlive(envelope: unknown): boolean | null {
  const answer = linkAnswer(envelope);
  return answer === "read" ? true : answer === null ? null : false;
}

/**
 * A link checked by its host (the manager's ruling 88e43ce: page 83's chess club at an event instance's address that
 * 404s while the brewery and its weekly night live on). A path that is gone is asked again at its site's root, and
 * the events page the root links, when it links one; the row's link becomes the live page found. Dead only when the
 * host does not resolve or its root is gone too; unknown, at its root, when the root says nothing.
 */
export async function checkByHost(link: string, read: (url: string) => Promise<unknown>): Promise<{ alive: boolean | null; link: string; rehomed: boolean }> {
  const first = linkAnswer(await read(link).catch(() => null));
  if (first !== "gone") return { alive: first === "read" ? true : first === null ? null : false, link, rehomed: false };
  const root = `${new URL(link).origin}/`;
  if (withoutTracking(link) === root) return { alive: false, link, rehomed: false };
  const home = await read(root).catch(() => null);
  const answer = linkAnswer(home);
  if (answer === null) return { alive: null, link: root, rehomed: true };
  if (answer !== "read") return { alive: false, link, rehomed: false };
  const links = ((home as { extracted?: { links?: unknown } }).extracted?.links ?? []) as { url?: unknown; text?: unknown }[];
  const events = links
    .map((l) => ({ url: typeof l.url === "string" ? l.url : "", text: typeof l.text === "string" ? l.text : "" }))
    .find((l) => sameHost(l.url, root) && withoutTracking(l.url) !== root && EVENTS_LINK.test(`${l.text} ${l.url}`));
  if (events && linkAnswer(await read(events.url).catch(() => null)) === "read") return { alive: true, link: withoutTracking(events.url), rehomed: true };
  return { alive: true, link: root, rehomed: true };
}

/** One record row as the seed read it, kept as record.json so the rows can be read without the PDF (plan 3eaf3eb). */
export interface RecordFileRow {
  page: number;
  title: string | null;
  links: string[];
  repeatLine: string;
  sentence: string | null;
  repeat: SeedRepeat | null;
  /** The link checked, or the live page it became when its own was gone (null when it has none). */
  link: string | null;
  linkAlive: boolean | null;
  rehomed: boolean;
  place: "in-city" | "outside" | "unplaced" | null;
  /** Why it was left out, when it was: its rule unread, its link dead, its place outside the city. */
  dropped: "unread" | "dead" | "outside" | null;
}

/** record.json at `file`, written whole through a temporary file. */
export function recordFile(file: string): { write: (rows: readonly RecordFileRow[]) => void } {
  return {
    write: (rows) => {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(`${file}.tmp`, `${JSON.stringify(rows, null, 2)}\n`);
      renameSync(`${file}.tmp`, file);
    },
  };
}

/** What the seed needs from the daemon: the image model, one anon read, the place lookup, the registry, its titles kept. */
export interface SeedDeps {
  ask: Ask;
  /** One read of a link through the daemon's anon path, its envelope as readAsOperator answers it. */
  read: (url: string) => Promise<unknown>;
  place: (name: string, address: string | null) => Promise<PlaceLookup | null>;
  store: Pick<Store, "addBmoretgifHappening" | "updateBmoretgifHappening" | "bmoretgifHappeningByUrl" | "bmoretgifHappeningsByHost" | "saveBmoretgifRepeat">;
  /** The titles an earlier run read, by page, and where they are kept (<data>/bmoretgif/standing/titles.json). */
  titles?: { read: () => Map<number, string | null>; write: (titles: Map<number, string | null>) => void };
  /** Where each row as read is kept (<data>/bmoretgif/standing/record.json, `recordFile`), on a dry run too. */
  record?: { write: (rows: readonly RecordFileRow[]) => void };
  xml?: (pdf: string) => Promise<string>;
  render?: (pdf: string, page: number) => Promise<string>;
  now?: () => Date;
}

export interface SeedCounts {
  rows: number;
  unread: number;
  titlesRead: number;
  titlesFailed: number;
  linksChecked: number;
  alive: number;
  dead: number;
  /** Links whose path was gone, re-homed to their site's live events page or root (88e43ce). Always set; optional for older fakes. */
  linksRehomed?: number;
  placed: number;
  inCity: number;
  outside: number;
  unplaced: number;
  written: number;
  found: number;
  /** Rows written onto another decider's happening by the same link or host and title (a9d9d1d). Always set; optional for older fakes. */
  adopted?: number;
}

const platformLink = (url: string) => onUgcHost(url) || onTicketHost(url);

/**
 * The record's standing section seeded into the registry (the manager's ruling 3eaf3eb; its entry point ruled in
 * 4cb5e7e): each row titled (kept titles not asked again), its venue link checked once (a platform's never), placed
 * by Places with the city test; a dead link's row and one outside the city dropped. With `write`, each kept row is a
 * happening of kind standing decided by the record, and its repeat rule; a second run finds its rows again by their
 * link, else their host and title. Without it, only the counts.
 */
export async function seedStandingRecord(pdf: string, options: { write: boolean }, deps: SeedDeps): Promise<SeedCounts> {
  const friday = /(\d{4})(\d{2})(\d{2})\.pdf$/.exec(pdf);
  if (!friday) throw new Error(`not an issue's PDF by its Friday: ${pdf}`);
  const day = `${friday[1]}-${friday[2]}-${friday[3]}`;
  const now = deps.now ?? (() => new Date());
  const counts: SeedCounts = { rows: 0, unread: 0, titlesRead: 0, titlesFailed: 0, linksChecked: 0, alive: 0, dead: 0, linksRehomed: 0, placed: 0, inCity: 0, outside: 0, unplaced: 0, written: 0, found: 0, adopted: 0 };
  const rows = await readStandingRecord(pdf, deps.xml);
  counts.rows = rows.length;
  const kept = deps.titles?.read() ?? new Map<number, string | null>();
  const titled = await titleRecordRows(rows, pdf, { ask: deps.ask, kept, ...(deps.render ? { render: deps.render } : {}) });
  counts.titlesRead = titled.asked - titled.failed;
  counts.titlesFailed = titled.failed;
  deps.titles?.write(new Map(titled.rows.map((r) => [r.page, r.title])));
  const asRead: RecordFileRow[] = [];
  for (const row of titled.rows) {
    const repeat = seedRepeat(row, day);
    const read: RecordFileRow = { page: row.page, title: row.title, links: row.links, repeatLine: row.repeatLine, sentence: row.sentence, repeat, link: null, linkAlive: null, rehomed: false, place: null, dropped: null };
    asRead.push(read);
    if (!repeat) {
      counts.unread++;
      read.dropped = "unread";
      continue;
    }
    let link = row.links.find((u) => !platformLink(u)) ?? row.links[0] ?? null;
    let alive: boolean | null = null;
    let checkedAt: string | null = null;
    if (link && !platformLink(link)) {
      const checked = await checkByHost(link, deps.read);
      ({ alive, link } = checked);
      checkedAt = now().toISOString();
      counts.linksChecked++;
      if (checked.rehomed) counts.linksRehomed = (counts.linksRehomed ?? 0) + 1;
      if (alive === true) counts.alive++;
      read.rehomed = checked.rehomed;
    }
    Object.assign(read, { link, linkAlive: alive });
    if (alive === false) {
      counts.dead++;
      read.dropped = "dead";
      continue;
    }
    const host = link ? (registrableOf(link) ?? "") : "";
    const name = row.title ?? (host ? host.split(".")[0]! : null);
    let placeId: number | null = null;
    if (name) {
      const found = await deps.place(name, null).catch(() => null);
      if (found?.state === "placed") {
        counts.placed++;
        if (!found.inCity) {
          counts.outside++;
          Object.assign(read, { place: "outside", dropped: "outside" });
          continue;
        }
        counts.inCity++;
        read.place = "in-city";
        placeId = found.id ?? null;
      } else {
        counts.unplaced++;
        read.place = "unplaced";
      }
    }
    if (!options.write) continue;
    const title = row.title ?? `${host || "a standing happening"}, ${repeat.words}`;
    const page = link ? withoutTracking(link) : null;
    // Its earlier row by its link and its title, else its host and its title: never the link alone, which two rows
    // may share (pages 87 and 90, a jam session and a trivia night, both linking r.housebaltimore.com). The record's
    // own first, then another decider's, which the record adopts (a9d9d1d).
    const byPage = page ? deps.store.bmoretgifHappeningByUrl(page) : null;
    const sameTitle = (h: BmoretgifHappening | null | undefined): h is BmoretgifHappening => Boolean(h) && titleKey(h!.title) === titleKey(title);
    const onHost = deps.store.bmoretgifHappeningsByHost(host).filter(sameTitle);
    const earlier = [byPage, ...onHost].filter(sameTitle).sort((a, b) => Number(b.decided_by === "record") - Number(a.decided_by === "record"))[0] ?? null;
    const fields: Omit<BmoretgifHappening, "id"> = { sponsor_host: host, title, first_seen: earlier?.first_seen ?? day, last_seen: earlier && earlier.last_seen > day ? earlier.last_seen : day, kind: "standing", primary_url: page, ticket_url: null, youtube_url: null, place_id: placeId, decided_by: "record", notes: null };
    let id: number;
    if (earlier && earlier.decided_by === "record") {
      deps.store.updateBmoretgifHappening(earlier.id, fields);
      id = earlier.id;
      counts.found++;
    } else if (earlier) {
      // Another decider's row is adopted, never twinned: it gets the record's rule; an archive row becomes standing;
      // a collation row keeps its kind and its live judgment; its id, first sighting and later sighting kept.
      deps.store.updateBmoretgifHappening(earlier.id, { last_seen: fields.last_seen, ...(earlier.decided_by === "archive" ? { kind: "standing" as const } : {}) });
      id = earlier.id;
      counts.adopted = (counts.adopted ?? 0) + 1;
    } else id = deps.store.addBmoretgifHappening(fields);
    deps.store.saveBmoretgifRepeat(id, { ...repeat, link: page, link_checked_at: checkedAt, link_alive: alive, decided_by: "record" }, now());
    counts.written++;
  }
  deps.record?.write(asRead);
  return counts;
}
