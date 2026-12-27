/**
 * The fallback scheme the owner sets for bloomwinnow on the Payments page (card P4; proposals/payments-profile.md section 12). Pure: what the owner sent and what
 * is held in, a refusal in plain words or the scheme to keep. Nothing is written here; only the owner's Save press reaches the store.
 */
import type { SchemeTier } from "../store/index.ts";

/** bloomwinnow's own order until the owner saves one: shown as it is, never published (section 12: "not set by you"). By plan name. */
export const BUILT_IN_ORDER = ["ChatGPT Plus", "Nous Plus", "OpenCode Go", "Google AI Pro", "Claude Ultra"] as const;
export const BUILT_IN_CROWD_MAX = 3;
export const CROWD_MAX_RANGE = [1, 5] as const;

export class SchemeRefused extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "SchemeRefused";
    this.code = code;
  }
}

export interface SchemeHeld {
  /** Current subscription ids. */
  plans: readonly string[];
  /** Every account by id, with whether it is shared. */
  accounts: Readonly<Record<string, { shared: boolean; label: string }>>;
}

export interface CheckedScheme {
  tiers: SchemeTier[];
  crowdMax: number;
  /** Each paid entry's month cap, by account id. */
  caps: Record<string, number>;
}

const record = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** Validate a posted scheme: every current plan once, paid entries shared and once, each month cap above 0, crowdMax a whole number 1 to 5. */
export function checkScheme(body: unknown, held: SchemeHeld): CheckedScheme {
  const b = record(body);
  if (!b || !Array.isArray(b["tiers"])) throw new SchemeRefused("bad_scheme", "send the whole scheme: tiers (a list) and crowdMax");
  const crowdMax = b["crowdMax"];
  if (typeof crowdMax !== "number" || !Number.isInteger(crowdMax) || crowdMax < CROWD_MAX_RANGE[0] || crowdMax > CROWD_MAX_RANGE[1]) {
    throw new SchemeRefused("bad_crowd_max", "the most seats one crowd ask may use must be a whole number from 1 to 5");
  }
  const tiers: SchemeTier[] = [];
  const caps: Record<string, number> = {};
  const seenPlans = new Set<string>();
  const seenEntries = new Set<string>();
  for (const raw of b["tiers"] as unknown[]) {
    const t = record(raw);
    if (!t) throw new SchemeRefused("bad_tier", "each tier must be a plan tier or a paid entry");
    if (t["kind"] === "sub") {
      if (!Array.isArray(t["plans"])) throw new SchemeRefused("bad_tier", "a plan tier needs a list of plans");
      const plans: string[] = [];
      for (const id of t["plans"] as unknown[]) {
        if (typeof id !== "string" || !held.plans.includes(id)) throw new SchemeRefused("unknown_plan", "a plan in the order is not one of your current plans");
        if (seenPlans.has(id)) throw new SchemeRefused("duplicate_plan", "a plan is listed twice: each plan appears once");
        seenPlans.add(id);
        plans.push(id);
      }
      if (plans.length) tiers.push({ kind: "sub", plans });
    } else if (t["kind"] === "paid") {
      const entry = t["entry"];
      const account = typeof entry === "string" ? held.accounts[entry] : undefined;
      if (typeof entry !== "string" || !account) throw new SchemeRefused("unknown_entry", "a paid key in the order is not one you hold");
      if (!account.shared) throw new SchemeRefused("not_shared", `${account.label} is not shared with the cloud: share it first, or take it out of the order`);
      if (seenEntries.has(entry)) throw new SchemeRefused("duplicate_entry", `${account.label} is listed twice`);
      seenEntries.add(entry);
      const cap = t["capPerMonthUsd"];
      if (typeof cap !== "number" || !Number.isFinite(cap) || cap <= 0) throw new SchemeRefused("bad_cap", `${account.label}: give a month cap that is a number above 0`);
      caps[entry] = Math.round(cap * 100) / 100;
      tiers.push({ kind: "paid", entry });
    } else throw new SchemeRefused("bad_tier", "each tier must be a plan tier or a paid entry");
  }
  const missing = held.plans.filter((id) => !seenPlans.has(id));
  if (missing.length) throw new SchemeRefused("missing_plan", `${missing.length === 1 ? "a plan is" : `${missing.length} plans are`} left out of the order: every plan appears once`);
  return { tiers, crowdMax, caps };
}

/** The published scheme: what the owner saved, minus a plan that is gone and a paid entry that is gone or no longer shared. Null before the owner's first Save. */
export function publishedScheme(saved: { tiers: SchemeTier[]; crowdMax: number; setAt: string } | null, held: SchemeHeld): { tiers: SchemeTier[]; crowdMax: number; setAt: string; setBy: "operator" } | null {
  if (!saved) return null;
  const tiers: SchemeTier[] = [];
  for (const t of saved.tiers) {
    if (t.kind === "sub") {
      const plans = t.plans.filter((id) => held.plans.includes(id));
      if (plans.length) tiers.push({ kind: "sub", plans });
    } else if (held.accounts[t.entry]?.shared) tiers.push(t);
  }
  return { tiers, crowdMax: saved.crowdMax, setAt: saved.setAt, setBy: "operator" };
}

/** bloomwinnow's built-in order over the owner's current plans: the named ones first as listed, the rest after them in the order given. */
export function builtInPlanOrder(plans: readonly { id: string; plan: string }[]): string[] {
  const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, "");
  const out: string[] = [];
  for (const name of BUILT_IN_ORDER) for (const p of plans) if (!out.includes(p.id) && norm(p.plan).includes(norm(name))) out.push(p.id);
  for (const p of plans) if (!out.includes(p.id)) out.push(p.id);
  return out;
}
