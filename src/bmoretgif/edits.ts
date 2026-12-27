/**
 * The editable stage's edits, M40 (plans 9e332f5, 81890c9 and 7e02b60): the
 * owner's corrections to one Friday's cards, applied to its collated issue.
 *
 * Collation keeps the issue as it collated it (`issue.collated.json`) and each
 * card's material (`material/<key>.json`: every text, link and candidate it
 * was made from). `issue.json` is the collated issue with the Friday's live
 * edits applied, oldest first. `applyCardEdit` applies one edit, the binding
 * rules checked inside it, a conflict returned and never thrown. The edit
 * route (worker one's) calls it for a new edit, and `editedIssue` calls it
 * for each stored edit, so an undo (an edit retired) is the collated card
 * again with the rest replayed. A replay never calls a model: each stored
 * edit's `after` was made, and checked, when the owner made it.
 *
 * An edit finds its card by the registry happening when both have one, else
 * by the card key it was made on (title edits and new start times change the
 * key). A prompt edit made from other material than the card's now is still
 * replayed, and the card says "source changed since your edit".
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import type { BmoretgifEdit, BmoretgifEditKind } from "../store/index.ts";
import { cardBudget } from "./card.ts";
import type { BmoretgifFiles } from "./files.ts";
import { clockedStarts, EXCLUDED_REASONS, type Issue, type IssueCandidate, type IssueExcluded, type IssueHappening, type IssueImage, type IssueLink, type IssueSection, type IssueStanding } from "./issue.ts";
import { judgedRepeat } from "./standing.ts";

/** What a card was made from: what a prompt edit is given, and what its hash is taken over. */
export interface CardMaterial {
  title: string;
  texts: string[];
  where: string;
  /** Every link found for it: only these may appear on its card. */
  links: string[];
  candidates: IssueCandidate[];
  /** Which candidate is printed, by its index, when one is (e47f47f): finishPictures' check never shows it as another. */
  printed?: number;
  /** The printed picture's words, as the look read them (run 14, finding 1): a source of its start and its place. */
  pictureText?: string;
  /** The sites its description's grounded search read, by title (run 24's ruling L3, in place of run 14's backed statements). */
  searched?: string[];
  /** How its curators list it, one line each (run 14, ruling A): "Listed by baltshowplace for Saturday, …". */
  listed?: string[];
  /** The curators listing it that list only their own happenings (`lists: own`), by label: its organisers, told the check. */
  organisers?: string[];
  /** Plan 80b1c83: its first text is its own page's (its organiser's, venue's or performer's, or its own on a platform). */
  own?: boolean;
  /** Plan 80b1c83: its ticket page's words, when the sold-out hop read it. Its own page and this state its start and place. */
  ticketText?: string;
  /** Run 36's Swing Night: a weekly night's venue's homepage, read when it has no page of its own; its own page's words for its start and place, never its main link. */
  venuePage?: { url: string; text: string };
  /**
   * Plan 90d8eab: a gig's, decided once from its blurb's call (poster.ts): the acts its poster names under its title.
   * Its poster made later, or again, is made from these with the card's title, place and time as they are then.
   */
  poster?: { acts: string[] };
  /**
   * How its picture was chosen (the manager's card on run 48's picture measurement): each candidate tried and what
   * became of it, the chooser's answer and which it printed, and the check's picture verdict, so a picture refused is
   * told apart from one outranked. Not part of the material's hash.
   */
  pictureLog?: PictureLog;
  /**
   * Run 58, card m: each standing call made of it, the decide stage's and the check's, what it was asked (the call's
   * user message) and what it answered (null when the call failed). Not part of the material's hash.
   */
  standing?: { stage: "decide" | "late"; asked: string; answer: unknown }[];
}

/** A card's picture, chosen: each candidate's fate, the chooser's answer, the check's verdict. */
export interface PictureLog {
  considered: { src: string; from: "primary" | "secondary"; source: string; outcome: "usable" | "teaser" | "no-profile" | "refused" | "undecoded" | "small" | "strip" | "thumb-failed" | "seen" | "over-count" }[];
  /** "picked": the chooser chose `chosen`; "only": one was usable; "none-fit": the chooser said none is fit; "unanswered": its first taken. */
  chooser: "picked" | "only" | "none-fit" | "unanswered" | "none-usable";
  chosen: string | null;
  check?: { ok: boolean; why: string | null; reason: string; candidate: number | null };
}

/** The material's hash: its words, links and pictures, not where they are kept. */
export function materialHash(material: CardMaterial): string {
  const pictures = material.candidates.map((c) => [c.source, c.from, c.width, c.height]);
  return createHash("sha256")
    .update(JSON.stringify([material.title, material.texts, material.where, [...material.links].sort(), pictures]))
    .digest("hex")
    .slice(0, 32);
}

/** A card's editable fields, as an edit's before and after hold them. */
export interface CardFields {
  blurb: string;
  image: IssueImage | null;
  section: IssueSection | "standing" | null;
  links: IssueLink[];
  primary: string | null;
  excluded: boolean;
}

export function cardFields(card: IssueHappening | IssueExcluded): CardFields {
  if ("section" in card) return { blurb: card.blurb, image: card.image, section: card.section, links: card.row1 ?? [], primary: card.primaryUrl, excluded: false };
  return { blurb: "", image: null, section: null, links: [], primary: card.url ?? null, excluded: true };
}

/** What the page shows of a card's edits. */
export interface CardEdits {
  kinds: BmoretgifEditKind[];
  /** The stored edits applied to it; a new edit not yet stored is not among them. */
  ids: number[];
  /** A prompt edit made from other material than the card's now. */
  sourceChanged?: true;
  /** Edits left unapplied, with why: the binding rules, or a picture gone. */
  conflicts?: { id: number | null; kind: BmoretgifEditKind; why: string }[];
  /** An include waits for the next assembly of the Friday, which builds its card. */
  pending?: string;
}

export const SECTIONS: readonly IssueSection[] = ["one-weekend", "multi-weekend", "sold-out"];
/** Where a section edit may move a card: a section, or out of the cards to the issue's standing rows (030a00d (g)). */
export const SECTION_MOVES: readonly (IssueSection | "standing")[] = [...SECTIONS, "standing"];
/** Left out for want of what every card prints, a start time or any place: no include can give it that (plan f4b87b1). */
export const unprintable = (x: IssueExcluded) => x.reason === "no-start-time" || (x.reason === "unplaced" && !x.place);

/** The longest run of its whole sentences within `chars`: a description is never cut mid-sentence. */
export function wholeSentences(text: string, chars: number): string {
  if (text.length <= chars) return text;
  let out = "";
  for (const sentence of text.match(/[^.!?]+(?:[.!?]+["”’)]*|$)\s*/g) ?? []) {
    if ((out + sentence).trim().length > chars) break;
    out += sentence;
  }
  return out.trim();
}

const roomFor = (image: IssueImage | null) => cardBudget(image ? { width: image.width, height: image.height } : null).descriptionChars;

/**
 * A new control edit's `after`, made from its control (plan 046d789): what the route stores. Throws on a control that
 * is not one (the route's 400). An image must be one of the card's own candidates, its description then cut to whole
 * sentences within the room that picture leaves; a prompt edit's after comes from applyCardPrompt instead.
 */
export function editAfter(card: IssueHappening | IssueExcluded, kind: BmoretgifEditKind, control: Record<string, unknown> | null | undefined): Partial<CardFields> {
  switch (kind) {
    case "include":
      return { excluded: false };
    case "exclude":
      return { excluded: true };
    case "section": {
      const section = control?.section;
      if (!SECTION_MOVES.includes(section as IssueSection)) throw new Error(`"section" must be one of ${SECTION_MOVES.join(", ")}`);
      return { section: section as IssueSection | "standing" };
    }
    case "duplicate": {
      const of = control?.duplicateOf;
      if (typeof of !== "number" || !Number.isInteger(of) || of < 1) throw new Error('"duplicateOf" must be the registry id of the card it repeats');
      return {};
    }
    case "image": {
      const chosen = "section" in card ? card.candidates?.find((c) => c.path === control?.candidate) : undefined;
      if (!chosen) throw new Error('"candidate" must be one of the card\'s candidates');
      const image: IssueImage = { path: chosen.path, width: chosen.width, height: chosen.height, from: chosen.from, source: chosen.source };
      return { image, blurb: wholeSentences((card as IssueHappening).blurb, roomFor(image)) };
    }
    case "prompt":
      throw new Error("a prompt edit's fields come from applyCardPrompt");
  }
}

/** One edit to apply: a new one from the route (no id, its after made here unless a prompt's), or a stored one. */
export interface CardEditInput {
  /** The card it was made on. */
  key: string;
  /** The card's registry happening, when it had one. */
  happeningId?: number | null;
  kind: BmoretgifEditKind;
  control?: Record<string, unknown> | null;
  /** A stored edit's fields as made, or a prompt's from applyCardPrompt; made here for a new control edit. */
  after?: Partial<CardFields>;
  /** The stored edit's id, to mark the card with. */
  id?: number | null;
  /** A prompt edit's material hash, and the card's material hash now. */
  materialHash?: string | null;
  currentHash?: string;
}

export interface CardEditResult {
  issue: Issue;
  /** The card as the edit leaves it; null when none is the edit's. */
  card: IssueHappening | IssueExcluded | null;
  before: CardFields | null;
  after: CardFields | null;
  /** Why it was left unapplied; the issue is then as it was but for the card's note of it. */
  conflict?: string;
  /** No card is the edit's: a stored one, its card gone; a new one, an unknown key (the route's 404). */
  unmatched?: true;
  sourceChanged?: true;
}

/**
 * Apply one edit to an issue, in place: `issue` is changed and returned. `exists` says whether a picture is still on
 * disk. The binding rules are checked here: an image a card's candidates do not hold is refused, as is a description
 * longer than its page holds, a section that is not one, and an include of a card that cannot be printed.
 */
export function applyCardEdit(issue: Issue, input: CardEditInput, exists: (path: string) => boolean = existsSync): CardEditResult {
  const happenings = issue.happenings;
  const excluded = (issue.excluded ??= []);
  // By its registry row while a card holds it; else by its key: a card re-made with a new row (a standing one the
  // owner included, the manager's measure on 97b319d) is still the card the edit was made on.
  type Keyed = { id?: string; registryId?: number | null };
  const byRow = (card: Keyed) => input.happeningId != null && card.registryId != null && card.registryId === input.happeningId;
  const rowHeld = input.happeningId != null && [...happenings, ...excluded].some(byRow);
  const same = (card: Keyed) => (rowHeld ? byRow(card) : card.id === input.key);
  const at = happenings.findIndex(same);
  const card = at >= 0 ? happenings[at]! : undefined;
  const left = card ? undefined : excluded.find(same);
  if (!card && !left) return { issue, card: null, before: null, after: null, unmatched: true };
  const target = (card ?? left)!;
  const before = cardFields(target);
  const mark = (on: IssueHappening | IssueExcluded) => {
    const edited = (on.edited ??= { kinds: [], ids: [] });
    if (!edited.kinds.includes(input.kind)) edited.kinds.push(input.kind);
    if (input.id != null) edited.ids.push(input.id);
    return edited;
  };
  const refuse = (why: string): CardEditResult => {
    const edited = (target.edited ??= { kinds: [], ids: [] });
    (edited.conflicts ??= []).push({ id: input.id ?? null, kind: input.kind, why });
    return { issue, card: target, before, after: null, conflict: why };
  };
  const done = (on: IssueHappening | IssueExcluded, extra: Partial<CardEditResult> = {}): CardEditResult => ({ issue, card: on, before, after: cardFields(on), ...extra });

  if (input.kind === "include") {
    if (card) {
      mark(card);
      return done(card);
    }
    if (unprintable(left!)) return refuse(`it cannot be printed: ${left!.why}`);
    mark(left!).pending = `included by you over: ${left!.why}; its card is built at the next assembly`;
    return { issue, card: left!, before, after: { ...before, excluded: false } };
  }
  if (!card) return refuse("it is not in the issue this time");

  if (input.kind === "exclude") {
    happenings.splice(at, 1);
    const x: IssueExcluded = { id: card.id, registryId: card.registryId ?? null, title: card.title, reason: "operator", why: EXCLUDED_REASONS.operator, start: card.start, sources: card.sources, url: card.primaryUrl };
    mark(x);
    excluded.push(x);
    return done(x);
  }
  if (input.kind === "section") {
    const section = input.control?.section ?? input.after?.section;
    if (!SECTION_MOVES.includes(section as IssueSection)) return refuse(`"${String(section)}" is not a section`);
    if (section === "standing") {
      // Out of the cards to the issue's standing rows (030a00d (g)), its repeat as its card marks it, else none said.
      happenings.splice(at, 1);
      const starts = card.starts ?? clockedStarts([card.start]);
      const row: IssueStanding = { title: card.title, venue: card.place?.name ?? card.venue, words: card.recurs ? judgedRepeat(starts[0] ?? card.start, card.recurs).words : "", links: card.primaryUrl ? [card.primaryUrl] : [], starts, lastSeen: issue.weekend.fri, from: "operator", ...(card.coords ? { coords: card.coords } : {}) };
      issue.standing = [...(issue.standing ?? []), row].sort((a, b) => {
        const [x, y] = [a.starts[0] ?? "\uffff", b.starts[0] ?? "\uffff"];
        return x < y ? -1 : x > y ? 1 : a.title.localeCompare(b.title);
      });
      mark(card);
      return { issue, card, before, after: { ...before, section: "standing" } };
    }
    card.section = section as IssueSection;
    // A run is ordered by its last day: one moved into the runs without one ends with this weekend.
    if (card.section === "multi-weekend") card.through ??= issue.weekend.sun;
    mark(card);
    return done(card);
  }
  if (input.kind === "duplicate") {
    const of = input.control?.duplicateOf;
    const into = happenings.find((h) => h !== card && h.registryId != null && h.registryId === of);
    if (!into) return refuse("the card it repeats is not in the issue this time");
    // One card: the other's, with this one's curators and their links beside its own.
    for (const s of card.sources) if (!into.sources.includes(s)) into.sources.push(s);
    for (const s of card.secondary) if (!into.secondary.some((t) => t.url === s.url)) into.secondary.push(s);
    for (const i of card.icons ?? []) if (!(into.icons ??= []).some((j) => j.source === i.source)) into.icons.push(i);
    happenings.splice(at, 1);
    mark(into);
    return done(into);
  }

  // image and prompt: the fields as made, if the picture is still there and the card's page holds the description.
  let image: IssueImage | null;
  let blurb: string;
  if (input.kind === "image" && !input.after) {
    // A new one: one of the card's own candidates, its description cut to the room that picture leaves.
    let made: Partial<CardFields>;
    try {
      made = editAfter(card, "image", input.control);
    } catch {
      return refuse("that picture is not one of its candidates");
    }
    image = made.image!;
    blurb = made.blurb!;
  } else {
    const after = input.after ?? {};
    image = "image" in after ? (after.image ?? null) : card.image;
    blurb = typeof after.blurb === "string" ? after.blurb : card.blurb;
  }
  if (image && !exists(image.path)) return refuse("the picture it chose is gone");
  const room = roomFor(image);
  if (blurb.length > room) return refuse(`its description is ${blurb.length} characters, and the page holds ${room}`);
  card.image = image;
  card.blurb = blurb;
  if (input.kind === "prompt") {
    if (Array.isArray(input.after?.links)) card.row1 = input.after.links;
    if (input.after?.primary !== undefined) card.primaryUrl = input.after.primary;
  }
  const edited = mark(card);
  if (input.kind === "prompt" && input.materialHash != null && input.currentHash !== undefined && input.currentHash !== input.materialHash) {
    edited.sourceChanged = true;
    return done(card, { sourceChanged: true });
  }
  return done(card);
}

export interface Replayed {
  issue: Issue;
  applied: number;
  conflicts: number;
  unmatched: number;
  sourceChanged: number;
}

/**
 * The collated issue with these stored edits applied in order; the collated issue itself is left as it was. `hashes`
 * is each card's material hash now, by card key.
 */
export function editedIssue(collated: Issue, edits: readonly BmoretgifEdit[], hashes: Readonly<Record<string, string>>, exists: (path: string) => boolean = existsSync): Replayed {
  const out: Replayed = { issue: structuredClone(collated), applied: 0, conflicts: 0, unmatched: 0, sourceChanged: 0 };
  for (const edit of edits) {
    const result = applyCardEdit(
      out.issue,
      { key: edit.card_key, happeningId: edit.happening_id, kind: edit.kind, control: edit.control, after: edit.after as Partial<CardFields>, id: edit.id, materialHash: edit.material_hash },
      exists,
    );
    // The hash is the card's as it is found, whatever key it was edited under.
    if (result.unmatched) out.unmatched++;
    else if (result.conflict) out.conflicts++;
    else {
      out.applied++;
      if (edit.kind === "prompt" && edit.material_hash !== null && result.card && "section" in result.card && hashes[result.card.id] !== undefined && hashes[result.card.id] !== edit.material_hash) {
        (result.card.edited ??= { kinds: [], ids: [] }).sourceChanged = true;
        out.sourceChanged++;
      }
    }
  }
  // A card built over the reason it was left out whose include is retired is left out again at once.
  for (const card of [...out.issue.happenings]) {
    if (!card.overrode || card.edited?.kinds.includes("include")) continue;
    out.issue.happenings.splice(out.issue.happenings.indexOf(card), 1);
    (out.issue.excluded ??= []).push({ id: card.id, registryId: card.registryId ?? null, title: card.title, reason: card.overrode, why: EXCLUDED_REASONS[card.overrode], start: card.start, sources: card.sources, url: card.primaryUrl });
  }
  // The flags the edits raise (e47f47f), beside collation's: a prompt edit over other material, an edit unapplied.
  for (const card of out.issue.happenings) {
    const flags = [...(card.flags ?? [])];
    if (card.edited?.sourceChanged) flags.push({ kind: "source-changed", reason: "a description edit was made from other material than the card's now", tried: [] });
    const conflicts = card.edited?.conflicts ?? [];
    if (conflicts.length) flags.push({ kind: "conflict", reason: conflicts.map((c) => `${c.kind}: ${c.why}`).join("; "), tried: [] });
    if (flags.length) card.flags = flags;
  }
  return out;
}

/**
 * A Friday's issue.json rewritten from its collated issue and these live edits (an edit stored or retired; the
 * route's, worker one's). Null when the Friday has no collated issue to edit.
 */
export function rewriteIssue(files: Pick<BmoretgifFiles, "readCollated" | "readMaterial" | "writeIssue">, friday: string, edits: readonly BmoretgifEdit[]): Replayed | null {
  const collated = files.readCollated(friday);
  if (!collated) return null;
  const hashes: Record<string, string> = {};
  for (const card of collated.happenings) {
    const material = files.readMaterial(friday, card.id);
    if (material) hashes[card.id] = materialHash(material);
  }
  const replayed = editedIssue(collated, edits, hashes);
  files.writeIssue(friday, replayed.issue);
  return replayed;
}
