/**
 * Card QF1 (23 December 2026): what is watched, and the row that says when each was last good. Reads rows that exist already: no page is opened, no site asked, no schedule changed.
 *
 * On the mini `youtube` failed on 30 mornings and ChatGPT's seat for six days. Every failure was recorded, and nothing added them up. A thing counts as failing by the days since its last
 * good result, from its own rhythm, never by a number of tries (docs/operations.md, card QF1).
 */
import type { ResolvedConfig } from "../config/load.ts";
import { engineFor, engineIds } from "../engines/index.ts";
import { pagesOf } from "../front-page/pages.ts";
import { FRONT_AI, sortingFault, sortingOf, troubleWords } from "../front-page/sorting-trouble.ts";
import { jobIdentity, pageJobName } from "../holds/jobs.ts";
import { PAYMENTS_JOB } from "../holds/payments-job.ts";
import { SEAT_IDENTITY, SEATS_READING_JOB } from "../holds/seats-reading-job.ts";
import { pageAllowed } from "../payments/pages-config.ts";
import { allPages, isProviderId, pageProvider, providerName } from "../payments/providers.ts";
import type { Registry } from "../registry/index.ts";
import { lastProbe } from "../schedule/engine-probe.ts";
import { levelFailure, SEAT_SITES, type SeatSite } from "../seats/catalog.ts";
import { levelTable } from "../seats/read.ts";
import { KINDS, type FailingKind } from "./carried.ts";
import { engineLabel, passLabel, plainWhy, programLabel, signInLabel } from "./names.ts";

export type { FailingKind } from "./carried.ts";

export const DAY_MS = 86_400_000;

export interface Watched {
  kind: FailingKind;
  /** Its key, with the kind: ids of the config and the catalog only. */
  name: string;
  /** What the status calls it, where its key holds an account's id: the provider's. */
  shown?: string;
  /** What the owner reads: a source, a site or a provider by its plain name (`names.ts`). Never an account's or a profile's id, or an address. */
  label: string;
  /** The hold whose holder looks and speaks; null for this machine's own. */
  identity: string | null;
  good: string | null;
  /** The first try known, for something never good. */
  first: string | null;
  /** The newest failure after the last good result; null where nothing failed, whether or not anything was tried. */
  bad: { at: string; why: string } | null;
  limitDays: number;
  /** The last time it was seen to for certain and yet gave nothing that counts, by this machine's own limits: neither good nor bad, so its days count from here. */
  neutral?: string | null;
  /** Its `first` is when the present trouble began (it was good or unknown before), and its days and its words count from there: for something looked at all the time. */
  trouble?: boolean;
  /** It can't be asked now: what is kept of it stays as it is, and nothing is said. */
  unknown?: boolean;
  /** Not failing without a failure on record: something asked only now and then, or whose rows another node may have made. */
  needsBad?: boolean;
  /** Its words when not good are "not confirmed since", not "last good on": nobody knows that it failed. */
  unconfirmed?: boolean;
  /** The profile whose open card explains it, if any: its sign-in card, or a wall. */
  profile?: string;
  /** On a profile that reads many sites, the one a wall has to be on to explain it; empty where it isn't known. */
  host?: string;
}

/** Card PS1: the figures and the words of a program that isn't working (`standing` and the dashboard read the words). */
const PROGRAM_LINE_MS = 10 * 60_000;
const PROGRAM_LOOK_MS = 6 * 3_600_000;
const PROGRAM_ASKED = 3;
export const SIGNED_OUT = "signed out";
export const NO_GOOD_ANSWER = "no good answer";

const SEAT_NAME: Readonly<Record<SeatSite, string>> = { "chatgpt.com": "ChatGPT", "gemini.google.com": "Gemini", "claude.ai": "Claude" };

/** What of a level is gone, in words that do for one level and for several. */
const LEVEL_WHY = {
  mode: "the mode named is no longer found",
  model: "the model named is no longer found",
  locked: "the model named is locked",
  effort: "the effort named is no longer offered",
  list: "the program lists no models",
} as const;
/** The event that says so when it changes and at every start: the levels it names. */
const LEVELS_NAMED = /levels? ([^:]*?) of the owner's table/;
const PAYMENT_WHY: Readonly<Record<string, string>> = {
  network: "it could not be reached",
  unavailable: "the provider gave no answer",
  unreadable: "its answer could not be read",
  no_reading: "it gave no reading",
  scan_failed: "the page could not be read",
  withheld: "what it said could not be checked, so it was not kept",
};
/** Nothing to give, or a hold on purpose: neither good nor failing. The Payments page may say so. */
const NOT_FAILING = new Set(["no_cost_api", "not_on_page", "zero_unconfirmed", "key_on_page"]);
const paymentWhy = (code: string | null): string => PAYMENT_WHY[code ?? ""] ?? plainWhy(code?.replaceAll("_", " ") === "signed out" ? "signed_out" : code);

export function hostOf(url: string | null): string {
  try {
    return new URL(url ?? "").hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

const later = (...times: (string | null | undefined)[]): string | null => times.filter((t): t is string => !!t).sort().at(-1) ?? null;
/** `bad` only if it came after the last good result. */
const after = (good: string | null, bad: { at: string; why: string } | null): { at: string; why: string } | null => (bad && (good === null || bad.at > good) ? bad : null);
const escaped = (id: string): string => id.replace(/[\\%_]/g, (c) => `\\${c}`);
const RAN_ELSEWHERE = /^ran on (\S+): (\w+) at (\S+)$/;

/** Whether some queue of this node may ask for the engine; one nobody may ask for is switched off. */
function offered(config: ResolvedConfig, id: string, profile: string): boolean {
  const route = id === "google" ? "search" : id === "google_videos" ? "videos" : "engine";
  return Object.values(config.consumers).some(
    (queue) => queue.enabled && (!queue.routes || queue.routes.includes(route) || queue.routes.includes("engine")) && (!queue.engines || queue.engines.includes(id)) && (!queue.profiles || queue.profiles.includes(profile)),
  );
}

export interface WatchDeps {
  registry: Registry;
  config: ResolvedConfig;
  now: number;
  /** The last good time already kept for a thing, so that only newer rows are read. */
  known: (kind: FailingKind, name: string) => string | null;
  /** Whether anything is kept of it: then it stays in the list, though this machine's own rows say nothing of it. */
  kept: (kind: FailingKind, name: string) => boolean;
  /** When a client last had a good answer from the engine, as far back as an engine's days go; asked only for an engine whose check is broken. */
  answered: (engine: string) => string | null;
  /** The levels of this node's programs (`ProgramService.levelStates`). */
  /** Card PS1: the programs on this machine (`ProgramService.looks`). */
  programs?: () => readonly { surface: string; looked: boolean; out: number | null }[];
  /** Card PS1: whether this machine's own line was certainly down at some moment from `from` to `to` (epoch ms). */
  lineDown?: (from: number, to: number) => boolean;
  programLevels?: () => readonly { surface: string; level: string; lacks: "list" | "model" | "effort" | "unknown" | null }[];
}

/** Everything watched on this node, whoever holds it. A thing switched off, or no longer in the config, is not in the list. */
export function watched(deps: WatchDeps): Watched[] {
  const { registry, config, known, kept } = deps;
  const { store } = registry;
  const out: Watched[] = [];
  /** How far back rows are read for a thing with nothing kept yet. */
  const floor = new Date(deps.now - 120 * DAY_MS).toISOString();
  const since = (kind: FailingKind, name: string): string => known(kind, name) ?? floor;

  const pages = pagesOf(config).filter((page) => page.block.enabled);
  // Card NR1: a source whose site refuses this machine is never read here; the page says so at its place, and it is not a failing thing of this machine.
  const read = pages.flatMap((page) => page.block.sources.filter((source) => source.refuses_here !== true).map((source) => {
    const name = `${page.id}:${source.id}`;
    return { page, source, name, runs: store.frontPageRunsSince(source.id, since("page-source", name).slice(0, 10)) };
  }));
  // Card PA1: the AI that sorts the stories is one thing for all the pages, which share the front page's settings; it goes with the first page's job.
  // A row is kept of it from its first trouble on.
  const sorting = sortingOf(read.map(({ runs }) => runs), deps.now, known("page-model", FRONT_AI));
  if (pages[0] && pages.some((page) => page.block.api_key !== undefined) && (sorting.trouble || kept("page-model", FRONT_AI))) {
    const { good, trouble } = sorting;
    const thing = { kind: "page-model" as const, name: FRONT_AI, label: "The front page's AI", identity: jobIdentity(pageJobName(pages[0].id)), limitDays: KINDS["page-model"], needsBad: true, trouble: true };
    const before = known("page-model", FRONT_AI);
    if (trouble) out.push({ ...thing, good, first: trouble.first, bad: { at: trouble.last, why: troubleWords(trouble) } });
    // No news from this machine's own runs: what another machine left of it stays as it is.
    else out.push({ ...thing, good, first: null, bad: null, ...(good === null || (before !== null && good <= before) ? { unknown: true } : {}) });
  }
  for (const page of pages) {
    for (const { source, name, runs } of read.filter((one) => one.page === page)) {
      let good: string | null = null;
      let bad: { at: string; why: string } | null = null;
      let neutral: string | null = null;
      for (const run of runs) {
        // A day the other machine read well is a good one: the page had it.
        const other = RAN_ELSEWHERE.exec(run.reason ?? "");
        // Read here, and no model asked for want of a key on this machine (card J1c), or left out by a run that stopped: neither good nor bad.
        // Card PA1: nor where the AI couldn't be used at all: the site was read, and the AI's own line says it.
        if (!other && (run.state === "skipped" || sortingFault(run, sorting.trouble))) {
          neutral = later(neutral, run.at);
          continue;
        }
        const ok = run.state === "ok" ? run.at : other?.[2] === "ok" ? other[3]! : null;
        if (ok) good = later(good, ok);
        else bad ??= { at: run.at, why: other ? "it failed on the other machine" : plainWhy(run.reason ?? run.state) };
      }
      out.push({
        kind: "page-source", name, label: `${source.label} on ${page.id === "front" ? "the front page" : page.label}`, identity: jobIdentity(pageJobName(page.id)), profile: source.profile, host: hostOf(source.url),
        good, first: runs.at(-1)?.at ?? null, bad: after(good, bad), neutral, limitDays: KINDS["page-source"],
      });
    }
  }

  /** One level of the owner's table; `lacks` null where the catalog holds it. */
  const level = (of: string, label: string, n: string, identity: string | null, event: "seat.level_unheld" | "program.level_unheld", lacks: keyof typeof LEVEL_WHY | "unknown" | null): void => {
    const name = `${of}:${n}`;
    const good = known("level", name);
    const thing = { kind: "level" as const, name, label: `${label}: level ${n}`, identity, limitDays: KINDS.level, needsBad: true, trouble: true };
    const now = new Date(deps.now).toISOString();
    // Looked at every hour: written down twice a day while it holds, and to the hour where it stops.
    if (lacks === null) return void out.push({ ...thing, good: good && deps.now - Date.parse(good) < DAY_MS / 2 ? good : now, first: null, bad: null });
    if (lacks === "unknown") return void out.push({ ...thing, good: null, first: null, bad: null, unknown: true });
    // Since when: the oldest of the events that name it with none between that doesn't.
    let first = now;
    const held = event === "seat.level_unheld" ? store.newestEvent("seat.level_held", { since: good ?? floor, like: `${escaped(of)}:%` })?.at : null;
    for (const said of store.eventsAfter(event, { since: later(good ?? floor, held)!, like: `${escaped(of)}: level%` })) {
      if (!LEVELS_NAMED.exec(said.msg)?.[1]!.match(/\d+/g)?.includes(n)) break;
      first = said.at;
    }
    out.push({ ...thing, good: null, first, bad: { at: now, why: LEVEL_WHY[lacks] } });
  };

  const seats = config.seats;
  if (seats) {
    for (const [site, levels] of Object.entries(levelTable(seats)) as [SeatSite, Record<string, Parameters<typeof levelFailure>[1]>][]) {
      const catalog = store.seatCatalog(site)?.catalog;
      for (const [n, choice] of Object.entries(levels)) level(site, SEAT_NAME[site], n, SEAT_IDENTITY[site], "seat.level_unheld", catalog ? levelFailure(catalog, choice) : "unknown");
    }
    for (const site of SEAT_SITES) {
      const passed = store.newestEvent("seat.daily_test", { since: since("seat", site), like: `${escaped(site)}: passed%` });
      const failed = store.newestEvent("seat.daily_test", { since: since("seat", site), like: `${escaped(site)}: failed%` });
      const turn = store.newestSeatTurn(site, false);
      const good = later(passed?.at, store.newestSeatTurn(site, true)?.at);
      const worst = [failed ? { at: failed.at, why: failed.msg.slice(failed.msg.indexOf(";") + 1) } : null, turn ? { at: turn.at, why: turn.error ?? "" } : null].filter((b) => b !== null).sort((a, b) => a.at.localeCompare(b.at)).at(-1) ?? null;
      const first = later(failed?.at, turn?.at);
      // Asked by its daily test and by real questions; with neither, nobody knows, and nothing is said.
      if (good || first || kept("seat", site)) out.push({ kind: "seat", name: site, label: `${SEAT_NAME[site]}'s answers`, identity: SEAT_IDENTITY[site], good, first, bad: after(good, worst ? { at: worst.at, why: plainWhy(worst.why) } : null), limitDays: KINDS.seat, needsBad: true });
      if (!seats.scheduled_readings) continue;
      const read = store.seatCatalog(site)?.readAt ?? null;
      if (!read && !kept("seat-reading", site)) continue;
      // Card GM2: a reading refused as worse than the stored one is no good reading either, and its reason is the one to say; how the stored one stands is not part of it.
      const [unread] = ["seat.read_failed", "seat.read_refused"]
        .flatMap((type) => store.newestEvent(type, { since: read ?? since("seat-reading", site), like: `%${escaped(site)}%` }) ?? [])
        .sort((a, b) => b.at.localeCompare(a.at));
      out.push({
        kind: "seat-reading", name: site, label: `The list of ${SEAT_NAME[site]}'s models`, identity: jobIdentity(SEATS_READING_JOB),
        good: read, first: read, bad: after(read, unread ? { at: unread.at, why: plainWhy(unread.msg.slice(unread.msg.indexOf(":") + 1).replace(/; (?:the catalog read|the models and levels read|nothing stored).*$/s, "")) } : null), limitDays: Math.max(KINDS["seat-reading"], 2 * seats.read_every_days),
      });
    }
  }

  for (const { surface, level: n, lacks } of deps.programLevels?.() ?? []) level(surface, programLabel(surface), n, null, "program.level_unheld", lacks);

  // Card PS1: a program on this machine that has said "signed out" for three days (one row, `<surface>:signed-out`), or that was asked, failed at least three times and has had no good
  // answer since, for three days from the first of those (another row, the surface). Each machine's own (identity null). Not while the line is out, and not from a stale word: a
  // program with a sign-in look of its own is out only if its latest look, within the last six hours, said so. Not counted as failures: an allowance that is out (hermes's floor
  // too), busy, a stopped turn, a request refused for its own fault (`programAnswers`). A program nobody asked and that is signed in is not failing, however long ago it last
  // answered. The second row ends only with a good answer (or the program switched off); while the program is marked signed out, the first line is the only one shown.
  const lineOut = deps.lineDown?.(deps.now - PROGRAM_LINE_MS, deps.now) === true;
  for (const { surface, looked, out: saidOut } of deps.programs?.() ?? []) {
    const at = new Date(deps.now).toISOString();
    const flagged = store.programSurface(surface)?.signedOut === true;
    const answers = store.programAnswers(surface);
    const turns = { kind: "program" as const, name: surface, shown: surface, label: programLabel(surface), identity: null, limitDays: KINDS.program, needsBad: true, trouble: true };
    const signed = { ...turns, name: `${surface}:signed-out` };
    const hide = { good: null, first: null, bad: null, unknown: true };
    if (lineOut) {
      out.push({ ...turns, ...hide }, { ...signed, ...hide });
      continue;
    }
    // A look that says so within the last six hours; none yet since the start (or no verdict: a failed look) is not known; a latest one that is older ends the count.
    const unsure = flagged && looked && saidOut === null;
    const stale = flagged && looked && saidOut !== null && deps.now - saidOut > PROGRAM_LOOK_MS;
    if (unsure) out.push({ ...signed, ...hide });
    else if (flagged && !stale) out.push({ ...signed, good: answers.good, first: at, bad: { at, why: SIGNED_OUT } });
    else if (flagged || kept("program", signed.name)) out.push({ ...signed, good: answers.good, first: null, bad: null });
    out.push(flagged ? { ...turns, ...hide } : { ...turns, good: answers.good, first: answers.first, bad: answers.failed >= PROGRAM_ASKED ? { at, why: NO_GOOD_ANSWER } : null });
  }

  const stopped = new Set(store.operatorStops().map((row) => row.profile));
  for (const profile of config.profiles) {
    if (profile.class !== "subs" || !profile.enabled || stopped.has(profile.id) || registry.firstSignInWaits(profile.id)) continue;
    const state = store.keepalive(profile.id);
    if (profile.refresh) {
      const hold = store.refreshHold(profile.id);
      const good = later(hold.ran_at, state.last_result === "ok" ? state.last_at : null);
      if (good || state.last_at || kept("refresh", profile.id)) {
        const due = hold.ran_at && hold.next_due ? (Date.parse(hold.next_due) - Date.parse(hold.ran_at)) / DAY_MS : profile.refresh.fallback_every_ms / DAY_MS;
        const bad = state.last_at && state.last_result !== "ok" ? { at: state.last_at, why: state.last_result === "login_required" ? "signed out" : "its last run did not end well" } : null;
        out.push({ kind: "refresh", name: profile.id, label: passLabel(profile.refresh.recipe, profile.id, config), identity: profile.id, profile: profile.id, good, first: good ?? state.last_at, bad: after(good, bad), limitDays: Math.max(0, due) + KINDS.refresh });
      }
    } else if (profile.keepalive && (state.last_at || kept("sign-in", profile.id))) out.push(signIn(profile.id, profile.id, `${signInLabel(profile.id, config)} on ${config.node}`, profile.keepalive.every_ms, state));
    for (const site of profile.sites) {
      if (!site.keepalive) continue;
      const own = store.siteKeepalive(profile.id, site.id);
      if (own.last_at || kept("sign-in", `${profile.id}/${site.id}`)) out.push(signIn(`${profile.id}/${site.id}`, profile.id, `${signInLabel(site.id, config)} on ${config.node}`, site.keepalive.every_ms, own));
    }
  }
  function signIn(name: string, profile: string, label: string, everyMs: number, row: { last_at: string | null; last_result: string | null }): Watched {
    const visit = name === profile && row.last_result !== "ok" ? store.newestEvent("keepalive.completed", { since: since("sign-in", name), profile, like: "ok in %" }) : null;
    const good = row.last_result === "ok" ? row.last_at : (visit?.at ?? null);
    const why = row.last_result === "login_required" ? "signed out" : row.last_result === "unknown" ? "the page did not show whether it is signed in" : "the visit did not end well";
    const bad = after(good, row.last_at && row.last_result !== "ok" ? { at: row.last_at, why } : null);
    // Nothing visits it while another machine has it: with no failure of its own on record, its days count from when it came here (not from a start, which says "again").
    const came = bad ? null : (store.newestEvent("holds.taken", { since: floor, like: `${escaped(profile)}: this node holds it (from %` })?.at ?? null);
    return {
      kind: "sign-in", name, label, identity: profile, profile, good, first: row.last_at, bad, neutral: came,
      limitDays: Math.max(KINDS["sign-in"], (2 * everyMs) / DAY_MS + 1), ...(row.last_result === "unknown" ? { unconfirmed: true } : {}),
    };
  }

  if (config.maintenance.engine_probes) {
    for (const id of engineIds()) {
      const recipe = engineFor(id);
      if (!recipe?.probe || !offered(config, id, recipe.profile)) continue;
      const health = store.engineHealth(id);
      const checked = lastProbe(health);
      // A good answer to a client says as much as the weekly check.
      const good = later(checked?.result === "ok" ? checked.at : null, health?.broken_since ? deps.answered(id) : null);
      if (!good && !health?.broken_since && !kept("engine", id)) continue;
      out.push({
        kind: "engine", name: id, label: engineLabel(id), identity: recipe.profile, profile: recipe.profile, ...(recipe.profile === "anon" ? { host: "" } : {}), good, first: health?.broken_since ?? good,
        bad: after(good, health?.broken_since ? { at: health.checked_at, why: plainWhy(health.detail?.startsWith(`${id}: `) ? health.detail.slice(id.length + 2) : health.detail) } : null), limitDays: KINDS.engine,
      });
    }
  }

  if (config.payments) {
    const providers = new Map(store.paygAccounts().map((row) => [row.id, row.provider]));
    for (const row of store.paygReadingEnds("api")) {
      const provider = providers.get(row.account_id) ?? row.account_id.replace(/-[0-9a-f]{8}$/, "");
      if (!isProviderId(provider)) continue;
      const failed = row.ok !== 1 && !NOT_FAILING.has(row.code ?? "");
      out.push({ kind: "account", name: row.account_id, shown: provider, label: `The account at ${providerName(provider)}`, identity: jobIdentity(PAYMENTS_JOB), good: row.good_at, first: row.first_at, bad: after(row.good_at, failed ? { at: row.last_at, why: paymentWhy(row.code) } : null), limitDays: KINDS.account, needsBad: true });
    }
    const figures = store.paygReadingEnds("page");
    for (const page of allPages()) {
      if (!pageAllowed(config.payments.pages, page.id)) continue;
      const visit = store.paygPageState(page.id);
      if (!visit || NOT_FAILING.has(visit.code)) continue;
      // The visit's row keeps its last try only; a figure kept from one of the provider's pages is the best that is known of a time before.
      const figure = later(...figures.filter((row) => providers.get(row.account_id) === pageProvider(page)).map((row) => row.good_at));
      const good = visit.code === "ok" ? visit.lastAt : figure;
      out.push({ kind: "account-page", name: page.id, label: `The page ${page.label}`, identity: jobIdentity(PAYMENTS_JOB), good, first: visit.lastAt, bad: visit.code === "ok" ? null : after(good, { at: visit.lastAt, why: paymentWhy(visit.code) }), limitDays: KINDS["account-page"], needsBad: true });
    }
  }

  const copied = store.newestEvent("store.backed_up", { since: since("backup", "store") });
  const failed = store.newestEvent("store.backup_failed", { since: since("backup", "store") });
  if (copied || failed || known("backup", "store")) {
    out.push({
      kind: "backup", name: "store", label: `The daily copy of onebrowser's data on ${config.node}`, identity: null, good: copied?.at ?? null, first: failed?.at ?? null,
      bad: after(copied?.at ?? null, failed ? { at: failed.at, why: plainWhy(failed.msg.replace(/^.*?trying again in an hour: /, "")) } : null), limitDays: KINDS.backup,
    });
  }
  return out;
}
