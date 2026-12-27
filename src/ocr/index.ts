/**
 * Card H1 (contract proposals/home-fetch.md §9.4): the local OCR command, one interface for every platform.
 *
 *   ocr(pdfPath, { maxPages: 200 }) → the text of each page
 *
 * It is `scripts/ocr` run as a command, so the googlong worker child (a separate process) and this daemon use the same one: the child is told its
 * path in `ONEBROWSER_OCR` and runs it with a PDF path, reading one JSON object. On a Mac it is Apple Vision at its accurate level; on Linux it is
 * RapidOCR PP-OCRv5 (mobile), chosen by measurement against Vision on googlong's bench (card O1), in a venv `scripts/ocr-setup-linux.sh` makes: a Linux
 * node that has not run that setup has no OCR (`ocrAvailable` is false, so no `ONEBROWSER_OCR` is told to a child), and the command exits 3 there.
 */
import { guardedExecFile as execFile } from "../spawn-guard.ts";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const MAX_PAGES_DEFAULT = 200;

export interface OcrPage {
  page: number;
  text: string;
}

export interface OcrResult {
  engine: string;
  dpi: number;
  pageCount: number;
  pagesRead: number;
  truncated: boolean;
  pages: OcrPage[];
}

export class OcrError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = "OcrError";
    this.code = code;
  }
}

/** The command, in this daemon's own tree (the snapshot it runs from). */
export function ocrCommandPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "ocr");
}

/** Where the Linux OCR's venv, models and setup marker are (`ONEBROWSER_OCR_HOME`, else `~/.local/share/onebrowser/ocr`). */
export function linuxOcrHome(env: NodeJS.ProcessEnv = process.env): string {
  return env["ONEBROWSER_OCR_HOME"] || join(homedir(), ".local", "share", "onebrowser", "ocr");
}

/** Whether Linux's setup is whole: the venv's python and the marker the setup script writes last. */
export function linuxOcrSetUp(env: NodeJS.ProcessEnv = process.env): boolean {
  const home = linuxOcrHome(env);
  return existsSync(join(home, "bin", "python")) && existsSync(join(home, "ocr-setup.json"));
}

/**
 * Whether this machine has OCR to tell a child of: a Mac does (Vision, built on first use); a Linux node does once its setup has been run; any other
 * platform does not. False means `ONEBROWSER_OCR` is not set for the child, which is how a job that needs OCR is not handed to this node.
 */
export function ocrAvailable(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!existsSync(ocrCommandPath())) return false;
  if (platform === "darwin") return true;
  if (platform === "linux") return linuxOcrSetUp(env);
  return false;
}

function run(command: string, args: string[], timeoutMs: number): Promise<{ stdout: string; code: number | null }> {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => {
      const code = error ? (typeof (error as { code?: unknown }).code === "number" ? (error as unknown as { code: number }).code : null) : 0;
      resolve({ stdout: String(stdout), code });
    });
  });
}

/** Parse the command's one JSON object; an `{"error":…}` is thrown as an `OcrError`. */
export function parseOcrOutput(stdout: string, code: number | null): OcrResult {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    throw new OcrError("bad_output", code === 0 ? "the OCR command printed no JSON" : `the OCR command failed (exit ${code ?? "none"}) and printed no JSON`);
  }
  const object = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  if (typeof object["error"] === "string") throw new OcrError(object["error"], typeof object["message"] === "string" ? object["message"] : "");
  const pages = Array.isArray(object["pages"]) ? (object["pages"] as Array<Record<string, unknown>>).filter((p) => typeof p["page"] === "number" && typeof p["text"] === "string").map((p) => ({ page: p["page"] as number, text: p["text"] as string })) : null;
  if (!pages || code !== 0) throw new OcrError("bad_output", "the OCR command's answer has no pages");
  return {
    engine: typeof object["engine"] === "string" ? object["engine"] : "unknown",
    dpi: typeof object["dpi"] === "number" ? object["dpi"] : 0,
    pageCount: typeof object["pageCount"] === "number" ? object["pageCount"] : pages.length,
    pagesRead: pages.length,
    truncated: object["truncated"] === true,
    pages,
  };
}

/** OCR a PDF: up to `maxPages` pages (200 by default), the text of each. A first call may take a few seconds longer: the implementation is built once. */
export async function ocr(pdfPath: string, options: { maxPages?: number; command?: string; timeoutMs?: number } = {}): Promise<OcrResult> {
  const maxPages = Math.max(1, Math.floor(options.maxPages ?? MAX_PAGES_DEFAULT));
  const { stdout, code } = await run(options.command ?? ocrCommandPath(), [pdfPath, "--max-pages", String(maxPages)], options.timeoutMs ?? 10 * 60_000);
  return parseOcrOutput(stdout, code);
}
