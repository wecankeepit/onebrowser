/**
 * Card QM1 (contract multi-node §14.9): quiet counts on every node. It is the owner who wants quiet, not a machine.
 *
 * Each node's own heartbeat says the newest press it knows of, its own or another's (`quiet: {until, askedAt, by}`), and each node takes in what it
 * reads there. The newest press wins, by `askedAt`; ending quiet early is a press too, with `until` = `askedAt`, and is kept, so that a node back
 * after hours sees that quiet was ended. Everything that asks whether it is quiet still asks this node's own store, which holds the press that counts.
 */
import { NODE_ALIVE_MS } from "../holds/peer-nodes.ts";

export const QUIET_BEAT_FIELD = "quiet";
/** Card QM1 on ON1: under which name a rest's notice stands in `notice_told`: the profile and the moment this rest ends (another rest is another notice). */
export const restSubject = (profile: string, openUntil: number): string => `resting:${profile}:${openUntil}`;
/** The longest quiet the route takes; a longer one read elsewhere is not taken. */
export const QUIET_MAX_MS = 12 * 3_600_000;
/** An `askedAt` further ahead of this node's clock than this is not taken. */
export const QUIET_AHEAD_MS = 5 * 60_000;
/** How old a reading of another node's heartbeat may be before the phone rings, and how long a new one may take then. */
export const QUIET_NOTICE_AGE_MS = 60_000;
export const QUIET_NOTICE_WAIT_MS = 5_000;
/** The same for a visit that is due and for the notices put off: past this age the node was away (or without a line), and it waits longer for the reading. */
export const QUIET_VISIT_AGE_MS = 75_000;
export const QUIET_VISIT_WAIT_MS = 15_000;
/** How often the node looks whether a reading is due, and the age at which one is. */
export const QUIET_LOOK_MS = 20_000;
export const QUIET_READ_AGE_MS = 45_000;
/** A reading older than this says nothing about what the node knows now. */
const QUIET_READING_OLD_MS = 150_000;

/** One press: when quiet ends, when it was asked for, and on which node (null: this one, whose config gives it no name). ISO times. */
export interface QuietPress {
  until: string;
  askedAt: string;
  by: string | null;
}

/** Another node, while quiet is on, whose heartbeat doesn't show the press: `silent` when it isn't beating. */
export interface QuietElsewhere {
  node: string;
  state: "unknown" | "silent";
}

const NODE = /^[a-z0-9-]{1,32}$/;
const ms = (value: unknown): number => (typeof value === "string" ? Date.parse(value) : value instanceof Date ? value.getTime() : Number.NaN);

/** Whether `a` was pressed after `b`; two at the same moment go by the node's name, the later in the alphabet first. */
export function newerPress(a: QuietPress, b: QuietPress | null): boolean {
  if (b === null) return true;
  const [x, y] = [ms(a.askedAt), ms(b.askedAt)];
  return x === y ? (a.by ?? "") > (b.by ?? "") : x > y;
}

/**
 * A press made here: `minutes` of quiet, or its end (null). It beats the newest press known, whatever that one's clock said; `until` counts from
 * `askedAt`, so that a press is an end exactly when the two are the same.
 */
export function pressNow(known: QuietPress | null, minutes: number | null, now: number, by: string | null): QuietPress {
  const asked = Math.max(now, known === null ? 0 : ms(known.askedAt) + 1);
  return { until: new Date(asked + (minutes ?? 0) * 60_000).toISOString(), askedAt: new Date(asked).toISOString(), by };
}

/** The press in another node's heartbeat; null where it says none, or none that can be read; `ahead` where its clock is too far ahead of this node's. */
export function pressOf(value: unknown, now: number): QuietPress | { ahead: number; press: QuietPress } | null {
  if (typeof value !== "object" || value === null) return null;
  const { until, askedAt, by } = value as Record<string, unknown>;
  const [end, asked] = [ms(until), ms(askedAt)];
  if (!Number.isFinite(end) || !Number.isFinite(asked) || typeof by !== "string" || !NODE.test(by)) return null;
  if (end < asked || end - asked > QUIET_MAX_MS) return null;
  const press = { until: new Date(end).toISOString(), askedAt: new Date(asked).toISOString(), by };
  return asked > now + QUIET_AHEAD_MS ? { ahead: asked - now, press } : press;
}

/** What this node's heartbeat says of quiet; nothing where it has no name or knows of no press. */
export function quietField(press: QuietPress | null, node: string | null): Record<string, unknown> {
  const by = press?.by ?? node;
  return press === null || by === null ? {} : { [QUIET_BEAT_FIELD]: { until: press.until, askedAt: press.askedAt, by } };
}

export interface QuietPeersDeps {
  /** The other nodes, by name. */
  peers: () => readonly string[];
  heartbeat: (node: string) => Promise<Record<string, unknown> | null>;
  /** The press that counts here, and one from elsewhere taken in its place. */
  known: () => QuietPress | null;
  take: (press: QuietPress) => void;
  /** This node's own heartbeat sent now. */
  beat: () => void;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  now?: () => number;
}

interface Reading {
  /** When the read began. */
  at: number;
  lastSeen: number;
  press: QuietPress | null;
}

/** The other nodes' heartbeats, as far as quiet goes. Every reading of one made anywhere in the daemon comes through `saw`; the look of its own fills the gaps. */
export class QuietPeers {
  readonly #deps: QuietPeersDeps;
  readonly #readings = new Map<string, Reading>();
  readonly #reading = new Map<string, Promise<void>>();
  readonly #aheadSaid = new Set<string>();
  #timer: ReturnType<typeof setInterval> | null = null;

  constructor(deps: QuietPeersDeps) {
    this.#deps = deps;
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }

  /** A heartbeat of another node was read (`document` null: it has none), the read begun at `at`. */
  saw(node: string, document: Record<string, unknown> | null, at: number): void {
    const now = this.#now();
    const said = pressOf(document?.[QUIET_BEAT_FIELD], now);
    const press = said === null ? null : "ahead" in said ? said.press : said;
    if ((this.#readings.get(node)?.at ?? 0) <= at) this.#readings.set(node, { at, lastSeen: ms(document?.["lastSeen"]), press });
    if (said === null) return;
    if ("ahead" in said) {
      const key = `${said.press.by} ${said.press.askedAt}`;
      if (this.#aheadSaid.has(key) || !newerPress(said.press, this.#deps.known())) return;
      this.#aheadSaid.add(key);
      this.#deps.record({ level: "warn", type: "quiet.clock_off", msg: `${node} says quiet was pressed on ${said.press.by} ${Math.round(said.ahead / 60_000)} minutes from now by this machine's clock; not taken until then. One of the two clocks is wrong` });
      return;
    }
    if (newerPress(said, this.#deps.known())) this.#deps.take(said);
  }

  /** The other nodes' heartbeats read again where the last reading is older than `maxAgeMs`, for `waitMs` at most. Never throws: a reading that fails is no reason to wait longer. */
  async fresh(maxAgeMs: number, waitMs: number): Promise<void> {
    const now = this.#now();
    const old = this.#deps.peers().filter((node) => now - (this.#readings.get(node)?.at ?? 0) > maxAgeMs);
    if (old.length === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, waitMs);
    });
    await Promise.race([Promise.all(old.map((node) => this.#read(node))), late]);
    clearTimeout(timer);
  }

  #read(node: string): Promise<void> {
    const running = this.#reading.get(node);
    if (running) return running;
    const at = this.#now();
    const read = (async () => {
      try {
        this.saw(node, await this.#deps.heartbeat(node), at);
      } catch {
        // No line, or not paired: what is known stands.
      } finally {
        this.#reading.delete(node);
      }
    })();
    this.#reading.set(node, read);
    return read;
  }

  /** A press was made here: said to the others now. */
  pressed(): void {
    this.#deps.beat();
  }

  /** The nodes that haven't shown the press that counts, while quiet is on. */
  elsewhere(): QuietElsewhere[] {
    const press = this.#deps.known();
    const now = this.#now();
    if (press === null || ms(press.until) <= now || press.until === press.askedAt) return [];
    const out: QuietElsewhere[] = [];
    for (const node of this.#deps.peers()) {
      const reading = this.#readings.get(node);
      if (reading?.press && reading.press.askedAt === press.askedAt && (press.by === null || reading.press.by === press.by)) continue;
      // Judged at the reading: a reading is up to a minute old itself.
      const silent = reading !== undefined && now - reading.at < QUIET_READING_OLD_MS && !(reading.at - reading.lastSeen < NODE_ALIVE_MS);
      out.push({ node, state: silent ? "silent" : "unknown" });
    }
    return out;
  }

  /** One look: the readings that are due, and, while a node hasn't shown the press, that node's at every look. */
  async look(): Promise<void> {
    const waiting = new Set(this.elsewhere().filter((one) => one.state === "unknown").map((one) => one.node));
    const now = this.#now();
    await Promise.all(this.#deps.peers().filter((node) => waiting.has(node) || now - (this.#readings.get(node)?.at ?? 0) >= QUIET_READ_AGE_MS).map((node) => this.#read(node)));
  }

  start(): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => void this.look(), QUIET_LOOK_MS);
    this.#timer.unref?.();
    void this.look();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }
}
