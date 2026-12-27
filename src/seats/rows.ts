/**
 * Card QT1 (24 December 2026): what a reading held at the last reading and no longer does, and what looks like a model and is not read, said once.
 *
 * On 19 December the catalog of Gemini lost "Deeper analysis" and "Code & complex work" (their line lost its number), and the only words of it were a count
 * in an info line ("dropped models 5") and, days on, a level that no longer held. A site's change of a label's small line, its number or its wording drops a row quietly; this
 * names it, once, and keeps it standing on the dashboard until the row is back or has been gone from the readings for 14 days. Nothing here changes what a reading
 * keeps or what a table or a pattern takes; no phone (that is QF1's, where a level is hit).
 *
 * The memory between readings is the events themselves: each reading leaves one `seat.rows` event with the labels it kept and the rows it names (events are
 * never pruned), so no store field is added. Labels only, by `DroppedRow`'s own rule: no page text.
 */
import { SITE_RULES, type DroppedRow, type SeatCatalog, type SeatSite } from "./catalog.ts";

/** How long a row that has gone is remembered: its last reading with it must be within this. */
export const ROW_DAYS = 14;
const DAY_MS = 86_400_000;
/** Two readings a few hours apart (a retry) are one for the rule that a tool counts as gone after two readings without it. */
const SAME_READING_MS = 6 * 3_600_000;

/** A row the reading names: its mode, what it is, its label and the check that dropped it (or "not listed" where the reading no longer holds it at all). */
export interface Named {
  mode: string;
  kind: "model" | "tool";
  label: string;
  check: string;
  /** Gone from the stored catalog's rows (`lost`), or a model-like row that was never kept (`unread`). */
  why: "lost" | "unread";
}

/** One reading's roster, as its `seat.rows` event carries it. */
export interface RosterDoc {
  /** `<mode>: <label>` for each model and tool the reading kept. */
  models: string[];
  tools: string[];
  /** What this reading names, standing: gone rows and model-like rows not read. */
  named: Named[];
}

export interface PastRoster {
  at: string;
  doc: RosterDoc;
}

const rowKey = (mode: string, label: string): string => `${mode}: ${label}`;
const splitKey = (key: string): { mode: string; label: string } => {
  const at = key.indexOf(": ");
  return { mode: key.slice(0, at), label: key.slice(at + 2) };
};

/** The labels a catalog kept, by mode. */
export function rosterOf(catalog: SeatCatalog): Pick<RosterDoc, "models" | "tools"> {
  return {
    models: catalog.modes.flatMap((m) => m.models.map((x) => rowKey(m.id, x.label))),
    tools: catalog.modes.flatMap((m) => m.tools.map((t) => rowKey(m.id, t.label))),
  };
}

/**
 * Whether a dropped row looks like a model: dropped by the name line or the label's shape (not by a submenu or as a repeat), its label a picker's own wording
 * (not only its length), and, where a site's labels are the models' names, carrying a version number (so that "Older models" and "More" are none). Where its
 * labels are tasks (gemini's), any row whose label the table's shape took and whose line named no model, or by a word not known as one (card GM2).
 */
export function looksLikeModel(site: SeatSite, row: DroppedRow): boolean {
  if (row.kind !== "model" || row.label.startsWith("#") || (row.check !== "name line" && row.check !== "unknown name" && row.check !== "label shape")) return false;
  return SITE_RULES[site].names === "description" ? row.check !== "label shape" : /\d/.test(row.label);
}

/**
 * What this reading names, and which of those are new since the last one, for a site's catalog.
 * `history` is the earlier readings' rosters of the site within the last 14 days, newest first. A model that was in one of them and is not in this reading is
 * gone at once; a tool only when it is also missing from the newest earlier reading that is not this one's retry (two readings without it). A model-like row
 * that was never kept is named while the reading has it. A row is named in a warning once: only those not already named by the reading before.
 */
export function judgeRows(site: SeatSite, catalog: SeatCatalog, dropped: readonly DroppedRow[], history: readonly PastRoster[], now: Date): { doc: RosterDoc; fresh: Named[] } {
  return judge(rosterOf(catalog), dropped, (d) => looksLikeModel(site, d), history, now, SAME_READING_MS, true);
}

/**
 * The same for any roster (a program surface's models, by id): `settle` is how far apart two readings must be for the second to count as "without it", and
 * `tools` whether a model is gone at once (seats: yes) or only by the two-readings rule (a program's list can be unreadable for a few minutes: card P1).
 */
export function judge(roster: Pick<RosterDoc, "models" | "tools">, dropped: readonly DroppedRow[], looks: (d: DroppedRow) => boolean, history: readonly PastRoster[], now: Date, settle: number, modelsAtOnce: boolean): { doc: RosterDoc; fresh: Named[] } {
  const had = new Set(roster.models);
  const hadTools = new Set(roster.tools);
  const checkOf = (kind: "model" | "tool", mode: string, label: string): string => dropped.find((d) => d.kind === kind && d.mode === mode && d.label === label)?.check ?? "not listed";
  const named: Named[] = [];
  const seenModels = new Set(history.flatMap((h) => h.doc.models));
  const seenTools = new Set(history.flatMap((h) => h.doc.tools));
  // The reading before this one, not a retry made hours earlier on the same day.
  const before = history.find((h) => now.getTime() - Date.parse(h.at) >= settle);
  const beforeModels = new Set(before?.doc.models ?? []);
  const beforeTools = new Set(before?.doc.tools ?? []);
  for (const key of seenModels) {
    if (had.has(key) || (!modelsAtOnce && (before === undefined || beforeModels.has(key)))) continue;
    const { mode, label } = splitKey(key);
    const check = checkOf("model", mode, label);
    // Card GL3: a row an earlier reading kept as a model and this one knows for the mode's own effort control is not a lost model.
    if (check === "effort label") continue;
    named.push({ mode, kind: "model", label, check, why: "lost" });
  }
  for (const key of seenTools) {
    // Gone only if the reading before (not a retry) lacked it too.
    if (hadTools.has(key) || before === undefined || beforeTools.has(key)) continue;
    const { mode, label } = splitKey(key);
    named.push({ mode, kind: "tool", label, check: checkOf("tool", mode, label), why: "lost" });
  }
  for (const d of dropped) {
    if (!looks(d) || named.some((n) => n.kind === "model" && n.mode === d.mode && n.label === d.label)) continue;
    named.push({ mode: d.mode, kind: "model", label: d.label, check: d.check, why: "unread" });
  }
  const earlier = new Set((history[0]?.doc.named ?? []).map((n) => `${n.kind}|${n.mode}|${n.label}`));
  return { doc: { ...roster, named }, fresh: named.filter((n) => !earlier.has(`${n.kind}|${n.mode}|${n.label}`)) };
}

/** One sentence for the rows named, a label once with its modes: `'Deeper analysis' in chat and task is no longer read (name line)`. */
export function namedWords(rows: readonly Named[]): string {
  const groups = new Map<string, Named[]>();
  for (const row of rows) groups.set(`${row.why}|${row.kind}|${row.label}|${row.check}`, [...(groups.get(`${row.why}|${row.kind}|${row.label}|${row.check}`) ?? []), row]);
  return [...groups.values()]
    .map((g) => {
      const first = g[0]!;
      const modes = [...new Set(g.map((r) => r.mode))];
      const where = modes.length === 1 ? modes[0]! : `${modes.slice(0, -1).join(", ")} and ${modes.at(-1)}`;
      const words =
        first.why === "unread" ? `looks like a model and is not read (${first.check})` : first.kind === "model" ? `is no longer read (${first.check})` : `is gone (not listed in the last two readings)`;
      return `'${first.label}' in ${where} ${words}`;
    })
    .join("; ");
}

/** The warning event's words: what is new in this reading. */
export const rowsWarning = (scope: string, fresh: readonly Named[]): string => `${scope}: ${namedWords(fresh)}`;

/** The dashboard's words while any row stands, else null. */
export function rowsStanding(scope: string, doc: Pick<RosterDoc, "named"> | null): string | null {
  return doc && doc.named.length > 0 ? `${scope}: ${namedWords(doc.named)}; the catalog is as read, and a changed row is not used until someone has looked` : null;
}

/** The `seat.rows` event's words and their reading back; null where the words are not one. */
export const rowsEvent = (scope: string, doc: RosterDoc): string => `${scope}: rows ${JSON.stringify(doc)}`;
export function parseRows(scope: string, msg: string): RosterDoc | null {
  const head = `${scope}: rows `;
  if (!msg.startsWith(head)) return null;
  try {
    const v = JSON.parse(msg.slice(head.length)) as Partial<RosterDoc>;
    const strings = (x: unknown): x is string[] => Array.isArray(x) && x.every((s) => typeof s === "string");
    if (!strings(v.models) || !strings(v.tools) || !Array.isArray(v.named)) return null;
    return { models: v.models, tools: v.tools, named: v.named.filter((n): n is Named => !!n && typeof n.label === "string" && typeof n.mode === "string" && typeof n.check === "string" && (n.kind === "model" || n.kind === "tool") && (n.why === "lost" || n.why === "unread")) };
  } catch {
    return null;
  }
}

/** The earliest event time the history reaches back to. */
export const rowsSince = (now: Date): string => new Date(now.getTime() - ROW_DAYS * DAY_MS).toISOString();
