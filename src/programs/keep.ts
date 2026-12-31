/**
 * `keep: false` on a request over the bridge (contract program-seats §37): what a turn leaves on this computer goes when it has ended, before its ending is written, and the answer names
 * what couldn't go. A request without the field never comes here.
 *
 * The words in `KeptItem` are read by a person who asked for nothing to be kept: no path, no id and no account in them, and nothing a program said.
 */
import type { Adapter } from "./types.ts";

/** How long the removing may hold a request's ending, over all the turns it took: the answer matters more. */
export const REMOVE_MS = 10_000;

export interface KeptItem {
  what: string;
  why: string;
}

/** What one request's turns left behind, and what is left of the time to remove it. One request may take several turns (a renewed sign-in, the next candidate), and each leaves its own. */
export class Kept {
  readonly #items: KeptItem[] = [];
  #left: number;

  constructor(ms = REMOVE_MS) {
    this.#left = ms;
  }

  add(...items: readonly KeptItem[]): void {
    for (const { what, why } of items) if (!this.#items.some((i) => i.what === what && i.why === why)) this.#items.push({ what, why });
  }

  list(): KeptItem[] {
    return this.#items.map((i) => ({ ...i }));
  }

  /** One step of the removing, waited for while there is time: "slow" where there is none left. The step itself goes on. */
  async within<T>(step: () => Promise<T>): Promise<T | "slow"> {
    if (this.#left <= 0) return "slow";
    const from = performance.now();
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([step(), new Promise<"slow">((done) => (timer = setTimeout(() => ((this.#left = 0), done("slow")), this.#left)))]);
    } finally {
      clearTimeout(timer);
      this.#left -= performance.now() - from;
    }
  }
}

const AGAIN = "it is tried once more when onebrowser next starts";
export const FOLDER_STAYS: KeptItem = { what: "the turn's folder, with the files that went in and came out", why: `this computer couldn't delete it; ${AGAIN}` };

/** A program's own copy of the conversation that is still there, and why. */
export const copyStays = (name: string, why: "slow" | "refused" | "unclear"): KeptItem => ({
  what: `${name}'s own copy of the conversation`,
  why: why === "slow" ? `removing it took too long to wait for; ${AGAIN}` : why === "refused" ? `it couldn't be removed; ${AGAIN}` : "it couldn't be told for certain which one it is, and another must not be removed in its place",
});

export interface RemoveWith {
  kept: Kept;
  home: string;
  dataDir?: string | undefined;
  /** Runs the program's own command; absent, there is no way to. */
  run?: (args: string[]) => Promise<unknown>;
}

/** Removes a program's own copy of one turn's conversation, by that conversation's id alone. False where it is still there, which `kept` then names. */
export async function removeCopy(adapter: Adapter, session: string, by: RemoveWith): Promise<boolean> {
  const name = adapter.leaves?.name ?? adapter.surface;
  if (adapter.removeSession) {
    let gone = false;
    try {
      gone = adapter.removeSession(session, by.home, by.dataDir, true);
    } catch {
      /* named below */
    }
    if (!gone) by.kept.add(copyStays(name, "refused"));
    return gone;
  }
  const command = adapter.leaves?.remove ?? adapter.sessionCleanup;
  if (!command) return true;
  const args = command(session);
  if (!args) {
    by.kept.add(copyStays(name, "unclear"));
    return false;
  }
  const { run } = by;
  const once = async () => {
    try {
      return await run!(args);
    } catch {
      return null;
    }
  };
  const said = run ? await by.kept.within(once) : null;
  if (said === "slow") by.kept.add(copyStays(name, "slow"));
  else if ((said as { code?: unknown } | null | undefined)?.code !== 0) by.kept.add(copyStays(name, "refused"));
  else return true;
  return false;
}
