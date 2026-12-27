/**
 * A gig's poster (plan 90d8eab, the owner's (b)): for a card with no page of its own and nobody found to picture,
 * the words it has, set in the issue's own type on its black page at the card's 4:3, in place of a drawing. No model
 * call: laid out here on widths its Chrome measured, then drawn on a canvas in a scratch page of that Chrome, as the
 * re-encoder draws (reencode.ts), rather than an image library the daemon does not have.
 */
import type { Page } from "playwright-core";
import { openBackgroundPage } from "../chrome/background-page.ts";
import type { Registry } from "../registry/index.ts";
import { CARD_TYPE } from "./card.ts";
import type { Reencoded } from "./reencode.ts";

/** What a poster says: its title large, its acts under it, then its venue and time small. */
export interface PosterWords {
  title: string;
  /** The blurb's people the title does not already name. */
  acts: string[];
  venue: string | null;
  when: string | null;
}

/** The poster's frame: the sketch's, the card's 4:3 (plan c12fd91). */
export const POSTER_WIDTH = 1000;
export const POSTER_HEIGHT = 750;
const MARGIN = 64;
/** The Doc's colours (google.ts): white on its black page, and its one other, the dim grey. */
const WHITE = "#ffffff";
const ACCENT = "#808080";

/** "Title. 7PM, $15 @ Venue": a curator's one-line gig listing (Balt Show Place's), the whole of a text. */
const GIG_LISTING = /^[^\n]{1,200}\.\s+\d{1,2}(?::\d{2})?\s*[ap]\.?m\b\.?[^\n@]{0,60}@\s*[^\n@]{1,100}$/i;
/** A screening or a festival keeps its drawing, as the plan says: it has a subject to draw. */
const DRAWN_ANYWAY = /\b(?:screenings?|films?|movies?|cinema)\b|fest(?:ival)?s?\b/i;
/** The blurb says its people play: they are its acts. */
const PLAYING = /\b(?:bands?|DJs?|concerts?|live music|musicians?|singers?|songwriters?|rappers?|vocalists?|pianists?|guitarists?|cellists?|violinists?|drummers?|bassists?|quartet|trio|sets? (?:by|from))\b/i;

const squash = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/**
 * A card's poster words when it is a gig (plan 90d8eab): its title names its acts, or its blurb's people play, or a
 * curator lists it as a gig ("Title. 7PM, $15 @ Venue"); never a screening or a festival. Null otherwise: it is drawn.
 */
export function posterWords(card: { title: string; blurb: string; venue: string | null; place?: { name: string } | null; dayLabel: string }, people: readonly string[], texts: readonly string[]): PosterWords | null {
  if (DRAWN_ANYWAY.test(card.title)) return null;
  const title = squash(card.title);
  const named = people.filter((p) => p.trim().length >= 2);
  const inTitle = named.filter((p) => title.includes(squash(p)));
  const gig = inTitle.length > 0 || (named.length > 0 && PLAYING.test(card.blurb)) || /\blive music\b/i.test(card.title) || texts.some((t) => GIG_LISTING.test(t.trim()));
  return gig ? posterFor(card, named.filter((p) => !inTitle.includes(p)).map((p) => p.trim())) : null;
}

/** A gig's poster words as its card stands: its title, the acts decided for it, its place's name (else its venue) and its time. */
export function posterFor(card: { title: string; venue: string | null; place?: { name: string } | null; dayLabel: string }, acts: readonly string[]): PosterWords {
  return { title: card.title.trim(), acts: [...acts], venue: (card.place?.name ?? card.venue)?.trim() || null, when: card.dayLabel.trim() || null };
}

/** One line set: its words, its type size in pixels, bold or not, its colour, and where its baseline starts. */
export interface PosterLine {
  text: string;
  size: number;
  bold: boolean;
  color: string;
  x: number;
  y: number;
}

/** Arial's ascent and descent, as shares of its size: where a first baseline sits below its top, and a last above its foot. */
const ASCENT = 0.905;
const DESCENT = 0.212;
/** Widths are measured at 100 px and scaled, a little wide, so a line measured to fit does. */
const MEASURED_AT = 100;
const WIDE = 1.02;

/**
 * The poster laid out (plan 90d8eab): the title as large as lets everything fit, bold and white; the acts under it at
 * about half its size; the venue and time at the foot, small, in the accent. Every line wrapped at its spaces, never cut:
 * sizes come down until each word fits the width and the whole the height. `width` is a word's (or a space's) width at
 * 100 px in Arial, bold or not. Null when nothing fits at the smallest sizes: the card is drawn instead.
 */
export function posterLayout(words: PosterWords, width: (word: string, bold: boolean) => number, w = POSTER_WIDTH, h = POSTER_HEIGHT): PosterLine[] | null {
  const inner = w - 2 * MARGIN;
  const wrap = (text: string, size: number, bold: boolean): string[] | null => {
    const at = (s: string) => (width(s, bold) * size * WIDE) / MEASURED_AT;
    const space = at(" ");
    const lines: { words: string[]; width: number }[] = [];
    for (const word of text.split(/\s+/).filter(Boolean)) {
      const wide = at(word);
      if (wide > inner) return null;
      const last = lines[lines.length - 1];
      if (last && last.width + space + wide <= inner) {
        last.words.push(word);
        last.width += space + wide;
      } else lines.push({ words: [word], width: wide });
    }
    return lines.map((l) => l.words.join(" "));
  };
  const acts = words.acts.join(" · ");
  const foot = [words.venue, words.when].filter(Boolean).join(" · ");
  for (let size = 150; size >= 28; size -= 2) {
    const actsSize = Math.max(24, Math.round(size * 0.5));
    const footSize = Math.min(40, Math.max(24, Math.round(size * 0.3)));
    const titleLines = wrap(words.title, size, true);
    const actLines = acts ? wrap(acts, actsSize, false) : [];
    const footLines = foot ? wrap(foot, footSize, false) : [];
    if (!titleLines || !actLines || !footLines) continue;
    const titleLine = size * 1.08;
    const actLine = actsSize * 1.2;
    const footLine = footSize * 1.25;
    // Each block's height from its first line's top to its last line's foot; the foot a line's height clear of the rest.
    const block = (n: number, at: number, pitch: number) => (n ? (n - 1) * pitch + at * (ASCENT + DESCENT) : 0);
    const top = block(titleLines.length, size, titleLine) + (actLines.length ? size * 0.3 + block(actLines.length, actsSize, actLine) : 0);
    const bottom = footLines.length ? block(footLines.length, footSize, footLine) + footSize : 0;
    if (top + bottom > h - 2 * MARGIN) continue;
    const out: PosterLine[] = [];
    let y = MARGIN + size * ASCENT;
    titleLines.forEach((text, k) => out.push({ text, size, bold: true, color: WHITE, x: MARGIN, y: y + k * titleLine }));
    y += (titleLines.length - 1) * titleLine + size * DESCENT + size * 0.3 + actsSize * ASCENT;
    actLines.forEach((text, k) => out.push({ text, size: actsSize, bold: false, color: WHITE, x: MARGIN, y: y + k * actLine }));
    const last = h - MARGIN - footSize * DESCENT;
    footLines.forEach((text, k) => out.push({ text, size: footSize, bold: false, color: ACCENT, x: MARGIN, y: last - (footLines.length - 1 - k) * footLine }));
    return out;
  }
  return null;
}

/** The poster on one scratch page: its words measured in Arial there, laid out here, drawn there as a JPEG. Null when it cannot be. */
export async function posterOn(page: Page, words: PosterWords): Promise<Reencoded | null> {
  const all = [...new Set([" ", ...`${words.title} ${words.acts.join(" · ")} ${words.venue ?? ""} ${words.when ?? ""} ·`.split(/\s+/).filter(Boolean)])];
  const font = CARD_TYPE.font;
  const measured = (await page
    .evaluate(
      ({ all, font, at }) => {
        const g = new OffscreenCanvas(1, 1).getContext("2d")!;
        return [false, true].map((bold) => {
          g.font = `${bold ? "bold " : ""}${at}px ${font}`;
          return all.map((word) => g.measureText(word).width);
        });
      },
      { all, font, at: MEASURED_AT },
    )
    .catch(() => null)) as number[][] | null;
  if (!measured) return null;
  const lines = posterLayout(words, (word, bold) => measured[bold ? 1 : 0]![all.indexOf(word)] ?? Infinity);
  if (!lines) return null;
  return (await page
    .evaluate(
      async ({ lines, font, w, h }) => {
        const canvas = new OffscreenCanvas(w, h);
        const g = canvas.getContext("2d")!;
        g.fillStyle = "#000";
        g.fillRect(0, 0, w, h);
        g.textBaseline = "alphabetic";
        for (const line of lines) {
          g.font = `${line.bold ? "bold " : ""}${line.size}px ${font}`;
          g.fillStyle = line.color;
          g.fillText(line.text, line.x, line.y);
        }
        const out = new Uint8Array(await (await canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 })).arrayBuffer());
        let binary = "";
        for (let i = 0; i < out.length; i += 0x8000) binary += String.fromCharCode(...out.subarray(i, i + 0x8000));
        return { base64: btoa(binary), width: w, height: h };
      },
      { lines, font, w: POSTER_WIDTH, h: POSTER_HEIGHT },
    )
    .catch(() => null)) as Reencoded | null;
}

export type Poster = (words: PosterWords) => Promise<Reencoded | null>;

/**
 * Posters on a profile's Chrome: a scratch page opened for each and closed after it. It wakes the profile first (anon
 * may sleep, plan 9ec7901); null while the profile cannot be woken.
 */
export function chromePoster(registry: Registry, profileId: string): Poster {
  return async (words) => {
    if (!(await registry.ensureAwake(profileId))) return null;
    const browser = registry.supervisor(profileId)?.browser;
    const context = browser?.contexts()[0];
    if (!browser || !context) return null;
    const page = await openBackgroundPage(browser, context).catch(() => null);
    if (!page) return null;
    try {
      return await posterOn(page, words);
    } finally {
      await page.close().catch(() => undefined);
    }
  };
}
