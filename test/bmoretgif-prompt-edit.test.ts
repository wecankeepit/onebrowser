import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cardBudget } from "../src/bmoretgif/card.ts";
import type { Ask } from "../src/bmoretgif/collate.ts";
import type { CardMaterial } from "../src/bmoretgif/edits.ts";
import { BmoretgifFiles } from "../src/bmoretgif/files.ts";
import type { IssueCandidate, IssueHappening } from "../src/bmoretgif/issue.ts";
import { applyCardPrompt, CARD_PROMPT_SCHEMA, type CardPromptDeps } from "../src/bmoretgif/prompt-edit.ts";
import type { Crop } from "../src/bmoretgif/reencode.ts";

let dir: string;
let files: BmoretgifFiles;
let card: IssueHappening;
let material: CardMaterial;
let calls: { system: string; user: string; schema: object; images: number }[];
let crops: (Crop | undefined)[];

const FRIDAY = "2026-10-23";
const picture = (name: string, width: number, height: number, from: IssueCandidate["from"], source: string): IssueCandidate => {
  const path = join(dir, `${name}.jpg`);
  writeFileSync(path, name);
  return { path, width, height, from, source };
};

/** The re-encoder: what it was given, and the crop's proportions. */
const reencode = async (bytes: Buffer, _type: string, maxSide: number, _quality?: number, crop?: Crop) => {
  crops.push(crop);
  const height = crop ? Math.round((750 * crop.h) / crop.w) : 750;
  return { base64: Buffer.from(`${maxSide} ${crop ? JSON.stringify(crop) : "whole"} ${bytes.toString()}`).toString("base64"), width: 1000, height };
};

const deps = (answer: unknown, extra: Partial<CardPromptDeps> = {}): CardPromptDeps => ({
  ask: (async (call) => {
    calls.push({ system: call.system, user: call.user, schema: call.schema, images: call.images?.length ?? 0 });
    if (answer instanceof Error) throw answer;
    return answer;
  }) as Ask,
  reencode: reencode as never,
  files,
  friday: FRIDAY,
  ...extra,
});

const ANSWER = { refused: null, description: "Six printmakers open a show.", primary: 1, tickets: 2, picture: 0, crop: null, pictureEdit: null };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bmoretgif-prompt-"));
  files = new BmoretgifFiles(dir);
  calls = [];
  crops = [];
  const printed = picture("printed", 1000, 750, "primary", "primary");
  const poster = picture("poster", 1000, 1400, "primary", "primary");
  const flyer = picture("flyer", 1000, 500, "secondary", "bmoreart");
  card = {
    id: "2026-10-23-opening",
    registryId: 4,
    title: "Opening",
    start: "2026-10-23T18:00",
    dayLabel: "Fri 6p",
    venue: "Gallery",
    mapUrl: "https://maps.test/g",
    primaryUrl: "https://bmoreart.test/e/opening",
    row1: [
      { label: "bmoreart.test", url: "https://bmoreart.test/e/opening", kind: "primary" },
      { label: "Gallery", url: "https://maps.test/g", kind: "place" },
      { label: "youtube", url: "https://www.youtube.com/watch?v=aaaaaaaaaaa", kind: "trailer" },
    ],
    secondary: [],
    image: { path: printed.path, width: 1000, height: 750, from: "primary", source: "primary" },
    candidates: [poster, flyer],
    blurb: "Come for the opening of a show of prints by six local artists, with music.",
    sources: ["bmoreart"],
    section: "one-weekend",
  };
  material = { title: "Opening", texts: ["Six printmakers open a show of large prints."], where: "Venue as listed: Gallery", links: ["https://gallery.test/opening", "https://tickets.test/opening", "https://bmoreart.test/e/opening"], candidates: [poster, flyer] };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("a card's prompt, applied (plans 63f5e3c, 9e332f5)", () => {
  it("asks once with the card, its numbered links and pictures, and the instruction, and keeps what the answer changes", async () => {
    const { after, conflict, notes } = await applyCardPrompt(card, material, "shorter, and the gallery's own page", deps(ANSWER, { guidance: ["Lead with the artists."] }));
    expect(conflict).toBeUndefined();
    expect(notes).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.schema).toBe(CARD_PROMPT_SCHEMA);
    // The picture printed now and both candidates, as thumbnails.
    expect(calls[0]!.images).toBe(3);
    expect(calls[0]!.user).toContain("1. https://gallery.test/opening");
    expect(calls[0]!.user).toContain("its page link 3; tickets none; picture 0, 1000×750");
    expect(calls[0]!.user).toContain("2. 1000×500, from the curator bmoreart");
    expect(calls[0]!.user).toMatch(/The owner's instruction: shorter, and the gallery's own page$/);
    expect(calls[0]!.system).toContain(`at most ${cardBudget({ width: 1000, height: 750 }).descriptionChars} characters`);
    expect(calls[0]!.system).toContain("- Lead with the artists.");
    expect(after).toEqual({
      blurb: "Six printmakers open a show.",
      image: card.image,
      section: "one-weekend",
      links: [
        { label: "gallery.test", url: "https://gallery.test/opening", kind: "primary" },
        { label: "tickets.test", url: "https://tickets.test/opening", kind: "tickets" },
        // Its trailer and its place kept, as they were (plan 289b728), in plan d14be3c's order.
        { label: "youtube", url: "https://www.youtube.com/watch?v=aaaaaaaaaaa", kind: "trailer" },
        { label: "Gallery", url: "https://maps.test/g", kind: "place" },
      ],
      primary: "https://gallery.test/opening",
      excluded: false,
    });
    // The picture printed now, unchanged, is never re-encoded beyond its thumbnail.
    expect(crops).toEqual([undefined, undefined, undefined]);
  });

  it("chooses links only from the material, by number, and says when one asked for is not there", async () => {
    const { after, notes } = await applyCardPrompt(card, material, "link the venue", deps({ ...ANSWER, primary: 9, tickets: 0 }));
    expect(after).toMatchObject({ primary: null, links: [{ label: "youtube", url: "https://www.youtube.com/watch?v=aaaaaaaaaaa", kind: "trailer" }, { label: "Gallery", url: "https://maps.test/g", kind: "place" }] });
    expect(notes).toEqual(["its page's link was not one found for it, so none is printed"]);
  });

  it("answers a refusal, or a call that failed, as a conflict with no fields", async () => {
    expect(await applyCardPrompt(card, material, "say it is free", deps({ ...ANSWER, refused: "nothing says it is free" }))).toEqual({ after: null, conflict: "nothing says it is free", notes: [] });
    expect((await applyCardPrompt(card, material, "shorter", deps(new Error("down")))).conflict).toBe("the model did not answer");
    expect((await applyCardPrompt(card, material, "shorter", deps({ refused: null }))).conflict).toBe("the model did not answer");
  });

  it("prints a candidate cropped, kept under the edited pictures by its bytes, and fits the description to its room", async () => {
    const long = `${"A sentence of some length about the prints. ".repeat(40)}`.trim();
    const crop = { x: 0, y: 0.1, w: 1, h: 0.5 };
    const { after, notes } = await applyCardPrompt(card, material, "use the flyer, without the logo strip", deps({ ...ANSWER, description: long, picture: 2, crop }));
    expect(crops.at(-1)).toEqual(crop);
    expect(after!.image).toMatchObject({ width: 1000, height: 375, from: "secondary", source: "bmoreart" });
    expect(after!.image!.path).toMatch(new RegExp(`^${join(dir, FRIDAY, "edited")}/2026-10-23-opening-[0-9a-f]{12}\\.jpg$`));
    expect(readFileSync(after!.image!.path, "utf8")).toBe(`1000 ${JSON.stringify(crop)} flyer`);
    const room = cardBudget({ width: 1000, height: 375 }).descriptionChars;
    expect(after!.blurb.length).toBeLessThanOrEqual(room);
    expect(after!.blurb.endsWith(".")).toBe(true);
    expect(notes).toEqual([`its description was cut to ${room} characters at a whole sentence`]);
  });

  it("prints no picture when asked, and keeps the one printed now for a picture not its own", async () => {
    expect((await applyCardPrompt(card, material, "no picture", deps({ ...ANSWER, picture: null }))).after!.image).toBeNull();
    const kept = await applyCardPrompt(card, material, "the other one", deps({ ...ANSWER, picture: 7 }));
    expect(kept.after!.image).toEqual(card.image);
    expect(kept.notes).toEqual(["the picture asked for is not one of its own, so the one printed now is kept"]);
    // A picture its material names but its card does not is never shown or printed.
    const stranger = picture("stranger", 1000, 750, "secondary", "beat");
    const strange = await applyCardPrompt(card, { ...material, candidates: [...material.candidates, stranger] }, "the third", deps({ ...ANSWER, picture: 3 }));
    expect(calls.at(-1)!.images).toBe(3);
    expect(calls.at(-1)!.user).not.toContain("3. 1000×750");
    expect(strange.after!.image).toEqual(card.image);
  });

  it("changes the picture through the image model only with its frame kept, and says when it was not", async () => {
    const image = (width: number, height: number) => async () => ({ mimeType: "image/png", base64: Buffer.from(`${width}x${height}`).toString("base64"), usage: { promptTokens: 1, outputTokens: 1 } });
    const asked = { ...ANSWER, pictureEdit: "remove the sponsor logos at the bottom" };
    // The re-encoder's answer is 1000×750 for an uncropped picture: the same frame.
    const same = await applyCardPrompt(card, material, "lose the logos", deps(asked, { image: image(1000, 750) }));
    expect(same.after!.image).toMatchObject({ edited: true, width: 1000, height: 750 });
    expect(same.notes).toEqual([]);
    const reframed = { ...asked, crop: { x: 0, y: 0, w: 1, h: 0.5 } };
    const other = await applyCardPrompt(card, material, "lose the logos", deps(reframed, { image: image(1000, 750) }));
    expect(other.after!.image!.edited).toBeUndefined();
    expect(other.notes).toEqual(["the image model changed the picture's frame, so its change is not kept"]);
    const unwired = await applyCardPrompt(card, material, "lose the logos", deps(asked));
    expect(unwired.notes).toEqual(["no image model is wired, so the picture is only cropped"]);
  });
});
