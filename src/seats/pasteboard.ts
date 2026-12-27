/**
 * The seat runner's pasteboard (the manager's rulings in plan d34cfbb): set only through tools/pasteboard, which writes
 * the general pasteboard for this host only (never Universal Clipboard), and cleared after the last piece and on every
 * exit path. Without the built helper the runner types instead, up to its limit. A turn reads it once, after clicking the
 * reply's own Copy control (card r2), by pbpaste; a site's copy is the page's own write to the general pasteboard, which
 * macOS may offer to Universal Clipboard like any copy.
 *
 * A site's image by its own "Copy image" control (card a1-2, plan 94d0331): the turn clears the pasteboard before the
 * click and after the read; the helper's read mode writes the pasteboard's PNG (or its TIFF, converted) to a file in a
 * new folder of the daemon's own temp folder, never a protected one, and the folder is removed once the bytes are read.
 */
import { execFileWithin, letGo } from "../run-within.ts";
import { guardedSpawn as spawn } from "../spawn-guard.ts";
import { accessSync, constants, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { IMAGE_MAX_BYTES, imageOf, type TakenImage } from "./images.ts";

/** How long the helper's read of an image may take. */
const IMAGE_READ_MS = 5_000;

/**
 * Card m2: pbpaste writes in its locale's encoding, the C encoding where none is set, as under launchd (the daemon's
 * environment holds only PATH): an en dash came out as one byte, read as U+FFFD (turn 181, 17 November). Its own
 * environment says UTF-8; the daemon's is unchanged.
 */
export const PBPASTE_OPTIONS = { encoding: "utf8" as const, maxBuffer: 16 * 1024 * 1024, timeout: 5_000, env: { ...process.env, LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8" } };

/** Built at install, and by safe-restart.sh when missing or older than its source. */
export const PASTEBOARD_HELPER = fileURLToPath(new URL("../../tools/pasteboard/pasteboard", import.meta.url));

export interface Pasteboard {
  available(): boolean;
  /** True when the helper set it. */
  set(text: string): Promise<boolean>;
  clear(): Promise<void>;
  /** Card P1 (Linux): whether what is copied carries wl-copy's `--sensitive` flag, so a clipboard history is asked not to keep it; absent on a Mac. */
  sensitive?(): Promise<boolean>;
  /** The general pasteboard's text (pbpaste), or null when it could not be read; absent, no copy is taken (card r2). */
  read?(): Promise<string | null>;
  /**
   * The general pasteboard's image as PNG, JPEG or WebP within IMAGE_MAX_BYTES, hashed; null when it holds none, or
   * it could not be read (card a1-2). Absent, no image is taken by a copy.
   */
  readImage?(): Promise<TakenImage | null>;
  /**
   * A PNG file's image put on the pasteboard for this host only (card u1, plan 0f0eabd), to be pasted into a site's box
   * (gemini takes images that way, its file input never in the page): true when set. Absent, no image goes in by paste.
   */
  setImage?(file: string): Promise<boolean>;
  /**
   * Card f1 (plan c4e6864): a reference to a file put on the pasteboard for this host only, as Finder copies one, to be
   * pasted into a site's box as that file (gemini, any type but an image): true when set. Absent, no other file by paste.
   */
  setFile?(file: string): Promise<boolean>;
}

/**
 * Card P1: what runs wl-clipboard's two programs, a test's stand-in or the real thing. `input` goes on stdin; a non-zero exit or a failure to start is `code`
 * not 0 (null for a failure to start); `stdout` is the bytes written.
 */
export type WaylandExec = (command: string, args: string[], options: { input?: Buffer; maxBuffer?: number; timeoutMs: number }) => Promise<{ code: number | null; stdout: Buffer }>;

function realWaylandExec(env: NodeJS.ProcessEnv): WaylandExec {
  return (command, args, options) =>
    new Promise((done) => {
      // wl-copy leaves a process behind that serves the clipboard until it is replaced: nothing of ours stays open on it, and its parent's exit is its answer.
      const capture = command === "wl-paste" || args.includes("--help");
      const child = spawn(command, args, { stdio: ["pipe", capture ? "pipe" : "ignore", "ignore"], env });
      const chunks: Buffer[] = [];
      let size = 0;
      let over = false;
      const timer = setTimeout(() => child.kill("SIGKILL"), options.timeoutMs);
      timer.unref?.();
      const off = letGo(child, options.timeoutMs, () => done({ code: null, stdout: Buffer.alloc(0) }));
      child.on("error", () => {
        clearTimeout(timer);
        off();
        done({ code: null, stdout: Buffer.alloc(0) });
      });
      child.stdout?.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (options.maxBuffer !== undefined && size > options.maxBuffer) {
          over = true;
          child.kill("SIGKILL");
          return;
        }
        chunks.push(chunk);
      });
      child.on(capture ? "close" : "exit", (code) => {
        clearTimeout(timer);
        off();
        done({ code: over ? null : code, stdout: Buffer.concat(chunks) });
      });
      child.stdin?.on("error", () => {});
      child.stdin?.end(options.input);
    });
}

/**
 * Card P1: the environment wl-clipboard needs to find the compositor. A systemd user unit has the user's runtime folder but not always the
 * session's WAYLAND_DISPLAY; the socket named `wayland-<n>` there is the compositor's. Never a guess at another user's folder.
 */
export function waylandEnv(env: NodeJS.ProcessEnv, uid: number, exists: (path: string) => boolean = existsSync): NodeJS.ProcessEnv {
  const runtime = env["XDG_RUNTIME_DIR"] || `/run/user/${uid}`;
  const display = env["WAYLAND_DISPLAY"] || ["wayland-1", "wayland-0"].find((name) => exists(`${runtime}/${name}`));
  return { ...env, XDG_RUNTIME_DIR: runtime, ...(display ? { WAYLAND_DISPLAY: display } : {}) };
}

export interface WaylandOptions {
  exec?: WaylandExec;
  env?: NodeJS.ProcessEnv;
  uid?: number;
  /** Whether a program is installed: its path is looked for in these folders (default the usual ones). */
  has?: (command: string) => boolean;
  exists?: (path: string) => boolean;
  /** A file's bytes (the image to put on the clipboard). */
  read?: (file: string) => Buffer;
}

const WAYLAND_MS = 5_000;
const TEXT_TYPE = "text/plain;charset=utf-8";

/**
 * Card P1: the same pasteboard on Linux under Wayland (Hyprland), by wl-clipboard: `wl-copy` sets the clipboard of this host's seat (nothing is
 * synchronised anywhere), `wl-paste` reads it. `available` needs both programs and a compositor socket. A file by reference (`setFile`) is not
 * offered: Chrome's paste of a file reference on Wayland is not measured, and a site that wants one answers `unavailable` with its words rather than
 * a paste that does not land. The tail of every turn clears the clipboard, as on a Mac.
 */
export function waylandPasteboard(options: WaylandOptions = {}): Pasteboard {
  const env = waylandEnv(options.env ?? process.env, options.uid ?? process.getuid?.() ?? 0, options.exists);
  const exec = options.exec ?? realWaylandExec(env);
  const has =
    options.has ??
    ((command: string) => (env["PATH"] ?? "/usr/bin:/bin").split(":").some((dir) => { try { accessSync(`${dir}/${command}`, constants.X_OK); return true; } catch { return false; } }));
  const read = options.read ?? ((file: string) => readFileSync(file));
  // wl-clipboard 2.3.0 and later: `--sensitive` keeps a clipboard history from keeping what we copy (a prompt, a picture). Asked once, of the installed tool's own help;
  // a tool without it copies as it always did, and that is said by `sensitive()` being false (the daemon notes it at start).
  let sensitiveFlag: Promise<boolean> | null = null;
  const sensitive = (): Promise<boolean> => (sensitiveFlag ??= exec("wl-copy", ["--help"], { timeoutMs: WAYLAND_MS }).then((got) => got.code === 0 && got.stdout.toString("utf8").includes("--sensitive"), () => false));
  const flags = async () => ((await sensitive()) ? ["--sensitive"] : []);
  const runtime = env["XDG_RUNTIME_DIR"]!;
  const socket = env["WAYLAND_DISPLAY"] ? (env["WAYLAND_DISPLAY"].startsWith("/") ? env["WAYLAND_DISPLAY"] : `${runtime}/${env["WAYLAND_DISPLAY"]}`) : null;
  const sockets = options.exists ?? existsSync;
  return {
    available: () => has("wl-copy") && has("wl-paste") && socket !== null && sockets(socket),
    sensitive,
    set: async (text) => (await exec("wl-copy", [...(await flags()), "--type", TEXT_TYPE], { input: Buffer.from(text, "utf8"), timeoutMs: WAYLAND_MS })).code === 0,
    clear: async () => void (await exec("wl-copy", ["--clear"], { timeoutMs: WAYLAND_MS })),
    read: async () => {
      const got = await exec("wl-paste", ["--no-newline", "--type", "text/plain"], { maxBuffer: 16 * 1024 * 1024, timeoutMs: WAYLAND_MS });
      return got.code === 0 ? got.stdout.toString("utf8") : null;
    },
    readImage: async () => {
      for (const type of ["image/png", "image/jpeg", "image/webp"]) {
        const got = await exec("wl-paste", ["--no-newline", "--type", type], { maxBuffer: IMAGE_MAX_BYTES + 1, timeoutMs: IMAGE_READ_MS });
        if (got.code !== 0 || got.stdout.length === 0) continue;
        const image = imageOf(got.stdout);
        if (image) return image;
      }
      return null;
    },
    // Only a PNG goes by the image write, as on a Mac (the turn sends any other image as a file reference, which this pasteboard does not offer).
    setImage: async (file) => {
      let bytes: Buffer;
      try {
        bytes = read(file);
      } catch {
        return false;
      }
      return (await exec("wl-copy", [...(await flags()), "--type", "image/png"], { input: bytes, timeoutMs: IMAGE_READ_MS })).code === 0;
    },
  };
}

/** The pasteboard of this host: a Mac's helper, or (Linux) wl-clipboard. `platform` absent: a Mac's, as before linuxbox. */
export function hostPasteboard(helper = PASTEBOARD_HELPER, platform: NodeJS.Platform = "darwin"): Pasteboard {
  if (platform === "linux") return waylandPasteboard();
  return macPasteboard(helper);
}

function macPasteboard(helper: string): Pasteboard {
  const run = (text: string) =>
    new Promise<boolean>((done) => {
      const child = spawn(helper, [], { stdio: ["pipe", "ignore", "ignore"] });
      const off = letGo(child, IMAGE_READ_MS, () => done(false));
      child.on("error", () => (off(), done(false)));
      child.on("close", (code) => (off(), done(code === 0)));
      child.stdin.on("error", () => {});
      child.stdin.end(text);
    });
  return {
    available() {
      try {
        accessSync(helper, constants.X_OK);
        return true;
      } catch {
        return false;
      }
    },
    set: (text) => run(text),
    setImage: (file) =>
      new Promise<boolean>((done) => {
        execFileWithin(helper, ["--write-image", file], { timeout: IMAGE_READ_MS }, (error) => done(!error));
      }),
    setFile: (file) =>
      new Promise<boolean>((done) => {
        execFileWithin(helper, ["--write-file", file], { timeout: IMAGE_READ_MS }, (error) => done(!error));
      }),
    clear: async () => {
      await run("");
    },
    read: () =>
      new Promise<string | null>((done) => {
        execFileWithin("/usr/bin/pbpaste", [], PBPASTE_OPTIONS, (error, stdout) => done(error ? null : stdout));
      }),
    readImage: () =>
      new Promise<TakenImage | null>((done) => {
        let folder: string;
        try {
          folder = mkdtempSync(join(tmpdir(), "onebrowser-image-"));
        } catch {
          done(null);
          return;
        }
        const file = join(folder, "image.png");
        const finish = (image: TakenImage | null) => {
          rmSync(folder, { recursive: true, force: true });
          done(image);
        };
        execFileWithin(helper, ["--read-image", file], { timeout: IMAGE_READ_MS }, (error) => {
          if (error) return finish(null);
          try {
            finish(imageOf(readFileSync(file)));
          } catch {
            finish(null);
          }
        });
      }),
  };
}
