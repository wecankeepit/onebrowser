import { createReadStream } from "node:fs";
import http from "node:http";
import https from "node:https";

/** A signed URL is a few hundred characters; anything past this is not one. */
const URL_MAX = 4096;

/**
 * The upload URL, or null where it is not one this route will PUT to: an `https` URL on Google's storage hosts, with no
 * credentials in it. A caller cannot send the mini's file anywhere else. (`allowInsecure` is for a test's own server on
 * 127.0.0.1, and nothing else passes it.)
 */
export function parseUploadUrl(raw: unknown, allowInsecure = false): URL | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > URL_MAX) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (allowInsecure) return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  if (url.protocol !== "https:") return null;
  const host = url.hostname.toLowerCase();
  if (host === "googleapis.com" || host.endsWith(".googleapis.com")) return url;
  return null;
}

export class UploadError extends Error {
  readonly status: number | null;
  readonly code: string | null;
  constructor(message: string, status: number | null, code: string | null) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface PutOptions {
  signal: AbortSignal;
  timeoutMs: number;
}

/**
 * Stream the file to the URL in one PUT. Resolves on 200 or 201 (§3: removed "once the upload answers 200"; card V2: a resumable
 * upload session completes with 201 as well, contract video-onsub.md §12); any other status, a refused or reset connection, a timeout or an abort rejects with an `UploadError` whose message holds no
 * part of the URL.
 */
export function putFile(url: URL, file: string, size: number, options: PutOptions): Promise<void> {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === "http:" ? http : https;
    let settled = false;
    const done = (error?: UploadError) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal.removeEventListener("abort", onAbort);
      if (error) reject(error);
      else resolve();
    };
    const request = transport.request(url, { method: "PUT", headers: { "content-type": "video/mp4", "content-length": size } }, (response) => {
      response.resume();
      response.once("end", () => {
        if (response.statusCode === 200 || response.statusCode === 201) done();
        else done(new UploadError(`the upload answered ${response.statusCode ?? "no status"}`, response.statusCode ?? null, null));
      });
      response.once("error", () => done(new UploadError("the upload's answer could not be read", null, "RESPONSE")));
    });
    const stream = createReadStream(file);
    const fail = (message: string, code: string) => {
      stream.destroy();
      request.destroy();
      done(new UploadError(message, null, code));
    };
    const onAbort = () => fail("the upload was stopped before it finished", "ABORTED");
    const timer = setTimeout(() => fail("the upload ran out of time", "TIMEOUT"), options.timeoutMs);
    timer.unref();
    if (options.signal.aborted) onAbort();
    else options.signal.addEventListener("abort", onAbort, { once: true });

    // A library's message can hold the URL (a bad one prints itself); only its code word is kept.
    request.once("error", (error) => fail(`the upload connection failed (${(error as NodeJS.ErrnoException).code ?? "error"})`, (error as NodeJS.ErrnoException).code ?? "ERROR"));
    stream.once("error", () => fail("the working file could not be read for the upload", "READ"));
    stream.pipe(request);
  });
}
