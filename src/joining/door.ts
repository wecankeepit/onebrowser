/**
 * Letting a computer in (docs/joining-ceremony.md, section 1): the side where the code is typed. All of it in memory only, so a restart undoes everything.
 *
 * Nothing here decides who may press or who is asking: the routes do (src/api/joining.ts). `device` is Tailscale's lasting id of whoever sent it.
 */
import { randomBytes } from "node:crypto";
import { readName } from "./names.ts";
import { codeFor, derive, digest, mac, publicBytes, same, seal, secretOf, shared, slotOf, unseal, wordsOf } from "./seal.ts";

export const VERSION = 1;
/** From when a note arrives, or a code is shown, to its end. */
export const CODE_MS = 10 * 60_000;
export const NOTE_MAX = 4_096;
const NOTES_MAX = 10;
const CLOSED_FOR_MS = 60 * 60_000;
const CLOSED_MAX = 1_000;
export const SLOT = /^[0-9a-f]{32}$/;
/** 32 bytes in base64. */
export const bytes32 = (value: unknown): Buffer | null => {
  if (typeof value !== "string" || value.length !== 44) return null;
  const bytes = Buffer.from(value, "base64");
  return bytes.length === 32 && bytes.toString("base64") === value ? bytes : null;
};

/** What both sides seal and compare with, in one place. `S` the code's secret, `D` what the two pairs share, `A` the new computer's key, `B` the other's. */
export const steps = {
  note: (S: Buffer) => derive([S], "note"),
  answer: (S: Buffer, D: Buffer, A: Buffer, B: Buffer, note: string) => derive([S, D], "answer", A, B, digest(note)),
  open: (S: Buffer, D: Buffer, A: Buffer, B: Buffer) => derive([S, D], "open", A, B),
  say: (S: Buffer, D: Buffer, A: Buffer, B: Buffer, yes: boolean, T: Buffer) => mac(derive([S, D], yes ? "yes" : "no", A, B), T),
  transcript: (note: string, A: Buffer, B: Buffer, nM: Buffer, name: string, host: string, nL: Buffer) => digest(note, A, B, nM, name, host, nL),
};

export interface Mine {
  publicKey: string;
  privateKey: string;
  /** This computer's full name on the tailnet, by its own Tailscale. */
  host: string;
  name: string;
}
interface Note {
  sealed: string;
  /** The hash of what takes this one note back. */
  back: Buffer;
  at: number;
}
interface Slot {
  phase: "found" | "answered" | "opened";
  device: string;
  note: string;
  back: Buffer;
  at: number;
  mine: Mine;
  key: string;
  name: string;
  nL: Buffer;
  S: Buffer;
  D: Buffer;
  nM: Buffer;
  answer: string | null;
  T: Buffer | null;
}
export type Why = "used" | "no" | "cancelled" | "late" | "joined";
/** What the page shows of the one that is on its way in. */
export interface Coming {
  slot: string;
  name: string;
  phase: Slot["phase"] | "over";
  words: string | null;
  why: Why | null;
}

export class Door {
  readonly #steady: () => number;
  readonly #notes = new Map<string, Map<string, Note>>();
  #slots = new Map<string, Slot>();
  readonly #closed = new Map<string, number>();
  #last: Coming | null = null;

  constructor(steady: () => number) {
    this.#steady = steady;
  }

  #tidy(): void {
    const now = this.#steady();
    for (const [slot, by] of this.#notes) {
      for (const [device, note] of by) if (now - note.at >= CODE_MS) by.delete(device);
      if (by.size === 0) this.#notes.delete(slot);
    }
    for (const [slot, { at }] of this.#slots) if (now - at >= CODE_MS) this.#close(slot, "late");
    for (const [slot, at] of this.#closed) if (now - at >= CLOSED_FOR_MS || this.#closed.size > CLOSED_MAX) this.#closed.delete(slot);
  }

  #close(slot: string, why: Why): void {
    const was = this.#slots.get(slot);
    this.#slots.delete(slot);
    this.#notes.delete(slot);
    this.#closed.set(slot, this.#steady());
    if (was && this.#last?.slot === slot) this.#last = { ...this.#last, phase: "over", why };
  }

  /** Whether this device has something here: then nothing pressed on it counts here. */
  has(device: string): boolean {
    this.#tidy();
    return [...this.#notes.values()].some((by) => by.has(device)) || [...this.#slots.values()].some((slot) => slot.device === device);
  }
  /** Whether any device has something here. */
  any(): boolean {
    this.#tidy();
    return this.#notes.size > 0 || this.#slots.size > 0;
  }
  /** Whether somebody is being let in. */
  busy(): boolean {
    this.#tidy();
    return this.#slots.size > 0;
  }

  /** 3: a note, kept by its slot and its device; a device's newer one takes the older's place. */
  leave(device: string, body: Record<string, unknown>): boolean {
    this.#tidy();
    const { slot, note, back } = body;
    const hash = bytes32(back);
    if (typeof slot !== "string" || !SLOT.test(slot) || typeof note !== "string" || note.length > NOTE_MAX || !hash || this.#closed.has(slot) || this.#slots.has(slot)) return false;
    for (const [other, by] of this.#notes) {
      by.delete(device);
      if (by.size === 0) this.#notes.delete(other);
    }
    if ([...this.#notes.values()].reduce((sum, by) => sum + by.size, 0) >= NOTES_MAX) return false;
    if (!this.#notes.has(slot)) this.#notes.set(slot, new Map());
    this.#notes.get(slot)!.set(device, { sealed: note, back: hash, at: this.#steady() });
    return true;
  }

  /** 4: the note that this code opens, that names this very computer, and whose key gives this very code. */
  async find(code: string, mine: Mine): Promise<{ slot: string; name: string } | null> {
    const S = await secretOf(code);
    const slot = slotOf(S);
    this.#tidy();
    for (const [device, note] of [...(this.#notes.get(slot) ?? [])]) {
      const inside = unseal(steps.note(S), note.sealed, "note", VERSION, CODE_MS);
      const [A, r, nL, name] = [publicBytes(inside?.["key"]), bytes32(inside?.["r"]), bytes32(inside?.["nL"]), readName(inside?.["name"])];
      if (!inside || !A || !r || !nL || !name || inside["to"] !== mine.host) continue;
      const key = A.toString("base64");
      const D = shared(mine.privateKey, key);
      if (!D || key === mine.publicKey || (await codeFor(key, r)) !== code) continue;
      // Asked again: the two hashes took a while.
      this.#tidy();
      if (this.#notes.get(slot)?.get(device) !== note) continue;
      for (const other of [...this.#slots.keys()]) this.#close(other, "cancelled");
      this.#notes.delete(slot);
      this.#slots.set(slot, { phase: "found", device, note: note.sealed, back: note.back, at: note.at, mine, key, name, nL, S, D, nM: randomBytes(32), answer: null, T: null });
      this.#last = { slot, name, phase: "found", words: null, why: null };
      return { slot, name };
    }
    return null;
  }

  /** 6: its owner said yes here. False: it is over meanwhile. */
  agree(slot: string): boolean {
    this.#tidy();
    const it = this.#slots.get(slot);
    if (!it || it.phase !== "found") return false;
    const [A, B] = [Buffer.from(it.key, "base64"), Buffer.from(it.mine.publicKey, "base64")];
    it.answer = seal(steps.answer(it.S, it.D, A, B, it.note), { name: it.mine.name, host: it.mine.host, nM: it.nM.toString("base64") }, "answer", VERSION, CODE_MS);
    it.phase = "answered";
    this.#last = { ...this.#last!, phase: "answered" };
    return true;
  }

  /** 7: what the new computer hears when it asks. */
  fetch(device: string, slot: unknown): Record<string, unknown> {
    this.#tidy();
    const it = typeof slot === "string" ? this.#slots.get(slot) : undefined;
    if (it?.device === device) return it.answer ? { is: "answer", key: it.mine.publicKey, sealed: it.answer } : { is: "waiting" };
    return { is: typeof slot === "string" && this.#notes.get(slot)?.has(device) ? "waiting" : "over" };
  }

  /** 7: the new computer took another's answer, or a new code. */
  back(device: string, { slot, w }: Record<string, unknown>): void {
    this.#tidy();
    const shown = bytes32(w);
    if (typeof slot !== "string" || !shown) return;
    const hash = digest(shown);
    if (this.#notes.get(slot)?.get(device)?.back.equals(hash)) this.#notes.get(slot)!.delete(device);
    const it = this.#slots.get(slot);
    if (it?.device === device && it.phase !== "opened" && it.back.equals(hash)) this.#close(slot, "used");
  }

  /** 8: its number, which it had fixed before it saw ours. Then both can show the words. */
  open(device: string, { slot, sealed }: Record<string, unknown>): boolean {
    this.#tidy();
    const it = typeof slot === "string" ? this.#slots.get(slot) : undefined;
    if (!it || it.device !== device || it.phase === "found") return false;
    if (it.phase === "opened") return true;
    const [A, B] = [Buffer.from(it.key, "base64"), Buffer.from(it.mine.publicKey, "base64")];
    const nL = bytes32(unseal(steps.open(it.S, it.D, A, B), sealed, "open", VERSION, CODE_MS)?.["nL"]);
    if (!nL || !digest(nL).equals(it.nL)) return false;
    it.T = steps.transcript(it.note, A, B, it.nM, it.mine.name, it.mine.host, nL);
    it.phase = "opened";
    this.#last = { ...this.#last!, phase: "opened", words: wordsOf(it.T) };
    return true;
  }

  /** 11: the yes or no said there. `join` writes it into the list; if it throws, nothing has changed and the yes may come again. */
  say(device: string, { slot, yes, proof }: Record<string, unknown>, join: (who: { key: string; name: string; device: string; slot: string }) => void): void {
    this.#tidy();
    const it = typeof slot === "string" ? this.#slots.get(slot) : undefined;
    if (!it?.T || it.device !== device || typeof yes !== "boolean") return;
    if (!same(steps.say(it.S, it.D, Buffer.from(it.key, "base64"), Buffer.from(it.mine.publicKey, "base64"), yes, it.T), proof)) return;
    if (yes) join({ key: it.key, name: it.name, device, slot: slot as string });
    this.#close(slot as string, yes ? "joined" : "no");
  }

  /** Whether this slot is still open for this key. */
  isOpen(slot: string, key: string): boolean {
    this.#tidy();
    return this.#slots.get(slot)?.key === key;
  }
  /** Closed for good: nothing said under it later counts. */
  shut(slot: string, why: Why): void {
    this.#close(slot, why);
  }
  cancel(): void {
    for (const slot of [...this.#slots.keys()]) this.#close(slot, "cancelled");
  }
  coming(): Coming | null {
    this.#tidy();
    return this.#last;
  }
  /** The page has seen how it ended. */
  seen(): void {
    if (this.#last?.phase === "over") this.#last = null;
  }
}
