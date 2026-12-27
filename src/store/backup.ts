/**
 * The store's daily backup (the manager's ruling on the Cowork disk hand-off, 30 October 2026).
 *
 * Once a local day, after 04:00, from the maintenance tick: SQLite's online backup of the whole store to a file beside it, which a
 * process of its own (backup-check.ts) then writes into the backup folder (`storeBackupDir`) as `onebrowser-YYYY-MM-DD.sqlite`: as
 * `.partial` and renamed when whole, checked with `PRAGMA quick_check`, and the newest BACKUP_KEEP kept. The folder is on another
 * physical drive (exFAT, so it keeps no permissions: accepted for a single-user mini, the store holding no passwords). When that
 * drive is not mounted the day is skipped quietly; a failure is said once and tried again an hour later.
 *
 * Card w2-backup-apart: the daemon never touches the backup folder itself, since a drive that stops answering holds whoever asked,
 * past any kill. It only waits for the process's answer, and only so long. While a process that didn't answer is still there, no
 * other is started.
 */
import type { ChildProcess } from "node:child_process";
import { rmSync, statfsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { guardedExecFile as execFile } from "../spawn-guard.ts";
import type { Store } from "./index.ts";

export const BACKUP_KEEP = 7;
/** Not before this local hour, so the copy is of a day's settled store rather than of whatever was running at midnight. */
export const BACKUP_AFTER_HOUR = 4;
/** After a failed attempt, the next one. */
export const BACKUP_RETRY_MS = 60 * 60_000;
/** The longest the backup folder may take to say whether a copy is due (a sleeping disk spins up first). */
export const BACKUP_LOOK_LIMIT_MS = 60_000;
/** The longest the writing and check of a copy may take; a copy not checked by then is not kept. */
export const BACKUP_PUT_LIMIT_MS = 10 * 60_000;
/** A drive that is away is asked again after this. */
export const BACKUP_AWAY_MS = 10 * 60_000;
/** Left free on the store's own drive beside the day's copy, so that making it never fills the drive the daemon writes to. */
export const BACKUP_ROOM_SPARE = 512 * 1_048_576;

const APART_SCRIPT = fileURLToPath(new URL("./backup-check.ts", import.meta.url));
const NO_ANSWER = "the backup drive didn't answer";

export type BackupOutcome =
  | { state: "not_due" }
  | { state: "unmounted" }
  | { state: "done"; file: string; bytes: number; ms: number; removed: string[] }
  | { state: "failed"; reason: string };

export interface BackupOptions {
  lookLimitMs?: number;
  putLimitMs?: number;
  /** A test's stand-in for backup-check.ts. */
  script?: string;
  /** A test's stand-in for ending a process that didn't answer: one on a stalled drive doesn't end. */
  end?: (child: ChildProcess) => void;
  /** A test's stand-in for the free room on the store's drive. */
  freeBytes?: (folder: string) => number;
}

type Answer = { state: "unmounted" | "there" | "due" } | { state: "done"; bytes: number; removed: string[] } | { state: "failed"; reason: string };

/** The machine's local date, YYYY-MM-DD, as the file is named. */
export function localDay(now: number): string {
  const at = new Date(now);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

const sizeOf = (file: string): number => statSync(file, { throwIfNoEntry: false })?.size ?? 0;
const free = (folder: string): number => {
  const { bavail, bsize } = statfsSync(folder);
  return bavail * bsize;
};
const mb = (bytes: number): number => Math.ceil(bytes / 1_048_576);

export class StoreBackup {
  readonly #dir: string;
  readonly #storeFile: string;
  readonly #options: BackupOptions;
  /** A process started and not yet seen to end. */
  #child: ChildProcess | null = null;
  #failedAt: number | null = null;
  #awayAt: number | null = null;
  /** The day whose copy is known to be there. */
  #doneDay: string | null = null;
  /** The day it was last said that the drive didn't answer. */
  #silentDay: string | null = null;

  constructor(dir: string, storeFile: string, options: BackupOptions = {}) {
    this.#dir = dir;
    this.#storeFile = storeFile;
    this.#options = options;
  }

  /** The day's copy, if it is due and the drive is there. */
  async runIfDue(store: Pick<Store, "backupTo">, now = Date.now()): Promise<BackupOutcome> {
    if (new Date(now).getHours() < BACKUP_AFTER_HOUR) return { state: "not_due" };
    if (this.#failedAt !== null && now - this.#failedAt < BACKUP_RETRY_MS) return { state: "not_due" };
    const day = localDay(now);
    if (this.#doneDay === day) return { state: "not_due" };
    if (this.#child) {
      // Said once a day, so that a drive that stays silent is heard of as long as it does.
      if (this.#silentDay === day) return { state: "not_due" };
      this.#silentDay = day;
      return { state: "failed", reason: `${NO_ANSWER}: an earlier attempt still waits for it, and none starts beside it` };
    }
    if (this.#awayAt !== null && now - this.#awayAt < BACKUP_AWAY_MS) return { state: "unmounted" };
    const file = join(this.#dir, `onebrowser-${day}.sqlite`);
    const beside = `${this.#storeFile}.day-copy`;
    const started = Date.now();
    try {
      const looked = await this.#ask(["look", this.#dir, file], this.#options.lookLimitMs ?? BACKUP_LOOK_LIMIT_MS);
      this.#awayAt = looked.state === "unmounted" ? now : null;
      if (looked.state === "unmounted") return { state: "unmounted" };
      if (looked.state === "there") {
        this.#doneDay = day;
        return { state: "not_due" };
      }
      if (looked.state !== "due") throw new Error(looked.state === "failed" ? looked.reason : "the backup folder couldn't be read");
      const need = sizeOf(this.#storeFile) + sizeOf(`${this.#storeFile}-wal`) + BACKUP_ROOM_SPARE;
      const room = (this.#options.freeBytes ?? free)(dirname(this.#storeFile));
      if (room < need) throw new Error(`no room beside the store for the day's copy: ${mb(need)} MB needed, ${mb(room)} MB free`);
      rmSync(beside, { force: true });
      await store.backupTo(beside);
      const limit = this.#options.putLimitMs ?? BACKUP_PUT_LIMIT_MS;
      const put = await this.#ask(["put", beside, this.#dir, file, String(BACKUP_KEEP), String(Date.now() + limit)], limit);
      if (put.state !== "done") throw new Error(put.state === "failed" ? put.reason : "the copy couldn't be written");
      this.#doneDay = day;
      this.#failedAt = null;
      return { state: "done", file, bytes: put.bytes, ms: Date.now() - started, removed: put.removed };
    } catch (error) {
      this.#failedAt = now;
      const reason = (error as Error).message;
      if (reason === NO_ANSWER) this.#silentDay = day;
      return { state: "failed", reason };
    } finally {
      for (const leftover of [beside, `${beside}-wal`, `${beside}-shm`, `${beside}-journal`]) rmSync(leftover, { force: true, recursive: true });
    }
  }

  /** What the process said. Rejects where it said nothing within `limitMs`, whether or not it can be ended. */
  #ask(args: string[], limitMs: number): Promise<Answer> {
    return new Promise((done, failed) => {
      let waiting = true;
      const child = execFile(process.execPath, [this.#options.script ?? APART_SCRIPT, ...args], (error, stdout) => {
        if (this.#child === child) this.#child = null;
        if (!waiting) return;
        waiting = false;
        clearTimeout(timer);
        try {
          if (error) throw error;
          done(JSON.parse(String(stdout)) as Answer);
        } catch {
          failed(new Error("the work in the backup folder could not be run"));
        }
      });
      this.#child = child;
      child.once("exit", () => {
        if (this.#child === child) this.#child = null;
      });
      const timer = setTimeout(() => {
        waiting = false;
        (this.#options.end ?? ((c: ChildProcess) => c.kill("SIGKILL")))(child);
        // Nothing of ours waits on it from here.
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.stdin?.destroy();
        child.unref();
        failed(new Error(NO_ANSWER));
      }, limitMs);
    });
  }
}
