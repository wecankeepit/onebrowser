/**
 * Leasing a signed-in profile's tab to the owner's own Claude Code session,
 * M33 piece 2.
 *
 * A lease is one background tab on one subs profile, driven one tool call at a
 * time (tab.ts) until the owner finishes it or leaves it idle for ten
 * minutes. What it holds while it lives:
 *
 *   - the profile, exclusively: one lease per profile. The four M33 profiles
 *     are never reachable by consumers, so the googlong worker's per-profile
 *     slot never comes into it; this is the slot that does.
 *   - the profile's pacing: every navigate takes the profile's and the site's
 *     levers first, exactly as a fetch does.
 *   - the profile's navigation rules: a navigate goes only to the profile's own
 *     domains, through the address guard and `decideNavigation`, and the
 *     profile's NavigationWatch still judges whatever the page does by itself.
 *   - a place in restart-safety: an activity line of kind `live`, and
 *     `noteLiveInput` on every action, so a lease used in the last two minutes
 *     holds a restart and an idle one is named under `idle`, like a live view.
 *     The same line keeps the profile awake (busyForSleep).
 *
 * And `never` (policy.ts) is enforced before an action and after it: a
 * navigate or a click aimed at a never page or control is refused, and an
 * action that lands on a never page anyway is walked back. Every action,
 * refused ones too, is written to the lease's action log (log.ts).
 */
import { randomBytes } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import { HANDED_OFF_REASON, type Registry } from "../registry/index.ts";
import { claimedDomains } from "../config/load.ts";
import { isSearchProfile, SEARCH_PROFILE_PRIVATE } from "../policy/google-domains.ts";
import { decideNavigation, NO_DAEMON_ORIGIN } from "../policy/enforce.ts";
import { acquireAll, PacedError } from "../policy/pacing.ts";
import { domainMatches, hostKeys } from "../policy/resolve.ts";
import { refuse, refusalReason } from "../via/guard.ts";
import { openBackgroundPage } from "../chrome/background-page.ts";
import { DATA_DIR } from "../paths.ts";
import { ActionLog, pruneTaskLogs, TASKS_DIR } from "./log.ts";
import { loadTaskPolicy, neverRefusal, TASK_POLICY_DIR, type TaskPolicy } from "./policy.ts";
import { KEY_NAMES, TaskTab, type RefInfo } from "./tab.ts";

/** A lease nobody has used for this long is released. */
export const LEASE_IDLE_MS = 10 * 60_000;

/** The only directory files may be uploaded from: `task-uploads/` in the data directory (src/paths.ts: `~/Library/Application Support/onebrowser/` on a Mac unless moved, XDG's data home on Linux). */
export const UPLOADS_DIR = join(DATA_DIR, "task-uploads");

/** How long a navigate may wait for the profile's pacing before saying so. */
const PACING_PATIENCE_MS = 30_000;

/** The longest a single `wait` may hold the lease. */
export const MAX_WAIT_MS = 30_000;

/** What a leased tab needs from a browser tab; TaskTab is the real one, tests bring their own. */
export type LeaseTab = Pick<
  TaskTab,
  | "url"
  | "title"
  | "screenshot"
  | "read"
  | "hrefOf"
  | "controlAt"
  | "centreOf"
  | "clickAt"
  | "focus"
  | "insertText"
  | "key"
  | "scroll"
  | "navigate"
  | "back"
  | "setFiles"
  | "waitForText"
  | "close"
> & { readonly targetId: string };

export interface Lease {
  id: string;
  profile: string;
  tab: LeaseTab;
  policy: TaskPolicy;
  log: ActionLog;
  createdAt: number;
  lastActionAt: number;
  refs: Map<number, RefInfo>;
  /** The activity line that restart-safety and sleep see. */
  activity: number;
  /** Actions on one lease run one at a time, in the order they arrived. */
  queue: Promise<unknown>;
}

export interface LeaseSummary {
  leaseId: string;
  profile: string;
  url: string;
  createdAt: string;
  lastActionAt: string;
  expiresAt: string;
  actions: number;
}

export interface ActionResult {
  ok: boolean;
  outcome: "ok" | "refused" | "failed";
  detail?: string;
  url?: string;
  title?: string | null;
  /** read_page and find. */
  text?: string;
  /** screenshot: base64 JPEG. */
  image?: string;
}

export type LeaseResult =
  | { ok: true; lease: LeaseSummary }
  | { ok: false; status: number; error: string; detail: string };

export interface TaskLeaseOptions {
  policyDir?: string;
  tasksDir?: string;
  uploadsDir?: string;
  idleMs?: number;
  now?: () => number;
  /** Opens the profile's tab; the daemon's default opens a background tab on its Chrome. */
  openTab?: (profile: string) => Promise<LeaseTab>;
  /** Tests only: loopback fixture names the address guard would refuse (as the fetch route takes them). */
  allowHosts?: readonly string[];
}

export class TaskLeases {
  readonly #registry: Registry;
  readonly #leases = new Map<string, Lease>();
  readonly #policyDir: string;
  readonly #tasksDir: string;
  readonly #uploadsDir: string;
  readonly #idleMs: number;
  readonly #now: () => number;
  readonly #openTab: (profile: string) => Promise<LeaseTab>;
  readonly #allowHosts: readonly string[] | undefined;

  constructor(registry: Registry, options: TaskLeaseOptions = {}) {
    this.#registry = registry;
    this.#policyDir = options.policyDir ?? TASK_POLICY_DIR;
    this.#tasksDir = options.tasksDir ?? TASKS_DIR;
    this.#uploadsDir = options.uploadsDir ?? UPLOADS_DIR;
    this.#idleMs = options.idleMs ?? LEASE_IDLE_MS;
    this.#now = options.now ?? Date.now;
    this.#openTab = options.openTab ?? ((profile) => this.#openBackgroundTab(profile));
    this.#allowHosts = options.allowHosts;
  }

  list(): LeaseSummary[] {
    return [...this.#leases.values()].map((lease) => this.#summary(lease));
  }

  holds(profile: string): boolean {
    return [...this.#leases.values()].some((lease) => lease.profile === profile);
  }

  async lease(profileId: string, url?: string): Promise<LeaseResult> {
    const profile = this.#registry.profile(profileId);
    if (!profile) return { ok: false, status: 404, error: "no_such_profile", detail: `there is no profile "${profileId}"` };
    if (profile.class !== "subs") {
      return { ok: false, status: 403, error: "not_leasable", detail: `${profileId} is not a subs profile; only signed-in subs profiles are leased` };
    }
    // Card G2d: a lease is a tab driven from a Claude Code session; never on the search profile.
    if (isSearchProfile(profile)) return { ok: false, status: 403, error: "not_leasable", detail: `${profileId}: ${SEARCH_PROFILE_PRIVATE}` };
    if (!profile.enabled) return { ok: false, status: 409, error: "disabled", detail: `${profileId} is disabled in the config` };
    if (this.#registry.stoppedByOperator(profileId)) {
      return { ok: false, status: 409, error: "stopped", detail: `you stopped ${profileId}; start it before leasing it` };
    }
    if (this.#registry.handoff(profileId)) {
      return { ok: false, status: 409, error: "handoff_in_progress", detail: `${profileId} is ${HANDED_OFF_REASON}` };
    }
    let policy: TaskPolicy | null;
    try {
      policy = await loadTaskPolicy(profileId, this.#policyDir);
    } catch (error) {
      return { ok: false, status: 409, error: "bad_policy", detail: (error as Error).message };
    }
    if (!policy) {
      return {
        ok: false,
        status: 403,
        error: "no_task_policy",
        detail: `${profileId} has no task policy; a profile is leased only once ${join(this.#policyDir, `${profileId}.yaml`)} exists`,
      };
    }
    if (this.holds(profileId)) {
      return { ok: false, status: 409, error: "leased", detail: `${profileId} is already leased; finish that lease first` };
    }
    if (url) {
      const refusal = this.#navigationRefusal(profileId, policy, url);
      if (refusal) return { ok: false, status: 403, error: "refused", detail: refusal };
    }

    await pruneTaskLogs(this.#tasksDir).catch(() => 0);
    let tab: LeaseTab;
    try {
      tab = await this.#openTab(profileId);
    } catch (error) {
      return { ok: false, status: 502, error: "no_tab", detail: (error as Error).message };
    }

    const id = `${profileId}-${new Date(this.#now()).toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${randomBytes(3).toString("hex")}`;
    const log = new ActionLog(id, this.#tasksDir);
    await log.open();
    const now = this.#now();
    const lease: Lease = {
      id,
      profile: profileId,
      tab,
      policy,
      log,
      createdAt: now,
      lastActionAt: now,
      refs: new Map(),
      activity: this.#registry.activity.begin(`task lease · ${profileId}`, profileId, "live"),
      queue: Promise.resolve(),
    };
    this.#leases.set(id, lease);
    this.#registry.noteLiveInput(profileId, now);
    this.#registry.record({ level: "info", profile: profileId, type: "task.leased", msg: `lease ${id}: one background tab, driven from the owner's Claude Code session` });
    await log.write({ action: "lease", args: url ? { url } : {}, outcome: "ok", url: tab.url() });

    if (url) {
      const first = await this.act(id, "navigate", { url });
      if (!first.ok) {
        await this.release(id, "its first navigate failed");
        return { ok: false, status: 502, error: "navigate_failed", detail: first.detail ?? "the first navigate failed" };
      }
    }
    return { ok: true, lease: this.#summary(lease) };
  }

  /** One tool call on a lease, queued behind any still running on it. */
  act(leaseId: string, action: string, args: Record<string, unknown> = {}): Promise<ActionResult> {
    const lease = this.#leases.get(leaseId);
    if (!lease) return Promise.resolve({ ok: false, outcome: "failed", detail: `there is no lease ${leaseId}; it was finished or left idle` });
    const run = lease.queue.then(() => this.#act(lease, action, args));
    lease.queue = run.catch(() => undefined);
    return run;
  }

  async release(leaseId: string, reason: string): Promise<boolean> {
    const lease = this.#leases.get(leaseId);
    if (!lease) return false;
    this.#leases.delete(leaseId);
    await lease.log.write({ action: "finish", args: { reason }, outcome: "ok", url: lease.tab.url() }).catch(() => undefined);
    await lease.tab.close();
    this.#registry.activity.end(lease.activity);
    this.#registry.record({
      level: "info",
      profile: lease.profile,
      type: "task.released",
      msg: `lease ${leaseId} released (${reason}) after ${lease.log.count} action(s)`,
    });
    return true;
  }

  /** Releases every lease idle for longer than the limit; returns their ids. */
  async sweep(): Promise<string[]> {
    const now = this.#now();
    const idle = [...this.#leases.values()].filter((lease) => now - lease.lastActionAt >= this.#idleMs);
    for (const lease of idle) await this.release(lease.id, `idle for ${Math.round(this.#idleMs / 60_000)} minutes`);
    return idle.map((lease) => lease.id);
  }

  async stop(): Promise<void> {
    for (const id of [...this.#leases.keys()]) await this.release(id, "the daemon is stopping");
  }

  async #act(lease: Lease, action: string, args: Record<string, unknown>): Promise<ActionResult> {
    lease.lastActionAt = this.#now();
    this.#registry.noteLiveInput(lease.profile, lease.lastActionAt);
    let result: ActionResult;
    let screenshot: string | undefined;
    try {
      result = await this.#registry.guardFocus(`task ${action} · ${lease.profile}`, lease.profile, () =>
        this.#perform(lease, action, args),
      );
      if (result.ok && action !== "finish") {
        // Whatever the action did, a page `never` names is walked back from.
        const landed = neverRefusal(lease.policy, { url: lease.tab.url() });
        if (landed) {
          await lease.tab.back();
          result = { ok: false, outcome: "refused", detail: `${landed}; the tab was taken back` };
        }
      }
      if (result.image) screenshot = await lease.log.screenshot(Buffer.from(result.image, "base64"));
    } catch (error) {
      result = { ok: false, outcome: "failed", detail: (error as Error).message };
    }
    result.url = lease.tab.url();
    result.title = await lease.tab.title();
    await lease.log.write({
      action,
      args,
      outcome: result.outcome,
      ...(result.detail ? { detail: result.detail } : {}),
      url: result.url,
      title: result.title,
      ...(screenshot ? { screenshot } : {}),
    });
    if (result.outcome === "refused") {
      this.#registry.record({ level: "info", profile: lease.profile, type: "task.refused", msg: `lease ${lease.id}: ${action} refused: ${result.detail}` });
    }
    return result;
  }

  async #perform(lease: Lease, action: string, args: Record<string, unknown>): Promise<ActionResult> {
    const { tab } = lease;
    switch (action) {
      case "screenshot": {
        const jpeg = await tab.screenshot(numberArg(args["maxWidth"]) ?? 1280);
        return { ok: true, outcome: "ok", image: jpeg.toString("base64") };
      }
      case "read_page": {
        const read = await tab.read();
        lease.refs = read.refs;
        return { ok: true, outcome: "ok", text: read.text + (read.truncated ? "\n[... the page continues; scroll and read again]" : "") };
      }
      case "find": {
        const query = stringArg(args["query"]);
        if (!query) return { ok: false, outcome: "failed", detail: "find needs a query" };
        const read = await tab.read();
        lease.refs = read.refs;
        const wanted = query.toLowerCase();
        const hits = [...read.refs.entries()]
          .filter(([, ref]) => ref.name.toLowerCase().includes(wanted) || ref.role === wanted)
          .slice(0, 20)
          .map(([n, ref]) => `[${n}] ${ref.role} "${ref.name}"`);
        return { ok: true, outcome: "ok", text: hits.length > 0 ? hits.join("\n") : `nothing named "${query}" on this page` };
      }
      case "click": {
        const ref = numberArg(args["ref"]);
        let point: { x: number; y: number };
        let control: { name: string; backendNodeId: number } | null;
        if (ref !== undefined) {
          const info = lease.refs.get(ref);
          if (!info) return { ok: false, outcome: "failed", detail: `no ref ${ref}; read the page again` };
          control = info;
          point = await tab.centreOf(info.backendNodeId);
        } else {
          const x = numberArg(args["x"]);
          const y = numberArg(args["y"]);
          if (x === undefined || y === undefined) return { ok: false, outcome: "failed", detail: "click needs a ref, or x and y" };
          point = { x, y };
          control = await tab.controlAt(x, y);
        }
        if (control) {
          const refusal = neverRefusal(lease.policy, { control: control.name, url: await tab.hrefOf(control.backendNodeId) });
          if (refusal) return { ok: false, outcome: "refused", detail: refusal };
        }
        await tab.clickAt(point.x, point.y);
        return { ok: true, outcome: "ok" };
      }
      case "type": {
        const text = typeof args["text"] === "string" ? args["text"] : null;
        if (text === null) return { ok: false, outcome: "failed", detail: "type needs text" };
        const ref = numberArg(args["ref"]);
        if (ref !== undefined) {
          const info = lease.refs.get(ref);
          if (!info) return { ok: false, outcome: "failed", detail: `no ref ${ref}; read the page again` };
          const refusal = neverRefusal(lease.policy, { control: info.name });
          if (refusal) return { ok: false, outcome: "refused", detail: refusal };
          await tab.focus(info.backendNodeId);
        }
        await tab.insertText(text);
        if (args["submit"] === true) await tab.key("Enter");
        return { ok: true, outcome: "ok" };
      }
      case "key": {
        const key = stringArg(args["key"]);
        if (!key || !KEY_NAMES.includes(key)) return { ok: false, outcome: "failed", detail: `key is one of ${KEY_NAMES.join(", ")}` };
        await tab.key(key);
        return { ok: true, outcome: "ok" };
      }
      case "scroll": {
        const direction = stringArg(args["direction"]) ?? "down";
        const amount = numberArg(args["amount"]) ?? 600;
        if (direction !== "down" && direction !== "up") return { ok: false, outcome: "failed", detail: "direction is up or down" };
        await tab.scroll(direction === "down" ? Math.abs(amount) : -Math.abs(amount));
        return { ok: true, outcome: "ok" };
      }
      case "navigate": {
        const url = stringArg(args["url"]);
        if (!url) return { ok: false, outcome: "failed", detail: "navigate needs a url" };
        const refusal = this.#navigationRefusal(lease.profile, lease.policy, url);
        if (refusal) return { ok: false, outcome: "refused", detail: refusal };
        try {
          await acquireAll(this.#registry.leversFor(lease.profile, url), PACING_PATIENCE_MS);
        } catch (error) {
          if (error instanceof PacedError) {
            return { ok: false, outcome: "failed", detail: `paced: the next slot for ${error.lever} is at ${error.nextAllowedAt}` };
          }
          throw error;
        }
        await tab.navigate(url);
        return { ok: true, outcome: "ok" };
      }
      case "upload": {
        const ref = numberArg(args["ref"]);
        const files = Array.isArray(args["files"]) ? args["files"].filter((f): f is string => typeof f === "string") : [];
        if (ref === undefined || files.length === 0) return { ok: false, outcome: "failed", detail: "upload needs a ref and files" };
        const info = lease.refs.get(ref);
        if (!info) return { ok: false, outcome: "failed", detail: `no ref ${ref}; read the page again` };
        const paths: string[] = [];
        for (const name of files) {
          const path = await this.#uploadable(name);
          if (!path) return { ok: false, outcome: "refused", detail: `${name} is not a file in ${this.#uploadsDir}` };
          paths.push(path);
        }
        await tab.setFiles(info.backendNodeId, paths);
        return { ok: true, outcome: "ok" };
      }
      case "wait": {
        const text = stringArg(args["text"]);
        const ms = Math.min(numberArg(args["ms"]) ?? numberArg(args["timeoutMs"]) ?? 2_000, MAX_WAIT_MS);
        if (text) {
          const seen = await tab.waitForText(text, ms);
          return seen ? { ok: true, outcome: "ok" } : { ok: false, outcome: "failed", detail: `"${text}" did not appear within ${ms} ms` };
        }
        await new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
        return { ok: true, outcome: "ok" };
      }
      default:
        return { ok: false, outcome: "failed", detail: `no action called ${action}` };
    }
  }

  /** Why a lease may not go to this URL, or null. */
  #navigationRefusal(profileId: string, policy: TaskPolicy, url: string): string | null {
    const profile = this.#registry.profile(profileId);
    if (!profile) return `there is no profile "${profileId}"`;
    const guarded = refuse(url, this.#registry.daemonAddresses(), this.#allowHosts ? [...this.#allowHosts] : undefined);
    if (guarded) return refusalReason(guarded);
    let keys;
    try {
      keys = hostKeys(url);
    } catch {
      return `${url} is not a URL a lease can open`;
    }
    if (!claimedDomains(profile).some((domain) => domainMatches(domain, keys))) {
      return `${keys.host} is not one of ${profileId}'s domains (${claimedDomains(profile).join(", ")})`;
    }
    const decision = decideNavigation(url, profile, this.#registry.allProfiles(), NO_DAEMON_ORIGIN);
    if (!decision.allowed) {
      if (decision.reason === "closed_here") this.#registry.noteClosed(profileId, decision.domain ?? decision.host, "lease");
      return decision.detail;
    }
    return neverRefusal(policy, { url });
  }

  /** A file name inside the uploads directory, resolved and checked, or null. */
  async #uploadable(name: string): Promise<string | null> {
    if (name.includes("/") || name.includes("\\") || name.startsWith(".")) return null;
    try {
      const root = await realpath(this.#uploadsDir);
      const path = await realpath(join(root, name));
      if (!path.startsWith(root + sep)) return null;
      return (await stat(path)).isFile() ? path : null;
    } catch {
      return null;
    }
  }

  async #openBackgroundTab(profileId: string): Promise<LeaseTab> {
    const awake = await this.#registry.ensureAwake(profileId);
    if (!awake) {
      throw new Error(
        this.#registry.handoff(profileId)
          ? `${profileId} is ${HANDED_OFF_REASON}`
          : `${profileId} is not running and could not be started`,
      );
    }
    const breaker = this.#registry.breakerState(profileId);
    if (breaker.state === "open") throw new Error(`${profileId} is resting after a site treated it as a robot`);
    const browser = this.#registry.supervisor(profileId)?.browser;
    if (!browser) throw new Error(`${profileId} is not running`);
    const context = browser.contexts()[0] ?? (await browser.newContext());
    const page = await openBackgroundPage(browser, context);
    const cdp = await context.newCDPSession(page);
    const info = (await cdp.send("Target.getTargetInfo")) as { targetInfo: { targetId: string } };
    return new TaskTab(page, cdp, info.targetInfo.targetId);
  }

  #summary(lease: Lease): LeaseSummary {
    return {
      leaseId: lease.id,
      profile: lease.profile,
      url: lease.tab.url(),
      createdAt: new Date(lease.createdAt).toISOString(),
      lastActionAt: new Date(lease.lastActionAt).toISOString(),
      expiresAt: new Date(lease.lastActionAt + this.#idleMs).toISOString(),
      actions: lease.log.count,
    };
  }
}

function numberArg(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function stringArg(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
