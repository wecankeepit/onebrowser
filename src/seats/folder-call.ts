/**
 * One folder call of (a1)'s, run as its own short process (plan f41863a): a first touch of a protected folder can raise
 * macOS's consent prompt and block until someone answers, so no listing, read, check or move of a seat's image runs on
 * the daemon's own thread. The daemon spawns this with its own node and kills it after FOLDER_MS.
 *   node folder-call.ts <op> <json>   →   one JSON answer on stdout
 *   list  {dir, since}       → {files: [{name, size}], partial, unconfirmed}   (files born at or after `since`, not
 *                              dotfiles; `partial` where one is still being written, `unconfirmed` where that one has
 *                              Chrome's "Unconfirmed" name, its warning on a file it calls dangerous: card f2)
 *   read  {path}             → {data}                            (base64)
 *   trash {path, trash[, info]} → {ok: true}                     (renamed into the Trash, a suffix where taken; with `info`, the XDG trash's
 *                              files folder and its info folder are made if absent and a `.trashinfo` is written beside, card P1)
 *   probe {dir, trash[, info]} → {read: "ok"|code, trash: "ok"|code}
 * Any refusal answers {error: code}. Nothing is ever deleted.
 */
import { accessSync, constants, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";

const PARTIAL = /\.(crdownload|download|part|tmp)$/i;
const [op, json] = process.argv.slice(2);
const a = JSON.parse(json ?? "{}") as { dir?: string; since?: number; path?: string; trash?: string; info?: string };
const out = (value: unknown) => process.stdout.write(JSON.stringify(value));
const codeOf = (error: unknown) => String((error as { code?: unknown })?.code ?? "error");

try {
  if (op === "list") {
    const files: { name: string; size: number }[] = [];
    let partial = false;
    let unconfirmed = false;
    for (const name of readdirSync(a.dir!)) {
      if (name.startsWith(".")) continue;
      const st = statSync(join(a.dir!, name));
      // Card P1: a filesystem that keeps no birth time says 0 (or the epoch); its change time stands in, as a Mac's birth time never is 0.
      if (!st.isFile() || (st.birthtimeMs || st.ctimeMs) < (a.since ?? 0)) continue;
      if (PARTIAL.test(name)) {
        partial = true;
        if (/^Unconfirmed \d+/.test(name)) unconfirmed = true;
      }
      else files.push({ name, size: st.size });
    }
    out({ files, partial, unconfirmed });
  } else if (op === "read") {
    out({ data: readFileSync(a.path!).toString("base64") });
  } else if (op === "trash") {
    const ext = extname(a.path!);
    const stem = basename(a.path!, ext);
    if (a.info) {
      // As the XDG trash specification has it: private to the user.
      mkdirSync(a.trash!, { recursive: true, mode: 0o700 });
      mkdirSync(a.info, { recursive: true, mode: 0o700 });
    }
    let target = join(a.trash!, basename(a.path!));
    for (let n = 1; existsSync(target) || (a.info && existsSync(join(a.info, `${basename(target)}.trashinfo`))); n++) target = join(a.trash!, `${stem} ${n}${ext}`);
    renameSync(a.path!, target);
    // The XDG trash lists a file by its `.trashinfo` (where it came from, when it went); without one a file manager does not show it.
    if (a.info) {
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, "0");
      const local = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
      writeFileSync(join(a.info, `${basename(target)}.trashinfo`), `[Trash Info]\nPath=${encodeURI(a.path!)}\nDeletionDate=${local}\n`);
    }
    out({ ok: true });
  } else if (op === "probe") {
    const check = (fn: () => void) => {
      try {
        fn();
        return "ok";
      } catch (error) {
        return codeOf(error);
      }
    };
    out({
      read: check(() => void readdirSync(a.dir!)),
      trash: check(() => {
        if (a.info) {
          // The XDG trash is made on first use: it is writable where its nearest folder that exists is.
          let dir = a.trash!;
          while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
          accessSync(dir, constants.W_OK);
          return;
        }
        readdirSync(a.trash!);
        accessSync(a.trash!, constants.W_OK);
      }),
    });
  } else {
    out({ error: "unknown op" });
  }
} catch (error) {
  out({ error: codeOf(error) });
}
