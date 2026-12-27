/**
 * Card K1 (contract program-seats §28): how many program turns run at once, and how that figure is known. One place reads the config's
 * `parallel` (the most turns a surface runs at once), `parallel_total` (the most in all) and the times they were measured, so the pool,
 * the catalogs and the heartbeat say the same thing. Read live: the pool asks again at every look, so a config change applies at once and a
 * turn already running is never cut.
 */
import type { ProgramsConfig } from "../config/schema.ts";

/** The manager's declared figures before any measurement: 2 a surface and 3 in all (contract §11 answer 4). */
export const DECLARED_PER_SURFACE = 2;
export const DECLARED_TOTAL = 3;

export interface Limit {
  value: number;
  /** "measured" once the manager has written the figure with the time it was measured; "declared" otherwise. */
  basis: "measured" | "declared";
  /** Present only where the basis is measured. */
  measuredAt?: string;
}

type Config = Pick<ProgramsConfig, "parallel" | "parallel_total" | "parallel_total_measured_at" | "surfaces"> | null | undefined;

/** A surface's own figure (`surfaces.<s>.parallel`), else the shared `parallel`, else 2. Measured only with its `parallel_measured_at` beside its own figure. */
export function surfaceLimit(config: Config, surface: string): Limit {
  const own = config?.surfaces?.[surface as keyof NonNullable<Config>["surfaces"]];
  if (own?.parallel !== undefined) return own.parallel_measured_at ? { value: own.parallel, basis: "measured", measuredAt: own.parallel_measured_at } : { value: own.parallel, basis: "declared" };
  return { value: config?.parallel ?? DECLARED_PER_SURFACE, basis: "declared" };
}

/**
 * Card N2 (contract multi-node §10.10): the account's figure for a surface, which the old catalog document states as its `parallel` while
 * bloomwinnow reads only the old paths. Undefined where `parallel_account` is not set: the old catalog then states `parallel`, as before.
 */
export function accountLimit(config: Config, surface: string): number | undefined {
  return config?.surfaces?.[surface as keyof NonNullable<Config>["surfaces"]]?.parallel_account;
}

/** The most turns across every surface (`parallel_total`, else 3); measured with `parallel_total_measured_at`. */
export function totalLimit(config: Config): Limit {
  const value = config?.parallel_total ?? DECLARED_TOTAL;
  return config?.parallel_total_measured_at ? { value, basis: "measured", measuredAt: config.parallel_total_measured_at } : { value, basis: "declared" };
}
