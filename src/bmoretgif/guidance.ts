/**
 * The owner's edits as guidance, M40's editable stage (plan 589b9a4, items
 * 8 and 9; plan 7e02b60): general corrections distilled into short notes per
 * stage, and recent before-and-after pairs shown as examples, so each week's
 * draft needs fewer edits than the last.
 *
 * `distilNotes` makes one model call over the live edits and the stages' live
 * notes, and replaces each stage's notes it answers for (worker one's runner
 * calls it after a successful publish; `POST /api/bmoretgif/notes/distil` on
 * demand). The notes go into the prompts of their stage: description into
 * the description's call and the per-card prompt, image into the picture's
 * choice, inclusion into the matching and standing judgment. Sections have no
 * model call; their notes are shown on the page. Never above the goals (item
 * 11): the notes are told to the model as the owner's guidance under the
 * binding rules, which the prompts state first and collation checks after.
 */
import { BMORETGIF_NOTE_STAGES, type BmoretgifEdit, type BmoretgifNote, type BmoretgifNoteStage, type Store } from "../store/index.ts";
import type { Ask } from "./collate.ts";

/** A stage's notes at most, and a note's length: short enough to sit in every prompt of its stage. */
export const MAX_NOTES_PER_STAGE = 6;
export const MAX_NOTE_CHARS = 240;
/** The edits shown to the distilling call, the most recent first. */
export const DISTIL_EDITS = 60;
/** Before-and-after pairs shown to a description call (item 9). */
export const EXAMPLES = 3;

export const DISTIL_SCHEMA = {
  type: "OBJECT",
  properties: {
    stages: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          stage: { type: "STRING", enum: [...BMORETGIF_NOTE_STAGES] },
          notes: {
            type: "ARRAY",
            items: { type: "OBJECT", properties: { text: { type: "STRING" }, from: { type: "ARRAY", items: { type: "INTEGER" } } }, required: ["text", "from"] },
          },
        },
        required: ["stage", "notes"],
      },
    },
  },
  required: ["stages"],
};

const BINDING = "in Baltimore City; this weekend's own, not standing; admitted by a curated source; true to its sources; fitting its card";

/** One edit as the distilling call reads it: its kind, the owner's words, and what changed. */
export function editLine(edit: BmoretgifEdit & { sponsor_host?: string | null }): string {
  const before = edit.before as Record<string, unknown>;
  const after = edit.after as Record<string, unknown>;
  const changed = ["blurb", "section", "primary", "excluded"]
    .filter((field) => JSON.stringify(before[field]) !== JSON.stringify(after[field]) && after[field] !== undefined)
    .map((field) => `${field}: ${JSON.stringify(before[field] ?? null)} → ${JSON.stringify(after[field])}`);
  if (after.image !== undefined && JSON.stringify(before.image) !== JSON.stringify(after.image)) changed.push("picture changed");
  return `Edit ${edit.id} (${edit.kind}${edit.sponsor_host ? `, ${edit.sponsor_host}` : ""})${edit.prompt ? `, the owner wrote "${edit.prompt}"` : ""}${edit.control ? `, ${JSON.stringify(edit.control)}` : ""}: ${changed.join("; ") || "no field changed"}`;
}

export function distilPrompt(edits: readonly (BmoretgifEdit & { sponsor_host?: string | null })[], notes: readonly BmoretgifNote[]): { system: string; user: string } {
  return {
    system: [
      "You keep the guidance notes for the stages that draft a weekly guide to Baltimore's happenings: description (each card's words), image (the picture chosen and how it is cropped), inclusion (what is admitted, what is one happening, what is standing), and sections (one-weekend, multi-weekend, sold out).",
      "Below are the owner's recent corrections to the drafts, and each stage's notes now. Write each stage's notes afresh: the general lessons the corrections teach, each one short, specific and in the owner's sense, merged with the notes now (keep, reword or drop them).",
      `At most ${MAX_NOTES_PER_STAGE} notes a stage, each under ${MAX_NOTE_CHARS} characters, each citing in \`from\` the edit ids it rests on. A lesson one edit teaches about one happening is not a note. No note may ask for anything against the guide's rules: ${BINDING}.`,
      "Answer only for the stages whose notes should change; a stage left out keeps its notes.",
    ].join("\n"),
    user: [
      "The corrections, most recent first:",
      ...edits.map(editLine),
      "",
      "The notes now:",
      ...(notes.length > 0 ? notes.map((n) => `${n.stage}: ${n.text} (from ${n.from_edits.join(", ") || "none"})`) : ["none"]),
    ].join("\n"),
  };
}

export interface DistilOutcome {
  /** The stages replaced, with their new notes' ids. */
  replaced: Partial<Record<BmoretgifNoteStage, number[]>>;
  /** Notes dropped: too long, empty, or resting on no edit shown. */
  dropped: number;
  failed?: string;
}

export interface DistilDeps {
  store: Pick<Store, "bmoretgifEditPairs" | "bmoretgifNotes" | "replaceBmoretgifNotes">;
  ask: Ask;
}

/** One call over the live edits and notes; each stage it answers for replaced in one transaction. */
export async function distilNotes(deps: DistilDeps): Promise<DistilOutcome> {
  const edits = deps.store.bmoretgifEditPairs({ limit: DISTIL_EDITS });
  const notes = deps.store.bmoretgifNotes();
  if (edits.length === 0) return { replaced: {}, dropped: 0 };
  let answer: unknown;
  try {
    answer = await deps.ask({ ...distilPrompt(edits, notes), schema: DISTIL_SCHEMA });
  } catch (error) {
    return { replaced: {}, dropped: 0, failed: (error as Error).message };
  }
  const known = new Set([...edits.map((e) => e.id), ...notes.flatMap((n) => n.from_edits)]);
  const stages = (answer as { stages?: unknown } | null)?.stages;
  if (!Array.isArray(stages)) return { replaced: {}, dropped: 0, failed: "the model gave no stages" };
  const out: DistilOutcome = { replaced: {}, dropped: 0 };
  const seen = new Set<BmoretgifNoteStage>();
  for (const raw of stages) {
    const item = (raw ?? {}) as { stage?: unknown; notes?: unknown };
    if (!(BMORETGIF_NOTE_STAGES as readonly unknown[]).includes(item.stage) || seen.has(item.stage as BmoretgifNoteStage)) continue;
    const stage = item.stage as BmoretgifNoteStage;
    seen.add(stage);
    const kept: { text: string; from_edits: number[] }[] = [];
    for (const n of Array.isArray(item.notes) ? item.notes : []) {
      const note = (n ?? {}) as { text?: unknown; from?: unknown };
      const text = typeof note.text === "string" ? note.text.replace(/\s+/g, " ").trim() : "";
      const from = (Array.isArray(note.from) ? note.from : []).filter((id): id is number => typeof id === "number" && known.has(id));
      if (!text || text.length > MAX_NOTE_CHARS || from.length === 0 || kept.length >= MAX_NOTES_PER_STAGE) {
        out.dropped++;
        continue;
      }
      kept.push({ text, from_edits: [...new Set(from)] });
    }
    out.replaced[stage] = deps.store.replaceBmoretgifNotes(stage, kept);
  }
  return out;
}

/** A stage's live notes, as a prompt's lines. */
export const notesFor = (notes: readonly BmoretgifNote[], stage: BmoretgifNoteStage): string[] => notes.filter((n) => n.stage === stage).map((n) => n.text);

/** Recent description corrections as examples (item 9): the description before, the owner's words, and after. */
export function examplesFrom(pairs: readonly BmoretgifEdit[]): string[] {
  return pairs
    .filter((e) => typeof (e.before as { blurb?: unknown }).blurb === "string" && typeof (e.after as { blurb?: unknown }).blurb === "string" && (e.before as { blurb: string }).blurb !== (e.after as { blurb: string }).blurb)
    .slice(0, EXAMPLES)
    .map((e) => `Before: "${(e.before as { blurb: string }).blurb}"${e.prompt ? ` — the owner: "${e.prompt}"` : ""} — after: "${(e.after as { blurb: string }).blurb}"`);
}

/** Notes and examples as a prompt's closing lines: the owner's guidance, under the rules stated before it. */
export function guidanceLines(notes: readonly string[], examples: readonly string[]): string[] {
  return [
    ...(notes.length > 0 ? ["The owner's standing guidance, under the rules above:", ...notes.map((n) => `- ${n}`)] : []),
    ...(examples.length > 0 ? ["The owner's recent corrections, as examples of what they want:", ...examples.map((e) => `- ${e}`)] : []),
  ];
}
