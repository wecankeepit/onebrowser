/**
 * A question of Ask's, answered by the AI site a person is signed in to in their own Chrome: for somebody who has ChatGPT or Gemini and none of the programs.
 *
 * Off until they press the site's button (`ask.in_chrome`). Then a question typed on this computer opens the site in a tab of its own behind the others, is typed and
 * sent there once, its answer read, and the tab closed: the page driver's turn (src/seats/page-turn.ts), by onebrowser's extension and no AI model. It runs in the site's own
 * line, so it is never beside another turn of ours there, counts in the same day's figure, and stops where the site stopped us. It asks for no catalog of the site's
 * models, which a new installation doesn't have: the model is the one the page stands on.
 *
 * An ordinary chat, so that the person finds the question again where they would look for it. What a page tells the site's AI reaches nothing of this computer: it runs at its maker's.
 *
 * Only for a question typed on this computer: one from the shared page (src/home/) or the paired service never comes here.
 */
import type { AskConfig } from "../config/schema.ts";
import type { EventLevel } from "../api/status.ts";
import type { ChromeAccounts } from "../seats/chrome-accounts.ts";
import type { PageLine } from "../seats/page-line.ts";
import { pageTurn } from "../seats/page-turn.ts";
import type { SeatSelection } from "../seats/resolve.ts";
import { SITE_DRIVERS } from "../seats/sites.ts";
import { compose, fnv1a } from "../seats/snippets.ts";
import type { SeatRunner } from "../seats/turn.ts";
import type { Store } from "../store/index.ts";
import { ASK_SITES, type AskSite } from "./order.ts";

/** As `seats.daily_turns` has it where the settings name none: this computer's questions to all the sites together, a day. */
export const CHROME_DAILY = 30;
/** After the site showed a usage limit, as for any other turn there. */
const LIMIT_MS = 60 * 60_000;

/** `off`: not turned on. `away`: Chrome is closed, or onebrowser isn't in it. `elsewhere`: another computer of theirs uses that account. `spent`: the day's figure is reached. */
export type SiteState = "ready" | "off" | "away" | "signed_out" | "other_account" | "limit" | "check" | "busy" | "spent" | "elsewhere" | "not_working";

export interface SiteLook {
  site: AskSite;
  name: string;
  state: SiteState;
  /** Where to sign in or look. */
  open: string;
}

export type SiteAnswer = { ok: true; text: string; model: string | null } | { ok: false; state: SiteState; /** The question may have reached the site. */ sent: boolean };

export interface AskInChromeDeps {
  config: () => AskConfig | undefined;
  line: PageLine;
  accounts: Pick<ChromeAccounts, "shut" | "key" | "reads" | "saw" | "askNow">;
  store: Pick<Store, "startSeatTurn" | "finishSeatTurn" | "seatSiteHolds" | "holdSeatSite" | "clearSeatSiteHold" | "countSeatTurnsSince">;
  runner: Pick<SeatRunner, "takeLane" | "siteBusy" | "turnsToday" | "leftOver">;
  elsewhere: (site: AskSite) => boolean;
  /** Turns the site on or off in the settings. */
  write: (site: AskSite, on: boolean) => Promise<void>;
  noteTabsLeft?: (site: AskSite, count: number, why?: string) => void;
  record: (event: { level: EventLevel; type: string; msg: string }) => void;
  now?: () => number;
  hurry?: number;
}

export class AskInChrome {
  readonly #deps: AskInChromeDeps;
  constructor(deps: AskInChromeDeps) {
    this.#deps = deps;
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }

  #state(site: AskSite): SiteState {
    const { config, line, accounts, store, runner, elsewhere } = this.#deps;
    if (!config()?.in_chrome?.includes(site)) return "off";
    if (elsewhere(site)) return "elsewhere";
    // An extension from before 0.7.0 works one turn at a time for everybody, and has no line for a site.
    if (!line.lanes) return "away";
    const now = new Date(this.#now());
    const hold = store.seatSiteHolds(now).find((h) => h.site === site && h.kind !== "signed_out");
    if (hold) return hold.kind === "challenge" ? "check" : "limit";
    const shut = accounts.shut(site);
    if (shut) return shut.why === "other" ? "other_account" : "signed_out";
    if (runner.leftOver(site)) return "not_working";
    const today = runner.turnsToday() ?? { count: store.countSeatTurnsSince(new Date(now.getFullYear(), now.getMonth(), now.getDate())), budget: CHROME_DAILY };
    if (today.count >= today.budget) return "spent";
    return runner.siteBusy(site) ? "busy" : "ready";
  }

  look(): SiteLook[] {
    return ASK_SITES.map(({ site, name }) => ({ site, name, state: this.#state(site), open: SITE_DRIVERS[site].home }));
  }

  /** onebrowser is in a Chrome that is open. */
  get here(): boolean {
    return this.#deps.line.lanes;
  }

  async turn(site: AskSite, on: boolean): Promise<void> {
    await this.#deps.write(site, on);
    this.#deps.record({ level: "info", type: "ask.in_chrome", msg: `questions typed on this computer ${on ? "may go" : "no longer go"} to ${site} in the owner's Chrome` });
  }

  /** One question to one site, sent at most once. */
  async ask(site: AskSite, words: string, question: string, options: { requestId: string; deadlineMs: number; cancelled?: () => boolean }): Promise<SiteAnswer> {
    const { line, accounts, store, runner, record } = this.#deps;
    const state = this.#state(site);
    if (state !== "ready") {
      // They may have signed in since: looked at again, so that the next question finds it.
      if (state === "signed_out") accounts.askNow((one) => one === site);
      return { ok: false, state, sent: false };
    }
    const leave = runner.takeLane(site, options.deadlineMs);
    if (!leave) return { ok: false, state: "busy", sent: false };
    const text = compose([{ role: "system", content: words }, { role: "user", content: question }]);
    const selection: SeatSelection = { site, mode: "chat", clicks: [], effort: null, tools: [], by: { site, mode: "chat", modelLabel: null, names: null, effort: null, tools: [], default: true }, asFound: true };
    try {
      const id = store.startSeatTurn({ requestId: options.requestId, site, mode: "chat", inputChars: text.length, inputFnv: fnv1a(text), method: "paste", pieces: 1 }, new Date(this.#now()));
      const { outcome, unknown } = await pageTurn({
        line,
        driver: SITE_DRIVERS[site],
        selection,
        text,
        ordinary: true,
        deadline: options.deadlineMs,
        cancelled: () => options.cancelled?.() === true,
        onStatus: () => undefined,
        now: () => this.#now(),
        ...(this.#deps.hurry ? { hurry: this.#deps.hurry } : {}),
        accounts: { key: accounts.key(), reads: (chrome) => accounts.reads(chrome, site), saw: (chrome, look) => accounts.saw(chrome, site, look) },
      });
      store.finishSeatTurn(id, outcome.end, new Date(this.#now()));
      if (outcome.tabsLeft) this.#deps.noteTabsLeft?.(site, outcome.tabsLeft, outcome.tabsWhy);
      // The labels of controls and nothing else, as the page driver's other turns have it.
      if (!outcome.ok && unknown) record({ level: "info", type: "seat.page_controls", msg: `${site}: controls beside the prompt box that the code doesn't know: ${unknown.join("; ")}` });
      if (outcome.ok) {
        store.clearSeatSiteHold(site, "signed_out", new Date(this.#now()));
        store.clearSeatSiteHold(site, "allowance", new Date(this.#now()));
        return { ok: true, text: outcome.text, model: outcome.label };
      }
      record({ level: "warn", type: "ask.in_chrome_failed", msg: `${site}: ${outcome.error}: ${outcome.detail}` });
      const at = new Date(this.#now());
      if (outcome.error === "challenge") store.holdSeatSite(site, "challenge", null, at);
      if (outcome.error === "rate_limited") store.holdSeatSite(site, "allowance", new Date(at.getTime() + LIMIT_MS), at);
      const why: SiteState =
        outcome.error === "challenge" ? "check" : outcome.error === "rate_limited" ? "limit" : outcome.error === "auth_required" ? "other_account" : outcome.error === "unavailable" ? "away" : /sign-in control|was not on .*'s page/.test(outcome.detail) ? "signed_out" : "not_working";
      return { ok: false, state: why, sent: outcome.placed === true };
    } finally {
      leave();
    }
  }
}
