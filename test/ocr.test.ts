/**
 * Card H1 part 5 (contract proposals/home-fetch.md §9.4): the local OCR command, on two of googlong's bench PDFs (test/fixtures/ocr), against the
 * bench's own Apple Vision text for the same pages. Agreement, not equality: this renders the pages itself (Core Graphics) where the bench used
 * `pdftoppm`, so the two images differ a little. The macOS tests are skipped elsewhere; the interface tests run everywhere.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { ocr, ocrAvailable, ocrCommandPath, OcrError, parseOcrOutput } from "../src/ocr/index.ts";

const mac = process.platform === "darwin";

/** The bench's measure (score.py): the ratio of the two word lists (letters, three or more, lower case) by their longest common run of words. */
function agreement(a: string, b: string): number {
  const words = (text: string) => (text.match(/[A-Za-z]{3,}/g) ?? []).map((w) => w.toLowerCase());
  const x = words(a);
  const y = words(b);
  if (x.length + y.length === 0) return 1;
  // Longest common subsequence of the words, over the two lengths.
  let previous = new Array<number>(y.length + 1).fill(0);
  for (let i = 1; i <= x.length; i++) {
    const row = new Array<number>(y.length + 1).fill(0);
    for (let j = 1; j <= y.length; j++) row[j] = x[i - 1] === y[j - 1] ? previous[j - 1]! + 1 : Math.max(previous[j]!, row[j - 1]!);
    previous = row;
  }
  return (2 * previous[y.length]!) / (x.length + y.length);
}

const bench = (name: string) => readFileSync(`test/fixtures/ocr/${name}.vision.txt`, "utf8");

describe("the interface (every platform)", () => {
  it("reads the command's JSON: the pages, what it read of how many, and whether it stopped short", () => {
    const result = parseOcrOutput(JSON.stringify({ engine: "vision-accurate", dpi: 300, pageCount: 3, pagesRead: 2, truncated: true, pages: [{ page: 1, text: "a" }, { page: 2, text: "" }] }), 0);
    expect(result).toEqual({ engine: "vision-accurate", dpi: 300, pageCount: 3, pagesRead: 2, truncated: true, pages: [{ page: 1, text: "a" }, { page: 2, text: "" }] });
  });

  it("throws the command's own error, by its code, and never an empty result for a failure", () => {
    expect(() => parseOcrOutput('{"error":"unreadable_pdf","message":"not a PDF"}', 1)).toThrow(OcrError);
    try {
      parseOcrOutput('{"error":"unsupported_platform","message":"none for Linux yet"}', 3);
    } catch (error) {
      expect((error as OcrError).code).toBe("unsupported_platform");
    }
    expect(() => parseOcrOutput("", 1)).toThrow(/bad_output/);
    expect(() => parseOcrOutput('{"pages":[{"page":1,"text":"x"}]}', 1)).toThrow(/bad_output/);
    expect(() => parseOcrOutput('{"pages":"no"}', 0)).toThrow(/bad_output/);
  });

  it("says a Mac has an implementation and Linux does not yet", () => {
    expect(ocrAvailable("darwin")).toBe(true);
    expect(ocrAvailable("linux", { ONEBROWSER_OCR_HOME: "/nonexistent/ocr" })).toBe(false);
  });
});

describe.skipIf(!mac)("Apple Vision through scripts/ocr, on googlong's bench pages", () => {
  beforeAll(() => {
    // The tool is built once and kept; the first build is a few seconds.
    execFileSync(ocrCommandPath(), ["--build"], { timeout: 170_000 });
  }, 180_000);

  it("a one-page scan: the text agrees with the bench's Vision text, and finds its K number", async () => {
    const result = await ocr("test/fixtures/ocr/K953175.pdf");
    expect(result).toMatchObject({ engine: "vision-accurate", dpi: 300, pageCount: 1, pagesRead: 1, truncated: false });
    const text = result.pages[0]!.text;
    expect(agreement(text, bench("K953175-1"))).toBeGreaterThan(0.85);
    expect(text.replace(/[^A-Z0-9]/g, "")).toContain("K953175");
  }, 120_000);

  it("a three-page scan: every page in order, each in agreement; the page limit stops short and says so", async () => {
    const result = await ocr("test/fixtures/ocr/K960973.pdf");
    expect(result.pagesRead).toBe(3);
    expect(result.pages.map((page) => page.page)).toEqual([1, 2, 3]);
    for (const page of result.pages) expect(agreement(page.text, bench(`K960973-${page.page}`)), `page ${page.page}`).toBeGreaterThan(0.85);
    const short = await ocr("test/fixtures/ocr/K960973.pdf", { maxPages: 2 });
    expect(short).toMatchObject({ pageCount: 3, pagesRead: 2, truncated: true });
    expect(short.pages.map((page) => page.text)).toEqual(result.pages.slice(0, 2).map((page) => page.text));
  }, 120_000);

  it("a file that is not a PDF is an error with a code, and a missing argument too", async () => {
    await expect(ocr("test/fixtures/ocr/README.md")).rejects.toMatchObject({ code: "unreadable_pdf" });
    await expect(ocr("/nonexistent/file.pdf")).rejects.toMatchObject({ code: "unreadable_pdf" });
    expect(() => execFileSync(ocrCommandPath(), [], { stdio: "pipe" })).toThrow();
  });
});
