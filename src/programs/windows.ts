/**
 * A program surface's allowance windows for the heartbeat (front-door card F1; contract proposals/inference-front-door.md §12.1).
 *
 * Taken from the plan-allowance readings onebrowser already keeps (Claude Code's own rate-limit events, codex's `account/rateLimits/read`,
 * the Gemini usage page): nothing is read from a provider here. A surface's plans are the subscriptions that list it, and the ones
 * whose provider is the surface's plan (claude-code is anthropic, codex openai, antigravity google, opencode opencode, hermes nous). Only a
 * good reading counts, and only a window whose reset is still ahead: a reading older than its window's reset says nothing now. Where
 * two readings state the same window, the newer wins. No window left means no `windows` key at all.
 *
 * Google's plan has two meters that have nothing to do with each other: the Gemini app's (its page) and Antigravity's own (its program). Antigravity goes by its own
 * Gemini models, the app by its page, and neither by the other's.
 */
import type { PlanAllowanceRow, Store } from "../store/index.ts";
import type { PlanAllowances } from "../payments/allowance.ts";
import type { Surface } from "./types.ts";

/** The provider of the plan each program surface runs on, and (front door card F3) each web seat site: the same plans' readings. */
export const SURFACE_PLAN_PROVIDER: Readonly<Record<Surface | "chatgpt.com" | "gemini.google.com" | "claude.ai", string>> = {
  "claude-code": "anthropic",
  codex: "openai",
  antigravity: "google",
  opencode: "opencode",
  hermes: "nous",
  "chatgpt.com": "openai",
  "gemini.google.com": "google",
  "claude.ai": "anthropic",
};

/** One window as the heartbeat carries it. */
export interface HeartbeatWindow {
  name: string;
  usedPct: number;
  resetsAt: string;
  readAt: string;
}

export interface WindowSources {
  store: Pick<Store, "paygSubscriptions">;
  allowances: Pick<PlanAllowances, "bySource">;
}

/** The group of Antigravity's meters that stands for the plan as a way for programs; its other one is for Claude and GPT models. */
export const isGeminiGroup = (group: string): boolean => /^gemini\b/i.test(group);

/** Whether a window of a reading says something of this surface. */
function speaksFor(surface: string, row: PlanAllowanceRow, group: string | undefined): boolean {
  if (surface === "antigravity") return row.source === "program" && (group === undefined || isGeminiGroup(group));
  if (surface === "gemini.google.com") return row.source === "page";
  return true;
}

/** The windows still ahead of their reset for a surface, as of `now`. */
export function surfaceWindows(sources: WindowSources, surface: keyof typeof SURFACE_PLAN_PROVIDER, now: number): HeartbeatWindow[] {
  const plans = sources.store.paygSubscriptions().filter((sub) => sub.surfaces.includes(surface) || sub.provider === SURFACE_PLAN_PROVIDER[surface]);
  if (plans.length === 0) return [];
  const bySource = sources.allowances.bySource();
  const newest = new Map<string, HeartbeatWindow>();
  for (const plan of plans) {
    for (const row of bySource[plan.id] ?? ([] as PlanAllowanceRow[])) {
      if (!row.ok || !Number.isFinite(Date.parse(row.at))) continue;
      for (const w of row.windows) {
        if (w.resetsAt === null || !(Date.parse(w.resetsAt) > now)) continue;
        if (!Number.isFinite(w.usedPercent) || !speaksFor(surface, row, w.group)) continue;
        const held = newest.get(w.window);
        if (held && Date.parse(held.readAt) >= Date.parse(row.at)) continue;
        newest.set(w.window, { name: w.window, usedPct: w.usedPercent, resetsAt: w.resetsAt, readAt: row.at });
      }
    }
  }
  return [...newest.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
