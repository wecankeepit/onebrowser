/**
 * scholar.archive.org, contract section 4.7.
 *
 * IA Scholar is full-text search over 25 million archived open-access papers.
 * Its markup is semantic and stable in a way Google's is not — `li.result-item`
 * with `.result-title`, `.result-authors`, `.result-meta` — which is a pleasant
 * change and worth saying, because it means this parser can lean on the classes
 * rather than working around their absence.
 *
 * The cadence is deliberately slower than Google's. scholar.archive.org
 * answered a single PDF fetch repeated five seconds apart with a "Rate limit
 * reached" page, so this asks once every twelve seconds and a few times an
 * hour. It is a volunteer-funded archive; the polite rate is the correct rate,
 * and it is also the one that keeps working.
 *
 * ## Since about 9 September 2026 this engine returns nothing, and that is
 * ## the site's answer rather than a bug
 *
 * IA Scholar now serves a proof-of-work check — ALTCHA, self-hosted, at
 * `/verify` — before a visitor's first search. The last successful answer here
 * was 9 September 14:35Z; every one since has been the check.
 *
 * The daemon does not answer it. It recognises it as a bot check and stops
 * (see hasCaptchaFrame in challenge/classify.ts), which turns the answer from
 * `parse_failed` into `challenge` — the difference matters, because googlong
 * reports parse_failed as markup drift and would send somebody to fix a parser
 * that is working perfectly. The parser is fine; it is never reaching a
 * results page.
 *
 * Clearing it is a person's job, once, through the live view, and the page
 * says it holds "for some time" — which the anonymous profile's weekly reset
 * will then wipe.
 *
 * The check's page points at Internet Archive's text and data mining corpus as
 * the supported route. **It does not answer this engine's question.** Read on
 * 11 September 2026: what exists is a 305 GB metadata dump last refreshed
 * 2024-02-18, carrying abstracts rather than full text, and the queryable API
 * that used to sit at api.fatcat.wiki no longer listens at all. There is no
 * per-query full-text service to move to; there is a corpus somebody could
 * index themselves, which is a different project. So the choice is a person
 * clearing the puzzle every few days, or this engine coming off the list.
 * Either way it is the owner's, and it is not a recipe change.
 *
 * ## Since at least 5 December 2026 the check is a second one, and it was called a parser fault
 *
 * The weekly check (Saturdays, about 02:08Z) saved the page it could not read on 5, 12 and 19 December, each time "classifier=none wall=none
 * status=200 landed=/search", and the answer was `parse_failed`. The page is titled "Session Verification" and is not ALTCHA: it has no widget,
 * no frame and no link, only a form named `challenge` whose action is `https://archive-it.org/_challenge`, four hidden fields (`ip`, `ts`, `diff`,
 * `tries`), an iframe the form posts into, and a script that works out a SHA-256 proof of work in the page itself and submits it, then reloads.
 * It is served in place at the path asked for, with status 200, so nothing about the response says "wall".
 *
 * Card IS1 recognises it by that structure (`hasChallengeForm` in challenge/session-check.ts: the form's name together with an action ending
 * `/_challenge`, read off one tag; the title is prose and may change), and **does not make a wall of it**: no challenge row, no breaker sighting, no
 * phone, no hold document, so nothing of archive.org's other hosts or of `anon` is stopped by it (the ALTCHA check above is exactly as it was). This
 * engine's own `wall()` answers `challenge` and the engine rests by itself: refused without opening the site for an hour after the first sighting, six
 * hours after the next, then a day while it goes on; one request goes through at each end, and a results page clears the rest. The rest is in
 * memory (a restart forgets it). The daemon does not wait for the page's script to finish, does not reload and
 * does not post the form. Whether it may wait a few seconds for the page's own script to pass the check is the owner's question, and is not
 * decided here. The saved page, with its four values made up, is test/fixtures/ia-scholar/session-verification.html.
 */
import { hasChallengeForm, SESSION_CHECK_HOST } from "../challenge/session-check.ts";
import { registerEngine, type EngineRecipe, type EngineSnapshot, type EngineWall } from "./index.ts";

const PARSER = `(() => {
  const list = document.querySelector(".results-list, section.results");
  if (!list) return { sawContainer: false, results: [], candidates: 0 };

  const text = (node) => (node ? (node.textContent || "").replace(/\\s+/g, " ").trim() : "");
  const absolute = (href) => {
    try { return new URL(href, location.href).toString(); } catch { return null; }
  };

  const results = [];
  // Items in the results list, each of which should become a result.
  let candidates = 0;
  for (const item of list.querySelectorAll("li.result-item")) {
    candidates += 1;
    const titleLink = item.querySelector(".result-title a[href]");
    const title = text(titleLink);
    if (!title) continue;

    // The permalink is the work's canonical page; the title link goes straight
    // to the archived PDF, which is a different thing and belongs in extra.
    const links = [...item.querySelectorAll(".result-actions a[href]")];
    const permalink = links.find((a) => /^\\/work\\/[0-9a-f-]{36}$/.test(a.getAttribute("href") || ""));
    const pdfLink = links.find((a) => /\\/access\\//.test(a.getAttribute("href") || "")) || titleLink;

    const url = absolute(permalink?.getAttribute("href") || titleLink.getAttribute("href") || "");
    if (!url) continue;

    const meta = text(item.querySelector(".result-meta"));
    const parts = meta.split("·").map((p) => p.trim()).filter(Boolean);
    const yearPart = parts.find((p) => /^\\d{4}$/.test(p));
    const pagesPart = parts.find((p) => /^p{1,2}\\.?\\s/i.test(p) || /^\\d+\\s*[-–]\\s*\\d+$/.test(p));
    const venue = parts.find((p) => p !== yearPart && p !== pagesPart) ?? null;

    const ids = text(item.querySelector(".result-ext-ids"));
    const doi = (/doi:(\\S+)/i.exec(ids) || [])[1] ?? null;

    const authors = text(item.querySelector(".result-authors"))
      .split(/[,;]/)
      .map((a) => a.trim())
      .filter(Boolean);

    results.push({
      position: results.length + 1,
      url,
      title,
      snippet: text(item.querySelector(".result-highlights")),
      // Only a year is published here, and a year is not a date. Saying null is
      // more useful than inventing the first of January.
      publishedDate: null,
      extra: {
        doi,
        venue,
        year: yearPart ? Number(yearPart) : null,
        authors,
        pdfUrl: pdfLink ? absolute(pdfLink.getAttribute("href") || "") : null,
        fatcatWorkId: permalink ? (permalink.getAttribute("href") || "").split("/").pop() : null,
        pages: pagesPart ?? null,
      },
    });
  }

  return { sawContainer: true, results, candidates };
})()`;

export const iaScholar: EngineRecipe = {
  id: "ia_scholar",
  engine: "ia_scholar",
  profile: "anon",
  describe: "scholar.archive.org full-text search over archived open-access papers",
  /**
   * scholar.archive.org is volunteer-funded and slow, and this recipe declares
   * no shell, so a page that renders without matching results can only be
   * reported as `upstream` — after waiting. Twenty seconds leaves fourteen for
   * the results wait, which is the first time that wait can finish inside the
   * budget rather than losing to it by a millisecond.
   */
  budgetMs: 20_000,
  cadence: {
    // Slower than Google on purpose: see the note at the top of this file.
    minGapMs: 12_000,
    jitterMs: 3_000,
    perHour: 20,
    perDay: 200,
  },

  probe: "semicolon punctuation history",

  url(request) {
    const url = new URL("https://scholar.archive.org/search");
    url.searchParams.set("q", request.q);
    if (request.page > 1) url.searchParams.set("offset", String((request.page - 1) * 20));
    for (const [key, value] of Object.entries(request.params)) url.searchParams.set(key, value);
    return url.toString();
  },

  params: ["access", "date", "lang", "sort", "type"],
  parser: PARSER,

  /**
   * Its refusal page, told apart from a parse failure. googlong degrades a
   * rate_limited source rather than treating it as an outage, which is the
   * right thing for an archive that is asking to be asked less often.
   */
  wall(snapshot: EngineSnapshot): EngineWall | null {
    // Card IS1: the session check is a bot check this engine rests on by itself (no row, no count): see challenge/session-check.ts.
    if (hasChallengeForm(snapshot.html)) {
      return { code: "challenge", message: `${SESSION_CHECK_HOST} shows a bot check (its "Session Verification" page)`, rest: true };
    }
    if (/rate limit reached/i.test(snapshot.text) || /rate limit reached/i.test(snapshot.title)) {
      return {
        code: "rate_limited",
        message: "scholar.archive.org served its rate-limit page",
        retryAfterSec: 900,
      };
    }
    return null;
  },

  /**
   * Section 4.7: an unknown param is bad_request, so a consumer hears about a
   * typo rather than silently getting unfiltered results.
   */
  validate(params) {
    const allowed = new Set(["date", "type", "access", "sort", "lang"]);
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(params)) {
      if (!allowed.has(key)) {
        throw new Error(`ia_scholar does not take a "${key}" param; it takes ${[...allowed].sort().join(", ")}`);
      }
      out[key] = String(value);
    }
    return out;
  },
};

registerEngine(iaScholar);
