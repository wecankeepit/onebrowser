/**
 * The per-card prompt, M40's editable stage (plans 63f5e3c and 9e332f5): the
 * owner's words for one card ("shorter", "crop out the sponsor logos",
 * "the primary should be the theatre's page"), applied by one model call
 * given the card's whole material, and checked before it is kept.
 *
 * The model answers in numbers where it can: a link is chosen from the
 * material's numbered links, so none is ever invented; a picture from its
 * numbered candidates, or the one printed now, or none. A crop runs through
 * the re-encoder; a change to the picture beyond a crop runs through the image
 * model, and is kept only with its frame unchanged. The description is fitted
 * to the room its picture leaves (cardBudget), cut at a whole sentence if the
 * model overran it. Its result is the edit's `after`, which the route stores
 * and `editedIssue` replays (edits.ts); the model is never called again for it.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { cardBudget } from "./card.ts";
import { type Ask, type CollateDeps, rowOne, validBox } from "./collate.ts";
import { type CardFields, type CardMaterial, wholeSentences } from "./edits.ts";
import type { BmoretgifFiles } from "./files.ts";
import type { IssueHappening, IssueImage } from "./issue.ts";
import type { Crop, Reencoder } from "./reencode.ts";

const BOX = {
  type: "OBJECT",
  properties: { x: { type: "NUMBER" }, y: { type: "NUMBER" }, w: { type: "NUMBER" }, h: { type: "NUMBER" } },
  required: ["x", "y", "w", "h"],
};

export const CARD_PROMPT_SCHEMA = {
  type: "OBJECT",
  properties: {
    refused: { type: "STRING", nullable: true, description: "why the instruction cannot be followed truthfully from the material, else null" },
    description: { type: "STRING", description: "the card's description, as the instruction leaves it" },
    primary: { type: "INTEGER", nullable: true, description: "the number of the link to its own page, from the list of links; null for none" },
    tickets: { type: "INTEGER", nullable: true, description: "the number of its ticket page's link, from the list of links; null for none" },
    picture: { type: "INTEGER", nullable: true, description: "the number of the picture to print, from the list of pictures; 0 for the one printed now; null for none" },
    crop: { ...BOX, nullable: true, description: "the part of the chosen picture to print, as fractions of its width and height from its top-left corner; null for all of it" },
    pictureEdit: { type: "STRING", nullable: true, description: "only when the instruction asks to change the picture beyond a crop: that change, in words for an image model; else null" },
  },
  required: ["refused", "description", "primary", "tickets", "picture", "crop", "pictureEdit"],
};

export interface CardPromptDeps {
  ask: Ask;
  image?: CollateDeps["image"];
  reencode: Reencoder;
  files: Pick<BmoretgifFiles, "imagePath">;
  friday: string;
  /** Each stage's guidance notes and recent before-and-after pairs (plan 589b9a4, items 8 and 9): shown to the model. */
  guidance?: readonly string[];
}

export interface CardPromptResult {
  /** The card's fields as the prompt leaves them: the edit's after. Null when it was refused. */
  after: CardFields | null;
  /** Why it could not be followed: the model's own words, or a call that failed. */
  conflict?: string;
  /** What was done other than asked, for the page: a description cut, a picture change not kept. */
  notes: string[];
}

/** The prompt edit's call, as the model is shown it. */
export function cardPromptPrompt(card: IssueHappening, material: CardMaterial, prompt: string, chars: number, guidance: readonly string[] = []): { system: string; user: string } {
  const current = (url: string | null | undefined) => {
    const n = url ? material.links.indexOf(url) + 1 : 0;
    return n > 0 ? `link ${n}` : "none";
  };
  const ticket = card.row1?.find((l) => l.kind === "tickets")?.url ?? card.ticketUrl ?? null;
  return {
    system: [
      "You apply the owner's instruction to one card of a weekly guide to Baltimore's happenings, and change nothing it does not ask to change.",
      "The card prints a picture, a description, its own page's link and its ticket link. Everything on it must be true to the material below: say nothing it does not support, and choose links and pictures only from its numbered lists, by number.",
      `The description is at most ${chars} characters with the picture printed now; a shorter picture leaves more room. No dates or times in it; no stock opening ("Join…", "Experience…", "Don't miss…") and no order to the reader.`,
      "If the instruction cannot be followed truthfully from the material, say why in `refused`, and give the card as it is.",
      ...(guidance.length > 0 ? ["The owner's standing guidance:", ...guidance.map((g) => `- ${g}`)] : []),
    ].join("\n"),
    user: [
      `Happening: ${material.title}`,
      material.where,
      "",
      `The card now: description "${card.blurb}"; its page ${current(card.primaryUrl)}; tickets ${current(ticket)}; ${card.image ? `picture 0, ${card.image.width}×${card.image.height}` : "no picture"}.`,
      "",
      "Links:",
      ...material.links.map((url, i) => `${i + 1}. ${url}`),
      "",
      "Pictures (shown in this order, picture 0 first when there is one):",
      ...material.candidates.map((c, i) => `${i + 1}. ${c.width}×${c.height}, from ${c.from === "primary" ? "the happening's own page" : `the curator ${c.source}`}`),
      "",
      ...material.texts.map((text, i) => `Source ${i + 1}:\n${text}`),
      "",
      `The owner's instruction: ${prompt}`,
    ].join("\n"),
  };
}

const roomFor = (image: { width: number; height: number } | null) => cardBudget(image).descriptionChars;
const isWhole = (c: Crop) => c.x <= 0.001 && c.y <= 0.001 && c.w >= 0.999 && c.h >= 0.999;

/**
 * One card's prompt applied: its fields as the model leaves them, checked. The card's pictures are only its own: the
 * one printed now and its candidates, read from where collation kept them.
 */
export async function applyCardPrompt(card: IssueHappening, material: CardMaterial, prompt: string, deps: CardPromptDeps): Promise<CardPromptResult> {
  const notes: string[] = [];
  const pictures = (card.candidates ?? []).filter((c) => material.candidates.some((m) => m.path === c.path));
  const thumbs: { mimeType: string; base64: string }[] = [];
  for (const picture of [...(card.image ? [card.image] : []), ...pictures]) {
    const thumb = await deps.reencode(readFileSync(picture.path), "image/jpeg", 512, 0.8).catch(() => null);
    if (thumb) thumbs.push({ mimeType: "image/jpeg", base64: thumb.base64 });
  }
  let answer: Record<string, unknown> | null;
  try {
    answer = (await deps.ask({ ...cardPromptPrompt(card, { ...material, candidates: pictures }, prompt, roomFor(card.image), deps.guidance), schema: CARD_PROMPT_SCHEMA, images: thumbs })) as Record<string, unknown> | null;
  } catch {
    answer = null;
  }
  if (!answer || typeof answer.description !== "string") return { after: null, conflict: "the model did not answer", notes };
  if (typeof answer.refused === "string" && answer.refused.trim()) return { after: null, conflict: answer.refused.trim(), notes };

  // Links: by number, from the material only.
  const link = (n: unknown): string | null => (typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= material.links.length ? material.links[n - 1]! : null);
  const primary = link(answer.primary);
  const tickets = link(answer.tickets);
  if (answer.primary !== null && answer.primary !== undefined && primary === null) notes.push("its page's link was not one found for it, so none is printed");

  // The picture: the one printed now, a candidate, or none; then its crop, then any change beyond it.
  let image: IssueImage | null = card.image;
  let base: { path: string; from: IssueImage["from"]; source: string } | null = card.image;
  const n = answer.picture;
  if (n === null) image = base = null;
  else if (typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= pictures.length) base = pictures[n - 1]!;
  else if (n !== 0) notes.push("the picture asked for is not one of its own, so the one printed now is kept");
  if (base) {
    const crop = validBox(answer.crop);
    const instruction = typeof answer.pictureEdit === "string" && answer.pictureEdit.trim() ? answer.pictureEdit.trim() : null;
    const changed = base !== card.image || (crop && !isWhole(crop)) || instruction;
    if (changed) {
      const source = readFileSync(base.path);
      let made = await deps.reencode(source, "image/jpeg", 1000, 0.85, crop && !isWhole(crop) ? crop : undefined).catch(() => null);
      if (!made) return { after: null, conflict: "the picture could not be prepared", notes };
      let edited = false;
      if (instruction && !deps.image) notes.push("no image model is wired, so the picture is only cropped");
      if (instruction && deps.image) {
        const answered = await deps
          .image({ prompt: `${instruction}\nChange nothing else in the picture. Keep its frame and proportions, and invent nothing: no text, people or things that are not there.`, images: [{ mimeType: "image/jpeg", base64: made.base64 }] })
          .catch(() => null);
        const bytes = answered ? await deps.reencode(Buffer.from(answered.base64, "base64"), answered.mimeType, 1000, 0.85).catch(() => null) : null;
        edited = bytes !== null && Math.abs(bytes.width / bytes.height - made.width / made.height) <= 0.02 * (made.width / made.height);
        if (edited) made = bytes!;
        else notes.push("the image model changed the picture's frame, so its change is not kept");
      }
      // Kept under the weekend's edited pictures, named by its bytes: a re-assembly never writes over it.
      const named = createHash("sha256").update(made.base64).digest("hex").slice(0, 12);
      const path = deps.files.imagePath(deps.friday, `${card.id}-${named}`, "edited");
      writeFileSync(path, Buffer.from(made.base64, "base64"), { mode: 0o600 });
      image = { path, width: made.width, height: made.height, from: base.from, source: base.source, ...(edited ? { edited } : {}) };
    }
  }

  // The description, fitted to the room its picture leaves.
  let blurb = answer.description.replace(/\s+/g, " ").trim();
  const room = roomFor(image);
  if (blurb.length > room) {
    blurb = wholeSentences(blurb, room);
    notes.push(`its description was cut to ${room} characters at a whole sentence`);
  }
  if (!blurb) return { after: null, conflict: "no description fits the card", notes };

  // Row 1: its domains as rowOne makes them, then its trailer and its address as they were (plan d14be3c's order).
  const kept = (kind: "trailer" | "place") => (card.row1 ?? []).filter((l) => l.kind === kind);
  const links = [...rowOne(primary, tickets, null, null), ...kept("trailer"), ...kept("place")];
  return { after: { blurb, image, section: card.section, links, primary, excluded: false }, notes };
}
