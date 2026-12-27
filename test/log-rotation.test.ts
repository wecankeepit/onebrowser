/**
 * The daemon's log follows newsyslog's rotation, and a rejected config reload
 * reaches the store.
 *
 * On 29 September 2026 newsyslog renamed `daemon.log` away, compressed it and
 * deleted it, signalling nobody; the daemon's stdout went on writing to the
 * deleted file — 217 MB of log nobody could read, a config rejection among it.
 * These tests do to a file what newsyslog does and watch where the next line
 * lands.
 */
import { pbkdf2 } from "node:crypto";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createLogger, queuedStdout, rotatingLogFile, type RotatingLog } from "../src/logging.ts";
import { LOG_MAX, putAside } from "../src/log-size.ts";
import { configRejection } from "../src/config/errors.ts";

const dirs: string[] = [];
const logs: RotatingLog[] = [];
afterEach(() => {
  for (const log of logs.splice(0)) log.stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "onebrowser-log-"));
  dirs.push(dir);
  const path = join(dir, "daemon.log");
  // A check interval no test waits for: each test calls check() itself.
  const log = rotatingLogFile(path, { checkMs: 3_600_000 });
  logs.push(log);
  const logger = createLogger({ destination: log.stream });
  return { dir, path, log, logger };
}

describe("following newsyslog's rotation", () => {
  it("does nothing while the path still names the file it writes", async () => {
    const { path, log, logger } = setup();
    logger.info("first");
    await log.settled();
    expect(await log.check()).toBe(false);
    expect(readFileSync(path, "utf8")).toContain('"msg":"first"');
  });

  it("writes to a fresh file after the old one is renamed away and replaced", async () => {
    const { path, log, logger } = setup();
    logger.info("before");
    await log.settled();
    // newsyslog: rename, then create the new file with its own first line.
    renameSync(path, `${path}.0`);
    writeFileSync(path, "logfile turned over due to size>5120K\n");

    expect(await log.check()).toBe(true);
    logger.info("after");
    await log.settled();

    expect(readFileSync(`${path}.0`, "utf8")).toContain('"msg":"before"');
    expect(readFileSync(`${path}.0`, "utf8")).not.toContain('"msg":"after"');
    const fresh = readFileSync(path, "utf8");
    expect(fresh).toContain("logfile turned over");
    expect(fresh).toContain('"msg":"after"');
  });

  it("makes the file again when the old one was moved and nothing replaced it", async () => {
    const { path, log, logger } = setup();
    logger.info("before");
    await log.settled();
    renameSync(path, `${path}.0`);
    expect(existsSync(path)).toBe(false);

    expect(await log.check()).toBe(true);
    logger.info("after");
    await log.settled();
    expect(readFileSync(path, "utf8")).toContain('"msg":"after"');
  });

  it("reopens on SIGHUP, for a newsyslog entry that one day names a pid file", async () => {
    const { path, log, logger } = setup();
    renameSync(path, `${path}.0`);
    process.emit("SIGHUP", "SIGHUP");
    logger.info("after the signal");
    await log.settled();
    expect(readFileSync(path, "utf8")).toContain('"msg":"after the signal"');
  });
});

describe("a log nobody else turns over", () => {
  const small = (dir: string) => {
    const path = join(dir, "daemon.log");
    const log = rotatingLogFile(path, { checkMs: 3_600_000, maxBytes: 400 });
    logs.push(log);
    return { path, log, logger: createLogger({ destination: log.stream }) };
  };

  it("is put aside past its size, over the one before, and no line is lost", async () => {
    const { path, log, logger } = small(setup().dir);
    for (const round of ["one", "two", "three"]) {
      logger.info(`${round}: ${"x".repeat(400)}`);
      await log.settled();
      // Still queued as the file is moved: in one of the two, never nowhere.
      logger.info(`after ${round}`);
      expect(await log.check()).toBe(true);
      await log.settled();
      const both = readFileSync(`${path}.old`, "utf8") + readFileSync(path, "utf8");
      expect(both).toContain(`"msg":"${round}: `);
      expect(both).toContain(`"msg":"after ${round}"`);
      expect(await log.check()).toBe(false);
    }
    expect(readFileSync(`${path}.old`, "utf8")).not.toContain('"msg":"one: ');
    expect(readdirSync(dirname(path)).sort()).toEqual(["daemon.log", "daemon.log.old"]);
  });

  it("is put aside at a start too, which is all a daemon that ends at once ever comes to", () => {
    const { dir } = setup();
    const path = join(dir, "daemon.log");
    writeFileSync(path, "x".repeat(401));
    small(dir);
    expect([statSync(`${path}.old`).size, statSync(path).size]).toEqual([401, 0]);
  });

  it("goes on in the file it has where it can't be moved", async () => {
    const { path, log, logger } = small(setup().dir);
    mkdirSync(`${path}.old`);
    logger.info("y".repeat(400));
    await log.settled();
    expect(await log.check()).toBe(false);
    logger.info("still here");
    await log.settled();
    expect(readFileSync(path, "utf8")).toContain('"msg":"still here"');
    expect(() => putAside(path, 1)).not.toThrow();
    expect(() => putAside(join(path, "none"), 1)).not.toThrow();
  });

  it("is larger than what newsyslog turns over where that is set up, so that one comes first", () => {
    const entry = readFileSync(new URL("../scripts/install.sh", import.meta.url), "utf8");
    const kilobytes = Number(/daemon\.log\s.*staff 644\s+7\s+(\d+)/.exec(entry)![1]);
    expect(LOG_MAX).toBeGreaterThan(kilobytes * 1024 * 2);
  });

  it("the daemon looks at its error log as it starts, before it reads its settings", () => {
    const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
    expect(main.indexOf("putAside(DAEMON_ERROR_LOG)")).toBeGreaterThan(0);
    expect(main.indexOf("putAside(DAEMON_ERROR_LOG)")).toBeLessThan(main.indexOf("await configStore.load"));
  });
});

describe("a drive that takes its time (card w2-start)", () => {
  it("does not write a line in the caller's own turn: with the thread pool busy it waits there, and is in the file once the write is done", async () => {
    const { path, log, logger } = setup();
    // The stand-in for a slow drive: every thread the write could run on is taken first.
    const busy = Array.from({ length: 16 }, () => new Promise((done) => pbkdf2("p", "s", 50_000, 64, "sha512", done)));
    logger.info("queued");
    expect(readFileSync(path, "utf8")).toBe("");
    // The wait for it has an end, and says it gave up.
    expect(await log.settled(10)).toBe(false);
    await Promise.all(busy);
    expect(await log.settled()).toBe(true);
    expect(readFileSync(path, "utf8")).toContain('"msg":"queued"');
  });

  it("queues the lines of an output that is no terminal the same way (the journal's)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "onebrowser-log-"));
    dirs.push(dir);
    const path = join(dir, "out");
    const fd = openSync(path, "a");
    const out = queuedStdout({ fd });
    const busy = Array.from({ length: 16 }, () => new Promise((done) => pbkdf2("p", "s", 50_000, 64, "sha512", done)));
    createLogger({ destination: out.stream }).info("queued");
    expect(readFileSync(path, "utf8")).toBe("");
    await Promise.all(busy);
    expect(await out.settled()).toBe(true);
    expect(readFileSync(path, "utf8")).toContain('"msg":"queued"');
    out.stop();
    closeSync(fd);
  });

  it("drops what is past the buffer, and says how many", async () => {
    const dir = mkdtempSync(join(tmpdir(), "onebrowser-log-"));
    dirs.push(dir);
    const path = join(dir, "daemon.log");
    const log = rotatingLogFile(path, { checkMs: 3_600_000, bufferBytes: 1000 });
    logs.push(log);
    const logger = createLogger({ destination: log.stream });
    for (let n = 0; n < 50; n++) logger.info(`line ${n}`);
    await log.settled();
    const lines = readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { msg: string; dropped?: number });
    const said = lines.find((line) => line.dropped !== undefined)!;
    expect(said.dropped).toBeGreaterThan(0);
    expect(lines.length - 1 + said.dropped!).toBe(50);
  });
});

describe("a rejected config reload, as a store event", () => {
  it("names each problem by path, one per line", () => {
    const message = configRejection([
      { path: "profiles[3].cdp_port", message: "already used by anon" },
      { path: "", message: "there must be exactly one anon profile" },
    ]);
    expect(message).toBe(
      "config reload rejected, keeping the previous one:\n" +
        "profiles[3].cdp_port: already used by anon\n" +
        "there must be exactly one anon profile",
    );
  });

  it("caps a long list and says how many it left out", () => {
    const problems = Array.from({ length: 12 }, (_, i) => ({ path: `profiles[${i}]`, message: "bad" }));
    const message = configRejection(problems);
    expect(message.split("\n")).toHaveLength(1 + 8 + 1);
    expect(message).toContain("…and 4 more");
  });

  it("is recorded by the daemon where the dashboard reads it, beside the log line", () => {
    const main = readFileSync("src/main.ts", "utf8");
    const handler = main.slice(main.indexOf('configStore.on("error"'), main.indexOf("configStore.watchFile()"));
    expect(handler).toContain('type: "config.rejected"');
    expect(handler).toContain("configRejection(error.problems)");
    expect(main).toMatch(/stdoutIsFile \? createLogger\(\{ destination: rotatingLogFile\(DAEMON_LOG\)\.stream \}\)/);
  });
});
