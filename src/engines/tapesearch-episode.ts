/**
 * One Tapesearch episode with its transcript, contract section 4.5.
 *
 * Separate from the search recipe because it answers a different question and
 * has a different shape: a single episode rather than a list, and a transcript
 * that can be tens of thousands of words. The caps in section 1.2 exist because
 * a Firestore document is 1 MiB and a long interview will exceed it.
 *
 * The page is kinder than the results page. Its classes are still CSS-module
 * hashes, but the useful half is a real name — `episodeTitle`, `podcastTitle`,
 * `epStats`, `epLinks` — and the transcript is an honest table of timestamp and
 * text. So the selectors match the readable half and ignore the hash.
 */

/** Section 1.2: a Firestore document is 1 MiB, and a long interview is not. */
export const TEXT_CAP = 250_000;
export const SEGMENT_CAP = 4_000;

export const EPISODE_PARSER = `(() => {
  const clean = (node) => (node ? (node.textContent || "").replace(/\\s+/g, " ").trim() : "");
  const pick = (name) => document.querySelector('[class*="Episode-module"][class*="' + name + '"]');

  const title = clean(pick("episodeTitle"));
  if (!title) return { sawContainer: false };

  // Two stat lines, distinguished by the emoji the site puts on them rather
  // than by order, because order is the first thing a redesign changes.
  const stats = [...document.querySelectorAll('[class*="Episode-module"][class*="epStats"]')]
    .map(clean);
  const dateLine = stats.find((s) => /\\d{4}/.test(s)) || "";
  const durationLine = stats.find((s) => /\\bminutes?\\b|\\bhours?\\b/i.test(s)) || "";

  let publishedDate = null;
  const dateMatch = /(\\d{1,2}\\s+[A-Za-z]+\\s+\\d{4})/.exec(dateLine);
  if (dateMatch) {
    const parsed = new Date(dateMatch[1] + " UTC");
    if (!Number.isNaN(parsed.getTime())) publishedDate = parsed.toISOString().slice(0, 10);
  }

  let durationSec = null;
  const hours = /(\\d+)\\s*hours?/i.exec(durationLine);
  const minutes = /(\\d+)\\s*minutes?/i.exec(durationLine);
  if (hours || minutes) {
    durationSec = (hours ? Number(hours[1]) * 3600 : 0) + (minutes ? Number(minutes[1]) * 60 : 0);
  }

  // The audio is behind the "Recording" link, which is the podcast's own file
  // rather than anything of Tapesearch's.
  let audioUrl = null;
  const links = document.querySelector('[class*="Episode-module"][class*="epLinks"]');
  if (links) {
    const recording = [...links.querySelectorAll("a[href]")]
      .find((a) => /recording/i.test(a.textContent || ""));
    if (recording) {
      try { audioUrl = new URL(recording.getAttribute("href"), location.href).toString(); }
      catch { audioUrl = null; }
    }
  }

  // The transcript is a table: a timestamp cell, then the words said at it.
  const segments = [];
  for (const row of document.querySelectorAll("table tr")) {
    const cells = row.querySelectorAll("td, th");
    if (cells.length < 2) continue;
    const stamp = clean(cells[0]);
    const said = clean(cells[1]);
    if (!said) continue;

    // 0:00.0, 12:34, 1:02:03.5
    const parts = /^(?:(\\d+):)?(\\d{1,2}):(\\d{2})(?:\\.(\\d+))?$/.exec(stamp);
    if (!parts) continue;
    const startSec =
      (parts[1] ? Number(parts[1]) * 3600 : 0) +
      Number(parts[2]) * 60 +
      Number(parts[3]) +
      (parts[4] ? Number("0." + parts[4]) : 0);
    segments.push({ startSec: Math.round(startSec * 10) / 10, text: said });
  }

  const full = segments.map((s) => s.text).join(" ");
  // Counted before any cap, so the number describes the episode rather than
  // what happened to fit.
  const wordCount = full ? full.split(/\\s+/).filter(Boolean).length : 0;

  const truncated = full.length > ${TEXT_CAP};
  const segmentsOmitted = segments.length > ${SEGMENT_CAP};

  return {
    sawContainer: true,
    episode: {
      url: location.href.split("?")[0].split("#")[0],
      episodeId: location.pathname.split("/").filter(Boolean).pop() || null,
      title,
      show: clean(pick("podcastTitle")) || null,
      publishedDate,
      durationSec,
      audioUrl,
      transcript: segments.length === 0 ? null : {
        source: "tapesearch",
        language: document.documentElement.lang || "en",
        text: truncated ? full.slice(0, ${TEXT_CAP}) : full,
        segments: segmentsOmitted ? null : segments,
        wordCount,
        truncated,
        segmentsOmitted,
      },
    },
  };
})()`;
