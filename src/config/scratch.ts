/**
 * The scratch config of a full start on a machine that must touch nothing real (card L3a): `scripts/full-start-hand-check.mjs` writes it into a
 * temporary folder and starts the whole daemon (role unset) from it, beside the node's live daemon.
 *
 * It is built here, not in the script, so a test can hold it to its promises: one profile, `anon`; nothing paired (no `seats` block, so no bridge, unless the stub of card L3c: a bridge that cannot connect and no scheduled reading);
 * no queue a client could write to (no consumers); no schedule that asks a real site or a real service for anything (no `bmoretgif`, `front_page`,
 * `pages`, `payments`, `programs`, `browse`, `bitsin`, no `daemon.home_ip_check`, notifications off); bound to 127.0.0.1.
 * `assertScratchSafe` is the refusal: the script runs it on the object it is about to write, and again on what it reads back.
 */
export interface ScratchOptions {
  /** The daemon's API port, on 127.0.0.1. */
  port: number;
  /** The anon profile's debugging port (the profile band's, 7710 to 7779). */
  cdpPort: number;
  /** Start Chrome headless: for a session with no display. */
  headless: boolean;
  /**
   * Card L3c: add a `seats` block that only carries a bridge that cannot connect, so the start shows what a node with a bridge-only block does (no
   * seat reading, no folder row). The bridge's project and key are made-up strings, and no identity file exists in the scratch HOME, so
   * `Bridge.start()` returns before it asks anything.
   */
  bridgeStub?: boolean;
}

/** The made-up bridge of the stub: it names no project and holds no key. */
export const BRIDGE_STUB = { project_id: "scratch-stub", api_key: "scratch-stub-not-a-key", take_requests: false } as const;

export function buildScratchConfig(options: ScratchOptions): Record<string, unknown> {
  return {
    version: 1,
    node: "scratch",
    chrome_headless: options.headless,
    daemon: {
      bind: "127.0.0.1",
      port: options.port,
      notify: { kind: "ntfy", enabled: false, url: "https://127.0.0.1:9/scratch" },
      dashboard_url: `http://127.0.0.1:${options.port}/ui/`,
      awareness: { enabled: false },
    },
    defaults: {
      on_challenge: "notify",
      google_sso: { enabled: false, clear_session_after_takeover: false },
      pacing: { min_interval_ms: 0, jitter_ms: 0, max_per_hour: 600, max_per_day: 5000, per_domain: { min_interval_ms: 2000, max_per_hour: 60, max_per_day: 400 } },
      breaker: { trip_after: 3, within_minutes: 30, cooldown_minutes: 180 },
    },
    consumers: {},
    ...(options.bridgeStub ? { seats: { scheduled_readings: false, bridge: { ...BRIDGE_STUB } } } : {}),
    profiles: [{ id: "anon", class: "anon", cdp_port: options.cdpPort, reachable_by_consumers: false }],
  };
}

/** The top-level blocks that start something that asks a real site or service, or opens a way for a client or a peer in. None may be present. */
const FORBIDDEN_BLOCKS = ["payments", "programs", "bmoretgif", "front_page", "pages", "browse", "bitsin", "role"] as const;

/** Why a config is not a scratch config, as sentences; empty when it is one. */
export function scratchProblems(config: unknown): string[] {
  const problems: string[] = [];
  if (typeof config !== "object" || config === null) return ["the scratch config is not an object"];
  const doc = config as Record<string, unknown>;
  for (const block of FORBIDDEN_BLOCKS) {
    const value = doc[block];
    const empty = value === undefined || value === null || (Array.isArray(value) && value.length === 0);
    if (!empty) problems.push(`it has a \`${block}\` block`);
  }
  // `seats` is allowed only as the stub: no scheduled reading, a bridge that is the made-up one and takes nothing, and no other key.
  const seats = doc["seats"] as Record<string, unknown> | undefined | null;
  if (seats !== undefined && seats !== null) {
    const bridge = seats["bridge"] as Record<string, unknown> | undefined;
    const stubbed =
      typeof seats === "object" &&
      Object.keys(seats).sort().join() === "bridge,scheduled_readings" &&
      seats["scheduled_readings"] === false &&
      !!bridge &&
      JSON.stringify(bridge) === JSON.stringify(BRIDGE_STUB);
    if (!stubbed) problems.push("it has a `seats` block that is not the bridge stub (no scheduled reading, the made-up bridge, nothing else)");
  }
  const consumers = doc["consumers"];
  if (consumers !== undefined && (typeof consumers !== "object" || consumers === null || Object.keys(consumers).length > 0)) problems.push("it names a consumer queue");
  const profiles = doc["profiles"];
  const ids = Array.isArray(profiles) ? profiles.map((p) => (p as { id?: unknown })?.id) : [];
  if (ids.length !== 1 || ids[0] !== "anon") problems.push(`its profiles are ${JSON.stringify(ids)}, not just anon`);
  const daemon = doc["daemon"] as Record<string, unknown> | undefined;
  if (!daemon || daemon["bind"] !== "127.0.0.1") problems.push("it does not bind 127.0.0.1");
  if (daemon && daemon["home_ip_check"] !== undefined) problems.push("it has a daemon.home_ip_check, which asks a real address for the machine's");
  const notify = daemon?.["notify"] as Record<string, unknown> | undefined;
  if (!notify || notify["enabled"] !== false) problems.push("its notifications are not off");
  return problems;
}

/** Throws, naming every reason, when the config could reach anything real. */
export function assertScratchSafe(config: unknown): void {
  const problems = scratchProblems(config);
  if (problems.length > 0) throw new Error(`not a scratch config: ${problems.join("; ")}`);
}
