/**
 * A random search for turns above the figure (src/computers/turns.ts): computers of one person sharing the document, each a real `TurnShares`, on a made-up clock, with
 * everything that has broken a rule for this before. `hunt(seed)` is one run; a seed always gives the same one. A step is five seconds.
 *
 * What may never be: a computer that holds more than its row says; a write that gives more while the rows together come over the figure; and, where all want the same,
 * turns over the figure in all (not in the minutes after a backup was put back). Left out by name: a removed computer that hears of it late or never and shares by hand, which are the owner's own way past the figure; and a
 * document lost while a removed computer's last turn runs, or while one computer is off, or can't be reached for minutes, and another has no history (it is new, or lost its file).
 */
import { TurnShares, type Change, type Kept, type Row } from "../../src/computers/turns.ts";

const PROGRAMS = ["codex", "hermes"];
const STEP_MS = 5_000;

export interface HuntOptions {
  steps?: number;
  /** Then all is well again for so many steps, after which every turn must be somebody's. */
  calm?: number;
  /** Only these kinds of events. */
  only?: string[];
  /** Without the condition on writes, to see that the search finds what that lets through. */
  loose?: boolean;
}

interface Computer {
  id: string;
  place: string;
  list: string[];
  self: string;
  takes: Record<string, number | "hand">;
  disk: Kept | null;
  full: boolean;
  asleep: boolean;
  cut: boolean;
  /** Its owner removed it on the shared page, at that step; `heard` once it knows, and `late` if that took it more than two minutes or so. */
  removed: boolean;
  removedAt: number;
  heard: boolean;
  late: boolean;
  /** Removed, and the document lost, within the time of a turn: what still runs there it can't say anew. */
  unsaid: boolean;
  /** Ends of the turns that run. */
  turns: Record<string, number[]>;
  it: TurnShares;
  /** Answers on their way to it: nothing happens on a computer that sleeps. */
  mail: { at: number; run: () => void }[];
}

const seeded = (s: number) => () => {
  s = (s + 0x6d2b79f5) | 0;
  let t = Math.imul(s ^ (s >>> 15), s | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

export async function hunt(seed: number, { steps = 3_000, calm = 0, only, loose = false }: HuntOptions = {}): Promise<string | null> {
  const random = seeded(seed * 7919 + 13);
  const pick = <T>(all: readonly T[]): T => all[Math.floor(random() * all.length)]!;
  let slow = pick([1, 2, 6, 40]);
  let fails = pick([0, 0.1, 0.4]);
  let unanswered = pick([0, 0.1, 0.4]);
  const turn = pick([2, 20, 360, 1_440]);
  const rate = pick([0.01, 0.03, 0.08]);
  const figure = pick([1, 2, 3, 4]);
  const uneven = random() < 0.25;
  const ALL = ["remove", "remove and join", "join", "order", "typo", "off", "restart", "wipe", "sleep", "cut", "full", "hand", "figure", "lost", "backup"];
  const kinds = only ?? pick([["remove", "join"], ["remove and join", "wipe"], ["off", "restart"], ["join", "sleep"], ["wipe", "restart", "cut"], ["full", "off", "restart"], ["hand", "restart", "off"], ["lost", "restart", "sleep"], ["backup", "sleep", "cut"], ["lost", "wipe", "remove and join"], ALL, ALL]);

  let t = 0;
  let version = 0;
  type Doc = { v: string; n: number; lost: number; rows: Record<string, Row & { gone?: number }> } | null;
  let doc = null as Doc;
  let backup = null as Doc;
  /** After a loss, until all have said anew what they have: the rows may say less than is held. */
  let doubt = false;
  let countThen = 0;
  /** Put back from a backup: what was changed since is known to nobody but who changed it, until that one has read it. Then the turns come back under the figure by themselves. */
  let old = false;
  const refuse = (): never => {
    throw new Error("refused by the rule");
  };
  const landing: { at: number; run: () => void }[] = [];
  const all: Computer[] = [];
  const log: string[] = [];
  let broken: string | null = null;
  const breaks = (what: string) => (broken ??= `run ${seed} step ${t}, ${kinds.join("+")}: ${what}; ${all.map((c) => `${c.id}${c.removed ? "(removed)" : ""}${c.asleep ? "(asleep)" : ""}${c.cut ? "(cut)" : ""} ${PROGRAMS.map((p) => `${c.it.limit(p)}/${c.turns[p]!.length}`).join(" ")}`).join(", ")} of ${figure}; ${JSON.stringify(doc)}; ${log.slice(-8).join(", ")}`);
  const held = (c: Computer, p: string): number => (c.takes[p] === "hand" ? 0 : Math.max(c.it.limit(p) ?? 0, c.turns[p]!.length));

  const land = (on: string | null, change: Change): string | false => {
    if (!loose && on !== (doc ? doc.v : null)) return false;
    const writer = all.find((c) => c.id === change.id);
    if (!writer || writer.removed) throw new Error("refused by the rule");
    const rows = structuredClone(doc?.rows ?? {});
    if (change.strike) {
      if (!(rows[change.strike]?.gone && (t - rows[change.strike]!.gone!) * STEP_MS >= 2 * 3_600_000)) throw new Error("refused by the rule");
      delete rows[change.strike];
    }
    const before = rows[change.id]?.has ?? {};
    if (change.mine) rows[change.id] = structuredClone(change.mine);
    else delete rows[change.id];
    if (change.n <= (doc?.n ?? 0)) breaks("the count fell");
    for (const p of PROGRAMS) {
      const wants = Object.values(rows).flatMap((row) => (!row.gone && (row.wants[p] ?? 0) > 0 ? [row.wants[p]!] : []));
      const sum = Object.values(rows).reduce((s, row) => s + (row.has[p] ?? 0), 0);
      if ((change.mine?.has[p] ?? 0) > (before[p] ?? 0) && sum > Math.min(...wants) && !doubt && change.lost === 0) breaks(`${change.id} was given ${p} over the figure`);
    }
    doc = { v: `v${++version}`, n: change.n, lost: change.lost, rows };
    return doc.v;
  };

  const boot = (c: Computer): void => {
    c.turns = Object.fromEntries(PROGRAMS.map((p) => [p, []]));
    c.mail = [];
    // An answer comes to the process that asked, and only while the computer is awake.
    const later = <T>(asked: () => T, answered: number): Promise<T> =>
      new Promise((resolve, reject) => {
        const mail = c.mail;
        const at = t + Math.floor(random() * slow);
        const no = c.cut || random() < fails;
        let result: { ok: T } | { no: unknown } = { no: new Error("no answer") };
        const run = () => {
          try {
            result = { ok: asked() };
          } catch (error) {
            result = { no: error };
          }
        };
        // What was given up may still land, long after.
        if (!no) landing.push({ at, run });
        else if (!c.cut && random() < 0.7) landing.push({ at: at + Math.floor(random() * 30), run });
        const lost = no || random() < answered;
        mail.push({ at: at + 1 + Math.floor(random() * slow), run: () => (lost ? reject(new Error("no answer")) : "ok" in result ? resolve(result.ok) : reject(result.no)) });
      });
    c.it = new TurnShares({
      self: () => c.self,
      list: () => c.list,
      taking: () => c.takes,
      running: () => Object.fromEntries(PROGRAMS.map((p) => [p, c.takes[p] === "hand" ? 0 : c.turns[p]!.length])),
      store: {
        me: () => (c.heard ? null : { id: c.id, place: c.place }),
        read: () => later(() => (c.removed ? refuse() : doc ? { version: doc.v, data: structuredClone({ n: doc.n, lost: doc.lost, rows: doc.rows }) } : null), 0),
        write: (on, change) => later(() => land(on, structuredClone(change)), unanswered),
      },
      load: () => structuredClone(c.disk),
      save: (kept) => {
        if (c.full) throw new Error("no room");
        c.disk = structuredClone(kept);
      },
      record: () => undefined,
      steady: () => t * STEP_MS,
      random,
    });
  };
  let made = 0;
  const join = (list?: string[]): Computer => {
    const id = `k${made++}`;
    const taken = new Set(all.filter((c) => !c.removed).map((c) => c.place));
    const place = Array.from({ length: 10 }, (_, i) => `c${i}`).find((one) => !taken.has(one))!;
    const c = { id, place, self: id, list: list ?? [], takes: Object.fromEntries(PROGRAMS.map((p) => [p, uneven ? 1 + Math.floor(random() * 4) : figure])), disk: null, full: false, asleep: false, cut: false, removed: false, removedAt: 0, heard: false, late: false, unsaid: false } as unknown as Computer;
    all.push(c);
    boot(c);
    return c;
  };
  const here = () => all.filter((c) => !c.removed);
  const remove = (c: Computer): void => {
    c.removed = true;
    c.removedAt = t;
    c.unsaid = doubt;
    if (doc?.rows[c.id]) doc = { ...doc, v: `v${++version}`, rows: { ...doc.rows, [c.id]: { ...doc.rows[c.id]!, gone: t } } };
  };
  const lists = () => {
    const names = here().map((c) => c.self);
    // After a loss a computer waits for all that its own list names.
    for (const c of here()) if (random() < 0.8 || kinds.includes("lost") || kinds.includes("backup")) c.list = names;
  };

  join();
  join();
  for (const c of all) c.list = ["k0", "k1"];
  const act = (kind: string): void => {
    const c = pick(random() < 0.8 && here().length > 0 ? here() : all);
    const away = here().some((one) => one.asleep || one.cut) || fails > 0.1 || slow > 6;
    const unknowing = all.some((one) => !one.heard && !one.disk?.n);
    // A document lost while one computer is off, and another with no history: nobody who is there knows of the first. Left out by name.
    if (doubt && ((away && /join|wipe/.test(kind)) || (unknowing && /sleep|cut|full|restart/.test(kind)))) return;
    if (/lost|backup/.test(kind) && (unknowing || all.some((one) => !one.heard && one.full))) return;
    log.push(`${t} ${c.id} ${kind}`);
    if (kind.startsWith("remove") && !c.removed && here().length > 1) {
      remove(c);
      if (kind !== "remove") join();
      lists();
    }
    if (kind === "join" && here().length < 5) {
      join();
      lists();
    }
    if (kind === "order") c.list = [...c.list].reverse();
    if (kind === "typo") c.list = c.list.map((name, i) => (i === 0 && name !== c.self ? `${name}y` : name));
    if (kind === "off" || kind === "hand" || kind === "figure") {
      const p = pick(PROGRAMS);
      if (kind === "figure" && uneven) c.takes = { ...c.takes, [p]: 1 + Math.floor(random() * 4) };
      if (kind === "off") c.takes = p in c.takes ? Object.fromEntries(Object.entries(c.takes).filter(([name]) => name !== p)) : { ...c.takes, [p]: figure };
      if (kind === "hand") c.turns[p] = [];
      if (kind === "hand") c.takes = { ...c.takes, [p]: c.takes[p] === "hand" ? figure : "hand" };
    }
    if (kind === "wipe") c.disk = null;
    if (kind === "wipe" || kind === "restart") boot(c);
    if (kind === "sleep") c.asleep = !c.asleep;
    if (kind === "cut") c.cut = !c.cut;
    if (kind === "full") c.full = !c.full;
    if (kind === "lost" || kind === "backup") {
      for (const one of all) one.unsaid ||= one.removed;
      countThen = Math.max(countThen, doc?.n ?? 0);
      doc = kind === "lost" || !backup ? null : { ...structuredClone(backup)!, v: `v${++version}` };
      // Whoever was removed since stands there as before; its place is gone all the same, so its owner's page would have to remove it again.
      for (const [id, row] of Object.entries(doc?.rows ?? {})) if (all.find((one) => one.id === id)?.removed) row.gone ??= t;
      doubt = true;
      old ||= kind === "backup";
    }
  };
  const step = async (): Promise<void> => {
    t++;
    for (let i = 0; i < landing.length; ) if (landing[i]!.at <= t) landing.splice(i, 1)[0]!.run();
    else i++;
    for (const c of all) {
      for (const p of PROGRAMS) c.turns[p] = c.turns[p]!.filter((end) => end > t);
      if (c.asleep) continue;
      if (c.removed && !c.cut && !c.heard) [c.heard, c.late] = [true, t - c.removedAt > 20];
      for (let i = 0; i < c.mail.length; ) if (c.mail[i]!.at <= t) c.mail.splice(i, 1)[0]!.run();
      else i++;
      void c.it.tick();
    }
    // Everything that can go on without another answer does.
    for (let i = 0; i < 12; i++) await null;
    for (const c of all) {
      if (c.asleep) continue;
      for (const p of PROGRAMS) while (c.takes[p] !== "hand" && c.turns[p]!.length < (c.it.limit(p) ?? 0)) c.turns[p]!.push(t + 1 + Math.floor(random() * turn));
    }
    if (doubt && doc && doc.lost === 0 && doc.n > countThen && here().every((c) => PROGRAMS.every((p) => held(c, p) <= (doc!.rows[c.id]?.has[p] ?? 0) && doc!.rows[c.id]))) doubt = false;
    let most = 0;
    for (const p of PROGRAMS) {
      let sum = 0;
      for (const c of all) {
        // Removed, and it hasn't heard, or too late: the owner's own way past the figure, once its row was struck out. One that heard in time still counts then.
        const unheard = c.removed && (c.unsaid || (!doc?.rows[c.id] && (!c.heard || c.late)));
        const has = held(c, p);
        if (!unheard) sum += has;
        if (!c.removed && !doubt && c.takes[p] !== "hand" && has > (doc?.rows[c.id]?.has[p] ?? 0)) breaks(`${c.id} holds more ${p} than its row says`);
      }
      if (!uneven && sum > figure && !old) breaks(`${sum} of ${p}`);
      most = Math.max(most, sum);
    }
    if (!doubt && most <= figure) old = false;
    if (t % 97 === 0 && doc && !doubt) backup = structuredClone(doc);
  };
  for (let i = 0; i < steps && !broken; i++) {
    if (t > 40 && random() < rate) act(pick(kinds));
    await step();
  }
  if (calm > 0 && !broken) {
    [slow, fails, unanswered] = [2, 0, 0];
    for (const c of [...here()]) Object.assign(c, { asleep: false, cut: false, full: false, takes: Object.fromEntries(PROGRAMS.map((p) => [p, typeof c.takes[p] === "number" ? c.takes[p] : figure])), list: here().map((one) => one.self) });
    for (let i = 0; i < calm && !broken; i++) await step();
    for (const p of PROGRAMS) {
      const most = Math.min(...here().map((c) => c.takes[p] as number));
      const sum = here().reduce((s, c) => s + (c.it.limit(p) ?? 0), 0);
      if (sum !== most) breaks(`not whole at the end: ${sum} of ${most} ${p}`);
    }
  }
  return broken;
}
