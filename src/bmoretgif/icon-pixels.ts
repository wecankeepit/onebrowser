import { crc32, deflateSync, inflateSync } from "node:zlib";

export interface Pixels {
  width: number;
  height: number;
  /** Four bytes a pixel, red, green, blue and alpha, row by row. */
  rgba: Buffer;
}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Channels a pixel, by PNG colour type: grey, RGB, palette, grey and alpha, RGBA. */
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/** A PNG's pixels, or null for one this cannot read (not a PNG, 16-bit, fewer bits, interlaced). */
export function readPng(png: Buffer): Pixels | null {
  if (png.length < 33 || !png.subarray(0, 8).equals(SIGNATURE)) return null;
  let width = 0;
  let height = 0;
  let type = -1;
  let palette: Buffer | null = null;
  let alphas: Buffer | null = null;
  const data: Buffer[] = [];
  for (let at = 8; at + 12 <= png.length; ) {
    const length = png.readUInt32BE(at);
    const kind = png.toString("ascii", at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + length);
    if (kind === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      if (body[8] !== 8 || body[12] !== 0) return null;
      type = body[9]!;
    } else if (kind === "PLTE") palette = body;
    else if (kind === "tRNS") alphas = body;
    else if (kind === "IDAT") data.push(body);
    else if (kind === "IEND") break;
    at += 12 + length;
  }
  const channels = CHANNELS[type];
  if (!channels || width === 0 || height === 0 || (type === 3 && !palette)) return null;
  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.concat(data));
  } catch {
    return null;
  }
  const stride = width * channels;
  if (raw.length < height * (stride + 1)) return null;
  const rows = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    for (let x = 0; x < stride; x++) {
      const value = raw[y * (stride + 1) + 1 + x]!;
      const left = x >= channels ? rows[y * stride + x - channels]! : 0;
      const up = y > 0 ? rows[(y - 1) * stride + x]! : 0;
      const corner = x >= channels && y > 0 ? rows[(y - 1) * stride + x - channels]! : 0;
      const guess = left + up - corner;
      const nearest = Math.abs(guess - left) <= Math.abs(guess - up) && Math.abs(guess - left) <= Math.abs(guess - corner) ? left : Math.abs(guess - up) <= Math.abs(guess - corner) ? up : corner;
      const add = filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : filter === 4 ? nearest : 0;
      rows[y * stride + x] = (value + add) & 255;
    }
  }
  const rgba = Buffer.alloc(width * height * 4);
  for (let p = 0; p < width * height; p++) {
    const at = p * channels;
    const [r, g, b, a] =
      type === 6 ? [rows[at]!, rows[at + 1]!, rows[at + 2]!, rows[at + 3]!]
      : type === 2 ? [rows[at]!, rows[at + 1]!, rows[at + 2]!, 255]
      : type === 4 ? [rows[at]!, rows[at]!, rows[at]!, rows[at + 1]!]
      : type === 0 ? [rows[at]!, rows[at]!, rows[at]!, 255]
      : [palette![rows[at]! * 3] ?? 0, palette![rows[at]! * 3 + 1] ?? 0, palette![rows[at]! * 3 + 2] ?? 0, alphas?.[rows[at]!] ?? 255];
    rgba.writeUInt8(r, p * 4);
    rgba.writeUInt8(g, p * 4 + 1);
    rgba.writeUInt8(b, p * 4 + 2);
    rgba.writeUInt8(a, p * 4 + 3);
  }
  return { width, height, rgba };
}

/** Pixels as an RGBA PNG. */
export function writePng({ width, height, rgba }: Pixels): Buffer {
  const chunk = (kind: string, body: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length, 0);
    head.write(kind, 4, "ascii");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(kind, "ascii"), body])) >>> 0, 0);
    return Buffer.concat([head, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const rows = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) rgba.copy(rows, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  return Buffer.concat([SIGNATURE, chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

/** A pixel this much opaque counts as drawn. */
const DRAWN_ALPHA = 32;
/** Drawn pixels fewer than this share of the icon: nearly all transparent. */
const DRAWN_SHARE = 0.03;
/** Every drawn pixel's channels within this much of each other's: one colour. */
const ONE_COLOUR = 12;

/**
 * Does this icon show nothing (17b2e19): one colour, or nearly all transparent? An icon this cannot read is never
 * called blank.
 */
export function blankIcon(png: Buffer): boolean {
  const pixels = readPng(png);
  if (!pixels) return false;
  const low = [255, 255, 255];
  const high = [0, 0, 0];
  let drawn = 0;
  for (let p = 0; p < pixels.width * pixels.height; p++) {
    if (pixels.rgba[p * 4 + 3]! < DRAWN_ALPHA) continue;
    drawn++;
    for (let c = 0; c < 3; c++) {
      const value = pixels.rgba[p * 4 + c]!;
      low[c] = Math.min(low[c]!, value);
      high[c] = Math.max(high[c]!, value);
    }
  }
  if (drawn < DRAWN_SHARE * pixels.width * pixels.height) return true;
  return low.every((value, c) => high[c]! - value <= ONE_COLOUR);
}

/** The star's gold, and the dark line round it, so it shows on a light icon and a dark one alike. */
const GOLD = [255, 196, 0];
const LINE = [24, 24, 24];

/**
 * An icon with a small five-pointed star drawn at its lower right (17b2e19: BmoreArt Picks' mark against BmoreArt's
 * own icon), or null for one this cannot read.
 */
export function withStar(png: Buffer): Buffer | null {
  const pixels = readPng(png);
  if (!pixels) return null;
  const { width, height, rgba } = pixels;
  const side = Math.min(width, height);
  const outer = side * 0.24;
  const cx = width - outer - side * 0.03;
  const cy = height - outer - side * 0.03;
  const points: [number, number][] = [];
  for (let k = 0; k < 10; k++) {
    const radius = k % 2 === 0 ? outer : outer * 0.45;
    const angle = -Math.PI / 2 + (k * Math.PI) / 5;
    points.push([cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)]);
  }
  const inside = (x: number, y: number) => {
    let odd = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const [xi, yi] = points[i]!;
      const [xj, yj] = points[j]!;
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) odd = !odd;
    }
    return odd;
  };
  const out = Buffer.from(rgba);
  const line = Math.max(1, Math.round(side / 32));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const star = inside(px, py);
      const near = !star && [[-line, 0], [line, 0], [0, -line], [0, line]].some(([dx, dy]) => inside(px + dx!, py + dy!));
      if (!star && !near) continue;
      const colour = star ? GOLD : LINE;
      out.writeUInt8(colour[0]!, (y * width + x) * 4);
      out.writeUInt8(colour[1]!, (y * width + x) * 4 + 1);
      out.writeUInt8(colour[2]!, (y * width + x) * 4 + 2);
      out.writeUInt8(255, (y * width + x) * 4 + 3);
    }
  }
  return writePng({ width, height, rgba: out });
}

/** The grid an icon is shrunk to for a likeness, its side in cells. */
const LIKENESS_SIDE = 8;
/** Two icons are one mark when their grids differ by at most this on average, a channel's 0 to 255. */
const LIKENESS = 12;

/**
 * An icon shrunk to an 8×8 grid of its colours on white (each cell its pixels' mean), as hex: one mark at any size the
 * re-encoder kept it at. Null for one this cannot read.
 */
export function likenessOf(png: Buffer): string | null {
  const pixels = readPng(png);
  if (!pixels || pixels.width < LIKENESS_SIDE || pixels.height < LIKENESS_SIDE) return null;
  const out = Buffer.alloc(LIKENESS_SIDE * LIKENESS_SIDE * 3);
  for (let cy = 0; cy < LIKENESS_SIDE; cy++) {
    for (let cx = 0; cx < LIKENESS_SIDE; cx++) {
      const [x0, x1] = [Math.floor((cx * pixels.width) / LIKENESS_SIDE), Math.floor(((cx + 1) * pixels.width) / LIKENESS_SIDE)];
      const [y0, y1] = [Math.floor((cy * pixels.height) / LIKENESS_SIDE), Math.floor(((cy + 1) * pixels.height) / LIKENESS_SIDE)];
      const sum = [0, 0, 0];
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const at = (y * pixels.width + x) * 4;
          const alpha = pixels.rgba[at + 3]! / 255;
          for (let c = 0; c < 3; c++) sum[c]! += pixels.rgba[at + c]! * alpha + 255 * (1 - alpha);
        }
      }
      const n = (x1 - x0) * (y1 - y0);
      for (let c = 0; c < 3; c++) out[(cy * LIKENESS_SIDE + cx) * 3 + c] = Math.round(sum[c]! / n);
    }
  }
  return out.toString("hex");
}

/**
 * Platforms' default marks, nobody's icon (run 58, card n: SoBo Post's and Allies for Democracy's were WordPress's
 * "W", each its site's /favicon.ico), by name and likeness.
 */
export const PLATFORM_MARKS: ReadonlyMap<string, string> = new Map([
  ["WordPress's default W", "ffffffdee4fb758bf0415fea4160ea758bf0dee4fbffffffdee4fb4765eb7289ef7289ef7289ef7188ef4765ebdee4fb758bf0899cf2798ff06c84ef667feeb3bff68b9ef2758bf04160ea93a5f3bac5f7657eeeafbcf67c91f09cacf4415fea415fea7289efcad2f96981eed0d7fa7288ef758bef4160ea748bf07288ef9babf49aaaf499a9f3a1b0f47087ef758bf0dee4fb4764eb7e92f08fa1f28497f18598f14764ebdee4fbffffffdee4fb758bf04160ea415fea748bf0dee4fbffffff"],
]);

/** The platform's default mark an icon is, by name, or null: its likeness within LIKENESS of one's. */
export function platformMark(png: Buffer, marks: ReadonlyMap<string, string> = PLATFORM_MARKS): string | null {
  const likeness = likenessOf(png);
  if (!likeness) return null;
  const mine = Buffer.from(likeness, "hex");
  for (const [name, hex] of marks) {
    const theirs = Buffer.from(hex, "hex");
    if (theirs.length !== mine.length) continue;
    let total = 0;
    for (let i = 0; i < mine.length; i++) total += Math.abs(mine[i]! - theirs[i]!);
    if (total / mine.length <= LIKENESS) return name;
  }
  return null;
}
