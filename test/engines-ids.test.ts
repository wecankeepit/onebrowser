/**
 * Card v2: the engine ids written out for the config's check are the registry's, exactly. A recipe added without its
 * id in src/engines/ids.ts, or an id there with no recipe, fails here.
 */
import { describe, expect, it } from "vitest";
import { ENGINE_CADENCES, ENGINE_IDS, engineFor, engineIds, loadEngines } from "../src/engines/index.ts";

describe("ENGINE_IDS", () => {
  it("is the registry's list once every recipe has loaded, no more and no fewer", async () => {
    await loadEngines();
    expect([...ENGINE_IDS].sort()).toEqual(engineIds());
  });

  it("holds each recipe's own cadence as written in ids.ts (card L1b), no more and no fewer", async () => {
    await loadEngines();
    expect(Object.keys(ENGINE_CADENCES).sort()).toEqual(engineIds());
    for (const id of engineIds()) expect(ENGINE_CADENCES[id]).toEqual(engineFor(id)!.cadence);
  });
});
