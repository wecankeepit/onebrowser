/**
 * Re-encoding an image as a JPEG no longer than a given side, M40 piece 3:
 * the model's thumbnails (≤512 px) and the issue's chosen picture (≤1000 px).
 *
 * The M39 path (manager's ruling): a canvas in a scratch page of a profile's
 * own Chrome — the page holds nothing but the image handed to it as a data:
 * address, so nothing of a publisher's runs there — rather than an image
 * library the daemon does not have. A transparent picture is laid on white,
 * as a JPEG must be.
 */
import type { Page } from "playwright-core";
import { openBackgroundPage } from "../chrome/background-page.ts";
import type { Registry } from "../registry/index.ts";

export interface Reencoded {
  base64: string;
  width: number;
  height: number;
}

/** A rectangle of a picture as fractions of its width and height, from its top-left corner (0860600's crop). */
export interface Crop {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A JPEG, as the issue's pictures are; a PNG for a curator's icon, its transparency kept (0860600). */
export type ReencodedType = "image/jpeg" | "image/png";

export type Reencoder = (bytes: Buffer, contentType: string, maxSide: number, quality: number, crop?: Crop, type?: ReencodedType) => Promise<Reencoded | null>;

/** On one scratch page: decode, take the crop if any, scale to fit maxSide, encode as JPEG (or PNG). Null when the browser cannot decode it. */
export async function reencodeOn(page: Page, bytes: Buffer, contentType: string, maxSide: number, quality: number, crop?: Crop, type: ReencodedType = "image/jpeg"): Promise<Reencoded | null> {
  return (await page
    .evaluate(
      async ({ src, maxSide, quality, crop, type }) => {
        const blob = await (await fetch(src)).blob();
        const bitmap = await createImageBitmap(blob);
        const sx = crop ? Math.round(crop.x * bitmap.width) : 0;
        const sy = crop ? Math.round(crop.y * bitmap.height) : 0;
        const sw = crop ? Math.max(1, Math.min(bitmap.width - sx, Math.round(crop.w * bitmap.width))) : bitmap.width;
        const sh = crop ? Math.max(1, Math.min(bitmap.height - sy, Math.round(crop.h * bitmap.height))) : bitmap.height;
        const scale = Math.min(1, maxSide / Math.max(sw, sh));
        const width = Math.max(1, Math.round(sw * scale));
        const height = Math.max(1, Math.round(sh * scale));
        const canvas = new OffscreenCanvas(width, height);
        const drawing = canvas.getContext("2d")!;
        // A JPEG has no transparency: laid on white. A PNG keeps it.
        if (type === "image/jpeg") {
          drawing.fillStyle = "#fff";
          drawing.fillRect(0, 0, width, height);
        }
        drawing.drawImage(bitmap, sx, sy, sw, sh, 0, 0, width, height);
        const out = new Uint8Array(await (await canvas.convertToBlob({ type, quality })).arrayBuffer());
        let binary = "";
        for (let i = 0; i < out.length; i += 0x8000) binary += String.fromCharCode(...out.subarray(i, i + 0x8000));
        return { base64: btoa(binary), width, height };
      },
      { src: `data:${contentType};base64,${bytes.toString("base64")}`, maxSide, quality, crop: crop ?? null, type },
    )
    .catch(() => null)) as Reencoded | null;
}

/**
 * A reencoder on a profile's Chrome, opening one scratch page on first use and
 * closing it with `close()`. It wakes the profile when it opens that page:
 * anon may sleep (its idle_after, plan 9ec7901), and a make's long model-only
 * stretch can outlast its window. Null from it while the profile cannot be woken.
 */
export function chromeReencoder(registry: Registry, profileId: string): { reencode: Reencoder; close: () => Promise<void> } {
  let page: Page | null = null;
  return {
    async reencode(bytes, contentType, maxSide, quality, crop, type) {
      if (!page || page.isClosed()) {
        if (!(await registry.ensureAwake(profileId))) return null;
        const browser = registry.supervisor(profileId)?.browser;
        const context = browser?.contexts()[0];
        if (!browser || !context) return null;
        page = await openBackgroundPage(browser, context).catch(() => null);
        if (!page) return null;
      }
      return reencodeOn(page, bytes, contentType, maxSide, quality, crop, type);
    },
    async close() {
      await page?.close().catch(() => undefined);
      page = null;
    },
  };
}
