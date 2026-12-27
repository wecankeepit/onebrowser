/**
 * The card page's geometry, M40 (plan c7e5d83, 23 October 2026): one place
 * for the numbers the doc prints and the page and twin show, so what
 * collation measures a description against is what is printed.
 *
 * The owner's constraint is absolute: the picture, the description, the
 * link row and the times row fit readably on one mobile-friendly page. The
 * page is phone-shaped (plan d0d3afa, 5 November 2026): a phone viewer fits a
 * page to its width, so type reads at its share of the page's width, and a
 * card fits one screen when the page's aspect does. 390 pt is the iPhone
 * 16e's width in points, the narrowest target, so a page point is a CSS pixel
 * there and 17 pt reads as 17 px; 530 pt high (aspect 1.36) fits one card per
 * screen on the Galaxy Z Fold8 closed, its cover the shortest (about 475 ×
 * 655 dp with the viewer's bars, aspect 1.38). Letter (612 × 792 pt), before,
 * read 17 pt as about 11 px. The card top to bottom: a band for the section's
 * name (on every card, so a reader on a phone knows where they are), the
 * picture fitted to the width, the description, row 1 (up to two lines, the
 * domains and the place), row 2 (one line, the times), and the foot's icons.
 *
 * Everything here is in points (1/72 inch). `cardBudget` answers how large
 * the picture prints and how much description fits under it, in lines and
 * in characters; `IMAGE_MIN_HEIGHT_RATIO` is how short a picture may be
 * cropped for room before it stops being recognisable.
 */

/** Phone-shaped, 0.1" margins; the bottom margin clears the foot's icon row. */
export const CARD_PAGE = {
  width: 390,
  height: 530,
  margin: 7.2,
  /** The foot: its icons sit 0.1" from the page's bottom edge, and the body stops above them. */
  footer: 7.2,
  footBand: 24,
} as const;

/** The type, in a font Google Docs keeps through the conversion. */
export const CARD_TYPE = {
  font: "Arial",
  /** The description. */
  descriptionPt: 17,
  descriptionLinePt: 21,
  /** Rows 1 and 2: navigation, one tight block at a 1.15 pitch (plan d14be3c), not the description's. */
  rowPt: 15,
  rowLinePt: 17.25,
  /** The section heading. */
  headingPt: 15,
  headingLinePt: 19,
  /** A curator's icon at the foot. */
  iconPt: 12,
  /**
   * Arial's average character width, as a share of the type size, for
   * English prose with its spaces: about 0.5. Taken a little wide, so a
   * description measured to fit does.
   */
  averageCharEm: 0.52,
  /** Words wrap, so a line holds fewer characters than it could: the share used. */
  wrapFill: 0.92,
} as const;

/** The space after each block: heading, picture, description. Rows 1 and 2 are one block, nothing between them (plan d14be3c). */
export const CARD_GAP_PT = 6;
/** Row 1 may wrap once (two domains and a long place name); row 2 is one line. */
export const ROW_ONE_LINES = 2;
export const ROW_TWO_LINES = 1;
/** The description always keeps at least this many lines: a tall picture is shrunk to leave them. */
export const DESCRIPTION_MIN_LINES = 4;
/**
 * The floor for cropping a picture shorter for room (plan c7e5d83): its
 * height never below a third of its width, collation's own limit on a
 * picture's aspect (collate.ts MAX_ASPECT 3).
 */
export const IMAGE_MIN_HEIGHT_RATIO = 1 / 3;

/** The body: the page inside its margins and above the foot. */
export const CONTENT = {
  width: CARD_PAGE.width - 2 * CARD_PAGE.margin,
  height: CARD_PAGE.height - CARD_PAGE.margin - CARD_PAGE.footBand,
} as const;

/** Everything on a card but the picture and the description, in points. */
export const FIXED_HEIGHT =
  CARD_TYPE.headingLinePt +
  CARD_GAP_PT +
  ROW_ONE_LINES * CARD_TYPE.rowLinePt +
  ROW_TWO_LINES * CARD_TYPE.rowLinePt +
  // After the picture and after the description.
  2 * CARD_GAP_PT;

/**
 * What a card keeps back from the body when it is printed (plan f27e411): Docs and the doc round a little up (a
 * picture's box to whole pixels, ≤ 0.375 pt), and a card fitted at exactly the body ran its time line onto a second
 * page (preview 3's page 133, 0.2 pt over). Two points cover it.
 */
export const PRINT_RESERVE_PT = 2;

/** The room on a card for its picture and its description: the body less the fixed blocks and the reserve. */
export const ROOM = CONTENT.height - FIXED_HEIGHT - PRINT_RESERVE_PT;

/**
 * The line Google Docs builds around an inline picture (plan 92e35d7, measured on preview 4's 144 card pages): about
 * 1.8 pt above the image and 1.8 below it inside its own paragraph, the band and the margin printing as planned. A
 * card with a picture has this much less room when it is printed. Counted by cardBudget, which collation sizes its
 * crops and descriptions by, and so by fitAtPrint: collation and the print crop a picture alike (4f1f79b's card).
 */
export const PICTURE_LINE_PT = 4;

/** The room for a card with a picture or without one. */
const roomFor = (picture: boolean) => ROOM - (picture ? PICTURE_LINE_PT : 0);

/** Characters a description line holds, words wrapping. */
export const CHARS_PER_LINE = Math.floor((CONTENT.width / (CARD_TYPE.descriptionPt * CARD_TYPE.averageCharEm)) * CARD_TYPE.wrapFill);

export interface CardBudget {
  /** The picture as printed, in points; null without one. */
  imageBox: { width: number; height: number } | null;
  /** How short the picture may be cropped, at this width, in points; null without one. */
  imageFloor: number | null;
  descriptionLines: number;
  descriptionChars: number;
}

/**
 * The card's room for a picture of this size (pixels, or any unit: only the
 * proportion matters) or for none: the picture fitted to the width, shrunk
 * when it would leave the description fewer than DESCRIPTION_MIN_LINES, and
 * the lines and characters the description has under it.
 */
export function cardBudget(image: { width: number; height: number } | null): CardBudget {
  const pictured = image !== null && image.width > 0 && image.height > 0;
  const room = roomFor(pictured);
  let imageBox: CardBudget["imageBox"] = null;
  if (pictured) {
    const tallest = room - DESCRIPTION_MIN_LINES * CARD_TYPE.descriptionLinePt;
    const scale = Math.min(CONTENT.width / image.width, tallest / image.height);
    imageBox = { width: round(image.width * scale), height: round(image.height * scale) };
  }
  const descriptionLines = linesIn(room - (imageBox?.height ?? 0));
  return {
    imageBox,
    imageFloor: imageBox ? round(imageBox.width * IMAGE_MIN_HEIGHT_RATIO) : null,
    descriptionLines,
    descriptionChars: descriptionLines * CHARS_PER_LINE,
  };
}

const round = (n: number) => Math.round(n * 100) / 100;
/** Whole description lines in a height; a hair over, since 410.05 - 326.05 is 83.999… and four lines are 84. */
const linesIn = (height: number) => Math.max(0, Math.floor(height / CARD_TYPE.descriptionLinePt + 1e-9));

/** A card as printed: its description, and its picture's box and crop when cropped shorter for room. */
export interface PrintFit {
  blurb: string;
  /** The picture's printed box: cardBudget's, or the full width at a shorter height. Null without a picture. */
  imageBox: { width: number; height: number } | null;
  /** The picture's middle band kept, as fractions of its width and height (reencode.ts's Crop); null when uncropped. */
  crop: { x: number; y: number; w: number; h: number } | null;
  cut: boolean;
}

/**
 * A card's description fitted to its page when the doc is built (plan d0d3afa): a description written for a wider
 * page (run 57's, for Letter) first has the picture cropped shorter, its middle kept at the page's full width, only
 * as far as the words need and never below IMAGE_MIN_HEIGHT_RATIO of that width; then, still too long, is cut at the
 * last sentence end that fits, or at the last whole word with "…" when no sentence ends in the room. So no card runs
 * onto a second page.
 */
export function fitAtPrint(blurb: string, image: { width: number; height: number } | null): PrintFit {
  const budget = cardBudget(image);
  const words = blurb.trim();
  // As printed, as cardBudget counts it: a picture's own line takes PICTURE_LINE_PT.
  const room = roomFor(budget.imageBox !== null);
  const printable = budget.descriptionLines;
  if (words.length <= printable * CHARS_PER_LINE) return { blurb: words, imageBox: budget.imageBox, crop: null, cut: false };
  let imageBox = budget.imageBox;
  let lines = printable;
  let crop: PrintFit["crop"] = null;
  if (image && imageBox) {
    // Cropped, it need not be shrunk to leave the description its lines: it takes the full width again.
    const full = (CONTENT.width * image.height) / image.width;
    const needed = Math.ceil(words.length / CHARS_PER_LINE);
    const height = round(Math.min(full, Math.max(CONTENT.width * IMAGE_MIN_HEIGHT_RATIO, room - needed * CARD_TYPE.descriptionLinePt)));
    if (height < imageBox.height) {
      imageBox = { width: round(CONTENT.width), height };
      const h = Math.min(1, height / full);
      crop = { x: 0, y: (1 - h) / 2, w: 1, h };
      lines = linesIn(room - height);
    }
  }
  const chars = lines * CHARS_PER_LINE;
  return { blurb: words.length <= chars ? words : cutAt(words, chars), imageBox, crop, cut: words.length > chars };
}

/** The words up to the last sentence end within `chars`; else up to the last whole word, with "…". */
function cutAt(words: string, chars: number): string {
  let end = -1;
  for (const m of words.slice(0, chars + 1).matchAll(/[.!?][)"'’”]*(?=\s|$)/g)) {
    if (m.index + m[0].length <= chars) end = m.index + m[0].length;
  }
  if (end > 0) return words.slice(0, end);
  const space = words.lastIndexOf(" ", chars - 1);
  return `${words.slice(0, space > 0 ? space : chars - 1).replace(/[\s,;:]+$/, "")}…`;
}

/**
 * The same numbers for the page's and the twin's CSS, as custom properties in
 * points (worker two's), so the screen keeps the printed proportions.
 */
export function cardCss(): string {
  const vars: Record<string, string> = {
    "--card-page-width": `${CARD_PAGE.width}pt`,
    "--card-page-height": `${CARD_PAGE.height}pt`,
    "--card-margin": `${CARD_PAGE.margin}pt`,
    "--card-foot-band": `${CARD_PAGE.footBand}pt`,
    "--card-content-width": `${CONTENT.width}pt`,
    "--card-font": CARD_TYPE.font,
    "--card-description-size": `${CARD_TYPE.descriptionPt}pt`,
    "--card-description-line": `${CARD_TYPE.descriptionLinePt}pt`,
    "--card-row-size": `${CARD_TYPE.rowPt}pt`,
    "--card-row-line": `${CARD_TYPE.rowLinePt}pt`,
    "--card-heading-size": `${CARD_TYPE.headingPt}pt`,
    "--card-heading-line": `${CARD_TYPE.headingLinePt}pt`,
    "--card-icon": `${CARD_TYPE.iconPt}pt`,
    "--card-gap": `${CARD_GAP_PT}pt`,
    "--card-chars-per-line": String(CHARS_PER_LINE),
  };
  return `:root {\n${Object.entries(vars)
    .map(([name, value]) => `  ${name}: ${value};`)
    .join("\n")}\n}\n`;
}
