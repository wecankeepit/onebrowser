import { readFileSync, statSync } from "node:fs";

const DAY_MS = 86_400_000;
const CHECK_EVERY_MS = 3_600_000;
const FILE_MAX = 1_048_576;
/** An id's shape: `opencode-go/minimax-m4`, `anthropic/claude-haiku-5-5`. A longer or odder string is not taken. */
export const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/;
/** The only surface the table gives a default for (the schema refuses `default_model` elsewhere). */
const SURFACE = "opencode";

export interface DefaultPickDeps {
  /** The rows file's path (`seats.openrouter_table`), or null where none is configured. */
  table: () => string | null;
  /** This machine's own list for the surface (the config's `models`). */
  listed: (surface: string) => readonly string[];
  /** The config's `default_model` for the surface. */
  configured: (surface: string) => string | undefined;
  /** A turn of the surface is running: the file is not read now. */
  busy?: (surface: string) => boolean;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  /** The newest event of a type whose message matches `like` (`%` as the store's), or null. */
  newestEvent: (type: string, like?: string) => { msg: string } | null;
  read?: (path: string) => string;
  size?: (path: string) => number;
  now?: () => number;
}

type Source = "file" | "config" | "none";
type FileKind = "ok" | "no table configured" | "unreadable" | "over 1 MB" | "not JSON" | "no pick in it" | "not an id" | "not read yet";

export class DefaultPick {
  readonly #deps: DefaultPickDeps;
  #file: { id: string | null; kind: FileKind } = { id: null, kind: "not read yet" };
  #readAt: number | null = null;
  #dirty = false;
  /** The last id a read of this process gave (null: none, or the last real answer named none). */
  #lastGood: string | null = null;
  /** The last read failed in a way a pull can cause: it is read again at the next hourly look. */
  #retry = false;
  #said: string | null | undefined;
  readonly #warned = new Set<string>();
  #timer: NodeJS.Timeout | null = null;

  constructor(deps: DefaultPickDeps) {
    this.#deps = deps;
  }

  /** Read the file again: at start and after a config reload. Waits (and is read at the next hourly look) while a turn of the surface runs. */
  refresh(): void {
    if (this.#deps.busy?.(SURFACE)) {
      this.#dirty = true;
      return;
    }
    this.#dirty = false;
    this.#readAt = (this.#deps.now ?? Date.now)();
    const read = this.#readFile();
    if (read.kind === "unreadable" || read.kind === "not JSON" || read.kind === "over 1 MB") {
      // A read during a pull: the last good id stays; with none, the config's line runs, and either way it is read again in an hour.
      this.#retry = true;
      this.#file = this.#lastGood !== null ? { id: this.#lastGood, kind: "ok" } : read;
    } else {
      this.#retry = false;
      this.#lastGood = read.id;
      this.#file = read;
    }
    this.pick(SURFACE);
  }

  /** Hourly look: reads where a read is wanted (after a reload that waited) or a day has passed. */
  start(): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => {
      const now = (this.#deps.now ?? Date.now)();
      if (this.#dirty || this.#retry || this.#readAt === null || now - this.#readAt >= DAY_MS) this.refresh();
    }, CHECK_EVERY_MS);
    this.#timer.unref();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  /** The model a request naming none runs on `surface`, or undefined. Reads nothing. */
  pick(surface: string): string | undefined {
    if (surface !== SURFACE) return this.#deps.configured(surface);
    // Nothing has been read: the config's line answers, and nothing is settled or said (the first `refresh()` says the way it is).
    if (this.#readAt === null) return this.#deps.configured(surface);
    const listed = this.#deps.listed(surface);
    const filePick = this.#file.id;
    let model: string | undefined;
    let source: Source = "none";
    if (filePick !== null) {
      if (listed.includes(filePick)) {
        model = filePick;
        source = "file";
      } else if (listed.length > 0) this.#unlisted(filePick);
    }
    if (model === undefined) {
      const configured = this.#deps.configured(surface);
      if (configured !== undefined) {
        model = configured;
        source = "config";
      }
    }
    this.#settle(model ?? null, source);
    return model;
  }

  #readFile(): { id: string | null; kind: FileKind } {
    const path = this.#deps.table();
    if (!path) return { id: null, kind: "no table configured" };
    let text: string;
    try {
      const size = (this.#deps.size ?? ((p: string) => statSync(p).size))(path);
      if (size > FILE_MAX) return { id: null, kind: "over 1 MB" };
      text = (this.#deps.read ?? ((p: string) => readFileSync(p, "utf8")))(path);
    } catch {
      return { id: null, kind: "unreadable" };
    }
    let doc: unknown;
    try {
      doc = JSON.parse(text) as unknown;
    } catch {
      // Never the parser's message: it quotes the file's text.
      return { id: null, kind: "not JSON" };
    }
    const id = (doc as { defaults?: { opencode?: { id?: unknown } } } | null)?.defaults?.opencode?.id;
    if (id === undefined) return { id: null, kind: "no pick in it" };
    if (typeof id !== "string" || !MODEL_ID.test(id)) return { id: null, kind: "not an id" };
    return { id, kind: "ok" };
  }

  #unlisted(id: string): void {
    if (this.#warned.has(id)) return;
    this.#warned.add(id);
    if (this.#deps.newestEvent("program.default_pick_unlisted", `${SURFACE}: pick ${id} %`)) return;
    const instead = this.#deps.configured(SURFACE);
    this.#deps.record({ level: "warn", type: "program.default_pick_unlisted", msg: `${SURFACE}: pick ${id} is not in this machine's ${SURFACE} list; ${instead !== undefined ? `${instead} (the config's default_model) runs` : "no default model runs"}` });
  }

  #settle(model: string | null, source: Source): void {
    if (this.#said === undefined) {
      const last = this.#deps.newestEvent("program.default_pick", `${SURFACE}: default model now %`)?.msg;
      const named = last ? /^opencode: default model now (\S+) \(/.exec(last)?.[1] : undefined;
      this.#said = named === undefined ? null : named === "none" ? null : named;
    }
    if (this.#said === model) return;
    const was = this.#said;
    this.#said = model;
    const from = source === "file" ? "from the table's file" : source === "config" ? `from the config${this.#file.kind === "ok" || this.#file.kind === "no table configured" || this.#file.kind === "not read yet" ? "" : ` (the table's file: ${this.#file.kind})`}` : "nothing names one";
    this.#deps.record({ level: "info", type: "program.default_pick", msg: `${SURFACE}: default model now ${model ?? "none"} (was ${was ?? "none"}; ${from})` });
  }
}
