/**
 * The card page's geometry, M40 (plan c7e5d83): one set of numbers for the
 * doc and the page, and the description's budget under a picture.
 */
import { describe, expect, it } from "vitest";
import {
  CARD_PAGE,
  CARD_TYPE,
  CHARS_PER_LINE,
  CONTENT,
  DESCRIPTION_MIN_LINES,
  FIXED_HEIGHT,
  IMAGE_MIN_HEIGHT_RATIO,
  PICTURE_LINE_PT,
  PRINT_RESERVE_PT,
  ROOM,
  cardBudget,
  cardCss,
  fitAtPrint,
} from "../src/bmoretgif/card.ts";

describe("the card's geometry", () => {
  it("is phone-shaped, 390 by 530 points, with 0.1-inch margins, the body above the foot's icons (plan d0d3afa)", () => {
    // The iPhone 16e's width in points; an aspect that fits the Galaxy Z Fold8's cover with a viewer's bars (1.38).
    expect([CARD_PAGE.width, CARD_PAGE.height]).toEqual([390, 530]);
    expect(CARD_PAGE.height / CARD_PAGE.width).toBeLessThanOrEqual(1.38);
    expect(CONTENT.width).toBeCloseTo(390 - 14.4, 6);
    expect(CONTENT.height).toBeCloseTo(530 - 7.2 - CARD_PAGE.footBand, 6);
    // The foot's icons sit inside the band the body stops above.
    expect(CARD_PAGE.footer + CARD_TYPE.iconPt).toBeLessThanOrEqual(CARD_PAGE.footBand);
    expect(CHARS_PER_LINE).toBe(Math.floor((CONTENT.width / (17 * 0.52)) * 0.92));
  });
});

describe("cardBudget", () => {
  it("fits a wide picture to the width and gives the description the rest, in whole lines", () => {
    const budget = cardBudget({ width: 2000, height: 1000 });
    expect(budget.imageBox).toEqual({ width: CONTENT.width, height: CONTENT.width / 2 });
    expect(budget.descriptionLines).toBe(Math.floor((ROOM - CONTENT.width / 2) / CARD_TYPE.descriptionLinePt));
    expect(budget.descriptionChars).toBe(budget.descriptionLines * CHARS_PER_LINE);
    expect(budget.imageFloor).toBeCloseTo(CONTENT.width * IMAGE_MIN_HEIGHT_RATIO, 1);
    // Everything measured fits the body.
    expect(budget.imageBox!.height + budget.descriptionLines * CARD_TYPE.descriptionLinePt + FIXED_HEIGHT).toBeLessThanOrEqual(CONTENT.height);
  });

  it("shrinks a tall picture so the description keeps its least, and keeps the proportion", () => {
    for (const image of [{ width: 800, height: 800 }, { width: 600, height: 1800 }]) {
      const budget = cardBudget(image);
      expect(budget.descriptionLines).toBe(DESCRIPTION_MIN_LINES);
      expect(budget.imageBox!.width / budget.imageBox!.height).toBeCloseTo(image.width / image.height, 2);
      expect(budget.imageBox!.width).toBeLessThanOrEqual(CONTENT.width);
    }
  });

  it("is the whole body for a card with no picture, and a cropped picture's budget grows as it shortens", () => {
    expect(cardBudget(null)).toEqual({ imageBox: null, imageFloor: null, descriptionLines: Math.floor((ROOM) / CARD_TYPE.descriptionLinePt), descriptionChars: expect.any(Number) });
    expect(cardBudget({ width: 0, height: 10 }).imageBox).toBeNull();
    const full = cardBudget({ width: 1200, height: 900 });
    const cropped = cardBudget({ width: 1200, height: 600 });
    expect(cropped.descriptionChars).toBeGreaterThan(full.descriptionChars);
  });
});

describe("fitting a card at print (plan d0d3afa)", () => {
  it("keeps a reserve the doc's rounding and the picture's own line cannot pass: page 133, a portrait poster fitted to the body exactly (plans f27e411, 92e35d7)", () => {
    expect(ROOM).toBeCloseTo(CONTENT.height - FIXED_HEIGHT - PRINT_RESERVE_PT, 9);
    // Tear Dungeon at Ottobar: 792 × 1000, 229 characters, row 1 on two lines; it printed 0.2 pt over the body.
    const fit = fitAtPrint("x".repeat(228) + ".", { width: 792, height: 1000 });
    const lines = Math.ceil(229 / CHARS_PER_LINE);
    // The doc's box in whole pixels, rounded down; and even rounded up, as before, under the body.
    // Preview 4 measured the picture's own line in Docs (plan 92e35d7): 1.82 pt above the image, about 1.8 below.
    const measuredLine = 1.82 + 1.8;
    for (const px of [Math.floor, Math.round, Math.ceil]) {
      const printed = (px((fit.imageBox!.height * 96) / 72) * 72) / 96;
      expect(printed + measuredLine + lines * CARD_TYPE.descriptionLinePt + FIXED_HEIGHT).toBeLessThanOrEqual(CONTENT.height);
    }
    expect(fit.imageBox!.height + PICTURE_LINE_PT + lines * CARD_TYPE.descriptionLinePt + FIXED_HEIGHT).toBeLessThanOrEqual(CONTENT.height - PRINT_RESERVE_PT + 1e-6);
    expect(PICTURE_LINE_PT).toBeGreaterThanOrEqual(measuredLine);
  });

  it("counts a picture's own line in cardBudget, collation's, as the print does (4f1f79b's card): a crop made once", () => {
    // A picture whose box leaves ten lines and 2 pt of ROOM: its own line takes the tenth, at collation and at print.
    const image = { width: CONTENT.width, height: ROOM - 10 * CARD_TYPE.descriptionLinePt - 2 };
    const budget = cardBudget(image);
    expect(budget.descriptionLines).toBe(Math.floor((ROOM - PICTURE_LINE_PT - budget.imageBox!.height) / CARD_TYPE.descriptionLinePt + 1e-9));
    expect(budget.descriptionLines).toBe(9);
    // A description at cardBudget's room is printed as it is; one line over it is fitted.
    const sentence = "Word word word word word word word word.";
    const at = (chars: number) => sentence.repeat(Math.ceil(chars / sentence.length)).slice(0, chars - 1) + ".";
    expect(fitAtPrint(at(budget.descriptionChars), image)).toMatchObject({ crop: null, cut: false });
    const over = fitAtPrint(at((budget.descriptionLines + 1) * CHARS_PER_LINE), image);
    expect(over.crop).not.toBeNull();
    expect(over.imageBox!.height + PICTURE_LINE_PT + 10 * CARD_TYPE.descriptionLinePt).toBeLessThanOrEqual(ROOM + 1e-6);
    // Without a picture there is no picture line: the whole room.
    expect(cardBudget(null).descriptionLines).toBe(Math.floor(ROOM / CARD_TYPE.descriptionLinePt + 1e-9));
    const words = at(cardBudget(null).descriptionChars);
    expect(fitAtPrint(words, null)).toMatchObject({ blurb: words, cut: false });
  });

  const sentences = (n: number) => Array.from({ length: n }, (_, i) => `Sentence ${i + 1} says a little more.`).join(" ");

  it("leaves a card that fits as it is", () => {
    const words = sentences(3);
    expect(fitAtPrint(words, { width: 1200, height: 900 })).toEqual({ blurb: words, imageBox: cardBudget({ width: 1200, height: 900 }).imageBox, crop: null, cut: false });
    expect(fitAtPrint(`  ${words} `, null).blurb).toBe(words);
  });

  it("crops the picture from its middle, at the full width, only as far as the words need", () => {
    const words = sentences(8);
    const budget = cardBudget({ width: 1200, height: 900 });
    expect(words.length).toBeGreaterThan(budget.descriptionChars);
    const fit = fitAtPrint(words, { width: 1200, height: 900 });
    expect(fit.cut).toBe(false);
    expect(fit.blurb).toBe(words);
    expect(fit.imageBox!.width).toBeCloseTo(CONTENT.width, 1);
    expect(fit.imageBox!.height).toBeLessThan(budget.imageBox!.height);
    expect(fit.imageBox!.height).toBeGreaterThanOrEqual(CONTENT.width * IMAGE_MIN_HEIGHT_RATIO - 0.01);
    // The middle band: centred, as tall as the box's share of the picture fitted to the width.
    expect(fit.crop!.x).toBe(0);
    expect(fit.crop!.w).toBe(1);
    expect(fit.crop!.y).toBeCloseTo((1 - fit.crop!.h) / 2, 9);
    expect(fit.crop!.h).toBeCloseTo(fit.imageBox!.height / ((CONTENT.width * 900) / 1200), 3);
    // The words fit under it, and the card fits the body.
    const lines = Math.ceil(words.length / CHARS_PER_LINE);
    expect(fit.imageBox!.height + lines * CARD_TYPE.descriptionLinePt + FIXED_HEIGHT).toBeLessThanOrEqual(CONTENT.height + 0.01);
    // A square picture, shrunk to leave four lines, is given the width back when cropped.
    expect(fitAtPrint(words, { width: 800, height: 800 }).imageBox!.width).toBeCloseTo(CONTENT.width, 1);
  });

  it("cuts a description still too long at the last sentence end that fits, under the picture at its floor", () => {
    const words = sentences(30);
    const fit = fitAtPrint(words, { width: 1200, height: 900 });
    expect(fit.imageBox!.height).toBeCloseTo(CONTENT.width * IMAGE_MIN_HEIGHT_RATIO, 1);
    expect(fit.cut).toBe(true);
    expect(fit.blurb.endsWith("more.")).toBe(true);
    expect(words.startsWith(fit.blurb)).toBe(true);
    const room = Math.floor((ROOM - PICTURE_LINE_PT - fit.imageBox!.height) / CARD_TYPE.descriptionLinePt + 1e-9) * CHARS_PER_LINE;
    expect(fit.blurb.length).toBeLessThanOrEqual(room);
    expect(fit.blurb.length).toBeGreaterThan(room - 40);
    // No picture to crop: cut straight away; a sentence that runs past the room ends at a word, with an ellipsis.
    expect(fitAtPrint(words, null)).toMatchObject({ imageBox: null, crop: null, cut: true });
    const run = fitAtPrint("word ".repeat(400), null);
    expect(run.blurb.endsWith("word…")).toBe(true);
    expect(run.blurb.length).toBeLessThanOrEqual(cardBudget(null).descriptionChars);
  });
});

describe("the CSS", () => {
  it("carries the same numbers as custom properties, in points", () => {
    const css = cardCss();
    expect(css).toContain(`--card-description-size: ${CARD_TYPE.descriptionPt}pt;`);
    expect(css).toContain(`--card-content-width: ${CONTENT.width}pt;`);
    expect(css).toContain(`--card-chars-per-line: ${CHARS_PER_LINE};`);
    expect(css.startsWith(":root {")).toBe(true);
  });
});
