/**
 * The drive step list's own rules, registration-time; the steps themselves run
 * against a real wizard in engine-drive.e2e.test.ts.
 */
import { describe, expect, it } from "vitest";
import { registerEngine, stepProblem, type DriveStep, type EngineRecipe } from "../src/engines/index.ts";

const base = {
  engine: "x",
  profile: "anon",
  describe: "x",
  cadence: { minGapMs: 0, jitterMs: 0, perHour: 1, perDay: 1 },
  url: () => "https://example.test/",
  parser: "(() => ({ sawContainer: false, results: [], candidates: 0 }))()",
};

describe("a step", () => {
  it("is exactly one action", () => {
    expect(stepProblem({ select: "#a", value: "x" })).toBeNull();
    expect(stepProblem({ select: "#a", param: "county" })).toBeNull();
    expect(stepProblem({ fill: "#b", param: "street" })).toBeNull();
    expect(stepProblem({ click: "#c", waitFor: "postback" })).toBeNull();
    expect(stepProblem({ click: "#c", fill: "#b", param: "x" } as unknown as DriveStep)).toMatch(/exactly one/);
    expect(stepProblem({} as unknown as DriveStep)).toMatch(/exactly one/);
  });

  it("selects by a fixed value or a param, not both and not neither", () => {
    expect(stepProblem({ select: "#a", value: "x", param: "y" } as unknown as DriveStep)).toMatch(/exactly one of a fixed value/);
    expect(stepProblem({ select: "#a" } as unknown as DriveStep)).toMatch(/exactly one of a fixed value/);
  });

  /** A fixed value typed into a box would be a caller-independent query baked into a recipe; a fill always carries a param. */
  it("fills only from a param", () => {
    expect(stepProblem({ fill: "#b", value: "x" } as unknown as DriveStep)).toMatch(/from a param/);
  });

  it("waits for a response only by an https address prefix", () => {
    expect(stepProblem({ click: "#go", response: "https://api.example.test/search/" })).toBeNull();
    expect(stepProblem({ click: "#go", response: "http://api.example.test/" })).toMatch(/https URL prefix/);
    expect(stepProblem({ click: "#go", response: 3 } as unknown as DriveStep)).toMatch(/https URL prefix/);
  });

  /** The same rule for a choice: the recipe fixes where, the caller supplies only which. */
  it("chooses only by a param", () => {
    expect(stepProblem({ choose: ".menu .item", param: "place" })).toBeNull();
    expect(stepProblem({ choose: ".menu .item", value: "Virginia" } as unknown as DriveStep)).toMatch(/chooses by a param/);
    expect(stepProblem({ choose: ".menu .item", click: "#x", param: "p" } as unknown as DriveStep)).toMatch(/exactly one/);
  });
});

describe("registering a drive", () => {
  it("refuses more than one form of drive, and an empty step list", () => {
    expect(() =>
      registerEngine({ ...base, id: "two", drive: { input: "#q", steps: [{ click: "#go" }], submit: "enter" } } as EngineRecipe),
    ).toThrow(/exactly one of "input", "fields" and "steps"/);
    expect(() => registerEngine({ ...base, id: "empty", drive: { steps: [], submit: "enter" } } as EngineRecipe)).toThrow(
      /steps are empty/,
    );
  });

  it("names the step that is wrong", () => {
    expect(() =>
      registerEngine({
        ...base,
        id: "bad",
        drive: { steps: [{ click: "#go" }, { fill: "#b" } as unknown as DriveStep], submit: "enter" },
      } as EngineRecipe),
    ).toThrow(/drive step 2 fills from a param/);
  });
});
