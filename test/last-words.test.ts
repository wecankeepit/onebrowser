/** An unhandled error still ends the process; first, one line in the log without its message. A child process of its own throws here. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { lastWords } from "../src/last-words.ts";

const at = (file: string) => JSON.stringify(pathToFileURL(resolve(file)).href);
const SECRET = "https://example.invalid/?key=QQSECRET";

function run(end: string) {
  const dir = mkdtempSync(join(tmpdir(), "last-words-"));
  const log = join(dir, "daemon.log");
  const script = `
    import { createLogger, rotatingLogFile } from ${at("src/logging.ts")};
    import { sayLastWords } from ${at("src/last-words.ts")};
    const logger = createLogger({ destination: rotatingLogFile(${JSON.stringify(log)}).stream });
    sayLastWords(logger);
    ${end}
    setTimeout(() => console.log("WENT-ON"), 500);
  `;
  const done = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 20_000 });
  const lines = readFileSync(log, "utf8").split("\n").filter(Boolean);
  rmSync(dir, { recursive: true, force: true });
  return { done, lines };
}

describe("an unhandled error", () => {
  for (const [name, end, origin] of [
    ["thrown", `setTimeout(function failing() { throw Object.assign(new TypeError(${JSON.stringify(SECRET)}), { code: "E_PROBE" }); }, 0);`, "uncaughtException"],
    ["rejected", `void (async function failing() { throw Object.assign(new TypeError(${JSON.stringify(SECRET)}), { code: "E_PROBE" }); })();`, "unhandledRejection"],
  ] as const) {
    it(`${name}: the process ends as before, after one line with name, code and frames`, () => {
      const { done, lines } = run(end);
      expect(done.status).toBe(1);
      expect(done.stdout).not.toContain("WENT-ON");
      expect(lines).toHaveLength(1);
      const line = JSON.parse(lines[0]!);
      expect(line).toMatchObject({ level: 60, error: "TypeError", code: "E_PROBE", origin });
      expect(line.frames[0]).toContain("failing");
      expect(lines[0]).not.toContain("QQSECRET");
      expect(lines[0]).not.toContain("example.invalid");
    });
  }

  it("a stop: the lines still queued are written as the process exits (card w2-start)", () => {
    const { done, lines } = run(`for (let n = 0; n < 500; n++) logger.info("line " + n); process.exit(0);`);
    expect(done.status).toBe(0);
    expect(lines.map((line) => JSON.parse(line).msg).sort()).toEqual(Array.from({ length: 500 }, (_, n) => `line ${n}`).sort());
  });

  it("says nothing of a message's lines that look like frames, or of a thrown value that is no error", () => {
    const made = new Error(`first\n    at ${SECRET}:1:2`);
    expect(JSON.stringify(lastWords(made))).not.toContain("QQSECRET");
    expect(lastWords(made).frames.length).toBeGreaterThan(0);
    expect(lastWords(SECRET)).toEqual({ error: "thrown string", code: null, frames: [] });
    expect(lastWords(Object.assign(new Error("x"), { name: SECRET, code: SECRET }))).toMatchObject({ error: "Error", code: null });
  });
});
