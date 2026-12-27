/**
 * Structured logging. Plan section 3 puts JSON under the log directory (src/paths.ts LOG_DIR: ~/Library/Logs/onebrowser/ on a Mac, XDG's state home on Linux);
 * until the launchd agent in M6 exists the daemon writes to stdout, which is
 * what launchd will redirect there anyway.
 */
import { fstat } from "node:fs";
import { rename, stat } from "node:fs/promises";
import { destination, pino, type DestinationStream, type Logger } from "pino";
import { redactTokenInUrl } from "./api/auth.ts";
import { LOG_MAX, putAside } from "./log-size.ts";

export type { Logger };

export function createLogger(
  options: { level?: string; destination?: DestinationStream } = {},
): Logger {
  const level = options.level ?? process.env["ONEBROWSER_LOG_LEVEL"] ?? "info";
  return pino({
    level,
    base: { name: "onebrowser" },
    timestamp: pino.stdTimeFunctions.isoTime,
    serializers: {
      // Fastify logs the request URL. The live view and the CDP proxy present
      // the token in the query string because a WebSocket cannot carry a
      // header, so the value is removed before anything is written.
      req(request: { method?: string; url?: string; host?: string; remoteAddress?: string; remotePort?: number }) {
        return {
          method: request.method,
          url: request.url ? redactTokenInUrl(request.url) : request.url,
          host: request.host,
          remoteAddress: request.remoteAddress,
          remotePort: request.remotePort,
        };
      },
    },
  }, options.destination ?? destination({ dest: 1, sync: true }));
}


/** How often the log file is checked for having been rotated away. */
export const ROTATION_CHECK_MS = 5000;

/** Card w2-start: the lines kept in memory while the drive takes none; a line past this is dropped and counted. About 100 minutes of a busy daemon's. */
export const LOG_BUFFER_BYTES = 4 * 1024 * 1024;

/** How long `settled()` waits for the drive before it gives up. */
export const SETTLE_LIMIT_MS = 5000;

export interface RotatingLog {
  stream: DestinationStream;
  /** Reopen now if the path no longer names the file being written, or that file has grown too large and was put aside. True if it did. */
  check(): Promise<boolean>;
  /** Waits for every line given so far to be in the file: true when it is, false when the file refuses them or `limitMs` passed first. */
  settled(limitMs?: number): Promise<boolean>;
  stop(): void;
}

/**
 * The log on standard output where that is no terminal and no file: under systemd it is the journal's socket, and a line written there in the daemon's one
 * thread waits for the journal (card w2-start). Queued as the file's lines are.
 */
export function queuedStdout(options: { fd?: number; bufferBytes?: number } = {}): { stream: DestinationStream; settled: (limitMs?: number) => Promise<boolean>; stop: () => void } {
  const stream = destination({ dest: options.fd ?? 1, sync: true });
  return { stream, ...queued(stream, options.bufferBytes ?? LOG_BUFFER_BYTES) };
}

/**
 * Card w2-start: from here on the stream's lines are queued and written by Node's thread pool, one write at a time; what is queued is written as the process
 * exits. This reaches into sonic-boom (`sync`, `maxLength`, `_len`, `_writing`): test/log-rotation.test.ts checks each by what the log then does.
 */
function queued(stream: ReturnType<typeof destination>, bufferBytes: number): { settled: (limitMs?: number) => Promise<boolean>; stop: () => void } {
  const inner = stream as unknown as { sync: boolean; maxLength: number; _len: number; _writing: boolean };
  inner.sync = false;
  inner.maxLength = bufferBytes;
  let dropped = 0;
  let failing = false;
  stream.on("drop", () => void (dropped += 1));
  // A full or failing drive: the lines stay queued, the next one tries again, and the daemon goes on.
  stream.on("error", () => void (failing = true));
  stream.on("write", () => void (failing = false));
  stream.on("drain", () => {
    if (dropped === 0) return;
    const count = dropped;
    dropped = 0;
    stream.write(`${JSON.stringify({ level: 40, time: new Date().toISOString(), name: "onebrowser", dropped: count, msg: "log lines dropped while the drive took none" })}\n`);
  });
  const onExit = () => {
    try {
      stream.flushSync();
    } catch {
      /* refused: nothing more to do on the way out */
    }
  };
  process.on("exit", onExit);
  return {
    settled: (limitMs = SETTLE_LIMIT_MS) =>
      new Promise((done) => {
        const until = performance.now() + limitMs;
        const wait = () => {
          if (inner._len === 0 && !inner._writing) done(true);
          else if (failing || performance.now() >= until) done(false);
          else setTimeout(wait, 5);
        };
        wait();
      }),
    stop() {
      process.off("exit", onExit);
      onExit();
    },
  };
}

/**
 * The daemon's own log file, reopened when it is rotated.
 *
 * Until 29 September 2026 the daemon logged to stdout and launchd pointed
 * stdout at `daemon.log`. newsyslog rotates that file at 5 MB — renames it,
 * compresses it, deletes the original — and sends nobody a signal, because its
 * entry names no pid file. So at 18:30 that day the daemon's stdout became a
 * deleted file: every line after it went somewhere no one could read, 217 MB of
 * it by the time it was noticed, including a config reload's rejection.
 *
 * So the daemon opens the file itself, and every `ROTATION_CHECK_MS` compares
 * the inode the path names with the inode it is writing; when they differ, or
 * the path is gone, it reopens — which creates the file afresh if newsyslog has
 * not. `SIGHUP` reopens too, for the day newsyslog's entry gains a pid file.
 * At most one check interval of lines can land in the rotated file, which
 * newsyslog has already compressed; that is the price of not needing root.
 *
 * Card w2-start: no line waits for the drive in the daemon's one thread. A write took seconds on a mini deep in swap, the loop stood in it, and every
 * hold ran out. Lines are queued and written by Node's thread pool, one write at a time. What is queued is written as the process exits, by a stop or by
 * an error nobody caught. What dies with the process is what was queued when it is killed outright (SIGKILL, a native crash, the machine going down):
 * nothing or a line or two while the drive keeps up, up to `LOG_BUFFER_BYTES` after a long stall.
 *
 * Nobody turns the log over on a computer where only the download was installed (newsyslog's entry needs an administrator), so the same look puts it aside
 * itself past `LOG_MAX`.
 */
export function rotatingLogFile(path: string, options: { checkMs?: number; bufferBytes?: number; maxBytes?: number } = {}): RotatingLog {
  const max = options.maxBytes ?? LOG_MAX;
  // At the start too: a daemon that ends within seconds, again and again, never comes to a look.
  putAside(path, max);
  // Opened here and now (`sync`), so that no line finds the file not yet open; from then on every write and reopening is the thread pool's.
  const stream = destination({ dest: path, append: true, sync: true, mkdir: true });
  const queue = queued(stream, options.bufferBytes ?? LOG_BUFFER_BYTES);
  const writing = (): Promise<number | null> => new Promise((done) => fstat((stream as unknown as { fd: number }).fd, (error, found) => done(error ? null : found.ino)));
  // One look at a time, its two questions one after the other: on a stalled drive they never take more than one of the pool's threads.
  let looking: Promise<boolean> | null = null;
  const look = async (): Promise<boolean> => {
    const named = await stat(path).catch(() => null);
    if (named !== null && named.ino === (await writing())) {
      if (named.size <= max) return false;
      // Its own file, grown too large: what is being written still lands in it, what is queued in the new one.
      if (!(await rename(path, `${path}.old`).then(() => true, () => false))) return false;
    }
    stream.reopen();
    return true;
  };
  const check = (): Promise<boolean> => (looking ??= look().finally(() => void (looking = null)));
  const timer = setInterval(() => void check().catch(() => undefined), options.checkMs ?? ROTATION_CHECK_MS);
  timer.unref();
  const onHup = () => stream.reopen();
  process.on("SIGHUP", onHup);
  return {
    stream,
    check,
    settled: queue.settled,
    stop() {
      clearInterval(timer);
      process.off("SIGHUP", onHup);
      queue.stop();
    },
  };
}
