/**
 * The action log of a leased tab, M33 piece 2.
 *
 * Every action a lease takes is written here, refused ones included, with the
 * page it happened on: `~/Library/Application Support/onebrowser/tasks/
 * <leaseId>/actions.jsonl`, one JSON line per action, and each screenshot
 * beside it as `NNNN-screenshot.jpg`. The owner's hand-driven runs are how
 * a site's `free` and `ask` lists get measured, so this is the measurement,
 * and it is written before anything is concluded from it.
 *
 * Text typed into a page, and text a `wait` looks for, is recorded by length
 * and not by content: a task can type something the owner would not want
 * sitting in a log, and the length is what a free/ask decision needs. What the
 * page showed is here only as its URL, its title and the screenshots, all on
 * this machine; page text leaves it only inside the owner's own Claude Code
 * session.
 *
 * Kept like the front page's captures: a directory per lease, mode 0700,
 * pruned after `TASK_RETENTION_DAYS`.
 */
import { appendFile, mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DATA_DIR } from "../paths.ts";

/** `~/Library/Application Support/onebrowser/tasks/`. */
export const TASKS_DIR = join(DATA_DIR, "tasks");

/** As long as the front page keeps a day's captures by default. */
export const TASK_RETENTION_DAYS = 7;

export interface ActionRecord {
  at: string;
  /** The tool: lease, screenshot, read_page, find, click, type, key, scroll, navigate, upload, wait, finish. */
  action: string;
  /** What was asked, with typed text reduced to its length. */
  args: Record<string, unknown>;
  outcome: "ok" | "refused" | "failed";
  detail?: string;
  /** The page after the action. */
  url?: string | null;
  title?: string | null;
  /** A screenshot's file name in the lease's directory. */
  screenshot?: string;
}

export class ActionLog {
  readonly dir: string;
  #count = 0;

  constructor(leaseId: string, root = TASKS_DIR) {
    this.dir = join(root, leaseId);
  }

  async open(): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
  }

  async write(record: Omit<ActionRecord, "at">): Promise<ActionRecord> {
    this.#count += 1;
    const full: ActionRecord = { at: new Date().toISOString(), ...record, args: redactArgs(record.action, record.args) };
    await appendFile(join(this.dir, "actions.jsonl"), `${JSON.stringify(full)}\n`, { mode: 0o600 });
    return full;
  }

  /** Writes a screenshot beside the log and returns its file name. */
  async screenshot(jpeg: Buffer): Promise<string> {
    const name = `${String(this.#count + 1).padStart(4, "0")}-screenshot.jpg`;
    await writeFile(join(this.dir, name), jpeg, { mode: 0o600 });
    return name;
  }

  get count(): number {
    return this.#count;
  }
}

/**
 * Typed text and waited-for text by length only; everything else as given.
 * A `wait` names text the page is expected to show, which is page text and
 * often echoes what was typed (found by the e2e: "You said: hello e2e").
 */
export function redactArgs(action: string, args: Record<string, unknown>): Record<string, unknown> {
  if ((action !== "type" && action !== "wait") || typeof args["text"] !== "string") return { ...args };
  const { text, ...rest } = args as { text: string };
  return { ...rest, text_length: text.length };
}

/** Removes lease directories older than the retention, and says how many went. */
export async function pruneTaskLogs(root = TASKS_DIR, days = TASK_RETENTION_DAYS, now = Date.now()): Promise<number> {
  let entries: string[];
  try {
    entries = await readdir(root);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const entry of entries) {
    const path = join(root, entry);
    try {
      const info = await stat(path);
      if (!info.isDirectory()) continue;
      if (now - info.mtimeMs > days * 24 * 3600 * 1000) {
        await rm(path, { recursive: true, force: true });
        removed += 1;
      }
    } catch {
      // Gone already, or unreadable: not this function's to report.
    }
  }
  return removed;
}
