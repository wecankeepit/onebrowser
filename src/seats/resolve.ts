/**
 * A seat request's selection (proposals/subscription-seats.md §3; the manager's rulings on card s1, plan 8bcfd5c): its
 * site, mode and tools, and exactly one of `model` (an OpenRouter id, through the table of §4), `level` (1 to 5,
 * through the site's level table) or `modelLabel` (the catalog's label), resolved against the current catalog to the
 * labels to click in order and the effort to set; or refused. Never a substitute: anything the catalog does not hold,
 * or holds locked, is `unavailable` with the catalog's readAt; a request naming two of the three is `invalid`; naming none is "as found" (§16).
 * Pure.
 */
import { rowFor, TEMPORARY_PICKER_WORDS, temporaryPickerDiffers, type CatalogMode, type CatalogModel, type Level, type LevelTable, type OpenRouterRow, type SeatCatalog, type SeatLevelLines, type SeatSite } from "./catalog.ts";

export interface SeatRequest {
  site: string;
  mode: string;
  tools?: readonly string[];
  model?: string;
  level?: number;
  modelLabel?: string;
  /** The site's own named value; omitted, the control is left as found (a level sets it). */
  effort?: string;
}

export interface SeatSelection {
  site: SeatSite;
  mode: string;
  /** The labels to click, in order: the switch positions reaching the mode (`via`), any submenus, the model's. */
  clicks: string[];
  /** The effort value to set; null to leave the control as found. */
  effort: string | null;
  /** The tools to turn on, by label. */
  tools: string[];
  /** What the answer says was selected. */
  by: { site: SeatSite; mode: string; modelLabel: string | null; names: string | null; effort: string | null; tools: string[]; /** Contract §16: the request named none of model, level and modelLabel; the page's model and effort were left as found. */ default?: true };
  /** Contract §16, "as found": the mode is selected as asked and the model picker and effort control are not touched. */
  asFound?: true;
}

export type SeatResolution =
  | { ok: true; selection: SeatSelection }
  | { ok: false; refusal: "unavailable"; readAt: string; why: string }
  | { ok: false; refusal: "invalid"; why: string };

/**
 * The selection for a request on this catalog, or its refusal. Card SE3a: `chat` is the chat the request runs in (absent: ordinary, as before; a seat turn passes `"temporary"` for a request that
 * does not say otherwise). Where the site's table says that mode's temporary chat shows a model picker of its own, a request there that names a model, level or effort is refused before anything
 * is clicked (kind `not_in_catalog`), with the sentence that says whether an ordinary chat offers it.
 */
export function resolve(request: SeatRequest, catalog: SeatCatalog, table: readonly OpenRouterRow[], levels: LevelTable, lines?: SeatLevelLines, chat?: "temporary" | "ordinary"): SeatResolution {
  const done = resolveIn(request, catalog, table, levels, lines);
  if (chat !== "temporary" || !done.ok && done.refusal === "invalid") return done;
  const named = [request.model, request.level, request.modelLabel].some((v) => v !== undefined && v !== null);
  if (!named || !temporaryPickerDiffers(catalog.site, request.mode)) return done;
  const what = request.level !== undefined && request.level !== null ? `level ${request.level}` : `"${request.model ?? request.modelLabel}"`;
  return {
    ok: false,
    refusal: "unavailable",
    readAt: catalog.readAt,
    why: `${what} is not in ${catalog.site}'s ${request.mode} mode ${TEMPORARY_PICKER_WORDS}; ${done.ok ? 'an ordinary chat (chat: "ordinary") offers it' : `an ordinary chat refuses it too: ${done.why}`}`,
  };
}

function resolveIn(request: SeatRequest, catalog: SeatCatalog, table: readonly OpenRouterRow[], levels: LevelTable, lines?: SeatLevelLines): SeatResolution {
  const invalid = (why: string): SeatResolution => ({ ok: false, refusal: "invalid", why });
  const unavailable = (why: string): SeatResolution => ({ ok: false, refusal: "unavailable", readAt: catalog.readAt, why });
  const named = [request.model, request.level, request.modelLabel].filter((v) => v !== undefined && v !== null);
  if (named.length > 1) return invalid("name only one of model, level or modelLabel");
  // Contract §16: none named is "as found", the mode selected as asked and nothing else touched. An effort alone is no request: the
  // control is left as found, and a value to set needs the model it belongs to.
  if (named.length === 0 && request.effort !== undefined) return invalid("name one of model, level or modelLabel with an effort; with none named the effort is left as found");
  if (request.site !== catalog.site) return invalid(`the catalog is ${catalog.site}'s, not ${request.site}'s`);
  const mode = catalog.modes.find((m) => m.id === request.mode);
  if (!mode) return unavailable(`${catalog.site} has no mode "${request.mode}" (it has ${catalog.modes.map((m) => m.id).join(", ") || "none"})`);
  // The modes that do hold a model the requested one lacks: named in the refusal, never switched to.
  const elsewhere = (holds: (m: CatalogMode) => boolean) => {
    const others = catalog.modes.filter((m) => m !== mode && holds(m)).map((m) => m.id);
    return others.length ? `; ${others.join(", ")} ${others.length === 1 ? "holds" : "hold"} it` : "";
  };

  if (named.length === 0) {
    const tools = [...new Set(request.tools ?? [])];
    for (const tool of tools) {
      if (!mode.tools.some((t) => t.label === tool)) return unavailable(`the tool "${tool}" is not in ${catalog.site}'s ${mode.id} mode${elsewhere((m) => m.tools.some((t) => t.label === tool))}`);
    }
    return {
      ok: true,
      selection: { site: catalog.site, mode: mode.id, clicks: [...mode.via], effort: null, tools, asFound: true, by: { site: catalog.site, mode: mode.id, modelLabel: null, names: null, effort: null, tools, default: true } },
    };
  }
  let model: CatalogModel | undefined;
  let effort: string | null = request.effort ?? null;
  if (request.model !== undefined) {
    const rows = table.filter((r) => r.site === catalog.site && r.openrouter === request.model);
    if (rows.length === 0) return unavailable(`no OpenRouter row for ${request.model} on ${catalog.site}`);
    // Card or1 (contract 1.3.25-draft, §5.4): within the request's mode, by the label's own row as published: its exact
    // row where it has one, else an approximate row of that mode (or of none named). One id may be two modes' labels.
    const isIt = (m: CatalogMode) => (x: CatalogModel) => x.names !== null && rowFor(table, catalog.site, m.id, x.names)?.openrouter === request.model;
    // Card or2 (worker three's rv11: the first label in the mode's order ran, an approximate one over an exact one): the
    // label whose row is exact; two labels of one kind holding the id in the mode are refused before anything opens.
    const holding = mode.models.filter(isIt(mode));
    const exact = holding.filter((x) => !rowFor(table, catalog.site, mode.id, x.names!)!.approx);
    const kind = exact.length ? exact : holding;
    if (kind.length > 1) return unavailable(`${request.model} names ${kind.length} labels in ${catalog.site}'s ${mode.id} mode, ${kind.map((x) => `"${x.label}"`).join(" and ")}, each by ${exact.length ? "an exact" : "an approximate"} row; ask for one by modelLabel`);
    model = kind[0];
    if (!model) return unavailable(`${request.model} is not in ${catalog.site}'s ${mode.id} mode${elsewhere((m) => m.models.some(isIt(m)))}`);
  } else if (request.level !== undefined) {
    if (!Number.isInteger(request.level) || request.level < 1 || request.level > 5) return invalid(`level ${request.level} is not 1 to 5`);
    const configured = levels[catalog.site]?.[request.level as Level];
    if (!configured) return unavailable(`no level ${request.level} on ${catalog.site}`);
    // Card ML1: the level as it runs: the same version of its line the published catalog says (SeatLines.follow), the configured one where it holds nothing newer.
    const choice = lines ? lines.follow(catalog, configured) : configured;
    if (choice.mode !== mode.id) return unavailable(`level ${request.level} on ${catalog.site} is in its ${choice.mode} mode, not ${mode.id}`);
    if (request.effort !== undefined && request.effort !== choice.effort) return invalid(`level ${request.level} sets the effort${choice.effort ? ` (${choice.effort})` : ""}; name no other`);
    model = mode.models.find((m) => m.label === choice.modelLabel);
    if (!model) return unavailable(`level ${request.level}'s ${choice.modelLabel} is not in ${catalog.site}'s ${mode.id} mode`);
    effort = choice.effort;
  } else {
    const label = request.modelLabel!;
    model = mode.models.find((m) => m.label === label);
    if (!model) return unavailable(`"${label}" is not in ${catalog.site}'s ${mode.id} mode${elsewhere((m) => m.models.some((o) => o.label === label))}`);
  }
  if (model.state === "locked") return unavailable(`"${model.label}" is locked on the owner's plan`);
  // Card st2 (st1's measure, 24 November): where only the router takes the mode's effort (the site's rule,
  // `effort.models`: chatgpt.com's Work), that effort is a ladder our code reads stop by stop. A catalog holding an
  // effort scale there was read before card st2, and its names are not the page's (turn 261's close set stop 2 for its
  // "Light"): no turn in that mode until the site is read again, since even its put-back would name a stop wrongly.
  if (mode.effort?.models?.length && mode.effort.kind !== "ladder" && mode.effort.values.length > 0) {
    return unavailable(`${catalog.site}'s ${mode.id} effort is not one of the ladders our code reads stop by stop (this catalog holds ${mode.effort.values.join(", ")}, read before card st2); read ${catalog.site} again before a ${mode.id} turn`);
  }
  if (effort !== null && !(mode.effort?.values.includes(effort) ?? false)) {
    const named = mode.effort?.values.length ? mode.effort.values.join(", ") : "none named";
    return unavailable(`effort "${effort}" is not one of ${catalog.site}'s ${mode.id} values (${named})`);
  }
  // A ladder's stop is the router's choice (card s3): read with it selected, never with another model.
  if (effort !== null && mode.effort?.kind === "ladder" && model.names !== null) {
    const routers = mode.models.filter((m) => m.names === null).map((m) => `"${m.label}"`);
    return unavailable(`"${effort}" is a stop of ${catalog.site}'s ${mode.id} ${mode.effort.label ?? "effort"} ladder, chosen with ${routers.join(" or ") || "its router"}, not "${model.label}"`);
  }
  const tools = [...new Set(request.tools ?? [])];
  for (const tool of tools) {
    if (!mode.tools.some((t) => t.label === tool)) return unavailable(`the tool "${tool}" is not in ${catalog.site}'s ${mode.id} mode${elsewhere((m) => m.tools.some((t) => t.label === tool))}`);
  }
  return {
    ok: true,
    selection: {
      site: catalog.site,
      mode: mode.id,
      clicks: [...mode.via, ...model.path, model.label],
      effort,
      tools,
      by: { site: catalog.site, mode: mode.id, modelLabel: model.label, names: model.names, effort, tools },
    },
  };
}
