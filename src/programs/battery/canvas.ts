/**
 * A small RGB canvas and a PNG writer, for the hermes battery's synthetic contact sheets (card H8, contract program-seats §27). Nothing
 * here reads a file or the network: shapes and 5x7 block letters are drawn into a byte buffer and encoded with node's zlib. No image
 * library is in the project, and none is wanted for a fixed set of sheets.
 */
import { crc32, deflateSync } from "node:zlib";

export type Rgb = readonly [number, number, number];

/** A drawing area inside a canvas: every call is clipped to it and its coordinates start at its top left. */
export interface Tile {
  readonly canvas: Canvas;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export class Canvas {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;

  constructor(width: number, height: number, fill: Rgb = [0, 0, 0]) {
    this.width = width;
    this.height = height;
    this.data = new Uint8Array(width * height * 3);
    this.rect({ canvas: this, x: 0, y: 0, w: width, h: height }, 0, 0, width, height, fill);
  }

  tile(x: number, y: number, w: number, h: number): Tile {
    return { canvas: this, x, y, w, h };
  }

  /** Fills a rectangle given in the tile's own coordinates, clipped to the tile. */
  rect(tile: Tile, x: number, y: number, w: number, h: number, color: Rgb): void {
    const x0 = Math.max(0, Math.round(x));
    const y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(tile.w, Math.round(x + w));
    const y1 = Math.min(tile.h, Math.round(y + h));
    for (let yy = y0; yy < y1; yy++) {
      const row = ((tile.y + yy) * this.width + tile.x) * 3;
      for (let xx = x0; xx < x1; xx++) {
        const at = row + xx * 3;
        this.data[at] = color[0];
        this.data[at + 1] = color[1];
        this.data[at + 2] = color[2];
      }
    }
  }

  /** A filled circle, centre and radius in the tile's coordinates. */
  disc(tile: Tile, cx: number, cy: number, r: number, color: Rgb): void {
    const r2 = r * r;
    for (let yy = Math.floor(cy - r); yy <= Math.ceil(cy + r); yy++) {
      for (let xx = Math.floor(cx - r); xx <= Math.ceil(cx + r); xx++) {
        if ((xx - cx) ** 2 + (yy - cy) ** 2 <= r2) this.rect(tile, xx, yy, 1, 1, color);
      }
    }
  }

  /** A filled triangle by its three corners (tile coordinates). */
  triangle(tile: Tile, a: readonly [number, number], b: readonly [number, number], c: readonly [number, number], color: Rgb): void {
    const minX = Math.floor(Math.min(a[0], b[0], c[0]));
    const maxX = Math.ceil(Math.max(a[0], b[0], c[0]));
    const minY = Math.floor(Math.min(a[1], b[1], c[1]));
    const maxY = Math.ceil(Math.max(a[1], b[1], c[1]));
    const side = (p: readonly [number, number], q: readonly [number, number], x: number, y: number) => (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]);
    for (let yy = minY; yy <= maxY; yy++) {
      for (let xx = minX; xx <= maxX; xx++) {
        const s1 = side(a, b, xx, yy);
        const s2 = side(b, c, xx, yy);
        const s3 = side(c, a, xx, yy);
        if ((s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0)) this.rect(tile, xx, yy, 1, 1, color);
      }
    }
  }

  /** Block letters (the font below, upper case; any other character is a blank) at `scale` pixels a dot; the width drawn, in pixels. */
  text(tile: Tile, x: number, y: number, words: string, scale: number, color: Rgb): number {
    let at = x;
    for (const ch of words.toUpperCase()) {
      const glyph = FONT[ch] ?? FONT[" "]!;
      for (let row = 0; row < 7; row++) {
        for (let col = 0; col < 5; col++) {
          if (glyph[row]![col] === "#") this.rect(tile, at + col * scale, y + row * scale, scale, scale, color);
        }
      }
      at += 6 * scale;
    }
    return at - x;
  }

  /** The canvas as a PNG file's bytes (8-bit RGB, no interlace). */
  png(): Buffer {
    const row = this.width * 3;
    const raw = Buffer.alloc((row + 1) * this.height);
    for (let y = 0; y < this.height; y++) {
      raw[y * (row + 1)] = 0; // filter: none
      raw.set(this.data.subarray(y * row, (y + 1) * row), y * (row + 1) + 1);
    }
    const chunk = (type: string, body: Buffer): Buffer => {
      const head = Buffer.alloc(8);
      head.writeUInt32BE(body.length, 0);
      head.write(type, 4, "latin1");
      const tail = Buffer.alloc(4);
      tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])) >>> 0, 0);
      return Buffer.concat([head, body, tail]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(this.width, 0);
    ihdr.writeUInt32BE(this.height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 2; // colour type: RGB
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
  }
}

/** The classic 5x7 dot font for the characters the battery's sheets use: seven rows of five dots, `#` lit. */
const rows = (s: string): string[] => s.split(" ");
export const FONT: Readonly<Record<string, string[]>> = {
  " ": rows("..... ..... ..... ..... ..... ..... ....."),
  A: rows(".###. #...# #...# ##### #...# #...# #...#"),
  B: rows("####. #...# #...# ####. #...# #...# ####."),
  C: rows(".###. #...# #.... #.... #.... #...# .###."),
  D: rows("####. #...# #...# #...# #...# #...# ####."),
  E: rows("##### #.... #.... ####. #.... #.... #####"),
  F: rows("##### #.... #.... ####. #.... #.... #...."),
  G: rows(".###. #...# #.... #.### #...# #...# .###."),
  H: rows("#...# #...# #...# ##### #...# #...# #...#"),
  I: rows(".###. ..#.. ..#.. ..#.. ..#.. ..#.. .###."),
  J: rows("..### ...#. ...#. ...#. ...#. #..#. .##.."),
  K: rows("#...# #..#. #.#.. ##... #.#.. #..#. #...#"),
  L: rows("#.... #.... #.... #.... #.... #.... #####"),
  M: rows("#...# ##.## #.#.# #.#.# #...# #...# #...#"),
  N: rows("#...# ##..# #.#.# #..## #...# #...# #...#"),
  O: rows(".###. #...# #...# #...# #...# #...# .###."),
  P: rows("####. #...# #...# ####. #.... #.... #...."),
  Q: rows(".###. #...# #...# #...# #.#.# #..#. .##.#"),
  R: rows("####. #...# #...# ####. #.#.. #..#. #...#"),
  S: rows(".#### #.... #.... .###. ....# ....# ####."),
  T: rows("##### ..#.. ..#.. ..#.. ..#.. ..#.. ..#.."),
  U: rows("#...# #...# #...# #...# #...# #...# .###."),
  V: rows("#...# #...# #...# #...# #...# .#.#. ..#.."),
  W: rows("#...# #...# #...# #.#.# #.#.# ##.## #...#"),
  X: rows("#...# #...# .#.#. ..#.. .#.#. #...# #...#"),
  Y: rows("#...# #...# .#.#. ..#.. ..#.. ..#.. ..#.."),
  Z: rows("##### ....# ...#. ..#.. .#... #.... #####"),
  "0": rows(".###. #...# #..## #.#.# ##..# #...# .###."),
  "1": rows("..#.. .##.. ..#.. ..#.. ..#.. ..#.. .###."),
  "2": rows(".###. #...# ....# ...#. ..#.. .#... #####"),
  "3": rows("####. ....# ....# .###. ....# ....# ####."),
  "4": rows("...#. ..##. .#.#. #..#. ##### ...#. ...#."),
  "5": rows("##### #.... ####. ....# ....# #...# .###."),
  "6": rows(".###. #.... #.... ####. #...# #...# .###."),
  "7": rows("##### ....# ...#. ..#.. .#... .#... .#..."),
  "8": rows(".###. #...# #...# .###. #...# #...# .###."),
  "9": rows(".###. #...# #...# .#### ....# ....# .###."),
  "-": rows("..... ..... ..... ##### ..... ..... ....."),
  ":": rows("..... ..#.. ..#.. ..... ..#.. ..#.. ....."),
  ".": rows("..... ..... ..... ..... ..... .##.. .##.."),
  ",": rows("..... ..... ..... ..... .##.. ..#.. .#..."),
  "'": rows(".##.. ..#.. .#... ..... ..... ..... ....."),
  "!": rows("..#.. ..#.. ..#.. ..#.. ..#.. ..... ..#.."),
  "?": rows(".###. #...# ....# ...#. ..#.. ..... ..#.."),
  "/": rows("....# ....# ...#. ..#.. .#... #.... #...."),
};
