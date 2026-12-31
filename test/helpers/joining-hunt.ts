/**
 * A random search over computers that join, leave, are taken away, end and come back (src/joining/joining.ts), each with the real `Joining` and `TurnShares`.
 * `joiningHunt(seed)` is one run; a seed always gives the same events. All want the same number of turns.
 *
 * What may never be: under one list, more turns together than one computer alone has, unless they ran already when their computer joined, and then never one more; a computer in a list whose owner didn't say yes to it; and, once
 * all is well again, a computer that waits for ever, that thinks it is in a list which doesn't have it, or turns that are nobody's.
 *
 * Left out by name, for they are the owner's own way past the figure: a computer that counts alone (its turns are its own), one that was taken away and hears of it too
 * late, and the time after a file was put back from a backup or lost, until all have been heard.
 */
import type { Computer } from "./joining-net.ts";
import { Net } from "./joining-net.ts";

const STEP_MS = 15_000;
const GONE_STEPS = (130 * 60_000) / STEP_MS;
const seeded = (s: number) => () => {
  s = (s + 0x6d2b79f5) | 0;
  let t = Math.imul(s ^ (s >>> 15), s | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
type View = { is: string; computers: { id: string; name: string; self: boolean }[]; old?: boolean };
const view = (c: Computer): View => c.joining.view() as unknown as View;

export interface JoiningHunt {
  steps?: number;
  calm?: number;
  only?: string[];
}

export async function joiningHunt(seed: number, { steps = 600, calm = 1_400, only }: JoiningHunt = {}): Promise<{ broken: string | null; joined: number }> {
  const random = seeded(seed * 104_729 + 7);
  const pick = <T>(all: readonly T[]): T => all[Math.floor(random() * all.length)]!;
  const figure = pick([1, 2, 3]);
  let fails = pick([0, 0.05, 0.3]);
  const turn = pick([2, 40, 400]);
  const kinds = only ?? pick([["join", "away"], ["join", "leave"], ["join", "restart", "off"], ["join", "away", "off"], ["join", "leave", "off", "full"], ["join", "crash"], ["join", "leave", "away", "dies"], ["join", "away", "leave", "restart", "crash", "cut", "full"], ["join", "lose"], ["join", "away", "backup"]]);
  const net = new Net();
  const all: Computer[] = [];
  for (const name of ["Ada", "Bob", "Cy", "Dee"]) all.push(await net.add(name, figure));
  const turns = new Map<Computer, { end: number; place: string | null }[]>(all.map((c) => [c, []]));
  net.lag = () => Math.floor(random() * 40);
  const awayAt = new Map<string, { at: number; from: Computer }>();
  const before = new Map<Computer, { who: string; sum: number }>();
  const yes = new Set<Computer>();
  const backups = new Map<Computer, { disk: string | null; kept: Computer["kept"] }>();
  let doubt = 0;
  let joined = 0;
  let t = 0;
  let broken: string | null = null;
  const log: string[] = [];
  const breaks = (what: string): void => void (broken ??= `run ${seed} step ${t} (${kinds.join("+")}, ${figure} turns): ${what}; ${all.map((c) => `${c.name} ${view(c).is} may ${c.may} runs ${turns.get(c)!.length}${c.on ? "" : " off"}${c.cut ? " cut" : ""}`).join(", ")}; ${log.slice(-8).join(" | ")}`);
  let crash: Computer | null = null;
  net.there = (_from, to, _path, body) => {
    if (crash && random() < 0.4) {
      const dies = crash;
      crash = null;
      dies.boot();
      if (dies.name === to) return null;
    }
    return random() < fails ? null : (body ?? {});
  };
  net.backAgain = (_from, _to, _path, answer) => (random() < fails ? null : answer);

  const quietly = async (work: () => unknown): Promise<boolean> => {
    try {
      await work();
      return true;
    } catch {
      return false;
    }
  };
  const act = async (kind: string): Promise<void> => {
    const c = pick(all);
    const other = pick(all.filter((one) => one !== c));
    log.push(`${t} ${kind} ${c.name}${kind === "join" ? ` with ${other.name}` : ""}`);
    if (kind === "join" && c.on && other.on) {
      await quietly(async () => {
        const { mine, theirs } = await c.showsCodeTo(other);
        if (mine === "" || theirs === "") return;
        if (mine !== theirs) breaks("the two words differ");
        const said = random() < 0.85;
        // Its turns from before are its own.
        if (said) yes.add(c);
        await c.joining.answerWords(said);
      });
      if (!["in", "waiting"].includes(view(c).is)) await quietly(() => c.joining.stopShowing());
    }
    if (kind === "leave" && ["in", "out", "waiting"].includes(view(c).is)) {
      await quietly(() => c.joining.alone());
    }
    if (kind === "away" && view(c).is === "keeper") {
      const others = view(c).computers.filter(({ self }) => !self);
      const one = others.length > 0 ? pick(others) : null;
      if (one && (await quietly(() => c.joining.takeAway(one.id)))) awayAt.set(one.id, { at: t, from: c });
    }
    if (kind === "restart") c.boot();
    if (kind === "crash") crash = c;
    if (kind === "dies") c.diesAfterWrites = 1 + Math.floor(random() * 3);
    if (kind === "off") c.on = !c.on;
    if (kind === "cut") c.cut = !c.cut;
    if (kind === "full") c.full = !c.full;
    if (kind === "lose") {
      [c.disk, c.kept] = [null, null];
      turns.set(c, []);
      yes.delete(c);
      c.boot();
      doubt = t + 2 * GONE_STEPS;
    }
    if (kind === "backup") {
      const was = backups.get(c);
      if (was && view(c).is === "keeper") {
        [c.disk, c.kept] = [was.disk, structuredClone(was.kept)];
        c.boot();
        doubt = t + 2 * GONE_STEPS;
      } else backups.set(c, { disk: c.disk, kept: structuredClone(c.kept) });
    }
  };
  /** The place a computer goes by now, and the list it belongs to. */
  const placeOf = (c: Computer): string | null => {
    const at = view(c);
    return at.is === "keeper" || at.is === "in" || at.is === "out" ? c.joining.self() : null;
  };
  const check = (): void => {
    for (const keeper of all) {
      const at = view(keeper);
      const lately = (place: string): boolean => awayAt.get(place)?.from === keeper && t - awayAt.get(place)!.at < GONE_STEPS;
      // Also once it has nobody left in its list: whoever it took away may still run what it had.
      if (at.is !== "keeper" && !(at.is === "single" && [...awayAt.keys()].some(lately))) continue;
      const here = new Set(at.computers.map(({ id }) => id));
      const counted = (c: Computer, place: string | null): boolean => c === keeper || (place !== null && (here.has(place) || lately(place)));
      let sum = 0;
      const who: string[] = [];
      for (const c of all) {
        const place = placeOf(c);
        // With those from before it joined: over the figure they may only grow fewer.
        if (counted(c, place)) {
          sum += Math.max(c.may, turns.get(c)!.length);
          who.push(c.name);
        }
        if (c !== keeper && place && here.has(place) && !yes.has(c)) breaks(`${c.name} is in a list without its owner's yes`);
      }
      const was = before.get(keeper);
      if (sum > figure && t > doubt && was && was.who === who.join() && sum > was.sum) breaks(`${sum} turns under ${keeper.name}'s list, ${was.sum} before`);
      before.set(keeper, { who: who.join(), sum });
    }
  };
  const step = async (): Promise<void> => {
    t++;
    net.ms += STEP_MS;
    for (const c of all) {
      turns.set(c, turns.get(c)!.filter(({ end }) => end > t));
      c.running = turns.get(c)!.length;
    }
    // At once, as they do: one reads while another writes.
    await Promise.all(all.filter((c) => c.on).map((c) => c.look()));
    for (const c of all) {
      const place = placeOf(c);
      while (c.on && turns.get(c)!.length < c.may && random() < 0.7) turns.get(c)!.push({ end: t + 1 + Math.floor(random() * turn), place });
      c.running = turns.get(c)!.length;
      if (view(c).is === "in") joined++;
    }
    check();
  };
  for (let i = 0; i < steps && !broken; i++) {
    if (random() < 0.05) await act(pick(kinds));
    await step();
  }
  fails = 0;
  crash = null;
  for (const c of all) Object.assign(c, { on: true, cut: false, full: false, diesAfterWrites: null });
  for (let i = 0; i < calm && !broken; i++) {
    for (const c of all) if (view(c).old) c.joining.lookedThrough();
    await step();
  }
  if (!broken) {
    for (const c of all) {
      const at = view(c);
      if (at.is === "waiting") breaks(`${c.name} waits for ever`);
      if (at.is === "in" && !all.some((k) => view(k).is === "keeper" && view(k).computers.some(({ id }) => id === c.joining.self()))) breaks(`${c.name} is in a list that doesn't have it`);
      if (at.is === "single" && c.may !== figure) breaks(`${c.name} is alone and may start ${c.may} of ${c.wants}`);
      if (at.is !== "keeper") continue;
      const here = all.filter((one) => at.computers.some(({ id }) => id === placeOf(one)));
      // One that lost its file is still in the list until its owner takes it away; its part waits for it.
      if (here.length < at.computers.length && !kinds.includes("lose") && !kinds.includes("backup")) breaks(`${c.name}'s list has ${at.computers.length}, and ${here.length} are there`);
      const sum = here.reduce((s, one) => s + one.may, 0);
      if (here.length === at.computers.length && sum !== figure) breaks(`not whole at the end: ${sum} of ${figure} under ${c.name}'s list`);
    }
  }
  return { broken, joined };
}
