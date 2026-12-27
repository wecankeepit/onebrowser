/**
 * Card J1d: each run-once job's control state, for `JobStates` (job-state.ts): what the holder says it has done, and what a node taking the hold over
 * takes from that, forward only. Marks and counts and names: no capture, no index row, no output, no published hash, no address, no secret.
 */
import { createHash } from "node:crypto";
import type { FrontPageConfig } from "../config/schema.ts";
import type { ResolvedConfig } from "../config/load.ts";
import { feedsFrom } from "../feeds/schedule.ts";
import { dayBefore, dayIn } from "../front-page/files.ts";
import type { PageEntry } from "../front-page/pages.ts";
import type { TasteSampler } from "../front-page/taste-sample.ts";
import { cleanState, isRemoved, mergeState, PRINT_RE, publishedSpend, WITHHELD, type AccountFacts, type CarriedPayments, type PaymentsState } from "../payments/carried.ts";
import { exportChat, startCarrying, takeChat } from "../payments/chat-carry.ts";
import { allPages } from "../payments/providers.ts";
import { PaygReadings } from "../payments/readings.ts";
import { spendDay } from "../payments/spend.ts";
import { exportBattery, takeBattery, type BatteryCarryStore } from "../programs/battery/carried.ts";
import { CARRIED_MAX_BYTES, carriedOf, takeCarried, type CarriedCatalog, type TakeTables } from "../seats/carried.ts";
import { SEAT_SITES, type SeatSite } from "../seats/catalog.ts";
import type { Store, StoredSeatCatalog } from "../store/index.ts";
import { DAILY_STALE_MS, type JobAdapter } from "./job-state.ts";
import { PAGE_UNREAD_MS, pageJobName } from "./jobs.ts";
import { PAYMENTS_JOB } from "./payments-job.ts";
import { SEATS_READING_JOB, SEATS_READING_UNREAD_MS, type SeatsReadingGate } from "./seats-reading-job.ts";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === "string" ? v : null);
const whole = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** A feed's address as its key in the state: the first 16 hex of its hash, so no address leaves the node and the key is a map-safe name. */
const feedKey = (url: string): string => createHash("sha256").update(url).digest("hex").slice(0, 16);

/** The feeds' polling state: when each was last polled, the validators, when it is next due. Forward only: a later poll replaces an earlier one. */
export function feedsAdapter(deps: { store: Pick<Store, "feedPollRows" | "applyFeedPollRow">; config: () => ResolvedConfig }): JobAdapter {
  return {
    name: "feeds",
    staleAfterMs: () => {
      const longest = Math.max(0, ...feedsFrom(deps.config()).map((f) => f.everyMs));
      return longest > 0 ? 2 * longest : 2 * 24 * 3_600_000;
    },
    export() {
      const feeds: Record<string, unknown> = {};
      for (const row of deps.store.feedPollRows()) {
        if (row.last_at === null && row.next_at === null) continue;
        feeds[feedKey(row.feed_url)] = { at: row.last_at, st: row.last_status, et: row.etag, lm: row.last_modified, lb: row.last_built, sh: row.body_sha256, nx: row.next_at, cf: row.consecutive_failures };
      }
      return { feeds };
    },
    import(state) {
      const feeds = isMap(state["feeds"]) ? state["feeds"] : {};
      let applied = 0;
      for (const row of deps.store.feedPollRows()) {
        const theirs = feeds[feedKey(row.feed_url)];
        if (!isMap(theirs) || text(theirs["at"]) === null) continue;
        if (deps.store.applyFeedPollRow(row.feed_url, { last_at: text(theirs["at"]), last_status: whole(theirs["st"]), etag: text(theirs["et"]), last_modified: text(theirs["lm"]), last_built: text(theirs["lb"]), body_sha256: text(theirs["sh"]), next_at: text(theirs["nx"]), consecutive_failures: whole(theirs["cf"]) ?? 0 })) applied += 1;
      }
      return { applied, words: `${Object.keys(feeds).length} feeds in the copy` };
    },
  };
}

/** What a page's adapter needs of the page's parts. */
export interface PagePartsLike {
  runner: {
    noteScheduled(day: string): void;
    unfinished?(day: string): boolean;
    dayRanElsewhere?(day: string): void;
    /** Card HB3: the day's sources passed over for their identity, with no run row; and the other node's, taken in. */
    passedOver?(day: string): string[];
    notePassedOver?(day: string, ids: readonly string[]): void;
    /** Card TS1 (second round): the state read was not written by the last holder, so it cannot name what they passed over: today's sources with no run row and no output here, once the restore is done and the page's hour has passed, count as passed over. */
    inferPassedOver?(day: string): void;
  };
  /** Card PR1: `owed`, a publish failed and has not gone since; `owe`, the last holder's did. */
  publisher: { publishedThrough(): string | null; handedOver?(): void; owed?(): boolean; owe?(): void };
  /** Card FI1: after a take-over from another node, the next run restores what that node made. */
  restorer?: { again(): void };
}

/**
 * The front page's, or a further page's: today's and yesterday's last run of each source (its state and when), and the day published through. A
 * node taking over writes a `skipped` row for a source-day it has no run of ("ran on <node>: <state> at <time>"), so the catch-up's question (was it
 * attempted today?) is answered, and today's scheduled run is not made twice. Nothing of the read itself is carried: the node reads again once.
 */
export function pageAdapter(deps: { entry: () => PageEntry | null; parts: () => PagePartsLike | null; store: Store; now?: () => Date; taste?: Pick<TasteSampler, "stateKey" | "received"> }): JobAdapter | null {
  const entry = deps.entry();
  if (!entry) return null;
  const block = (): FrontPageConfig | null => deps.entry()?.block ?? null;
  const days = (b: FrontPageConfig): string[] => {
    const today = dayIn(b.timezone, (deps.now ?? (() => new Date()))());
    return [today, dayBefore(today)];
  };
  return {
    name: pageJobName(entry.id),
    staleAfterMs: () => DAILY_STALE_MS,
    // Card TS1 (contract §14.11, and card JR1 for the page jobs): nothing is written over a state that has not been read, or the holder's own would replace the last holder's whole state (its taste key
    // among it); the page itself goes on after PAGE_UNREAD_MS (jobs.ts), and the state is still not written until a read has succeeded.
    mustRead: true,
    goesOnAfterMs: PAGE_UNREAD_MS,
    // Card TS1 (second round): a document with no state in it is an absent one, healed by the next write; one of a newer version is left alone.
    healsEmpty: true,
    // The page goes on unread after PAGE_UNREAD_MS: what the last holder published is still restored, and the publish is compared again (neither needs the state; `import` does the same).
    goesOn() {
      deps.parts()?.restorer?.again();
      deps.parts()?.publisher.handedOver?.();
    },
    export() {
      const b = block();
      if (!b) return {};
      const runs: Record<string, Record<string, { s: string; at: string }>> = {};
      // Card HB3: the sources passed over for their identity, ids only, by day; left out when none.
      const passedOver: Record<string, string[]> = {};
      // Card V5: a day a run is still reading, or was stopped on, is not told as run, so a node that takes the job over may run it once.
      const runner = deps.parts()?.runner;
      for (const day of days(b)) {
        if (runner?.unfinished?.(day)) continue;
        const passed = runner?.passedOver?.(day) ?? [];
        if (passed.length > 0) passedOver[day] = passed;
        for (const source of b.sources) {
          const run = deps.store.latestFrontPageRun(source.id, day);
          if (!run || run.state === "running") continue;
          (runs[day] ??= {})[source.id] = { s: run.state, at: run.finished_at ?? run.started_at };
        }
      }
      // Card TS1 (contract §14.11): the front page's taste key, as this node has it (made here, or taken from the last holder and carried on as it was); none where the switch is off.
      const taste = entry.id === "front" ? deps.taste?.stateKey() ?? null : null;
      return { runs, ...(Object.keys(passedOver).length > 0 ? { passedOver } : {}), publishedThrough: deps.parts()?.publisher.publishedThrough() ?? null, ...(deps.parts()?.publisher.owed?.() ? { publishOwed: true } : {}), ...(taste ? { tasteBoxes: taste } : {}) };
    },
    import(state, from) {
      const b = block();
      const runs = isMap(state["runs"]) ? state["runs"] : {};
      if (!b) return { applied: 0, words: "the page is not configured here" };
      const today = days(b)[0]!;
      let applied = 0;
      let todays = 0;
      for (const [day, bySource] of Object.entries(runs)) {
        if (!DAY.test(day) || !isMap(bySource)) continue;
        if (day === today && b.sources.some((source) => isMap(bySource[source.id]))) deps.parts()?.runner.dayRanElsewhere?.(day);
        for (const source of b.sources) {
          const theirs = bySource[source.id];
          if (!isMap(theirs) || deps.store.latestFrontPageRun(source.id, day)) continue;
          const at = text(theirs["at"]) ?? new Date().toISOString();
          const id = deps.store.startFrontPageRun(source.id, day, at, null);
          deps.store.finishFrontPageRun(id, { state: "skipped", reason: `ran on ${from.node}: ${text(theirs["s"]) ?? "?"} at ${at}`, woke: false, finished_at: at });
          applied += 1;
          if (day === today) todays += 1;
        }
      }
      // Card HB3: what the holder passed over for its identity may be this node's to read; an older build's state has no such field.
      const passed = isMap(state["passedOver"]) ? state["passedOver"] : {};
      for (const [day, ids] of Object.entries(passed)) {
        if (DAY.test(day) && Array.isArray(ids)) deps.parts()?.runner.notePassedOver?.(day, ids.filter((id): id is string => typeof id === "string"));
      }
      if (todays > 0) deps.parts()?.runner.noteScheduled(today);
      // Card TS1 (second round): a state the last holder did not write (it is this node's own, or an older holder's) says nothing of what they passed over for their identity.
      if (from.lastHolder != null && from.lastHolder !== from.node) deps.parts()?.runner.inferPassedOver?.(today);
      // Card FI1: another node held the job and can have published and indexed meanwhile: read what it made, and compare what is published.
      deps.parts()?.restorer?.again();
      deps.parts()?.publisher.handedOver?.();
      // Card PR1: a publish the last holder could not make is made here (once the restore is done). An older build's state has no such field.
      if (state["publishOwed"] === true) deps.parts()?.publisher.owe?.();
      // Card TS1: the taste key is kept as it stands (it is read, if at all, by the page's own run, never here).
      if (entry.id === "front") deps.taste?.received(state["tasteBoxes"]);
      return { applied, words: `${todays} of today's, through ${text(state["publishedThrough"]) ?? "no day"} published there` };
    },
  };
}

/**
 * bmoreTGIF's curated sources: the order, the ticks and the stars, with when and by whom they were saved, imported when the copy is a later save.
 * Its last run is exported (a look, not a gate): a run is never imported, since a row for a make whose files this node does not have would be
 * served as if it had them. bmoreTGIF has no schedule, so no run repeats because of it.
 */
export function bmoretgifAdapter(deps: { store: Store }): JobAdapter {
  const { store } = deps;
  return {
    name: "bmoretgif",
    staleAfterMs: () => 7 * 24 * 3_600_000,
    export() {
      const saved = store.bmoretgifSourcesSaved();
      const run = store.latestBmoretgifRun();
      return {
        sources: saved ? { order: store.bmoretgifSourceOrder(), enabled: Object.fromEntries(store.bmoretgifSourceEnabled()), starred: store.bmoretgifSourceStarred(), savedAt: saved.at, savedBy: saved.by } : null,
        run: run ? { friday: run.friday, state: run.state, started: run.started, finished: run.finished } : null,
      };
    },
    import(state, from) {
      const sources = isMap(state["sources"]) ? state["sources"] : null;
      const savedAt = sources ? text(sources["savedAt"]) : null;
      const mine = store.bmoretgifSourcesSaved();
      if (!sources || !savedAt || (mine && mine.at >= savedAt)) return { applied: 0, words: "the source settings here are as late as the copy's" };
      const order = Array.isArray(sources["order"]) ? sources["order"].filter((v): v is string => typeof v === "string") : [];
      const enabled = new Map(Object.entries(isMap(sources["enabled"]) ? sources["enabled"] : {}).flatMap(([k, v]) => (typeof v === "boolean" ? [[k, v] as [string, boolean]] : [])));
      const starred = Array.isArray(sources["starred"]) ? sources["starred"].filter((v): v is string => typeof v === "string") : [];
      store.saveBmoretgifSources({ order, enabled, starred }, text(sources["savedBy"]) ?? `job-state:${from.node}`, new Date(savedAt));
      return { applied: 1, words: `the source order, ticks and stars saved ${savedAt}` };
    },
  };
}

type PaymentsStore = Pick<
  Store,
  "paymentsChat" | "paymentsChatItems" | "cutChat" | "takePaymentsChat" | "takeChatItem" | "paygAccounts" | "paygAccount" | "insertPaygAccount" | "updatePaygAccount" | "deletePaygAccount" | "setPaygCheck" | "paygSubscriptions" | "paygSubscription" | "insertPaygSubscription" | "updatePaygSubscription" | "deletePaygSubscription" | "paygMonthCaps" | "paymentsScheme" | "savePaymentsScheme" | "paygSpentOn" | "paygSpentSince" | "paygSpentFrom" | "paygSpendCursor" | "paygSealed" | "markPaygUnsealed" | "paygPageStates" | "paygPageState" | "notePaygPageVisit" | "paygChoices" | "setPaygChoice" | "latestPaygReading" | "addPaygReading" | "paygReadings" | "latestPlanCredit" | "addPlanCreditReading"
>;

/** Card PC1: per store, the count of texts left out for looking like a key that was last said (said again only when it changes; never a text). */
const CHAT_KEPT_SAID = new WeakMap<object, number>();

/** Card PC2: whether a failure of the conversation's carrying (the way out, `out`, or in, `in`) is already said; said once, again after one that went well. Never a text: the error's name only. */
const CHAT_FAILED_SAID = new WeakMap<object, { out: boolean; in: boolean }>();
function chatFailure(store: object, way: "out" | "in", failed: unknown, record: (event: { level: "info" | "warn"; type: string; msg: string }) => void): void {
  const said = CHAT_FAILED_SAID.get(store) ?? { out: false, in: false };
  CHAT_FAILED_SAID.set(store, said);
  if (failed === null) {
    said[way] = false;
    return;
  }
  if (said[way]) return;
  said[way] = true;
  record({ level: "warn", type: "payments.chat_carry_failed", msg: way === "out" ? `the conversation could not be put into the state (${(failed as Error | null)?.name ?? "error"}); the rest of the state was written without it` : `the conversation could not be taken in from the state (${(failed as Error | null)?.name ?? "error"}); the rest of the state was taken in` });
}

/** What a hold on a page is called when another node set it. */
const PAGE_HOLDS: Record<string, string> = { key_on_page: "keys on the page", challenge: "a challenge" };

export interface PaymentsAdapterDeps {
  store: PaymentsStore;
  carried: CarriedPayments;
  /** Each `.env` key this node holds, by account id, with its last check (all null where none was made: `Payments.envChecks`). */
  envChecks?: () => Record<string, { at: string | null; ok: boolean | null; code: string | null; creditUsd: number | null }>;
  /** Each program surface's allowance as this node last heard it. */
  allowances?: () => Record<string, { out: boolean; until?: string }>;
  now?: () => Date;
  /** Card NK3: the key in force per account, and what the last holder says of keys and removals. */
  copies?: { inForce(id: string): { keyAt: string; keyPrint: string } | null; learn(accounts: PaymentsState["accounts"]): void };
  /** Card PC1 (contract §14.3a): with it, the Payments page's conversation goes in the state under `chat` and is taken in from it; absent, the key is neither written nor read. */
  chat?: { record: (event: { level: "info" | "warn"; type: string; msg: string }) => void; /** True on the node whose own rows are the record (the mini): nothing is set aside there. */ own?: () => boolean };
}

/**
 * Payments' control state (contract multi-node §14.3), every field through `cleanState`'s allowlist (src/payments/carried.ts): each account's
 * row without its key, each plan, the owner's fallback order, checks, readings and spend, the account pages, the owner's choices, which accounts have a sealed
 * copy and the spend cursor. What earlier holders said, and what the owner removed, is kept (`carried`) and written on with this node's own.
 *
 * Applying a state to this node's rows goes forward only, by time. An account this node never had gets a row with an empty fingerprint: **no
 * key on this machine**. The cursor is never applied: that would skip reports this node has not summed (`Spend` reads the month again).
 */
export function paymentsAdapter(deps: PaymentsAdapterDeps): JobAdapter {
  const { store, carried } = deps;
  const ledger = new PaygReadings(store as unknown as Store);
  const now = () => (deps.now ?? (() => new Date()))();

  const factsOf = (id: string, check: { checkAt: string | null; ok: boolean | null; code: string | null; creditUsd: number | null }) => {
    const at = now();
    const day = spendDay(at);
    const month = day.slice(0, 7);
    const dayUsd = Math.max(store.paygSpentOn(id, day), ledger.spentToday(id, at));
    const monthUsd = Math.max(store.paygSpentSince(id, `${month}-01`), ledger.spentThisMonth(id, at) ?? 0);
    return { ...check, ...publishedSpend(store, ledger, id, at), day: dayUsd > 0 ? day : null, dayUsd: dayUsd > 0 ? dayUsd : null, month: monthUsd > 0 ? month : null, monthUsd: monthUsd > 0 ? monthUsd : null, reading: ledger.latest(id) };
  };

  /** Rows made in one millisecond are told apart, so the next holder lists them in this node's order (the profile lists by creation). */
  const spread = <T extends { createdAt: string }>(rows: T[]): T[] => {
    let last = 0;
    return rows.map((r) => {
      last = Math.max(Date.parse(r.createdAt), last + 1);
      return { ...r, createdAt: new Date(last).toISOString() };
    });
  };

  const own = (): PaymentsState => {
    const sealed = new Map(store.paygSealed().flatMap((r) => (PRINT_RE.test(r.fingerprint) ? [[r.accountId, { fingerprint: r.fingerprint, sealedAt: r.sealedAt }] as const] : [])));
    const accounts = Object.fromEntries(
      spread(store.paygAccounts()).map((a) => [
        a.id,
        { provider: a.provider, label: a.label, kind: a.kind, shared: a.shared, capDayUsd: a.capPerDayUsd, createdAt: a.createdAt, updatedAt: a.updatedAt, ...sealed.get(a.id), ...deps.copies?.inForce(a.id), ...factsOf(a.id, { checkAt: a.verifiedAt, ok: a.verifiedOk, code: a.verifiedCode, creditUsd: a.creditLeftUsd }) },
      ]),
    );
    const scheme = store.paymentsScheme();
    const split = store.latestPlanCredit("nous");
    const checks = deps.envChecks?.() ?? {};
    return cleanState(
      {
        cursor: store.paygSpendCursor(),
        planCredit: split ? { plan: "nous", at: split.at, planCredit: split.subscriptionUsd, topUp: split.topupUsd } : null,
        accounts,
        subscriptions: Object.fromEntries(spread(store.paygSubscriptions()).map((r) => [r.id, r])),
        scheme: scheme ? { ...scheme, caps: store.paygMonthCaps() } : null,
        env: Object.fromEntries(Object.entries(checks).map(([id, c]) => [id, factsOf(id, { checkAt: c.at, ok: c.ok, code: c.code, creditUsd: c.creditUsd })])),
        allowances: deps.allowances?.() ?? {},
        pages: Object.fromEntries(store.paygPageStates().map((p) => [p.pageId, { at: p.lastAt, code: p.code, heldAt: p.heldAt, node: p.node }])),
        choices: store.paygChoices(),
        sealed: Object.fromEntries(store.paygSealed().map((r) => [r.accountId, { at: r.sealedAt, deletedAt: r.deletedAt, why: r.deletedWhy }])),
      },
      now().getTime(),
    );
  };

  const applyReading = (id: string, r: AccountFacts["reading"]): number => {
    if (!r || r.at <= (store.latestPaygReading(id, r.source)?.at ?? "")) return 0;
    store.addPaygReading({ accountId: id, at: r.at, balanceUsd: r.balanceUsd, spentUsd: r.spentUsd, period: r.period, spentTodayUsd: r.spentTodayUsd, usageNote: null, meters: null, source: r.source, ok: r.ok, code: r.code });
    return 1;
  };

  const applyAccounts = (accounts: PaymentsState["accounts"]): number => {
    let applied = 0;
    const order = Object.entries(accounts).sort(([, a], [, b]) => ((isRemoved(a) ? "" : a.createdAt) < (isRemoved(b) ? "" : b.createdAt) ? -1 : 1));
    for (const [id, e] of order) {
      let row = store.paygAccount(id);
      if (isRemoved(e)) {
        // The row goes; a key this node has stays in its key store, listed nowhere.
        if (row && row.updatedAt <= e.removedAt && store.deletePaygAccount(id)) applied += 1;
        continue;
      }
      if (!row) {
        store.insertPaygAccount({ id, provider: e.provider, label: e.label, fingerprint: "", shared: e.shared, capPerDayUsd: e.capDayUsd, kind: e.kind }, new Date(e.createdAt));
        row = store.updatePaygAccount(id, { shared: e.shared }, new Date(e.updatedAt))!;
        applied += 1;
      } else if (e.updatedAt > row.updatedAt) {
        row = store.updatePaygAccount(id, { ...(e.label === WITHHELD ? {} : { label: e.label }), capPerDayUsd: e.capDayUsd, shared: e.shared }, new Date(e.updatedAt))!;
        applied += 1;
      }
      // A check made before this node's own change to a key it has says nothing of that key. PY1: unless it is the same key, the one the
      // earlier holder sealed and made the check after its own last change of the row: then the check stands for it, and a node that was given
      // the key while standing by publishes the account as checked, not as unchecked, until its own check is due.
      const sameKey = e.fingerprint !== null && e.fingerprint === row.fingerprint && e.checkAt !== null && e.checkAt >= e.updatedAt;
      if (e.checkAt && e.ok !== null && e.checkAt > (row.verifiedAt ?? "") && (row.fingerprint === "" || e.checkAt > row.updatedAt || sameKey)) {
        store.setPaygCheck(id, { ok: e.ok, code: e.code, creditLeftUsd: e.creditUsd }, new Date(e.checkAt));
        applied += 1;
      }
      applied += applyReading(id, e.reading);
    }
    return applied;
  };

  const applySubscriptions = (subscriptions: PaymentsState["subscriptions"]): number => {
    let applied = 0;
    const order = Object.entries(subscriptions).sort(([, a], [, b]) => ((isRemoved(a) ? "" : a.createdAt) < (isRemoved(b) ? "" : b.createdAt) ? -1 : 1));
    for (const [id, e] of order) {
      const row = store.paygSubscription(id);
      if (isRemoved(e)) {
        if (row && row.updatedAt <= e.removedAt && store.deletePaygSubscription(id)) applied += 1;
        continue;
      }
      if (row && e.updatedAt <= row.updatedAt) continue;
      const { createdAt, updatedAt, plan, ...rest } = e;
      if (!row) store.insertPaygSubscription({ id, ...rest, plan, note: "" }, new Date(createdAt));
      store.updatePaygSubscription(id, { ...rest, ...(row && plan === WITHHELD ? {} : { plan }) }, new Date(updatedAt));
      applied += 1;
    }
    return applied;
  };

  return {
    name: PAYMENTS_JOB,
    staleAfterMs: () => DAILY_STALE_MS,
    // Money: a holder that cannot read what the last one left waits, rather than run on its own record.
    mustRead: true,
    export() {
      // The file's entries first, this node's rows merged over them; the whole is cleaned again on the way out.
      const state = cleanState(mergeState(carried.state, own()), now().getTime());
      const today = spendDay(now());
      for (const row of Object.values(state.accounts)) {
        if (isRemoved(row)) continue;
        const capped = row.capDayUsd !== null && (row.day === today ? (row.dayUsd ?? 0) : 0) >= row.capDayUsd;
        row.usable = row.ok === true && !capped && (row.creditUsd === null || row.creditUsd > 0);
      }
      if (!deps.chat) return { ...state };
      // Card PC1: the conversation, within 32 KB; a failure here never keeps the rest of the state from being written.
      try {
        startCarrying(store, deps.chat.own?.() ?? false, now().getTime());
        const { chat, kept } = exportChat(store, now().getTime());
        if (kept !== (CHAT_KEPT_SAID.get(store) ?? 0)) {
          CHAT_KEPT_SAID.set(store, kept);
          if (kept > 0) deps.chat.record({ level: "warn", type: "payments.chat_kept", msg: `${kept} message${kept === 1 ? "" : "s"} of the conversation look like a key and are not carried` });
        }
        chatFailure(store, "out", null, deps.chat.record);
        return { ...state, chat };
      } catch (error) {
        chatFailure(store, "out", error, deps.chat.record);
        return { ...state };
      }
    },
    import(state) {
      const theirs = cleanState(state, now().getTime());
      let chatApplied = 0;
      if (deps.chat) {
        try {
          startCarrying(store, deps.chat.own?.() ?? false, now().getTime());
          const took = takeChat(store, (state as Record<string, unknown>)["chat"], now().getTime());
          chatApplied = took.messages + took.items;
          if (took.kept > 0) deps.chat.record({ level: "warn", type: "payments.chat_kept", msg: `${took.kept} message${took.kept === 1 ? "" : "s"} taken from the state look like a key and were left out` });
          chatFailure(store, "in", null, deps.chat.record);
        } catch (error) {
          // The conversation is not the state: a failure here never keeps the rest from being taken in. Said once, with no text of it.
          chatFailure(store, "in", error, deps.chat.record);
        }
      }
      carried.import(theirs);
      const all = carried.state;
      // Card NK3: before the rows go: a key that is left behind is noted while its account can still be named.
      deps.copies?.learn(all.accounts);
      let applied = applySubscriptions(all.subscriptions) + applyAccounts(all.accounts) + chatApplied;
      if (all.scheme && all.scheme.setAt > (store.paymentsScheme()?.setAt ?? "")) {
        store.savePaymentsScheme({ tiers: all.scheme.tiers, crowdMax: all.scheme.crowdMax }, all.scheme.caps, all.scheme.setAt);
        applied += 1;
      }
      for (const [id, facts] of Object.entries(theirs.env)) applied += applyReading(id, facts.reading);
      if (theirs.planCredit && theirs.planCredit.at > (store.latestPlanCredit("nous")?.at ?? "")) {
        const { at, planCredit, topUp } = theirs.planCredit;
        store.addPlanCreditReading({ provider: "nous", at, subscriptionUsd: planCredit, topupUsd: topUp, spentPeriodUsd: null });
        applied += 1;
      }
      // A copy an earlier holder deleted after this node wrote it is gone: this node's record says so, and writes it again only if the
      // account, as now applied, is still shared and usable.
      for (const row of store.paygSealed()) {
        const t = theirs.sealed[row.accountId];
        if (row.deletedAt || !t?.deletedAt || t.deletedAt <= row.sealedAt) continue;
        store.markPaygUnsealed(row.accountId, t.deletedAt, t.why ?? "unusable");
        applied += 1;
      }
      for (const page of allPages()) {
        const t = theirs.pages[page.id];
        if (!t) continue;
        const mine = store.paygPageState(page.id);
        const newer = !mine || t.at > mine.lastAt;
        const hold = t.heldAt !== null && !mine?.heldAt;
        if (!newer && !hold) continue;
        // Card NC1: the visit keeps the name of the node that made it (theirs where theirs is the newer, else ours).
        store.notePaygPageVisit(page.id, newer ? t.at : mine.lastAt, newer ? t.code : mine.code, t.heldAt ? (PAGE_HOLDS[t.code] ?? "held on another node") : null, newer ? (t.node ?? null) : (mine?.node ?? null));
        applied += 1;
      }
      const choices = store.paygChoices();
      for (const [provider, t] of Object.entries(theirs.choices)) {
        if ((choices[provider]?.at ?? "") >= t.at) continue;
        store.setPaygChoice(provider, t.choice, t.at);
        applied += 1;
      }
      return { applied, words: `${Object.values(theirs.accounts).filter((e) => !isRemoved(e)).length} accounts in the copy` };
    },
  };
}

/** Card CT1: what the readings job's state needs to carry the sites' catalogs. */
export interface CatalogCarry {
  node: () => string;
  store: Pick<Store, "seatCatalog" | "takeSeatCatalog">;
  /** The rows file and the owner's levels, for a catalog taken over as for one read here. */
  tables: () => TakeTables;
  /** A catalog in use changed: the levels judged again and the published copy written. */
  onStored: (stored: StoredSeatCatalog) => void;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  now?: () => number;
}

/** Card BT1: what the readings job's state needs to carry the hermes battery's figures. */
export interface BatteryCarry {
  store: BatteryCarryStore;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  now?: () => number;
  /** The models the config lists now: over the cap, the others go first. */
  listed?: () => ReadonlySet<string>;
}

/**
 * The daily seats reading's state: when each site's reading was last started or stored, so the next holder does not read it again. Card CT1: with `carry`, also each
 * site's newest good catalog (`catalogs`); an older build passes over that key and writes its state without it.
 */
export function seatsReadingAdapter(deps: { store: Pick<Store, "seatCatalog">; gate: SeatsReadingGate; staleAfterMs?: () => number; carry?: CatalogCarry; /** Card BT1: with it, also the hermes battery's figures (`battery`). */ battery?: BatteryCarry }): JobAdapter {
  let leftSaid = 0;
  /** Per site, the reading that was too large to carry, said once. */
  const large = new Map<SeatSite, string>();
  const carried = (carry: CatalogCarry): Record<string, CarriedCatalog> => {
    const out: Record<string, CarriedCatalog> = {};
    for (const site of SEAT_SITES) {
      const stored = carry.store.seatCatalog(site);
      if (!stored) continue;
      const entry = carriedOf(stored, carry.node());
      if (Buffer.byteLength(entry.catalog) <= CARRIED_MAX_BYTES) out[site] = entry;
      else if (large.get(site) !== entry.readAt) {
        large.set(site, entry.readAt);
        carry.record({ level: "warn", type: "seat.catalog_kept", msg: `${site}: its catalog is larger than ${CARRIED_MAX_BYTES / 1024} KB, so it does not go with the readings job; another machine goes on with its own` });
      }
    }
    return out;
  };
  const take = (carry: CatalogCarry, catalogs: Record<string, unknown>): { taken: number; words: string } => {
    let taken = 0;
    const kept: string[] = [];
    for (const site of SEAT_SITES) {
      const stored = carry.store.seatCatalog(site);
      if (!stored || catalogs[site] === undefined) continue;
      const got = takeCarried(stored, catalogs[site], carry.node(), (carry.now ?? Date.now)(), carry.tables());
      if (got === null) continue;
      if ("why" in got) {
        kept.push(`${site}'s catalog not taken: ${got.why}`);
        continue;
      }
      carry.store.takeSeatCatalog(site, got.catalog, got.taken);
      taken += 1;
      carry.record({ level: "info", type: "seat.catalog_taken", msg: `${site}: works from the catalog ${got.taken.by} read ${got.taken.readAt}` });
      const now = carry.store.seatCatalog(site);
      if (now) carry.onStored(now);
    }
    return { taken, words: kept.join("; ") };
  };
  return {
    name: SEATS_READING_JOB,
    // Card BT1: a holder that has not read what the last one left would measure its models again, for credit, and write its own state over the figures: it waits, a minute at a time.
    // The daily reading asks with the same hour and goes on after it.
    mustRead: true,
    goesOnAfterMs: SEATS_READING_UNREAD_MS,
    staleAfterMs: deps.staleAfterMs ?? (() => DAILY_STALE_MS),
    export() {
      const read: Record<string, string> = {};
      for (const site of SEAT_SITES) {
        const stored = deps.store.seatCatalog(site);
        const at = [deps.gate.marks().get(site), stored ? new Date(stored.readAt).toISOString() : undefined].filter((v): v is string => !!v).sort().at(-1);
        if (at) read[site] = at;
      }
      const catalogs = deps.carry ? carried(deps.carry) : {};
      const exported = deps.battery ? exportBattery(deps.battery.store, deps.battery.listed?.()) : null;
      if (exported && exported.left > 0 && exported.left !== leftSaid) {
        leftSaid = exported.left;
        deps.battery!.record({ level: "warn", type: "program.battery_state_large", msg: `the battery's figures are larger than 48 KB, so ${exported.left} of the oldest runs do not go with the readings job's state` });
      }
      return { read, ...(Object.keys(catalogs).length > 0 ? { catalogs } : {}), ...(exported ? { battery: exported.battery } : {}) };
    },
    import(state, from) {
      const read = isMap(state["read"]) ? state["read"] : {};
      let applied = 0;
      for (const site of SEAT_SITES) {
        const at = text(read[site]);
        if (at && Number.isFinite(Date.parse(at)) && deps.gate.mark(site, new Date(at).toISOString())) applied += 1;
      }
      const theirs = deps.carry && isMap(state["catalogs"]) ? take(deps.carry, state["catalogs"]) : { taken: 0, words: "" };
      const figures = deps.battery && state["battery"] !== undefined ? takeBattery(deps.battery.store, state["battery"], from.node, (deps.battery.now ?? Date.now)()) : null;
      if (figures && figures.runs + figures.skips > 0) deps.battery!.record({ level: "info", type: "program.battery_taken", msg: `the battery's figures ${from.node} measured: ${figures.runs} run${figures.runs === 1 ? "" : "s"} and ${figures.skips} skip${figures.skips === 1 ? "" : "s"} taken` });
      const words = [theirs.words, figures?.words ? `battery: ${figures.words}` : ""].filter(Boolean).join("; ");
      return { applied: applied + theirs.taken + (figures ? figures.runs + figures.skips : 0), words };
    },
  };
}
