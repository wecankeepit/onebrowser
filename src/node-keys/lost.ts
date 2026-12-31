/**
 * Card LC (26 December 2026): "a computer is lost". Which keys each other computer had, by name, so that each can be replaced where it was made.
 *
 * It is told by the heartbeats this node reads anyway (`nodeKeys.holds`): nothing new travels, nothing more is read, no value is ever here. What a
 * computer said is kept in a small file (names and times), because a lost computer may be written by whoever has it, may no longer be in the config,
 * and may have to be looked up while the paired service does not answer. A name once held is never dropped from it: that computer knew it.
 *
 * A tick is the owner's own note that a key was replaced, with its time. It changes no key anywhere.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { ENV_KEYS } from "../payments/service.ts";
import { catalogIdOf, keysUrlOf, providerName } from "../payments/providers.ts";
import { saidOfKeys } from "./documents.ts";
import { accountIdOf, KEY_NAME, NODE_NAME, TEST_NAME, type ConfigName } from "./names.ts";

/** How stale the kept time a computer was last heard from may be: names are written at once, a time alone at most this often. */
export const SEEN_KEPT_MS = 3_600_000;
/** More names than this are not kept for one computer: a heartbeat is another machine's word. */
const NAMES_MAX = 500;

interface Known {
  /** When this node first read that the computer has it. */
  since: number;
  /** When the computer last said it has it. */
  last: number;
  /** The time inside the box it came in, as the computer says it; null for one entered there. */
  sent: number | null;
}
interface Computer {
  /** Its own `lastSeen` in the newest heartbeat read. */
  seen: number | null;
  /** When it last said anything of keys; null where it never has. */
  said: number | null;
  names: Record<string, Known>;
  /** What its owner calls it, for one that joined (its `node` is the id of its key). */
  called?: string;
  replaced: Record<string, number>;
}
interface State {
  version: 1;
  computers: Record<string, Computer>;
}

export interface LostKey {
  name: string;
  /** A payment account by its label; null where the name says it all. */
  label: string | null;
  provider: string | null;
  /** The provider's own page for its keys, from the catalog; null where the catalog has none. */
  keysUrl: string | null;
  /** What uses it by this node's config. */
  usedBy: string[];
  /** The computer no longer lists it: when it last did. Null where it still does. */
  until: string | null;
  replacedAt: string | null;
}
export interface LostComputer {
  node: string;
  /** What it's called: a joined computer's name, else its `node`. */
  name: string;
  lastSeen: string | null;
  /** Whether it has ever said which keys it has. */
  speaks: boolean;
  /** Read just now, not only remembered. */
  fresh: boolean;
  /** Still one of this node's computers by its config. */
  named: boolean;
  keys: LostKey[];
}

export interface LostDeps {
  file: string;
  self: () => string;
  peers: () => readonly string[];
  /** One heartbeat read now; it reaches {@link LostComputers.saw} by the reader's own hook or by this call's answer. */
  heartbeat: (node: string) => Promise<Record<string, unknown> | null>;
  names: () => readonly ConfigName[];
  accounts: () => readonly { id: string; provider: string; label: string }[];
  now?: () => number;
}

export class LostComputers {
  readonly #deps: LostDeps;
  readonly #now: () => number;
  #state: State = { version: 1, computers: {} };
  /** The file is there and could not be read: nothing is written over it. */
  readonly unreadable: boolean;
  /** The `seen` last written, by node. */
  readonly #written = new Map<string, number>();

  constructor(deps: LostDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
    let unreadable = false;
    if (existsSync(deps.file)) {
      try {
        const raw = JSON.parse(readFileSync(deps.file, "utf8")) as State | null;
        if (raw?.version === 1 && typeof raw.computers === "object" && raw.computers !== null) this.#state = raw;
        else unreadable = true;
      } catch {
        unreadable = true;
      }
    }
    this.unreadable = unreadable;
    for (const [node, computer] of Object.entries(this.#state.computers)) this.#written.set(node, computer.seen ?? 0);
  }

  /** Every heartbeat of another node read anywhere passes here. Never throws: a full disk must not stop the reader. */
  saw(node: string, document: Record<string, unknown> | null, called?: string): void {
    if (!document || !NODE_NAME.test(node) || node === this.#deps.self()) return;
    const says = saidOfKeys(document);
    const had = this.#of(node);
    const seen = Math.max(had?.seen ?? 0, says.lastSeen ?? 0) || null;
    // An older heartbeat than one already read says nothing new.
    if (had?.seen != null && says.lastSeen !== null && says.lastSeen < had.seen) return;
    const names = { ...had?.names };
    const name = called ?? had?.called;
    let changed = had === null || name !== had.called;
    // A daemon that has just started has not looked at its keys yet and lists nothing at all: that is not a word on any of them.
    const spoke = says.speaks && says.holds.length + says.asks.length > 0;
    const at = says.lastSeen ?? this.#now();
    if (spoke) {
      for (const row of says.holds) {
        if (row.name === TEST_NAME) continue;
        const old = Object.hasOwn(names, row.name) ? names[row.name]! : null;
        if (!old && Object.keys(names).length >= NAMES_MAX) continue;
        if (!old || old.sent !== row.sent || (had?.said ?? 0) > old.last) changed = true;
        names[row.name] = { since: old?.since ?? at, last: at, sent: row.sent };
      }
      // One that was listed the last time and is not now: its `last` stays behind, and that is worth writing down.
      const listed = new Set(says.holds.map((row) => row.name));
      if (had && Object.entries(names).some(([name, row]) => !listed.has(name) && row.last === had.said)) changed = true;
    }
    this.#state = { ...this.#state, computers: { ...this.#state.computers, [node]: { seen, said: spoke ? at : (had?.said ?? null), names, ...(name === undefined ? {} : { called: name }), replaced: had?.replaced ?? {} } } };
    if (!changed && (seen ?? 0) - (this.#written.get(node) ?? 0) < SEEN_KEPT_MS) return;
    try {
      this.#save();
    } catch {
      // Tried again at the next heartbeat that brings a change, or within the hour.
    }
  }

  async view(): Promise<{ self: string; unreadable: boolean; computers: LostComputer[] }> {
    const peers = this.#deps.peers().filter((node) => node !== this.#deps.self());
    const fresh = new Set<string>();
    await Promise.all(
      peers.map(async (node) => {
        try {
          const document = await this.#deps.heartbeat(node);
          this.saw(node, document);
          if (document) fresh.add(node);
        } catch {
          // What it said before stands.
        }
      }),
    );
    const others = Object.keys(this.#state.computers).filter((node) => !peers.includes(node) && node !== this.#deps.self()).sort();
    return { self: this.#deps.self(), unreadable: this.unreadable, computers: [...peers.map((node) => this.#line(node, true, fresh.has(node))), ...others.map((node) => this.#line(node, false, false))] };
  }

  /** The owner's note that a key of a lost computer was replaced, or that it was not after all. False where that computer never had such a name. */
  note(node: string, name: string, replaced: boolean): boolean {
    const computer = this.#of(node);
    if (!computer || !Object.hasOwn(computer.names, name)) return false;
    const { [name]: _old, ...rest } = computer.replaced;
    const before = this.#state;
    this.#state = { ...this.#state, computers: { ...this.#state.computers, [node]: { ...computer, replaced: replaced ? { ...rest, [name]: this.#now() } : rest } } };
    try {
      this.#save();
    } catch (error) {
      this.#state = before;
      throw error;
    }
    return true;
  }

  #of(node: string): Computer | null {
    return Object.hasOwn(this.#state.computers, node) ? this.#state.computers[node]! : null;
  }

  #line(node: string, named: boolean, fresh: boolean): LostComputer {
    const computer = this.#of(node);
    const iso = (at: number | null | undefined): string | null => (at == null ? null : new Date(at).toISOString());
    const known = new Map(this.#deps.names().map((row) => [row.name, row]));
    const accounts = new Map(this.#deps.accounts().map((row) => [row.id, row]));
    const keys = Object.entries(computer?.names ?? {})
      .filter(([name]) => KEY_NAME.test(name))
      .map(([name, row]): LostKey => {
        const provider = providerOf(name, accounts);
        const ticked = Object.hasOwn(computer!.replaced, name) ? computer!.replaced[name]! : null;
        const id = accountIdOf(name);
        return {
          name,
          label: id === null ? null : (accounts.get(id)?.label ?? null),
          provider: provider && providerName(provider),
          keysUrl: provider && keysUrlOf(provider),
          usedBy: known.get(name)?.usedBy ?? [],
          until: row.last < (computer!.said ?? 0) ? iso(row.last) : null,
          // A key sent to that computer after the tick is another key than the one replaced.
          replacedAt: ticked !== null && (row.sent ?? 0) <= ticked ? iso(ticked) : null,
        };
      })
      .sort((a, b) => ((a.label ?? a.name).toLowerCase() < (b.label ?? b.name).toLowerCase() ? -1 : 1));
    return { node, name: computer?.called ?? node, lastSeen: iso(computer?.seen), speaks: computer?.said != null, fresh, named, keys };
  }

  #save(): void {
    if (this.unreadable) throw new Error("lost-computers.json could not be read, so nothing is written over it");
    mkdirSync(dirname(this.#deps.file), { recursive: true });
    const beside = `${this.#deps.file}.new`;
    rmSync(beside, { force: true });
    writeFileSync(beside, `${JSON.stringify(this.#state, null, 1)}\n`, { mode: 0o600, flag: "wx" });
    renameSync(beside, this.#deps.file);
    for (const [node, computer] of Object.entries(this.#state.computers)) this.#written.set(node, computer.seen ?? 0);
  }
}

/** Whose key a name is, by the payment accounts and the daemon's own keys; an account this node no longer has by the provider its id begins with. */
function providerOf(name: string, accounts: ReadonlyMap<string, { provider: string }>): string | null {
  const id = accountIdOf(name);
  if (id === null) return ENV_KEYS.find((row) => row.name === name)?.provider ?? null;
  return accounts.get(id)?.provider ?? catalogIdOf(id.replace(/-[0-9a-f]+$/, ""));
}
