/**
 * Everything the daily copy does in the backup folder, in a process of its own (backup.ts). Card w2-start moved the check here, since `quick_check`
 * reads the whole file in one call and the daemon stood still for it; card w2-backup-apart moved the rest, since a drive that stops answering holds
 * whoever asked it. Prints one line of JSON.
 *
 *   look <folder> <file>                              is the drive there, and is the day's copy
 *   put <copy> <folder> <file> <keep> <until>         writes the copy there, checks it, names it, and removes what is older than the newest <keep>
 *
 * Nothing is named or removed after <until>, the moment the daemon stops waiting.
 */
import { closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const NAME = /^onebrowser-(\d{4}-\d{2}-\d{2})\.sqlite$/;

/** `quick_check` of the copy: "ok", or what is wrong with it. */
function check(file: string): string {
  try {
    // SQLite would make an empty store of a missing file, and call it sound.
    if (statSync(file).size === 0) throw new Error("the copy is empty");
    const copy = new DatabaseSync(file);
    try {
      // The copy carries the store's WAL mode; out of it, so the day's copy is one file with no -wal or -shm beside it.
      copy.exec("PRAGMA journal_mode = DELETE");
      return String((copy.prepare("PRAGMA quick_check").get() as Record<string, unknown>)["quick_check"]);
    } finally {
      copy.close();
    }
  } catch (error) {
    return (error as Error).message;
  }
}

function look(dir: string, file: string): object {
  // The drive's own folder must be there; ours is made inside it, never on a mount point that is not mounted.
  if (!existsSync(dirname(dir))) return { state: "unmounted" };
  if (existsSync(file)) return { state: "there" };
  mkdirSync(dir, { recursive: true });
  return { state: "due" };
}

function put(from: string, dir: string, file: string, keep: number, until: number): object {
  const late = () => Date.now() >= until;
  const partial = `${file}.partial`;
  try {
    rmSync(partial, { force: true });
    copyFileSync(from, partial);
    const open = openSync(partial, "r+");
    try {
      fsyncSync(open);
    } finally {
      closeSync(open);
    }
    const verdict = check(partial);
    if (verdict !== "ok") throw new Error(`quick_check answered "${verdict.slice(0, 200)}"`);
    if (late()) throw new Error("the copy was ready too late");
    renameSync(partial, file);
    // Every dated copy past the newest, and any partial left by a run that stopped mid-copy.
    const names = readdirSync(dir);
    const dated = names.filter((name) => NAME.test(name)).sort().reverse();
    const removed: string[] = [];
    for (const name of [...dated.slice(keep), ...names.filter((name) => name.endsWith(".sqlite.partial"))]) {
      if (late()) break;
      rmSync(join(dir, name), { force: true });
      removed.push(name);
    }
    return { state: "done", bytes: statSync(file).size, removed };
  } catch (error) {
    for (const leftover of [partial, `${partial}-wal`, `${partial}-shm`]) rmSync(leftover, { force: true, recursive: true });
    return { state: "failed", reason: (error as Error).message };
  }
}

let said: object;
try {
  const [op, ...args] = process.argv.slice(2) as string[];
  if (op === "look") said = look(args[0]!, args[1]!);
  else if (op === "put") said = put(args[0]!, args[1]!, args[2]!, Number(args[3]), Number(args[4]));
  else said = { state: "failed", reason: "unknown work" };
} catch (error) {
  said = { state: "failed", reason: (error as Error).message };
}
process.stdout.write(JSON.stringify(said));
