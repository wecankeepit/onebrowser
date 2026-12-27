/**
 * What a drive types, and where — the unit half of `drive.fields`; the other
 * half runs a real form in engine-drive.e2e.test.ts.
 */
import { describe, expect, it } from "vitest";
import { driveBoxes } from "../src/consumers/googlong/fetch.ts";
import { registerEngine, type EngineRecipe } from "../src/engines/index.ts";

const request = (params: Record<string, string>, q = "") => ({ q, page: 1, params });

describe("driveBoxes", () => {
  it("keeps the single box as it was: the query, through queryFor", () => {
    const recipe = { drive: { input: "#q", submit: "enter" }, queryFor: () => '"exact phrase"' };
    expect(driveBoxes(recipe, request({}, "exact phrase"))).toEqual([{ selector: "#q", value: '"exact phrase"' }]);
  });

  it("puts each named param in its own box, in the recipe's order", () => {
    const recipe = { drive: { fields: { "#first": "first", "#last": "last" }, submit: "#go" } };
    expect(driveBoxes(recipe, request({ last: "Scalia", first: "Antonin" }))).toEqual([
      { selector: "#first", value: "Antonin" },
      { selector: "#last", value: "Scalia" },
    ]);
  });

  it("leaves a box empty when the caller did not send its param", () => {
    const recipe = { drive: { fields: { "#first": "first", "#last": "last", "#state": "place" }, submit: "#go" } };
    expect(driveBoxes(recipe, request({ first: "A", last: "B" })).map((b) => b.selector)).toEqual(["#first", "#last"]);
  });

  it("types nothing for a recipe with no drive", () => {
    expect(driveBoxes({}, request({ first: "A" }))).toEqual([]);
  });
});

describe("registering a drive", () => {
  const base = {
    engine: "x",
    profile: "anon",
    describe: "x",
    cadence: { minGapMs: 0, jitterMs: 0, perHour: 1, perDay: 1 },
    url: () => "https://example.test/",
    parser: "(() => ({ sawContainer: false, results: [], candidates: 0 }))()",
  };

  it("refuses both input and fields, and neither", () => {
    expect(() =>
      registerEngine({ ...base, id: "both", drive: { input: "#q", fields: { "#a": "a" }, submit: "enter" } } as EngineRecipe),
    ).toThrow(/exactly one/);
    expect(() => registerEngine({ ...base, id: "neither", drive: { submit: "enter" } } as EngineRecipe)).toThrow(
      /exactly one/,
    );
  });
});
