/** A curator's icon read as pixels (17b2e19): blank ones refused, BmoreArt Picks' starred. */
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { blankIcon, likenessOf, PLATFORM_MARKS, platformMark, readPng, withStar, writePng } from "../src/bmoretgif/icon-pixels.ts";

/** An RGBA PNG whose rows are written with each of PNG's five filters in turn, as encoders choose them. */
function filtered(width: number, height: number, rgba: Buffer): Buffer {
  const stride = width * 4;
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y++) {
    const filter = y % 5;
    const row = Buffer.alloc(stride + 1);
    row[0] = filter;
    for (let x = 0; x < stride; x++) {
      const value = rgba[y * stride + x]!;
      const left = x >= 4 ? rgba[y * stride + x - 4]! : 0;
      const up = y > 0 ? rgba[(y - 1) * stride + x]! : 0;
      const corner = x >= 4 && y > 0 ? rgba[(y - 1) * stride + x - 4]! : 0;
      const guess = left + up - corner;
      const nearest = Math.abs(guess - left) <= Math.abs(guess - up) && Math.abs(guess - left) <= Math.abs(guess - corner) ? left : Math.abs(guess - up) <= Math.abs(guess - corner) ? up : corner;
      const less = filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : filter === 4 ? nearest : 0;
      row[x + 1] = (value - less) & 255;
    }
    rows.push(row);
  }
  const plain = writePng({ width, height, rgba });
  // The same file with its pixel data swapped for the filtered rows.
  const idat = deflateSync(Buffer.concat(rows));
  const before = plain.subarray(0, 33);
  const chunk = Buffer.alloc(8 + idat.length + 4);
  chunk.writeUInt32BE(idat.length, 0);
  chunk.write("IDAT", 4, "ascii");
  idat.copy(chunk, 8);
  return Buffer.concat([before, chunk, Buffer.from("0000000049454e44ae426082", "hex")]);
}

describe("an icon's pixels", () => {
  it("reads a PNG written with every filter back to its pixels, and nothing from what is not one", () => {
    const rgba = Buffer.alloc(7 * 10 * 4);
    for (let i = 0; i < rgba.length; i++) rgba[i] = (i * 37 + (i >> 3) * 11) & 255;
    expect(readPng(filtered(7, 10, rgba))).toEqual({ width: 7, height: 10, rgba });
    expect(readPng(writePng({ width: 7, height: 10, rgba }))).toEqual({ width: 7, height: 10, rgba });
    expect(readPng(Buffer.from("png 64 ICO-ART"))).toBeNull();
  });

  it("calls an icon blank when nearly all of it is transparent or all it shows is one colour", () => {
    const icon = (paint: (x: number, y: number) => number[]) => {
      const rgba = Buffer.alloc(16 * 16 * 4);
      for (let p = 0; p < 256; p++) rgba.set(paint(p % 16, p >> 4), p * 4);
      return writePng({ width: 16, height: 16, rgba });
    };
    // Three drawn pixels of two colours on a clear page: nothing to see.
    expect(blankIcon(icon((x, y) => (y === 0 && x < 3 ? (x ? [255, 0, 0, 255] : [0, 0, 255, 255]) : [0, 0, 0, 0])))).toBe(true);
    // One colour, near enough, opaque throughout.
    expect(blankIcon(icon((x) => [200 + (x % 3), 10, 10, 255]))).toBe(true);
    // A letter on a ground: a mark.
    expect(blankIcon(icon((x) => (x > 5 && x < 9 ? [255, 255, 255, 255] : [230, 0, 200, 255])))).toBe(false);
  });

  it("stars an icon at its lower right, in gold lined dark, leaving the rest as it was", () => {
    const rgba = Buffer.alloc(32 * 32 * 4);
    for (let p = 0; p < 1024; p++) rgba.set([230, 0, 200, 255], p * 4);
    const starred = readPng(withStar(writePng({ width: 32, height: 32, rgba }))!)!;
    const at = (x: number, y: number) => [...starred.rgba.subarray((y * 32 + x) * 4, (y * 32 + x) * 4 + 4)];
    expect(at(24, 24)).toEqual([255, 196, 0, 255]);
    expect(at(2, 2)).toEqual([230, 0, 200, 255]);
    expect(at(8, 26)).toEqual([230, 0, 200, 255]);
    // The dark line round it.
    expect([...starred.rgba].some((v, i) => i % 4 === 0 && v === 24)).toBe(true);
    expect(withStar(Buffer.from("not a png"))).toBeNull();
  });
});

/** Run 58, card n: a platform's default mark (WordPress's "W") is nobody's icon. */
describe("a platform's default mark", () => {
  // A hand-made mark: a dark disc with a light bar across it, on transparency, drawn at any side.
  const mark = (side: number, tint = 0) => {
    const rgba = Buffer.alloc(side * side * 4);
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        const [dx, dy] = [(x + 0.5) / side - 0.5, (y + 0.5) / side - 0.5];
        if (dx * dx + dy * dy > 0.25) continue;
        const bar = Math.abs(dy) < 0.1;
        rgba.set(bar ? [240, 240, 240, 255] : [30 + tint, 100, 150, 255], (y * side + x) * 4);
      }
    }
    return writePng({ width: side, height: side, rgba });
  };
  it("is known by its likeness at any size, and no other icon is", () => {
    const marks = new Map([["Test's mark", likenessOf(mark(48))!]]);
    expect(likenessOf(mark(48))).toHaveLength(8 * 8 * 3 * 2);
    expect(platformMark(mark(48), marks)).toBe("Test's mark");
    expect(platformMark(mark(32), marks)).toBe("Test's mark");
    expect(platformMark(mark(64), marks)).toBe("Test's mark");
    // Another colour, another picture: none.
    expect(platformMark(mark(48, 160), marks)).toBeNull();
    const square = writePng({ width: 48, height: 48, rgba: Buffer.alloc(48 * 48 * 4, 120) });
    expect(platformMark(square, marks)).toBeNull();
    // Read on white: the mark on transparency and on an opaque white ground are one.
    const ground = readPng(mark(48))!;
    for (let p = 0; p < 48 * 48; p++) if (ground.rgba[p * 4 + 3] === 0) ground.rgba.set([255, 255, 255, 255], p * 4);
    expect(likenessOf(writePng(ground))).toBe(likenessOf(mark(48)));
    // Too small to read as a grid, or no PNG: none.
    expect(likenessOf(mark(4))).toBeNull();
    expect(platformMark(Buffer.from("not a png"), marks)).toBeNull();
    // The one known: WordPress's "W", as SoBo Post's and Allies for Democracy's caches held it (48×48).
    expect([...PLATFORM_MARKS.keys()]).toEqual(["WordPress's default W"]);
    expect(PLATFORM_MARKS.get("WordPress's default W")).toMatch(/^ffffffdee4fb758bf0415fea4160ea758bf0dee4fbffffff[0-9a-f]{336}$/);
  });
});
