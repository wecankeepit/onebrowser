/**
 * What a look at one version of a program found, kept once a version (cards NU6 and NU9): some of what Ask rests on was measured on the version of the day, and the programs update
 * themselves. The look is made in the background, soon after the start and after an update, so nobody's question waits for it.
 */
import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";

/** `checking`: this version hasn't been looked at yet, or is being looked at now. `refused`: `why` says what was found, `kind` which sort of finding where there are several, `tries` how many looks in a row came to nothing. */
export type CheckState = { state: "passed" } | { state: "checking" } | { state: "refused"; why: string; kind?: string; tries?: number };

/** `why` null: it passed. `settled`: another look at this version would say the same. */
export interface Finding {
  why: string | null;
  settled: boolean;
  kind?: string;
  /** What was read of this version on the way, kept with the verdict whichever way it went. */
  read?: unknown;
}

interface Verdict {
  version: string;
  model: string | null;
  /** What of ours it was held against (`against`): an onebrowser that knows more, or starts the program another way, looks again. */
  list: string;
  at: number;
  ok: boolean;
  settled?: true;
  why?: string;
  kind?: string;
  tries?: number;
  read?: unknown;
}

export interface VersionCheckDeps {
  /** Null where the program isn't switched on or isn't there: nothing is started. */
  binary: () => string | null;
  /** The model a turn naming none runs on, where one is configured. */
  model: () => string | undefined;
  version: (binary: string) => Promise<string | null>;
  /** Where the verdicts are kept over a restart. */
  file: string;
  now?: () => number;
}

/** A look that came to nothing is made again after this long; what was found stays so until the program or onebrowser changes. */
export const LOOK_AGAIN_MS = 3_600_000;
const KEPT = 20;

export class VersionCheck {
  readonly #deps: VersionCheckDeps;
  readonly #list: string;
  readonly #look: (at: { binary: string; model: string | undefined }) => Promise<Finding>;
  readonly #say: (version: string, finding: Finding) => void;
  #verdicts: Verdict[];
  #last: { version: string; model: string | null } | null = null;
  #looking: Promise<void> | null = null;

  constructor(deps: VersionCheckDeps, of: { against: unknown; look: (at: { binary: string; model: string | undefined }) => Promise<Finding>; say: (version: string, finding: Finding) => void }) {
    this.#deps = deps;
    this.#look = of.look;
    this.#say = of.say;
    this.#list = createHash("sha256").update(JSON.stringify(of.against)).digest("hex").slice(0, 16);
    this.#verdicts = this.#load();
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }

  #load(): Verdict[] {
    try {
      const kept: unknown = JSON.parse(readFileSync(this.#deps.file, "utf8"));
      return Array.isArray(kept) ? (kept as Verdict[]).filter((v) => typeof v?.version === "string" && typeof v.list === "string" && typeof v.ok === "boolean" && typeof v.at === "number") : [];
    } catch {
      // No file yet, or one that can't be read: every version is looked at again.
      return [];
    }
  }

  #verdict(at: { version: string; model: string | null } | null): Verdict | undefined {
    return at === null ? undefined : this.#verdicts.find((v) => v.version === at.version && v.model === at.model && v.list === this.#list);
  }

  /**
   * A strange tool belongs to the version, whatever the model or the arguments: found once, it stands for every start of that version until a look says otherwise. The newest that
   * found anything out decides; one that came to nothing says nothing.
   */
  #tools(at: { version: string } | null): Verdict | undefined {
    const known = at === null ? undefined : this.#verdicts.find((v) => v.version === at.version && (v.ok || v.settled));
    return known && !known.ok && known.kind === "tools" ? known : undefined;
  }

  #stateOf(at: { version: string; model: string | null } | null): CheckState {
    const own = this.#verdict(at);
    const verdict = own && (own.ok || own.settled) ? own : (this.#tools(at) ?? own);
    return !verdict ? { state: "checking" } : verdict.ok ? { state: "passed" } : { state: "refused", why: verdict.why ?? "its look says nothing", ...(verdict.kind ? { kind: verdict.kind } : {}), ...(verdict.tries ? { tries: verdict.tries } : {}) };
  }

  /** As last looked at, for the page. */
  state(): CheckState {
    return this.#stateOf(this.#last);
  }

  /** What the look read of the version last seen (`Finding.read`), passed or not. */
  protected get read(): unknown {
    return this.#verdict(this.#last)?.read;
  }

  /**
   * Whether the version that is installed now has passed. The version is read afresh (10 ms), since an update may have come since the last look; the look is never made while the caller
   * waits: a version not looked at yet is looked at in the background, and the answer is `checking`.
   */
  async now(): Promise<CheckState> {
    const binary = this.#deps.binary();
    // Gone, or switched off: what was found of it is no word on whatever comes next.
    if (binary === null) return (this.#last = null), { state: "checking" };
    const model = this.#deps.model() ?? null;
    const version = await this.#deps.version(binary).catch(() => null);
    this.#last = version === null ? null : { version, model };
    if (version === null) return { state: "checking" };
    const verdict = this.#verdict(this.#last);
    if (!verdict || (!verdict.ok && !verdict.settled && this.#now() - verdict.at >= LOOK_AGAIN_MS)) void this.#start(binary, { version, model });
    return this.#stateOf(this.#last);
  }

  /** The look under way, for a test and for the stop. */
  async settled(): Promise<void> {
    await this.#looking;
  }

  #start(binary: string, at: { version: string; model: string | null }): Promise<void> {
    this.#looking ??= (async () => {
      const finding = await this.#look({ binary, model: at.model ?? undefined }).catch((): Finding => ({ why: "the look failed", settled: false }));
      // An update in the middle of the look: what was found belongs to neither version.
      if ((await this.#deps.version(binary).catch(() => null)) !== at.version) return;
      const { why, kind } = finding;
      const before = this.#verdict(at);
      this.#keep({ ...at, list: this.#list, at: this.#now(), ok: why === null, ...(why === null ? {} : finding.settled ? { settled: true as const } : { tries: (before?.tries ?? 0) + 1 }), ...(why !== null ? { why } : {}), ...(kind ? { kind } : {}), ...(finding.read !== undefined ? { read: finding.read } : {}) });
      if (before === undefined || before.why !== (why ?? undefined)) this.#say(at.version, finding);
    })().finally(() => (this.#looking = null));
    return this.#looking;
  }

  #keep(verdict: Verdict): void {
    this.#verdicts = [verdict, ...this.#verdicts.filter((v) => !(v.version === verdict.version && v.model === verdict.model && v.list === verdict.list))].slice(0, KEPT);
    try {
      writeFileSync(`${this.#deps.file}.tmp`, JSON.stringify(this.#verdicts), { mode: 0o600 });
      renameSync(`${this.#deps.file}.tmp`, this.#deps.file);
    } catch {
      // Kept in memory; the next start looks again.
    }
  }
}

/** What is said of tools a program offers and we don't know. */
export const strangeWords = (names: readonly string[]): string =>
  `it has ${names.length === 1 ? "a tool" : "tools"} this onebrowser doesn't know: ${names.slice(0, 5).join(", ")}${names.length > 5 ? " and more" : ""}`;
