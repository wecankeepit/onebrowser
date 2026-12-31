/**
 * The list of a person's computers and the turns they divide (docs/joining-ceremony.md, sections 3 and 4), as one of them keeps it for all.
 *
 * Every change is made on a copy and is in force only once it is on disk (joining.ts), so nothing here writes or asks anybody. Never shown in these words: on the
 * page it is "your computers".
 */
import { randomBytes } from "node:crypto";
import { isCounts, type Change, type Row } from "../computers/turns.ts";

export const COMPUTERS_MAX = 10;
/** A taken-away computer's turns count so long: up to five minutes until it hears, and the longest turn there is (two hours, MAX_DEADLINE_MS). */
export const GONE_COUNTS_MS = 130 * 60_000;
const MARKS_MAX = 2_000;
const GONE_MAX = 500;
const PROGRAMS_MAX = 32;
const ODD_MAX = 100;

export interface Member {
  /** Drawn anew at each joining and never used again. */
  place: string;
  key: string;
  name: string;
  /** Tailscale's own lasting id of the device, once it has visited. */
  device: string | null;
  at: string;
  /** Which code let it in; null for the one that keeps the list. */
  slot: string | null;
}
type TurnRow = Row & { gone?: true };
export interface Turns {
  n: number;
  lost: number;
  rows: Record<string, TurnRow>;
}
export interface List {
  name: string;
  /** One more with each change of who belongs. */
  n: number;
  /** Each start of the keeper, with the count it began at: by these an old copy is told. */
  marks: { mark: string; from: number }[];
  me: string;
  members: Member[];
  /** Who was here, for good: whoever comes back under an old place hears that it was taken away. */
  gone: { place: string; key: string; name: string }[];
  /** One more with each change of the turns. */
  t: number;
  turns: Turns;
  /** An old copy: nothing is given until its owner has looked it through. */
  old: boolean;
  /** Unknown marks shown while it was old, by who came with them: also by computers that aren't in this copy. */
  odd: Record<string, string>;
  /** After that look: by place, the one unknown mark that raises no question again; null: whichever comes first. */
  pardon: Record<string, string | null>;
}
export interface Saw {
  list: string;
  n: number;
  mark: string;
}

export const newPlace = (): string => `m${randomBytes(8).toString("hex")}`;
export const PLACE = /^m[0-9a-f]{16}$/;
const newMark = (): string => randomBytes(8).toString("hex");

/** A list with this computer alone in it, and in the same write its row with all it holds: so it loses nothing it is using. */
export function newList(me: Omit<Member, "place" | "slot">, row: Pick<Row, "has" | "wants" | "hand">): List {
  const place = newPlace();
  return {
    name: randomBytes(8).toString("hex"),
    n: 1,
    marks: [{ mark: newMark(), from: 1 }],
    me: place,
    members: [{ ...me, place, slot: null }],
    gone: [],
    t: 1,
    turns: { n: 1, lost: 0, rows: { [place]: { ...row, place, no: 0, at: 1 } } },
    old: false,
    odd: {},
    pardon: {},
  };
}

/** At each start of the computer that keeps it. */
export function begun(list: List): void {
  list.marks.push({ mark: newMark(), from: list.n });
  if (list.marks.length > MARKS_MAX) list.marks.splice(0, list.marks.length - MARKS_MAX);
}
export const stands = (list: List): Saw => ({ list: list.name, n: list.n, mark: list.marks.at(-1)!.mark });

/** Whether what somebody saw of this list is in its past. If not, this file is an older copy. */
export function remembers(list: List, saw: Saw): boolean {
  const at = list.marks.findIndex(({ mark }) => mark === saw.mark);
  return at >= 0 && saw.n >= list.marks[at]!.from && saw.n <= (list.marks[at + 1]?.from ?? list.n);
}
/**
 * What somebody saw, looked at before the question who that is: "fine", "note" (the same, and the list has changed with it) or "old" (this is an older copy, and now says so).
 * The mark stays accepted until its computer has heard of the list as it is, since an answer can be lost on its way.
 */
export function shows(list: List, about: string, saw: Saw): "fine" | "note" | "old" {
  const pardoned = Object.hasOwn(list.pardon, about) ? list.pardon[about] : undefined;
  if (remembers(list, saw)) {
    if (pardoned === undefined) return "fine";
    delete list.pardon[about];
    return "note";
  }
  if (pardoned === saw.mark) return "fine";
  if (pardoned === null) {
    list.pardon[about] = saw.mark;
    return "note";
  }
  if (list.old && list.odd[about] === saw.mark) return "fine";
  if (Object.keys(list.odd).length < ODD_MAX) list.odd[about] = saw.mark;
  if (list.old) return "note";
  list.old = true;
  return "old";
}
/** The owner has looked the old copy through: what each saw later than it is no question any more. */
export function lookedThrough(list: List): void {
  list.old = false;
  list.pardon = { ...list.pardon, ...Object.fromEntries(list.members.filter(({ place }) => place !== list.me).map(({ place }) => [place, null])), ...list.odd };
  list.odd = {};
  list.n++;
}

export const versionOf = (list: List): string => `${list.name}.${list.t}`;

export function letIn(list: List, member: Omit<Member, "place">): Member {
  // The same computer again: its old place goes, and that row counts until its turns have ended.
  for (const { place, key } of [...list.members]) if (key === member.key && place !== list.me) takeAway(list, place);
  if (list.members.length >= COMPUTERS_MAX) throw new Error("full");
  const made = { ...member, place: newPlace() };
  list.members.push(made);
  list.n++;
  return made;
}

export function takeAway(list: List, place: string): boolean {
  const at = list.members.findIndex((member) => member.place === place);
  if (at < 0 || place === list.me) return false;
  const [{ key, name }] = list.members.splice(at, 1) as [Member];
  list.gone.push({ place, key, name });
  if (list.gone.length > GONE_MAX) list.gone.splice(0, list.gone.length - GONE_MAX);
  delete list.pardon[place];
  list.n++;
  const row = list.turns.rows[place];
  if (row) {
    row.gone = true;
    list.t++;
  }
  return true;
}

/** Its last turn there has ended: nothing of it counts any more. Only for one that is gone. */
export function strike(list: List, place: string): boolean {
  if (!list.turns.rows[place]?.gone) return false;
  delete list.turns.rows[place];
  list.t++;
  return true;
}

const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

function rowIn(value: unknown, place: string, n: number): Row | null {
  const row = (value ?? {}) as Partial<Record<keyof Row, unknown>>;
  if (row.place !== place || !count(row.no) || row.no >= COMPUTERS_MAX || row.at !== n || !isCounts(row.has) || !isCounts(row.wants)) return null;
  if (Object.keys(row.has).length > PROGRAMS_MAX || Object.keys(row.wants).length > PROGRAMS_MAX) return null;
  if (!Array.isArray(row.hand) || row.hand.length > PROGRAMS_MAX || !row.hand.every((p) => typeof p === "string" && /^[a-z0-9-]{1,32}$/.test(p))) return null;
  return { place, no: row.no, at: n, has: { ...row.has }, wants: { ...row.wants }, hand: [...(row.hand as string[])] };
}

/**
 * What firestore.home.rules checks for the document on the shared page: its own row and no other, on the version it read, the count going up. Nobody strikes out a row
 * this way. "first": somebody else was; "wrong": it can't be taken at all.
 */
export function writeTurns(list: List, place: string, version: unknown, change: unknown): "written" | "first" | "wrong" {
  const { id, n, lost, mine, strike: struck } = (change ?? {}) as Partial<Record<keyof Change, unknown>>;
  if (id !== place || !list.members.some((member) => member.place === place) || !count(n) || !count(lost) || lost >= n || (struck ?? null) !== null) return "wrong";
  const row = mine === null ? null : rowIn(mine, place, n);
  if (mine !== null && !row) return "wrong";
  if (version !== versionOf(list) || n <= list.turns.n) return "first";
  if (list.old && row) {
    const held = list.turns.rows[place]?.has ?? {};
    if (Object.entries(row.has).some(([program, has]) => has > (held[program] ?? 0))) return "first";
  }
  if (row) list.turns.rows[place] = row;
  else delete list.turns.rows[place];
  list.turns.n = n;
  list.turns.lost = lost;
  list.t++;
  return "written";
}

/** Nobody else is here, and nothing of anybody who was: then there is nothing to keep. */
export const alone = (list: List): boolean => list.members.length === 1 && Object.keys(list.turns.rows).every((place) => place === list.me);
