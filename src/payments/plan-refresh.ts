/**
 * One plan's usage read now, at the owner's press on its row (never on a timer), from the cheapest source that states its real figures:
 *   - ChatGPT: Codex's own app-server (no AI turn, no allowance);
 *   - OpenCode: its usage API with the plan's key (free);
 *   - Nous: its billing page, read in the owner's Chrome by one small Claude turn, with that page's own hour, holds and refusals;
 *   - Google: two meters, so two sources: Antigravity's from its program (`agy usage`, no AI turn), the Gemini app's from its page;
 *   - Claude: the figure every Claude Code turn brings along. One under ten minutes old is current; else one turn that is asked for a single word.
 * Presses that meet are one read per source. A program, API or Claude read is made at most once a minute: a press inside it gets the last one's answer.
 */
import type { BrowseOutcome, BrowseRequest } from "../browse/run.ts";
import type { PaygSubscriptionRow } from "../store/index.ts";
import type { PlanAllowances } from "./allowance.ts";
import type { PageReader, PageRefusal, PageState } from "./pages.ts";
import { NO_COMMAND, type ProgramLimits, STREAM_READING_EVERY_MS } from "./program-limits.ts";
import { companyName, planVerdictPageOf, providerById } from "./providers.ts";
import type { AccountView } from "./service.ts";

export const REFRESH_EVERY_MS = 60_000;

/** The smallest Claude turn there is here: no tool, no page, one word. Only its rate-limit line is wanted. */
export const LIMITS_TURN = { mode: "answer", effort: 1, prompt: "Say ok.", system: "Answer with the one word you are asked for.", private: true, maxSteps: 1, timeoutMs: 60_000 } as const satisfies BrowseRequest;

export type RefreshHow = "program" | "api" | "page" | "turn";

/** One source of a plan's figures, as its row's button needs it; a plan with none has no button. */
export interface PlanRefreshSource {
  how: RefreshHow;
  /** What it states, where the plan has more than one ("Antigravity", "Gemini app"). */
  name?: string;
  /** For a page: its name, and when it may be read again (null: now). */
  pageId?: string;
  pageLabel?: string;
  nextAt: string | null;
}

export type RefreshAnswer =
  /** A page read has begun; its page's `lastAt` changes from this one when it is over. */
  | { outcome: "started"; page: string; lastAt: string | null }
  | { outcome: "read" | "current"; at: string }
  /** `why` is a sentence for the owner. */
  | { outcome: "failed"; why: string }
  | { outcome: "refused"; why: PageRefusal | "no_such_plan" | "no_source"; nextAt?: string | null };

type Plan = Pick<PaygSubscriptionRow, "id" | "provider" | "surfaces">;

export interface PlanRefreshDeps {
  plans: () => readonly Plan[];
  accounts: () => Promise<readonly AccountView[]>;
  /** One check of a key, with the reading that follows it. */
  check: (accountId: string) => Promise<void>;
  /** Why this computer does not run payments now, or null. */
  blocked: () => string | null;
  pages: Pick<PageReader, "pages" | "readNow" | "listed">;
  programs: Pick<ProgramLimits, "has" | "readNow">;
  allowances: Pick<PlanAllowances, "latest">;
  /** Whether Claude Code can be asked here at all. */
  asks: () => boolean;
  ask: (request: BrowseRequest) => Promise<BrowseOutcome> | null;
  driver: () => { ok: boolean };
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  now?: () => Date;
}

type AskedProgram = "codex" | "antigravity";
type Source = { how: "program"; surface: AskedProgram; name?: string } | { how: "api" | "turn"; name?: string } | { how: "page"; id: string; label: string; name?: string };

/** Why a program gave nothing, for the owner. */
function programWords(surface: AskedProgram, why: string): string {
  const who = surface === "codex" ? "Codex" : "Antigravity";
  if (why === "spawn") return `${who} could not be started`;
  if (why === "timeout") return `${who} did not answer in time`;
  if (why === "no_windows") return `${who} answered, but gave no usage figure`;
  if (why === "updating") return `${who} is being updated; try again in a few minutes`;
  if (why === NO_COMMAND) return `this version of ${who} cannot say its usage`;
  return `${who} gave no usage figure; it may be signed out`;
}

export class PlanRefresh {
  readonly #deps: PlanRefreshDeps;
  /** The last program, API or Claude read by source, going on or done; `endedAt` null while it runs. */
  readonly #reads = new Map<string, { answer: Promise<RefreshAnswer>; endedAt: number | null }>();
  readonly #pages = new Map<string, Promise<RefreshAnswer>>();

  constructor(deps: PlanRefreshDeps) {
    this.#deps = deps;
  }

  #now(): number {
    return (this.#deps.now ?? (() => new Date()))().getTime();
  }

  /** A plan's sources that can be read from this computer. */
  #sources(plan: Plan, accounts: readonly AccountView[]): Source[] {
    const program = (surface: AskedProgram): Source[] => (plan.surfaces.includes(surface) && this.#deps.programs.has(surface) ? [{ how: "program", surface }] : []);
    if (plan.provider === "openai") return program("codex");
    if (plan.provider === "opencode") return accounts.some((a) => a.provider === plan.provider && !a.noKey) ? [{ how: "api" }] : [];
    if (plan.provider === "anthropic") return plan.surfaces.includes("claude-code") && this.#deps.asks() ? [{ how: "turn" }] : [];
    const google = plan.provider === "google";
    const page = google ? providerById("google")?.pages?.find((p) => p.kind === "plan" && p.reads.includes("usage")) : planVerdictPageOf(plan.provider);
    const pages: Source[] = page && this.#deps.pages.listed(page.id) ? [{ how: "page", id: page.id, label: page.label }] : [];
    if (!google || !plan.surfaces.includes("antigravity")) return pages;
    return [...program("antigravity").map((s) => ({ ...s, name: "Antigravity" })), ...pages.map((s) => ({ ...s, name: "Gemini app" }))];
  }

  /** The buttons of the plans' rows, by plan id. Looks only at what is held already. */
  views(accounts: readonly AccountView[], states: readonly Pick<PageState, "id" | "applies" | "nextReadNowAt">[]): Record<string, PlanRefreshSource[]> {
    const out: Record<string, PlanRefreshSource[]> = {};
    for (const plan of this.#deps.plans()) {
      const mine: PlanRefreshSource[] = [];
      for (const source of this.#sources(plan, accounts)) {
        const name = source.name ? { name: source.name } : {};
        if (source.how !== "page") {
          mine.push({ how: source.how, ...name, nextAt: null });
          continue;
        }
        const state = states.find((p) => p.id === source.id);
        if (state?.applies) mine.push({ how: "page", ...name, pageId: source.id, pageLabel: source.label, nextAt: state.nextReadNowAt });
      }
      if (mine.length) out[plan.id] = mine;
    }
    return out;
  }

  /** One of a plan's sources, by its `how`; with none named, its first. */
  async refresh(id: string, how?: string): Promise<{ how: RefreshHow | null; answer: RefreshAnswer }> {
    const plan = this.#deps.plans().find((p) => p.id === id);
    if (!plan) return { how: null, answer: { outcome: "refused", why: "no_such_plan" } };
    const source = this.#sources(plan, await this.#deps.accounts()).find((s) => how === undefined || s.how === how);
    if (!source) return { how: null, answer: { outcome: "refused", why: "no_source" } };
    return { how: source.how, answer: await (source.how === "page" ? this.#page(plan, source.id) : this.#once(plan, source)) };
  }

  /** One read per source at a time, and one a minute. */
  #once(plan: Plan, source: Exclude<Source, { how: "page" }>): Promise<RefreshAnswer> {
    const { how } = source;
    const key = `${how}:${plan.provider}`;
    const last = this.#reads.get(key);
    if (last && (last.endedAt === null || this.#now() - last.endedAt < REFRESH_EVERY_MS)) return last.answer;
    const entry = { answer: source.how === "program" ? this.#program(source.surface) : how === "api" ? this.#api(plan) : this.#turn(plan), endedAt: null as number | null };
    this.#reads.set(key, entry);
    entry.answer = entry.answer.then(
      (answer) => {
        // Nothing was asked: the next press looks again.
        if (answer.outcome === "current" || answer.outcome === "refused") this.#reads.delete(key);
        else this.#note(plan, how, answer);
        entry.endedAt = this.#now();
        return answer;
      },
      (error: unknown) => {
        this.#reads.delete(key);
        throw error;
      },
    );
    return entry.answer;
  }

  #note(plan: Plan, how: RefreshHow, answer: RefreshAnswer): void {
    const failed = answer.outcome === "failed";
    this.#deps.record({ level: failed ? "warn" : "info", type: "payments.refresh", msg: `${plan.id}: the owner asked for its usage now (${how}): ${failed ? answer.why : answer.outcome}` });
  }

  async #program(surface: AskedProgram): Promise<RefreshAnswer> {
    const got = await this.#deps.programs.readNow(surface);
    if (!got) return { outcome: "refused", why: "no_source" };
    return got.ok ? { outcome: "read", at: new Date(this.#now()).toISOString() } : { outcome: "failed", why: programWords(surface, got.why) };
  }

  async #api(plan: Plan): Promise<RefreshAnswer> {
    if (this.#deps.blocked()) return { outcome: "refused", why: "held_elsewhere" };
    const from = this.#now();
    const mine = (await this.#deps.accounts()).filter((a) => a.provider === plan.provider && !a.noKey);
    // The key whose figures the row shows; where none has given any, each is tried (OpenCode's other key has no meter).
    const shown = mine.filter((a) => a.reading?.ok && a.reading.meters?.length).sort((x, y) => Date.parse(y.reading!.at) - Date.parse(x.reading!.at));
    const ids = (shown.length ? shown.slice(0, 1) : mine).map((a) => a.id);
    await Promise.all(ids.map((id) => this.#deps.check(id)));
    const after = (await this.#deps.accounts()).filter((a) => ids.includes(a.id));
    const read = after.map((a) => a.reading).find((r) => r?.ok && r.meters?.length && Date.parse(r.checkedAt ?? r.at) >= from);
    if (read) return { outcome: "read", at: read.checkedAt ?? read.at };
    const who = companyName(plan.provider);
    const code = after.map((a) => a.verifiedCode).find((c) => c !== null) ?? null;
    return { outcome: "failed", why: code === "unauthorized" ? `${who} refused the key` : code === "network" || code === "unavailable" ? `${who} could not be reached` : `${who} gave no usage figure` };
  }

  async #turn(plan: Plan): Promise<RefreshAnswer> {
    const from = this.#now();
    const figure = () => {
      const row = this.#deps.allowances.latest()[plan.id];
      return row?.ok && row.source === "program" && row.windows.length ? row : null;
    };
    const held = figure();
    // Not current where one of its limits has started again since.
    if (held && from - Date.parse(held.at) < STREAM_READING_EVERY_MS && !held.windows.some((w) => w.resetsAt !== null && Date.parse(w.resetsAt) <= from)) return { outcome: "current", at: held.at };
    if (!this.#deps.driver().ok) return { outcome: "refused", why: "driver_waiting" };
    const running = this.#deps.ask({ ...LIMITS_TURN });
    if (!running) return { outcome: "refused", why: "not_configured" };
    const said = await running.then((o) => o.ok, () => false);
    // The figure was kept as the turn ended (rateLimitFeed), also by one that was turned away for its limit.
    const now = figure();
    if (now && Date.parse(now.at) >= from) return { outcome: "read", at: now.at };
    return { outcome: "failed", why: said ? "Claude answered, but gave no usage figure" : "Claude did not answer" };
  }

  #page(plan: Plan, id: string): Promise<RefreshAnswer> {
    const going = this.#pages.get(id);
    if (going) return going;
    const begun = this.#begin(plan, id);
    this.#pages.set(id, begun);
    return begun;
  }

  async #begin(plan: Plan, id: string): Promise<RefreshAnswer> {
    try {
      const state = (await this.#deps.pages.pages()).find((p) => p.id === id);
      const read = await this.#deps.pages.readNow(id);
      if ("refused" in read) {
        this.#pages.delete(id);
        return { outcome: "refused", why: read.refused, ...(read.refused === "paced" ? { nextAt: state?.nextReadNowAt ?? null } : {}) };
      }
      // The visit runs on; its outcome is the page's own state and event.
      void read.started.catch(() => undefined).finally(() => this.#pages.delete(id));
      const answer: RefreshAnswer = { outcome: "started", page: id, lastAt: state?.lastAt ?? null };
      this.#note(plan, "page", answer);
      return answer;
    } catch (error) {
      this.#pages.delete(id);
      throw error;
    }
  }
}
