import { describe, expect, it } from "vitest";
import { DurationParseError, isDuration, parseDuration } from "../src/config/duration.ts";

describe("parseDuration", () => {
  it("parses each unit", () => {
    expect(parseDuration("500ms")).toBe(500);
    expect(parseDuration("30s")).toBe(30_000);
    expect(parseDuration("90m")).toBe(5_400_000);
    expect(parseDuration("4h")).toBe(14_400_000);
    expect(parseDuration("7d")).toBe(604_800_000);
  });

  it("tolerates surrounding whitespace", () => {
    expect(parseDuration("  3d ")).toBe(259_200_000);
  });

  it("rejects a bare number, an unknown unit, and zero", () => {
    for (const bad of ["7", "7w", "d", "", "1.5h", "-3d", "0d"]) {
      expect(() => parseDuration(bad), bad).toThrow(DurationParseError);
    }
  });

  it("explains the accepted format", () => {
    expect(() => parseDuration("7w")).toThrow(/ms, s, m, h, or d/);
  });

  it("isDuration mirrors parseDuration", () => {
    expect(isDuration("3d")).toBe(true);
    expect(isDuration("3weeks")).toBe(false);
  });
});
