/**
 * Printing the reader document to a PDF for bitsin, M38 (12 October 2026),
 * and since M39 (15 October 2026) gathering its images to send beside it.
 *
 * In the profile's own Chrome, on a background page that holds nothing but the
 * daemon's sanitised reader document: the images load with the profile's
 * cookies, as everything via shows does, and nothing on the page runs, since
 * script is switched off on it before the document goes in. `Page.printToPDF`
 * works on a headed Chrome (measured on 154 the day this was written).
 *
 * Letter, no per-page header or footer (bitsin reads the text layer, and a URL
 * on every page would be read as text on every page). Over the budget, the
 * largest images go first, half of what is left each round, until it fits or
 * none are left; the count dropped is returned so the event can say so.
 *
 * **The images, M39.** bitsin's contract v2 reads the article from readerHtml
 * and keeps the PDF for the Drive archive, so the images go beside the HTML,
 * each with a cid the HTML refers to. Their bytes are the ones this page
 * loaded, read back from Chrome (`Network.getResponseBody`), never fetched
 * again from Node: the profile's cookies and its request guard applied to them
 * as to everything else, and an article cannot point the daemon itself at an
 * address. Within what the PDF leaves of the budget: re-encoded smaller first,
 * then the largest dropped, until they fit.
 */
import type { Browser, BrowserContext, CDPSession, Page } from "playwright-core";
import { openBackgroundPage } from "../chrome/background-page.ts";
import {
  assignCids,
  BITSIN_PDF_BUDGET,
  COLLECT_IMAGES_EXPRESSION,
  fitImages,
  rewriteImagesExpression,
  type BitsinImage,
  type FoundImage,
} from "./bitsin.ts";

/** How long the images get to arrive before the page is printed as it stands. */
export const PRINT_LOAD_MS = 20_000;
/** Re-encoding, each round: the longest side, and the JPEG quality. */
export const DOWNSCALE_ROUNDS: readonly { maxSide: number; quality: number }[] = [
  { maxSide: 1600, quality: 0.82 },
  { maxSide: 1000, quality: 0.72 },
];

export interface Printed {
  pdf: Buffer;
  images: number;
  imagesDropped: number;
  /** M39: readerHtml with its images as `cid:` references. */
  readerHtml: string;
  /** M39: the images it refers to, within the budget. */
  imageParts: BitsinImage[];
}

/**
 * The image responses the page received: every address a request was made at,
 * to its request. Shared since M40: readAsOperator's `pictures` option reads a
 * page's own pictures the same way.
 */
export function watchImages(session: CDPSession): { requestFor: (url: string) => string | undefined; mimeOf: (requestId: string) => string | undefined } {
  const byUrl = new Map<string, string>();
  const mime = new Map<string, string>();
  session.on("Network.requestWillBeSent", (event: { requestId: string; request: { url: string } }) => {
    byUrl.set(event.request.url, event.requestId);
  });
  session.on("Network.responseReceived", (event: { requestId: string; type?: string; response: { url: string; mimeType: string } }) => {
    byUrl.set(event.response.url, event.requestId);
    mime.set(event.requestId, event.response.mimeType);
  });
  return { requestFor: (url) => byUrl.get(url), mimeOf: (id) => mime.get(id) };
}

/** An image's bytes as the page got them, or null: a data: address decoded, anything else read back from Chrome. */
export async function bytesOf(
  session: CDPSession,
  watched: ReturnType<typeof watchImages>,
  src: string,
): Promise<{ contentType: string; base64: string } | null> {
  const data = /^data:(image\/[\w.+-]+)(;base64)?,(.*)$/is.exec(src);
  if (data) {
    const base64 = data[2] ? data[3]! : Buffer.from(decodeURIComponent(data[3]!), "utf8").toString("base64");
    return { contentType: data[1]!.toLowerCase(), base64 };
  }
  const requestId = watched.requestFor(src);
  if (!requestId) return null;
  const contentType = (watched.mimeOf(requestId) ?? "").toLowerCase();
  if (!contentType.startsWith("image/")) return null;
  try {
    const body = (await session.send("Network.getResponseBody", { requestId })) as { body: string; base64Encoded: boolean };
    const base64 = body.base64Encoded ? body.body : Buffer.from(body.body, "utf8").toString("base64");
    return base64.length > 0 ? { contentType, base64 } : null;
  } catch {
    // Evicted from Chrome's buffer, or never finished: not sent.
    return null;
  }
}

/**
 * Re-encode an image smaller, as a JPEG, in a page of the daemon's own (no
 * publisher content in it): its longest side to `maxSide`, at `quality`. Null
 * when the browser cannot decode it; an image already that small and no
 * smaller re-encoded is kept as it was.
 */
async function downscale(scratch: Page, image: BitsinImage, round: { maxSide: number; quality: number }): Promise<BitsinImage | null> {
  const out = (await scratch
    .evaluate(
      async ({ src, maxSide, quality }) => {
        const blob = await (await fetch(src)).blob();
        const bitmap = await createImageBitmap(blob);
        const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
        const width = Math.max(1, Math.round(bitmap.width * scale));
        const height = Math.max(1, Math.round(bitmap.height * scale));
        const canvas = new OffscreenCanvas(width, height);
        const drawing = canvas.getContext("2d")!;
        drawing.fillStyle = "#fff";
        drawing.fillRect(0, 0, width, height);
        drawing.drawImage(bitmap, 0, 0, width, height);
        const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/jpeg", quality })).arrayBuffer());
        let binary = "";
        for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return { base64: btoa(binary), width, height };
      },
      { src: `data:${image.contentType};base64,${image.base64}`, maxSide: round.maxSide, quality: round.quality },
    )
    .catch(() => null)) as { base64: string; width: number; height: number } | null;
  if (!out || out.base64.length >= image.base64.length) return null;
  return { ...image, contentType: "image/jpeg", base64: out.base64, width: out.width, height: out.height };
}

/**
 * Every image re-encoded smaller in one round, in a scratch page of the
 * daemon's own; an image that would not come out smaller, or does not decode,
 * is kept as it was. Shared since M40: bmoreTGIF's bridge client re-encodes
 * the issue's images with it.
 */
export async function downscaleAll<T extends BitsinImage>(
  browser: Browser,
  context: BrowserContext,
  images: readonly T[],
  round: { maxSide: number; quality: number },
): Promise<T[]> {
  const scratch = await openBackgroundPage(browser, context);
  try {
    return await Promise.all(images.map(async (image) => ((await downscale(scratch, image, round)) as T | null) ?? image));
  } finally {
    await scratch.close().catch(() => undefined);
  }
}

/** Bytes, not base64 characters. */
const sizeOf = (image: BitsinImage) => Math.floor((image.base64.length * 3) / 4);

export async function printForBitsin(
  browser: Browser,
  context: BrowserContext,
  sanitisedHtml: string,
  budget = BITSIN_PDF_BUDGET,
): Promise<Printed> {
  const page = await openBackgroundPage(browser, context);
  try {
    const session = await context.newCDPSession(page);
    await session.send("Emulation.setScriptExecutionDisabled", { value: true });
    const { frameTree } = (await session.send("Page.getFrameTree")) as { frameTree: { frame: { id: string } } };
    await session.send("Page.enable");
    // Room for an article's pictures in Chrome's response buffer, to read them back.
    await session.send("Network.enable", { maxTotalBufferSize: 64 * 1024 * 1024, maxResourceBufferSize: 24 * 1024 * 1024 });
    const watched = watchImages(session);
    const loaded = new Promise<void>((resolve) => {
      session.on("Page.loadEventFired", () => resolve());
      setTimeout(resolve, PRINT_LOAD_MS).unref?.();
    });
    await session.send("Page.setDocumentContent", { frameId: frameTree.frame.id, html: sanitisedHtml });
    await loaded;

    // The images as the document holds them, before the print's budget can remove any.
    const found = ((await session.send("Runtime.evaluate", { expression: COLLECT_IMAGES_EXPRESSION, returnByValue: true })) as {
      result: { value: FoundImage[] };
    }).result.value ?? [];
    const { byIndex, first } = assignCids(found);
    let parts: BitsinImage[] = [];
    for (const [cid, image] of first) {
      const bytes = await bytesOf(session, watched, image.src);
      if (!bytes) continue;
      parts.push({ cid, contentType: bytes.contentType, base64: bytes.base64, alt: image.alt, caption: image.caption, width: image.width, height: image.height });
    }

    const count = async () =>
      ((await session.send("Runtime.evaluate", {
        expression: "document.images.length",
        returnByValue: true,
      })) as { result: { value: number } }).result.value;
    const print = async () =>
      Buffer.from(
        ((await session.send("Page.printToPDF", {
          displayHeaderFooter: false,
          paperWidth: 8.5,
          paperHeight: 11,
          printBackground: false,
          preferCSSPageSize: true,
        })) as { data: string }).data,
        "base64",
      );

    const images = await count();
    let pdf = await print();
    let dropped = 0;
    while (pdf.length > budget) {
      const left = await count();
      if (left === 0) break;
      const drop = Math.ceil(left / 2);
      await session.send("Runtime.evaluate", {
        expression:
          `[...document.images].sort((a, b) => b.naturalWidth * b.naturalHeight - a.naturalWidth * a.naturalHeight)` +
          `.slice(0, ${drop}).forEach((img) => (img.closest("figure, picture") ?? img).remove())`,
      });
      dropped += left - (await count());
      pdf = await print();
    }

    // What the PDF leaves of the budget: smaller first, then the largest go.
    const room = Math.max(0, budget - pdf.length);
    for (const round of DOWNSCALE_ROUNDS) {
      if (parts.reduce((sum, part) => sum + sizeOf(part), 0) <= room) break;
      parts = await downscaleAll(browser, context, parts, round);
    }
    const fitted = fitImages(parts, room);
    const sent = new Set(fitted.kept.map((part) => part.cid));
    const cids = new Map([...byIndex].filter(([, cid]) => sent.has(cid)));
    const readerHtml = ((await session.send("Runtime.evaluate", { expression: rewriteImagesExpression(sanitisedHtml, cids), returnByValue: true })) as {
      result: { value: string };
    }).result.value;

    await session.detach().catch(() => undefined);
    return { pdf, images, imagesDropped: dropped, readerHtml, imageParts: fitted.kept };
  } finally {
    await page.close().catch(() => undefined);
  }
}
