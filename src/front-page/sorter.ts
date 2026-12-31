/**
 * Card NU8: the front page without a Gemini key. The step that sorts a source's stories goes to the person's own programs, in Ask's order (`src/ask/order.ts`) and with
 * Ask's limits, and with no tool of any kind (`ProgramRequest.sealed`): the text comes from web pages, and nothing in it may reach this computer or the web.
 *
 * It is for a `front_page` block that names no `api_key`, whoever's copy it is. Where a key is named nothing here is asked, also when the key fails.
 *
 * **Before anything is sorted the page asks once.** Sorting spends the person's plan and sends the text of their pages to the program's company, so the yes is kept with the
 * programs it was given for and the model of each, and a program that wasn't named isn't used, nor one with another model: that spends the plan otherwise and may send the text to
 * another company.
 *
 * **Or they ask for the headlines unsorted** (contract program-seats §35): the pages are then read and shown in the sites' own order, and nothing of them goes to any program, until
 * they say yes to one or press stop.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { lookAt, nextStep, type AskDeps, type AskLook, type AskNext, type AskState } from "../ask/index.ts";
import { ASK_ORDER, orderFrom, type Askable, type AskRow } from "../ask/order.ts";
import type { AskConfig, FrontPageConfig } from "../config/schema.ts";
import type { ProgramService } from "../programs/service.ts";
import { ModelError, type ModelAnswer } from "./model.ts";

/** The most sources sorted at once, where the plan's share and the memory allow it (the pool holds a turn back for both). */
export const SORT_AT_ONCE = 2;
export const SORT_TIMEOUT_MS = 10 * 60_000;

export interface SortRow {
  /** Whose computers the text goes to. */
  company: string;
  /** The program's smallest model that sorted the made-up page of `scripts/sort-check.mjs` well enough; null while none has, and the program isn't used unless the settings name one. */
  model: string | null;
  effort?: string;
  /** What came of trying one, for the person, where `model` is null and one was tried. */
  tried?: string;
}

/** By program: not the model a person has chosen for their own work, which would spend a plan many times as fast for a list of headlines. */
export const SORT_ROWS: Readonly<Record<Askable, SortRow>> = {
  // 50 of 50, three times, none made up; at low effort it thinks less: 8,348 tokens out for that page and not about 11,000 (26 December 2026).
  "claude-code": { company: "Anthropic", model: "claude-haiku-5-5", effort: "low" },
  // With its answer held to the form (`strictShape`): 49 of 50, none made up, in 42 seconds (0.180.0-alpha.5.1, 26 December 2026). Without that the answer was no JSON, so a version that
  // can't be held stays out (`CodexToolCheck`, `sealed`).
  codex: { company: "OpenAI", model: "gpt-6-luna", effort: "low" },
  // The same model, asked through its plan: 50 of the page's 50 stories, none made up (26 December 2026).
  opencode: { company: "OpenCode and Anthropic", model: "opencode-go/claude-haiku-5-5" },
};

/** The models a yes was given for before it named them (until 27 December 2026): ours of that time. It stays as it is when our own choice changes. */
const MODELS_BEFORE: Readonly<Record<Askable, string>> = { "claude-code": "claude-haiku-5-5", codex: "gpt-6-luna", opencode: "opencode-go/claude-haiku-5-5" };

/** Whose computers the text goes to with this model. OpenCode's models come from many companies, and only those of its own plan say by their name whose they are. */
const companyOf = (surface: Askable, model: string): string =>
  surface !== "opencode" || model === SORT_ROWS.opencode.model || model.startsWith("opencode-go/claude-") ? SORT_ROWS[surface].company : `OpenCode and the company that runs ${model}`;

/** The answer's shape, in words after the prompt: a program has no field for a schema that all three share. */
export const shapeWords = (schema: object): string =>
  `Answer with one JSON object and nothing else: no words before or after it, no code fence, and no spaces or line breaks between its parts. Its shape, as a schema:\n${JSON.stringify(schema)}`;

/** The JSON object in a program's answer: the whole of it, or what stands between its first and last brace. */
export function jsonIn(text: string): unknown {
  const from = text.indexOf("{");
  const to = text.lastIndexOf("}");
  for (const candidate of [text.trim(), from >= 0 && to > from ? text.slice(from, to + 1) : null]) {
    if (candidate === null) continue;
    try {
      const value: unknown = JSON.parse(candidate);
      if (value !== null && typeof value === "object" && !Array.isArray(value)) return value;
    } catch {
      /* the next reading */
    }
  }
  throw new ModelError("the model's answer was not JSON");
}

/** The person took their yes back while a page was being sorted. */
const STOPPED = "you stopped the sorting";
/** The settings name another model than the one the person said yes to. */
const CHANGED = "the settings name another model than the one you said yes to; the page asks again";

/** No program that may sort is ready: those not read yet keep the stories they have. */
export class NobodySorts extends ModelError {}

/** What the page is told, on a block with no key. */
export interface SorterStatus {
  /** `ask`: the person hasn't said yes to a program that is ready. `ready`: sorting goes on by itself. `none`: `next` is what to do. */
  state: "ask" | "ready" | "none";
  /** The programs that would sort, first to last, or that do. */
  programs: { program: Askable; name: string; company: string; model: string }[];
  /** The others that are on this computer; `why` ends "Codex can't sort yet: …". */
  others: { name: string; why: string }[];
  /** The names of all a yes is kept for, ready or not: it can be taken back while there is one. */
  agreed: string[];
  /** Those whose yes was for another model than the settings name now: `was` is that one. They don't sort before a new yes. */
  changed: { name: string; was: string; model: string }[];
  /** They asked for the headlines unsorted: no program is sent anything. */
  plain: boolean;
  /** Whether the pages are read at all: after that, or after a yes, also while its program can't sort. */
  reads: boolean;
  next: AskNext | null;
}

export interface SorterDeps extends Pick<AskDeps, "codexTools" | "claudeGate" | "signIn"> {
  ask: () => AskConfig | undefined;
  block: () => Pick<FrontPageConfig, "sorting"> | null;
  programs: Pick<ProgramService, "surfaces" | "heartbeat" | "turn" | "room" | "heldBy"> & Partial<Pick<ProgramService, "ownFile" | "logins" | "catalog">>;
  /** Whether a question of Ask is being answered: it goes first. */
  asking: () => boolean;
  /** The programs questions wait for a place at, right now. */
  waiting: () => readonly string[];
  /** Where the yes is kept. */
  file: string;
  now?: () => Date;
}

interface Yes {
  programs: Askable[];
  /** The model each was agreed to with; a file from before this has none ({@link MODELS_BEFORE}). */
  models?: Partial<Record<Askable, string>>;
  /** The headlines unsorted, in place of a yes: `programs` is empty then, so a version from before this reads no yes in the file, and asks. */
  plain?: true;
  at: string;
}

const WHY: Partial<Record<AskState, string>> = { ready: "you haven't said yes to it", signed_out: "nobody is signed in to it", limit: "it has used up its allowance", checking: "it was updated and is being checked" };
const REFRESH_AGAIN = {
  again: "press Refresh",
  purpose: "to sort the page",
  // No newer onebrowser helps there, only a newer Codex.
  newTools: (look: AskLook): string | null => (look.program === "codex" ? `${look.name} can't sort: ${look.why ?? "it is being checked"}. A newer one may; it is looked at by itself after an update.` : null),
  // Its models are those its settings list; the model chosen there for other work is not asked for this.
  noModel: (look: AskLook & { row?: { model?: string } }): string =>
    look.program === "codex"
      ? `${look.name} is on this computer and doesn't offer ${look.row?.model ?? "the model we sort with"} to you. No other is taken by itself; you can name one in the settings (front_page, sorting, models, codex).`
      : `${look.name} is on this computer, and ${look.row?.model ?? "the model we sort with"} isn't in its list. Add { id: ${look.row?.model ?? "its name"} } to the models in the settings (programs, surfaces, ${look.program}, models).`,
};

export class ProgramSorter {
  readonly #deps: SorterDeps;
  /** The turns going now, oldest first. `placed`: it holds a place in the pool. `last`: it was sent and gave its place back once already, and runs to its end. */
  #going: { id: string; surface: Askable; placed: boolean; back: boolean; last: boolean }[] = [];

  constructor(deps: SorterDeps) {
    this.#deps = deps;
  }

  #rows(): (AskRow & SortRow & { model: string })[] {
    const own = this.#deps.block()?.sorting;
    return orderFrom(own?.order ?? this.#deps.ask()?.order).flatMap((row) => {
      const model = own?.models?.[row.surface] ?? SORT_ROWS[row.surface].model;
      if (model === null) return [];
      // The effort is measured with our model; one somebody named may not take it.
      const { effort, ...ours } = SORT_ROWS[row.surface];
      return [{ ...row, ...ours, company: companyOf(row.surface, model), model, ...(effort && (ours.model === null || ours.model === model) ? { effort } : {}) }];
    });
  }

  #look() {
    const rows = this.#rows();
    const looks = lookAt({ ...this.#deps, config: this.#deps.ask }, rows, { search: false });
    return rows.map((row, i) => {
      const look = looks[i]!;
      // OpenCode takes the models its settings list and no other, and Codex those its list for this person names: where ours isn't there, no other goes in its place by itself.
      const catalog = row.surface === "opencode" || row.surface === "codex" ? this.#deps.programs.catalog?.(row.surface) : undefined;
      const holds = !catalog || (row.surface === "codex" && catalog.models.length === 0) || catalog.models.some((m) => m.id === row.model);
      return { ...look, row, ...(look.state === "ready" && !holds ? { state: "no_model" as const } : {}) };
    });
  }

  #said(): Partial<Yes> {
    try {
      return (JSON.parse(readFileSync(this.#deps.file, "utf8")) as Partial<Yes> | null) ?? {};
    } catch {
      // No file is no yes, and so is one that can't be read: it is asked again.
      return {};
    }
  }

  /** The programs with a yes, and the model each has it for. */
  #yes(said = this.#said()): ReadonlyMap<Askable, string> {
    if (!Array.isArray(said.programs)) return new Map();
    const models = said.models ?? MODELS_BEFORE;
    return new Map(ASK_ORDER.flatMap(({ surface }) => (said.programs!.includes(surface) && typeof models[surface] === "string" ? [[surface, models[surface]] as const] : [])));
  }

  /** They asked for the headlines unsorted, and have said yes to no program since. */
  get plain(): boolean {
    const said = this.#said();
    return said.plain === true && this.#yes(said).size === 0;
  }

  /** Whether the pages may be read: a yes stands for a program with the model named now, ready or not, or the headlines were asked for unsorted. */
  get reads(): boolean {
    const yes = this.#yes();
    return this.plain || this.#rows().some((row) => this.#covers(row, yes));
  }

  /** Whether the yes is for this program with this model. */
  #covers(row: { surface: Askable; model: string }, yes = this.#yes()): boolean {
    return yes.get(row.surface) === row.model;
  }

  /** The programs whose yes was for another model than would be asked now. */
  #changed(yes = this.#yes()): SorterStatus["changed"] {
    return this.#rows().flatMap((row) => (yes.has(row.surface) && !this.#covers(row, yes) ? [{ name: row.name, was: yes.get(row.surface)!, model: row.model }] : []));
  }

  status(): SorterStatus {
    const said = this.#status();
    const yes = this.#yes();
    return { ...said, others: this.#others(said.programs.map((p) => p.program)), agreed: ASK_ORDER.filter((row) => yes.has(row.surface)).map((row) => row.name), changed: this.#changed(yes), plain: this.plain, reads: this.reads };
  }

  #others(can: readonly Askable[]): SorterStatus["others"] {
    const rows = orderFrom(this.#deps.block()?.sorting?.order ?? this.#deps.ask()?.order).filter((row) => !can.includes(row.surface));
    const tried = new Set(this.#rows().map((row) => row.surface));
    return lookAt({ ...this.#deps, config: this.#deps.ask }, rows, { search: false })
      .filter((l) => l.state !== "missing" && l.state !== "off")
      .map((l) => ({ name: l.name, why: this.#look().find((own) => own.program === l.program)?.state === "no_model" ? (l.program === "codex" ? `it doesn't offer ${SORT_ROWS.codex.model ?? "a model for it"} to you, and no other is taken by itself` : "the model we would use isn't in its list in the settings") : !tried.has(l.program as Askable) ? (SORT_ROWS[l.program as Askable].tried ?? "onebrowser hasn't tried sorting with this program yet") : (l.why ?? WHY[l.state] ?? "it doesn't start") }));
  }

  #status(): Pick<SorterStatus, "state" | "programs" | "next"> {
    const looks = this.#look();
    const yes = this.#yes();
    const ready = looks.filter((l) => l.state === "ready");
    const agreed = ready.filter((l) => this.#covers(l.row, yes));
    const shown = (of: typeof looks) => of.map(({ row }) => ({ program: row.surface, name: row.name, company: row.company, model: row.model }));
    if (agreed.length > 0) return { state: "ready", programs: shown(agreed), next: null };
    // One the yes was for is out for now (a limit, a check): that isn't a reason to ask for another program's.
    const waits = looks.filter((l) => this.#covers(l.row, yes) && (["limit", "checking"] as AskState[]).includes(l.state));
    if (waits.length > 0) return { state: "ready", programs: shown(waits), next: nextStep(waits, REFRESH_AGAIN) };
    if (ready.length > 0) return { state: "ask", programs: shown(ready), next: null };
    return { state: "none", programs: [], next: nextStep(looks, REFRESH_AGAIN) };
  }

  /** The person's yes, for the programs the page showed them, each with the model it showed; those they were not shown stay out, and so does one whose model changed since. */
  agree(programs: readonly string[], models: Readonly<Record<string, unknown>> = {}): boolean {
    const named = this.status().programs.filter((p) => programs.includes(p.program) && (models[p.program] ?? p.model) === p.model);
    if (named.length === 0) return false;
    this.#write(new Map([...this.#yes(), ...named.map((p) => [p.program, p.model] as const)]));
    return true;
  }

  #write(yes: ReadonlyMap<Askable, string>, plain = false): void {
    const said: Yes = { programs: [...yes.keys()], models: Object.fromEntries(yes), ...(plain ? { plain: true as const } : {}), at: (this.#deps.now ?? (() => new Date()))().toISOString() };
    mkdirSync(dirname(this.#deps.file), { recursive: true });
    const beside = `${this.#deps.file}.new`;
    writeFileSync(beside, JSON.stringify(said), { mode: 0o600 });
    renameSync(beside, this.#deps.file);
  }

  /** The yes taken back, for every program: a turn that is going is stopped, and nothing more is read or sent before another yes. */
  withdraw(): void {
    this.#write(new Map());
  }

  /** The headlines unsorted. A yes given before is taken back with it: "unsorted" means that no program gets the text, also not one that is signed in again tomorrow. */
  showPlain(): void {
    this.#write(new Map(), true);
  }

  /** Somebody said yes, to a program that is ready or waits for its allowance or a check. */
  agreed(): boolean {
    return this.status().state === "ready";
  }

  /** Nobody has said yes, the yes was taken back, or it was for other models: nothing may be sent, and a page is opened only where `reads` says so. */
  get stopped(): string | null {
    const yes = this.#yes();
    if (yes.size === 0) return STOPPED;
    return this.#changed(yes).length > 0 && !this.#rows().some((row) => this.#covers(row, yes)) ? CHANGED : null;
  }

  /** Whether one that was agreed to could sort now. */
  get able(): boolean {
    const { state, next } = this.status();
    return state === "ready" && next === null;
  }

  /** The sign-in looks that are due, for the page's first word; it doesn't wait long. */
  async fresh(waitMs = 3_000): Promise<void> {
    const on = new Set(this.#deps.programs.surfaces());
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([this.#deps.signIn?.now(this.#rows().filter((row) => on.has(row.surface))) ?? Promise.resolve(), new Promise((resolve) => (timer = setTimeout(resolve, waitMs)))]);
    clearTimeout(timer);
  }

  /** How many may be sorted at once now: two at most, and while a question is being answered one at most, with a place left for the question. */
  #places(surface: Askable): number {
    const room = this.#deps.programs.room(surface);
    return this.#deps.asking() ? Math.min(1, room - 1) : Math.min(SORT_AT_ONCE, room);
  }

  /** Whether another source may be begun now; the run asks before it opens the next page. */
  get atOnce(): number {
    const first = this.status().programs[0]?.program;
    return first === undefined ? 1 : Math.max(1, this.#places(first));
  }

  /** One sorting turn, by the first program with a yes that is ready. A `NobodySorts` where none is left. */
  async call(input: { system: string; user: string; schema: object }): Promise<ModelAnswer> {
    await Promise.all([this.#deps.codexTools?.now().catch(() => undefined), this.#deps.claudeGate?.now().catch(() => undefined)]);
    const yes = this.#yes();
    const said: string[] = [];
    for (const look of this.#look()) {
      if (!this.#covers(look.row, yes)) continue;
      if (look.state !== "ready" && look.again !== true) {
        said.push(whyNot(look.name, look.state, look.until));
        continue;
      }
      const result = await this.#turn(look.row, input);
      if (result.ok) {
        result.cleanup();
        if (result.finish !== "stop") throw new ModelError("the model stopped early (its time was over)");
        return {
          json: jsonIn(result.text),
          model: result.by.model ?? look.row.model,
          latencyMs: result.ms,
          usage: { promptTokens: sum(result.usage?.inputTokens, result.usage?.cachedInputTokens, result.usage?.cacheWrite), outputTokens: result.usage?.outputTokens ?? null, thinkingTokens: result.usage?.reasoningTokens ?? null },
        };
      }
      const state: AskState | null = "late" in result ? (result.late as AskState) : result.error === "auth_required" ? "signed_out" : result.error === "unavailable" && result.kind === "allowance" ? "limit" : result.error === "unavailable" && result.kind === "model" ? "no_model" : result.error === "unavailable" && result.kind === "tools" ? "new_tools" : null;
      // It took the text and came to no answer: that is this source's failure, and another program isn't sent the text for it.
      if (state === null) throw new ModelError(`${look.name} came to no answer`);
      // The program may have named no time; the mark its refusal left has one.
      said.push(whyNot(look.name, state, ("until" in result ? result.until : undefined) ?? this.#deps.programs.heartbeat()[look.program]?.allowance.until));
    }
    throw new NobodySorts(yes.size === 0 ? STOPPED : said.length > 0 ? said.join("; ") : this.#changed(yes).length > 0 ? CHANGED : "no program on this computer may sort it yet");
  }

  /** The turn that should give its place to a question now, or none: one at a time, and none that did so before. */
  #gives(): object | undefined {
    if (this.#going.some((g) => g.back)) return undefined;
    for (const waits of this.#deps.waiting()) {
      const held = this.#deps.programs.heldBy(waits as Askable);
      const one = this.#going.findLast((g) => g.placed && !g.last && (held === "any" || g.surface === waits));
      if (held !== null && one) return one;
    }
    return undefined;
  }

  async #turn(row: AskRow & SortRow & { model: string }, input: { system: string; user: string; schema: object }) {
    const from = Date.now();
    // It gives its place to a question once at most, so a source is sent twice at the most.
    let last = false;
    for (;;) {
      while (this.#going.length >= Math.max(0, this.#places(row.surface)) && Date.now() - from < SORT_TIMEOUT_MS) await new Promise((resolve) => setTimeout(resolve, 250));
      const mine = { id: `sort-${randomUUID()}`, surface: row.surface, placed: false, back: false, last };
      let stopped = false;
      let sent = false;
      const leaves = () => {
        if (!this.#covers(row)) stopped = true;
        else if (this.#gives() === mine) mine.back = true;
        return stopped || mine.back;
      };
      this.#going.push(mine);
      const began = Date.now();
      let late: AskState | null = null;
      try {
        const result = await this.#deps.programs.turn({
          requestId: mine.id,
          surface: row.surface,
          model: row.model,
          ...(row.effort ? { effort: row.effort } : {}),
          tools: ["none"],
          sealed: true,
          answerShape: input.schema,
          ...(this.#deps.ask()?.codex_instructions === true ? { withOwnFile: true as const } : {}),
          input: [{ role: "system", content: `${input.system}\n\n${shapeWords(input.schema)}` }, { role: "user", content: input.user }],
          files: [],
          deadlineMs: from + SORT_TIMEOUT_MS,
          // The wait for a place may be long, and an update may have come in it.
          beforeStart: async () => {
            if (leaves()) return "its place goes to a question, or the yes was taken back";
            if (row.surface === "codex") await this.#deps.codexTools?.now().catch(() => undefined);
            if (row.surface === "claude-code") await this.#deps.claudeGate?.now().catch(() => undefined);
            const now = this.#look().find((l) => l.program === row.surface);
            late = !now ? "off" : now.state === "ready" || now.again ? null : now.state;
            if (late !== null) return "what was found right before its start stands against it";
            sent = true;
            return null;
          },
          // A question waits for a place now, and this one's would do: the youngest that may gives it back, and its source is sorted afresh after. A question that has its place stops nobody.
          cancelled: leaves,
          placed: () => {
            mine.placed = true;
          },
        });
        if (late !== null) return { ...result, late, ms: Date.now() - began };
        if (!result.ok && stopped) throw new NobodySorts(STOPPED);
        if (!result.ok && mine.back && Date.now() - from < SORT_TIMEOUT_MS) {
          last = sent;
          continue;
        }
        return { ...result, ms: Date.now() - began };
      } finally {
        this.#going = this.#going.filter((g) => g !== mine);
      }
    }
  }
}

export type Sorter = Pick<ProgramSorter, "status" | "agree" | "withdraw" | "showPlain" | "plain" | "reads" | "agreed" | "stopped" | "able" | "fresh" | "atOnce" | "call">;

/** The sorter by a name that is looked up at each use: the pages are made at the start before the programs are. */
export const sorterBy = (of: () => Sorter): Sorter => ({
  status: () => of().status(),
  withdraw: () => of().withdraw(),
  agree: (programs, models) => of().agree(programs, models),
  showPlain: () => of().showPlain(),
  get plain() {
    return of().plain;
  },
  get reads() {
    return of().reads;
  },
  agreed: () => of().agreed(),
  get able() {
    return of().able;
  },
  get stopped() {
    return of().stopped;
  },
  fresh: (waitMs) => of().fresh(waitMs),
  get atOnce() {
    return of().atOnce;
  },
  call: (input) => of().call(input),
});

const sum = (...of: (number | undefined)[]): number | null => (of.every((n) => n === undefined) ? null : of.reduce<number>((a, n) => a + (n ?? 0), 0));

const timeOf = (iso: string): string => new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" }).format(new Date(iso));

function whyNot(name: string, state: AskState, until?: string): string {
  if (state === "limit") return `${name} has used up its allowance${until ? ` until ${timeOf(until)}` : ""}`;
  if (state === "signed_out") return `${name} needs you to sign in again`;
  if (state === "missing") return `${name} isn't on this computer any more`;
  if (state === "checking") return `${name} was updated and is being checked`;
  return `${name} can't sort just now`;
}
