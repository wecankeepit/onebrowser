/**
 * Card NU3: a Mac without Apple's developer tools has `git`, `python3`, `swiftc`, `make` and the rest all the same: stand-ins, one file under many
 * names, that open an "install the developer tools" dialog when they are run (`xcrun` is a file of its own and does the same). So before one of them
 * is started, it has to be known from `xcode-select -p` that the tools are there. Where they are not, the start is turned into "no such program", which
 * every caller already handles, and one sentence per name says so in the log. src/spawn-guard.ts does this for everything the daemon starts.
 *
 * It is asked in the background, never while a start waits: a question that stands still must not hold up the daemon. Until it is known, the tools count
 * as not there. The daemon asks once as it starts, before it needs git, so on a Mac that has them this is known by then.
 */
import { existsSync, statSync } from "node:fs";
import { basename } from "node:path";

/** A folder nothing is in: a start from here fails as a program that is not installed does. */
export const NOT_THERE = "/var/empty/no-apple-developer-tools";
const STAND_INS = ["/usr/bin/git", "/usr/bin/xcrun"];

/** Is this file, links followed, one of the stand-ins? */
export function isStandIn(file: string, names: readonly string[] = STAND_INS): boolean {
  const identity = (path: string): string | null => {
    try {
      const at = statSync(path, { bigint: true });
      return `${at.dev}:${at.ino}`;
    } catch {
      return null;
    }
  };
  const found = identity(file);
  return found !== null && names.some((name) => identity(name) === found);
}

export interface MacTools {
  platform: NodeJS.Platform;
  isStandIn: (file: string) => boolean;
  /** What `xcode-select -p` prints, or null where it fails; a rejection where it doesn't answer. It can name a folder that is not there. */
  toolsFolder: () => Promise<string | null>;
  say: (sentence: string) => void;
}

export class AppleTools {
  readonly #deps: MacTools;
  #present = false;
  /** The last question was answered, with no. */
  #absent = false;
  #asking: Promise<void> | null = null;
  readonly #said = new Set<string>();

  constructor(deps: MacTools) {
    this.#deps = deps;
  }

  /** Asks whether the tools are there, one question at a time; done once that is known or no answer came. Never rejects. */
  look(): Promise<void> {
    if (this.#deps.platform !== "darwin" || this.#present) return Promise.resolve();
    this.#asking ??= this.#ask().finally(() => (this.#asking = null));
    return this.#asking;
  }

  async #ask(): Promise<void> {
    try {
      const folder = await this.#deps.toolsFolder();
      this.#present = folder !== null && existsSync(folder);
      this.#absent = !this.#present;
    } catch {
      this.#absent = false;
    }
  }

  /** What to start: `command` (the name the call gave, `file` where it was found), or a path nothing is at. Asked again, for the next start, until the tools are there. */
  instead(command: string, file: string | null): string {
    if (this.#deps.platform !== "darwin" || this.#present || file === null || !this.#deps.isStandIn(file)) return command;
    const why = this.#absent ? "Apple's developer tools are not installed on this Mac" : "this Mac hasn't said yet whether Apple's developer tools are installed";
    void this.look();
    const name = basename(command);
    const sentence = `${name} was not run: ${why}, so what needs ${name} is off`;
    if (!this.#said.has(sentence)) {
      this.#said.add(sentence);
      this.#deps.say(sentence);
    }
    return `${NOT_THERE}/${name}`;
  }
}
