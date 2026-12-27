/**
 * Which of the person's other computers could answer a program request (docs/another-computer.md). Each says so in its own heartbeat copy
 * (`nodes/{node}/status/heartbeat`), `programRequests: {takes, skips, room}`: the programs it answers for now, whether it takes a level that skips a program's
 * checks, and how many more requests it would run at once. It says nothing while it takes no requests, and an older build never does: a computer that says nothing
 * is not counted on, so that a request is never left for one that wouldn't take it.
 *
 * Read only when a request is about to be left, and kept a few seconds. Program names and counts only.
 */
import type { ResolvedConfig } from "../config/load.ts";
import { NODE_ALIVE_MS } from "../holds/peer-nodes.ts";
import { peerNodes } from "../holds/peers.ts";

export const REQUESTS_BEAT_FIELD = "programRequests";
/** How long the others' word is kept before it is read again: the queue is asked every 5 s while it is busy. */
export const OTHERS_KEPT_MS = 15_000;

/** What a computer says of itself. */
export interface Answers {
  takes: readonly string[];
  skips: boolean;
  /** Whether it takes a request that names tools, files or a level of its own. A computer that doesn't say takes them, as every version before this word did. */
  tools: boolean;
  room: number;
}

/** A heartbeat's word, or null: none, not of that shape, or from a computer not heard of for as long as makes it asleep. */
export function answersOf(heartbeat: Record<string, unknown> | null, now: number): Answers | null {
  const seen = heartbeat?.["lastSeen"];
  const at = typeof seen === "string" || seen instanceof Date ? new Date(seen).getTime() : Number.NaN;
  if (!(now - at < NODE_ALIVE_MS)) return null;
  const said = heartbeat?.[REQUESTS_BEAT_FIELD] as { takes?: unknown; skips?: unknown; tools?: unknown; room?: unknown } | null | undefined;
  if (!said || typeof said !== "object" || !Array.isArray(said.takes)) return null;
  return { takes: said.takes.filter((site): site is string => typeof site === "string"), skips: said.skips === true, tools: said.tools !== false, room: Number.isInteger(said.room) ? Math.max(0, said.room as number) : 0 };
}

/** The other computers the settings name: in `holds.peers`, and wherever a program's turns are split. */
export function otherComputers(config: Pick<ResolvedConfig, "node" | "holds" | "programs">): string[] {
  const split = Object.values(config.programs?.surfaces ?? {}).flatMap((settings) => Object.keys(settings?.parallel_peers ?? {}));
  return [...new Set([...peerNodes(config.holds.peers), ...split])].filter((node) => node !== config.node);
}

export interface OthersDeps {
  /** The other computers' names, this one's not among them. */
  nodes: () => readonly string[];
  heartbeat: (node: string) => Promise<Record<string, unknown> | null>;
  now?: () => number;
}

export class Others {
  readonly #deps: OthersDeps;
  #kept: { at: number; list: Answers[] } | null = null;

  constructor(deps: OthersDeps) {
    this.#deps = deps;
  }

  /** What the ones that are awake say. One that can't be read is not counted on. */
  async list(): Promise<readonly Answers[]> {
    const at = (this.#deps.now ?? Date.now)();
    if (this.#kept && at >= this.#kept.at && at - this.#kept.at < OTHERS_KEPT_MS) return this.#kept.list;
    const said = await Promise.all(this.#deps.nodes().map(async (node) => answersOf(await this.#deps.heartbeat(node).catch(() => null), at)));
    const list = said.filter((one): one is Answers => one !== null);
    this.#kept = { at, list };
    return list;
  }
}
