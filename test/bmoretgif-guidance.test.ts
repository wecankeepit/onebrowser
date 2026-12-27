import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Ask } from "../src/bmoretgif/collate.ts";
import { DISTIL_SCHEMA, distilNotes, editLine, examplesFrom, guidanceLines, MAX_NOTE_CHARS, notesFor } from "../src/bmoretgif/guidance.ts";
import { Store } from "../src/store/index.ts";

let dir: string;
let store: Store;
const FRIDAY = "2026-10-23";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bmoretgif-guidance-"));
  store = new Store(join(dir, "registry.sqlite"));
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const promptEdit = (before: string, after: string, prompt = "shorter") =>
  store.addBmoretgifEdit({ happening_id: null, friday: FRIDAY, card_key: `2026-10-23-card-${before.length}`, kind: "prompt", prompt, material_hash: "h", before: { blurb: before }, after: { blurb: after } });

describe("the owner's edits as guidance (plan 589b9a4, items 8 and 9)", () => {
  it("distils the edits and the notes now into each stage's notes it answers for, each resting on an edit shown", async () => {
    const shorter = promptEdit("A long description of a show of prints.", "Prints by six artists.");
    const excluded = store.addBmoretgifEdit({ happening_id: null, friday: FRIDAY, card_key: "2026-10-23-trivia", kind: "exclude", before: { excluded: false }, after: { excluded: true } });
    const kept = store.replaceBmoretgifNotes("sections", [{ text: "Festivals are one-weekend.", from_edits: [] }]);
    store.replaceBmoretgifNotes("description", [{ text: "Old note.", from_edits: [shorter] }]);
    const calls: { system: string; user: string; schema: object }[] = [];
    const ask: Ask = async (call) => {
      calls.push(call);
      return {
        stages: [
          {
            stage: "description",
            notes: [
              { text: "Keep descriptions under three sentences.", from: [shorter] },
              { text: "x".repeat(MAX_NOTE_CHARS + 1), from: [shorter] },
              { text: "Rests on nothing shown.", from: [999] },
            ],
          },
          { stage: "inclusion", notes: [{ text: "Bar trivia nights are standing.", from: [excluded] }] },
          { stage: "nowhere", notes: [{ text: "No stage.", from: [shorter] }] },
        ],
      };
    };
    const outcome = await distilNotes({ store, ask });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.schema).toBe(DISTIL_SCHEMA);
    expect(calls[0]!.user).toContain(`Edit ${shorter} (prompt), the owner wrote "shorter": blurb: "A long description of a show of prints." → "Prints by six artists."`);
    expect(calls[0]!.user).toContain(`Edit ${excluded} (exclude): excluded: false → true`);
    expect(calls[0]!.user).toContain("description: Old note.");
    expect(outcome.dropped).toBe(2);
    expect(Object.keys(outcome.replaced).sort()).toEqual(["description", "inclusion"]);
    expect(store.bmoretgifNotes("description").map((n) => [n.text, n.from_edits])).toEqual([["Keep descriptions under three sentences.", [shorter]]]);
    expect(store.bmoretgifNotes("inclusion").map((n) => n.text)).toEqual(["Bar trivia nights are standing."]);
    // A stage it did not answer for keeps its notes.
    expect(store.bmoretgifNotes("sections").map((n) => n.id)).toEqual(kept);
  });

  it("makes no call with no edits, and keeps every note when the call fails or answers nothing", async () => {
    let called = 0;
    const counting: Ask = async () => (called++, { stages: [] });
    expect(await distilNotes({ store, ask: counting })).toEqual({ replaced: {}, dropped: 0 });
    expect(called).toBe(0);
    promptEdit("Before words.", "After.");
    store.replaceBmoretgifNotes("image", [{ text: "Prefer the poster.", from_edits: [] }]);
    expect((await distilNotes({ store, ask: async () => Promise.reject(new Error("down")) })).failed).toBe("down");
    expect((await distilNotes({ store, ask: async () => ({}) })).failed).toBe("the model gave no stages");
    expect(store.bmoretgifNotes("image").map((n) => n.text)).toEqual(["Prefer the poster."]);
  });

  it("shows a description's corrections as examples, and the notes and examples as a prompt's closing lines", () => {
    promptEdit("One.", "One.");
    promptEdit("Before words here.", "After.", "cut it");
    const pairs = store.bmoretgifEditPairs({ kind: "prompt", limit: 3 });
    expect(examplesFrom(pairs)).toEqual(['Before: "Before words here." — the owner: "cut it" — after: "After."']);
    expect(guidanceLines(["Short."], examplesFrom(pairs))).toEqual([
      "The owner's standing guidance, under the rules above:",
      "- Short.",
      "The owner's recent corrections, as examples of what they want:",
      '- Before: "Before words here." — the owner: "cut it" — after: "After."',
    ]);
    expect(guidanceLines([], [])).toEqual([]);
    store.replaceBmoretgifNotes("image", [{ text: "Prefer the poster.", from_edits: [] }]);
    expect(notesFor(store.bmoretgifNotes(), "image")).toEqual(["Prefer the poster."]);
    expect(notesFor(store.bmoretgifNotes(), "description")).toEqual([]);
    expect(editLine({ ...store.bmoretgifEdit(pairs[0]!.id)!, sponsor_host: "gallery.test" })).toContain("(prompt, gallery.test)");
  });
});
