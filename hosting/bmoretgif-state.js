/**
 * M40: the hosted twin of bmoreTGIF's page, the part with no Firebase in it.
 * The daemon's page script (src/ui/bmoretgif.js, copied in at deploy) asks
 * for GET /api/bmoretgif as it always does; bmoretgif-mirror.js answers with
 * what this module makes of the documents the daemon publishes
 * (src/bmoretgif/mirror.ts):
 *
 *   bmoretgif/meta                     { latest, fridays, publishedAt, latestRun }
 *   bmoretgif/{friday}                 { friday, issue: JSON, counts, startedBy, pictures, publishedAt }
 *   bmoretgif/{friday}/pictures/{id}   { contentType, base64, width, height }
 *   bmoretgif/{friday}/preview/{k}     { n, k, contentType, base64 }  (operators only)
 *
 * The twin is a copy: nothing is assembled or published from it, so the state
 * it answers says `mirror: true`, which hides the buttons and shows what was
 * left out, the list the owner tunes against.
 */

const FRIDAY = /^\d{4}-\d{2}-\d{2}$/;
const PICTURE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** The weekend to show: `?friday=` when it is one the mirror holds, else the latest. Null when it holds none. */
export function fridayToShow(search, meta) {
  const fridays = Array.isArray(meta?.fridays) ? meta.fridays.filter((f) => typeof f === "string" && FRIDAY.test(f)) : [];
  const asked = new URLSearchParams(search || "").get("friday");
  if (asked && fridays.includes(asked)) return asked;
  if (typeof meta?.latest === "string" && FRIDAY.test(meta.latest)) return meta.latest;
  return fridays[0] ?? null;
}

/** A published weekend's issue: its JSON string parsed, or the object as it is; null when it is neither. */
export function issueOf(weekendDoc) {
  const raw = weekendDoc?.issue;
  let issue = raw;
  if (typeof raw === "string") {
    try {
      issue = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  return issue && typeof issue === "object" && Array.isArray(issue.happenings) && issue.weekend ? issue : null;
}

/**
 * GET /api/bmoretgif as the daemon answers it, from the mirror's documents:
 * the weekend's issue, the run as assembled (the copy's time its own), no
 * running assembly, no doc or PDF (those are Drive's, made from the tailnet
 * page), and the copy's flag.
 */
export function stateFrom(meta, weekendDoc, fridays = []) {
  const issue = issueOf(weekendDoc);
  const friday = issue?.weekend?.fri ?? weekendDoc?.friday ?? null;
  // The weekend's last run set aside as degraded (plan 87860cc), when it is this weekend's: the page says so.
  const run = meta?.latestRun;
  const setAside =
    issue && run && run.state === "degraded" && run.friday === friday
      ? { finished: typeof run.finished === "string" ? run.finished : null, read: Number.isInteger(run.read) ? run.read : null, sources: Number.isInteger(run.sources) ? run.sources : null, reason: typeof run.reason === "string" ? run.reason : null }
      : null;
  return {
    enabled: true,
    weekend: issue?.weekend ?? null,
    status: { running: false, why: null, friday: null, startedAt: null },
    latest: issue
      ? { id: Number.isInteger(weekendDoc?.runId) ? weekendDoc.runId : null, friday, started: null, finished: issue.assembledAt ?? weekendDoc?.publishedAt ?? null, state: "ok", why: "mirror", reason: null, doc_url: null, pdf_url: null, counts: weekendDoc?.counts ?? null, startedBy: typeof weekendDoc?.startedBy === "string" ? weekendDoc.startedBy : null }
      : null,
    issue,
    operator: false,
    mirror: true,
    fridays: fridays.filter((f) => typeof f === "string" && FRIDAY.test(f)),
    copiedAt: weekendDoc?.publishedAt ?? meta?.publishedAt ?? null,
    setAside,
    // The Make tab's sources as the daemon lists them (fc6c544): the copy's meta carries them whole, in the curator order.
    ...(Array.isArray(meta?.sources) ? { sources: meta.sources.filter((s) => s && typeof s.id === "string") } : {}),
  };
}

/** A published picture as a `data:` address the page can show; null for anything that is not a picture. */
export function pictureUrl(pictureDoc) {
  const type = typeof pictureDoc?.contentType === "string" ? pictureDoc.contentType.toLowerCase().split(";")[0].trim() : "";
  const base64 = typeof pictureDoc?.base64 === "string" ? pictureDoc.base64 : "";
  if (!PICTURE_TYPES.has(type) || !base64 || !BASE64.test(base64)) return null;
  return `data:${type};base64,${base64}`;
}

/**
 * GET /api/bmoretgif/:friday/preview as the daemon answers it (plan 316f530), from the weekend document's `preview`
 * summary: {n, at, pages, current, published}, `pages` those copied. Null when there is none, or it is not one.
 */
export function previewFrom(weekendDoc) {
  const p = weekendDoc?.preview;
  if (!p || typeof p !== "object" || !Number.isInteger(p.n) || p.n < 1 || !Number.isInteger(p.pages) || p.pages < 0) return null;
  const friday = typeof weekendDoc.friday === "string" && FRIDAY.test(weekendDoc.friday) ? weekendDoc.friday : null;
  if (!friday) return null;
  // Plan ef71ef8: its card pages, one {page, id} a card, so Publish filters here as on the mini; a preview from before them has none.
  const cards = Array.isArray(p.cards) ? p.cards.filter((c) => c && Number.isInteger(c.page) && c.page >= 1 && typeof c.id === "string" && c.id) : null;
  return { friday, preview: { n: p.n, at: typeof p.at === "string" ? p.at : null, pages: Math.min(p.pages, 200), current: p.current === true, published: p.published ?? null, ...(cards ? { cards: cards.map((c) => ({ page: c.page, id: c.id })) } : {}) } };
}

/** A preview page's document as a `data:` address, when it is that preview's page and a picture. */
export function previewPageUrl(pageDoc, n) {
  if (!pageDoc || (Number.isInteger(n) && pageDoc.n !== n)) return null;
  return pictureUrl(pageDoc);
}

/** Whether a happening's picture was published: the weekend's document lists them, as some are left out over the size cap. */
export function hasPicture(weekendDoc, id) {
  return Array.isArray(weekendDoc?.pictures) && weekendDoc.pictures.includes(id);
}

/**
 * A run asked for from the copy (plans 289b728, d4ec37c): the request's fields as firestore.rules take them, exactly
 * these keys; `at` the server's timestamp sentinel, `by` the signed-in account's uid. All sources is null.
 */
export function runRequestFrom(body, uid, at) {
  return {
    friday: typeof body?.friday === "string" ? body.friday : null,
    sources: Array.isArray(body?.sources) ? body.sources.filter((s) => typeof s === "string") : null,
    fresh: Boolean(body?.fresh),
    pictures: body?.pictures === "later" ? "later" : "now",
    at,
    by: uid,
  };
}

/**
 * The Make tab's sources saved from the copy (fc6c544): `bmoretgif/sourcesRequest`, written whole, all three lists as
 * firestore.rules take them, each the page's ids; `at` the server's timestamp sentinel, `by` the account's uid.
 */
export function sourcesRequestFrom(body, uid, at) {
  const list = (value) => (Array.isArray(value) ? value.filter((id) => typeof id === "string") : []);
  return { order: list(body?.order), enabled: list(body?.enabled), starred: list(body?.starred), at, by: uid };
}

/** What the daemon answered the sources' request, as the page says it, and whether it refused. */
export function sourcesSaid(data) {
  const why = typeof data?.message === "string" && data.message ? `: ${data.message}` : "";
  if (data?.status === "applied") return { said: "Saved by the daemon: the next make reads the ticked sources in this order.", refused: false };
  if (data?.status === "refused") return { said: `Not saved, the daemon refused it${why}.`, refused: true };
  return { said: "Asked for. Waiting for the daemon…", refused: false };
}

/** What the daemon answered a request (requests.ts), as the page says it. */
export function requestSaid(data) {
  const run = Number.isInteger(data?.runId) ? `run ${data.runId}` : "the run";
  const why = typeof data?.message === "string" && data.message ? `: ${data.message}` : "";
  switch (data?.status) {
    case "queued":
      return "Queued: the daemon will start it.";
    case "running":
      return `Running: ${run}.`;
    case "done":
      return `Done: ${run}${why}. Drafts are on the tailnet page.`;
    case "failed":
      return `Failed${why}.`;
    case "refused":
      return `Refused${why}.`;
    default:
      return "Asked for. Waiting for the daemon…";
  }
}

