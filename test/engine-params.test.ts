/**
 * A recipe's declared `params` agree with its `validate`.
 *
 * The declaration is what a ledger prints; `validate` is what a request meets.
 * Two descriptions of one thing drift, so for every recipe that declares, this
 * asks `validate` both ways: a declared key is never refused *as unknown*
 * (it may still be refused for its value, or for a partner it needs), and a
 * key nobody declared is refused. Recipes that have not declared yet are
 * listed, not failed — adoption is a later commit's to finish.
 */
import { describe, expect, it } from "vitest";
import { engineFor, engineIds, loadEngines } from "../src/engines/index.ts";

await loadEngines();

/** The refusal every recipe here writes for a key it does not know. */
const refusedAsUnknown = (message: string, key: string) =>
  message.includes(`does not take a "${key}"`) || message.includes(`does not know "${key}"`);

function refusal(validate: (p: Record<string, unknown>) => unknown, params: Record<string, unknown>): string | null {
  try {
    validate(params);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

const declared = engineIds().filter((id) => engineFor(id)!.params !== undefined);

describe("declared params", () => {
  it("are declared by at least the recipes that adopted the field", () => {
    expect(declared).toEqual(expect.arrayContaining(["google_images", "reverse_image_bing"]));
  });

  it.each(declared)("%s: every declared key is one validate knows", (id) => {
    const recipe = engineFor(id)!;
    for (const key of recipe.params!) {
      const message = refusal(recipe.validate!, { [key]: "x" });
      expect(message === null || !refusedAsUnknown(message, key), `${id} refuses its own declared "${key}": ${message}`).toBe(true);
    }
  });

  it.each(declared)("%s: a key it did not declare is refused", (id) => {
    const recipe = engineFor(id)!;
    const message = refusal(recipe.validate ?? (() => ({})), { __undeclared__: "x" });
    expect(message, `${id} accepted a key it never declared`).not.toBeNull();
  });
});
