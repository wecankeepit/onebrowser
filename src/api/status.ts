/**
 * The status contract, onebrowser-plan.md section 6.
 *
 * `GET /api/status` returns exactly this document and the dashboard polls it
 * every three seconds. Every field here is an obligation on the backend. The
 * registry is what fills them in; these types are what it has to satisfy.
 */
import type { QuietElsewhere } from "../quiet/shared.ts";
import type { DetectedDuring, Resolution } from "../store/index.ts";

export type ProfileState =
  | "stopped"
  | "starting"
  | "running"
  | "crashed"
  | "resetting"
  /** Set to `enabled: false` in profiles.yaml: configured, deliberately not launched. */
  | "disabled"
  /**
   * M21: stopped by the daemon to give the memory back, **with its session
   * kept**, and started again the moment anything needs it.
   *
   * A separate state from `stopped` rather than a flag on it, because the two
   * mean opposite things to whoever is reading the card. `stopped` is a profile
   * that is not working — something went wrong, or nobody started it.
   * `sleeping` is a profile that is working exactly as intended and will answer
   * the next request. Folding them together would make the dashboard say a
   * healthy profile had a problem, every night, for as long as it worked.
   */
  | "sleeping";

export type AuthState = "n/a" | "signed_in" | "login_required" | "unknown";

export type ChallengeKind = "login" | "captcha" | "rate_limit" | "cf_challenge" | "unknown";

/**
 * `unknown` is the important one: the visit happened and the page never
 * rendered, so the probe has nothing to judge. Saying `login_required` there
 * would raise a challenge and wake the owner about a session that is
 * probably fine.
 */
export type KeepaliveResult = "ok" | "login_required" | "unknown" | "error";

export type EventLevel = "info" | "warn" | "error";

export interface ServiceStatus {
  /**
   * A short git hash, or "dev". With started_at it tells a page whether the
   * daemon it is talking to is the one that served it.
   */
  build: string;
  version: string;
  started_at: string;
  uptime_s: number;
  bind: string;
  home_ip: string | null;
}

/**
 * Attention rows are discriminated by `type`, because section 12 puts three
 * different things in one list and each needs a different button. Fields that
 * do not apply to a type are present and null, so the dashboard never has to
 * branch on a missing key.
 */
export type AttentionType = "challenge" | "breaker" | "crashloop" | "engine" | "focus" | "browse" | "seat" | "bridge" | "consumer" | "page" | "program";

export type AttentionAction = "takeover" | "close_breaker" | "acknowledge";

export interface AttentionItem {
  /** The challenge's own id, or `breaker:<profile>` / `crashloop:<profile>` / `focus:<profile>`. */
  id: string;
  type: AttentionType;
  profile: string;
  since: string;
  action: AttentionAction;
  /** challenge only */
  kind: ChallengeKind | null;
  /** challenge only */
  url: string | null;
  /** challenge only */
  live_url: string | null;
  /** breaker only: when it closes on its own */
  until: string | null;
  /**
   * engine: what the weekly check saw, in the parse rule's own words.
   * focus: how often the guard fired, and the remedy — a row about the daemon
   * misbehaving is no use unless it says what to press instead.
   */
  detail?: string;
  /**
   * One plain sentence (plan 29 October 2026): what happened, whether it is
   * over, and what each of the row's buttons does (api/attention-ask.ts).
   */
  ask: string;
  /** challenge only (plan 29 October 2026): when it ended, so the page can say "Over" from the row; null while open. */
  resolved_at: string | null;
  /** challenge only: how it ended (abandoned, human, auto, handler); null while open. */
  resolution: Resolution | null;
  /** challenge only: who was reading when it was met (session, keepalive, investigation, assembly, …). */
  detected_during: DetectedDuring | null;
}

export interface ProfileStatus {
  id: string;
  class: "anon" | "subs";
  state: ProfileState;
  pid: number | null;
  cdp_port: number;
  /** Card L3b: whether this profile's Chrome is started headless (`chrome_headless`, else the daemon's own choice at start); null before it has a supervisor. */
  headless?: boolean | null;
  /**
   * Summed `phys_footprint` in MB across this profile's Chrome processes, M21.
   *
   * **The card's number.** Measured against summed RSS on the same nine
   * processes at the same moment: 402 against 1145. RSS over-reports by about
   * 2.8x because each process counts the framework pages it shares with the
   * others, and it under-reports whatever the machine has swapped out — so it
   * falls as memory gets tight, which is exactly when the figure matters.
   *
   * Null until the first sample, which is on a five-minute clock because it
   * costs a process spawn per Chrome process.
   */
  footprint_mb?: number | null;
  /**
   * Summed resident memory in MB across every process carrying this profile's
   * `--user-data-dir`, which is eight or nine of them. Not phys_footprint; the
   * card says "MB RSS" and carries the caveat on hover.
   *
   * Two errors in opposite directions, which is why it is a snapshot rather
   * than a budget: each process counts framework pages it shares with the rest,
   * and RSS excludes anything the machine has swapped out. Under memory
   * pressure the second dominates and the figure falls — one profile read 850
   * MB near a restart and 400 MB two hours later, unchanged.
   */
  mem_mb: number | null;
  egress_ip: string | null;
  auth: AuthState;
  auth_checked_at: string | null;
  /**
   * subs only: where "Sign in" sends the owner. The first of the profile's
   * login_urls with its wildcard trimmed — a pattern is for matching, and what
   * the button needs is somewhere to go.
   */
  signin_url?: string;
  /**
   * subs only: the owner has this profile's browser right now, M21.
   *
   * Present and true only while a hand-off is running. The card swaps Hand off
   * for Done, because until 15 September there was no Done anywhere — the only
   * way to finish one was a curl, and the buttons that *looked* like endings
   * each did half the job.
   */
  handoff?: boolean;
  /**
   * M20, subs only: autonomous sign-in is stopped after a failed attempt, and
   * what it hit.
   *
   * Present only while something is blocking an attempt. It exists because the
   * record outlives the challenge it annotated — the abandon timer retires that
   * after a day — and then nothing would speak: the owner would be left
   * inferring a stopped state from an absence of events, which is the reading
   * this codebase keeps getting wrong.
   */
  sign_in_stopped?: { since: string; detail: string };
  /**
   * Card SO1, subs only: this node's session lapsed (the last keep-alive said `login_required`, or its `login` card was closed as abandoned) and nothing since
   * has found it signed in, with no card open now. Absent otherwise, and while a card is open (the card says it).
   */
  signed_out?: { since: string };
  /** Card V7, subs only: nobody has signed in here on this node yet; nothing runs by itself until the owner presses Sign in. Absent otherwise. */
  first_sign_in?: "waiting";
  /** Card JS1, subs with a `refresh` only: this machine holds the pass and its renewal cannot start here, why, and when the pass ends (null: not known). Absent otherwise. */
  renewal_waits?: { why: string; ends_at: string | null };
  /**
   * M21: may this profile be stopped for idleness, and why — in the words the
   * owner reads rather than a flag they have to interpret.
   */
  sleep?: {
    may_sleep: boolean;
    reason: string;
    detail: string;
    checked_at?: string;
    /**
     * What kind of reading the verdict rests on, M21.
     *
     * Not decoration. A jar read before the browser has loaded a page cannot
     * see session cookies at all, because none have been set yet, and on 15
     * September that blind zero nearly put two signed-in profiles to sleep. The
     * card says which it was so the next person does not have to reconstruct it
     * from the event log — which is what it took to find it the first time.
     */
    reading?: "before any navigation" | "after a navigation" | "not known";
  };
  sessions: { active: number; today: number };
  /**
   * M21: how often this profile slept and woke today, so the ratio the owner
   * asked about is on the card rather than in the event log. `wake_failures` is
   * separate on purpose — a wake that did not come up in time is the cost of
   * sleeping showing itself, and averaging it into `wakes` would hide it.
   */
  sleep_today?: { sleeps: number; wakes: number; wake_failures: number };
  navigations_today: number;
  denials_today: number;
  /** subs only: silent trips through Google auth hosts. */
  sso_roundtrips_today?: number;
  interstitials_today: number;
  breaker: { state: "closed" | "open"; until: string | null };
  pacing: {
    /** The profile's runaway guard: null unless a loop has actually tripped it. */
    next_allowed_at: string | null;
    /**
     * The per-site limiter's effective numbers, M16, so "what is this daemon
     * actually doing" is answerable from the status document rather than from
     * the config file plus a reading of how the two merge.
     */
    per_domain: { min_interval_ms: number; max_per_hour: number; max_per_day: number };
    /** Sites touched in the last hour, and the slowest one's next free slot. */
    sites_this_hour: number;
    site_next_allowed_at: string | null;
  };
  reset: { last_at: string | null; next_at: string | null } | null;
  keepalive: {
    /** Whether a visit keeps it alive or a recipe re-earns it. */
    mode: "interval" | "recipe";
    /** Recipe mode only: which recipe, so the line says what it is. */
    recipe: string | null;
    every: string;
    last_at: string | null;
    last_result: KeepaliveResult | null;
    next_at: string | null;
    /** Recipe mode only: when the site said the access runs out. */
    expires_at: string | null;
    /** Card KB1: only while this node has not checked the sign-in since it came back from a long absence; `why`, what stands in the way, or null. */
    check?: { why: string | null };
  } | null;
  pending_challenge?: string;
  /**
   * The sites sharing this profile's session, M22. Absent for every profile
   * that signs into one site, which is all of them until a `google` profile
   * exists — an empty array would put "Sites" and nothing under it on ten
   * cards.
   *
   * **Nested rather than listed alongside.** A site is not a profile: it has no
   * Chrome, no port, no breaker and no sleep verdict, and the surfaces that
   * show it have to keep saying so. The dashboard nests these inside the
   * profile's card; the awareness panel keeps one row per profile and counts
   * them, because a `google` profile with 55 sites would otherwise be 55 rows
   * in a panel whose whole point is that it scales.
   */
  sites?: Array<{
    id: string;
    domains: readonly string[];
    /** Null when the site has no keep-alive block; it is then just a claim. */
    every: string | null;
    last_at: string | null;
    last_result: KeepaliveResult | null;
    next_at: string | null;
    /**
     * Whether anybody has told this site what being signed in looks like. The
     * card says "not calibrated" rather than leaving `unknown` to be read as a
     * problem with the site.
     */
    calibrated: boolean;
  }>;
}

export interface EventRow {
  at: string;
  level: EventLevel;
  profile: string | null;
  type: string;
  msg: string;
}

/**
 * Card QF1: something this machine holds that has had no good result for longer than its rhythm allows. It can't be acknowledged: it goes when the thing is good again, or is switched off.
 */
export interface NotWorking {
  kind: string;
  name: string;
  /** What it is, in plain words. */
  label: string;
  good_at: string | null;
  /** The first try known, for something that was never good. */
  first_at: string | null;
  began_at: string | null;
  /** When the owner was told; null until then. */
  said_at: string | null;
  why: string;
  /** Nobody knows that it failed, only that it wasn't confirmed (a sign-in whose page doesn't show it). */
  unconfirmed: boolean;
  /** An open card of the same profile, in `attention`. */
  challenge: string | null;
}

export interface StatusDocument {
  service: ServiceStatus;
  /** When quiet mode ends, or null when the daemon is working normally. */
  quiet_until: string | null;
  /** Card QM1: the other machine quiet was pressed on; null while it is off or was pressed here. */
  quiet_by: string | null;
  /** Card QM1: while quiet is on, the other machines that don't show the press yet (`unknown`), or don't answer at all (`silent`). */
  quiet_elsewhere: QuietElsewhere[];
  attention: AttentionItem[];
  /** Card QF1: what hasn't worked for days, what the owner uses first at the top. */
  not_working: NotWorking[];
  /** The dashboard's lines under Accounts: today only a program's sign-in that ends within a week, with the command that renews it. */
  accounts: { words: string; command: string }[];
  profiles: ProfileStatus[];
  /** The last fifty rows. `GET /api/events` pages further back. */
  events: EventRow[];
}
