/**
 * Card R1g: the file safe-restart leaves for the daemon's stop to find, and how long it is believed.
 */
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearRestartMark, restartMarkFile, RESTART_MARK_FRESH_MS, takeRestartMark } from "../src/holds/restart-mark.ts";

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "restart-mark-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("the restart mark", () => {
  it("is found once, believed when fresh, and removed", () => {
    const file = restartMarkFile(dir);
    expect(file).toBe(join(dir, "restarting"));
    writeFileSync(file, "1\n");
    expect(takeRestartMark(file)).toBe(true);
    expect(existsSync(file)).toBe(false);
    expect(takeRestartMark(file)).toBe(false);
  });

  it("is not believed when older than two minutes, and is removed all the same", () => {
    const file = restartMarkFile(dir);
    writeFileSync(file, "1\n");
    const old = new Date(Date.now() - RESTART_MARK_FRESH_MS - 5000);
    utimesSync(file, old, old);
    expect(takeRestartMark(file)).toBe(false);
    expect(existsSync(file)).toBe(false);
  });

  it("is cleared at a start, and there being none is no error", () => {
    const file = restartMarkFile(dir);
    writeFileSync(file, "1\n");
    clearRestartMark(file);
    expect(existsSync(file)).toBe(false);
    expect(() => clearRestartMark(file)).not.toThrow();
  });
});
