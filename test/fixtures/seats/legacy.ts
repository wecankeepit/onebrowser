/**
 * The six legacy reading answers (cards x and x2, 10 November 2026), each in the model's own free shape, as `Reading`s
 * (the manager's ruling on card s1: two adapters, for these fixtures only; reading calls answer READING_SCHEMA from now
 * on). The fixtures are the answers alone, the Devices rows and the operator's skill names cut.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Reading, ReadingEntry, ReadingMode } from "../../../src/seats/catalog.ts";

type Raw = Record<string, unknown>;
/** The switch positions above a legacy reading's modes: chatgpt.com's top switch was on ChatGPT (card s2). */
const ABOVE: Record<string, string[]> = { "chatgpt.com": ["ChatGPT"] };
const viaOf = (site: string, mode: string) => [...(ABOVE[site.replace(/^https?:\/\//, "").replace(/\/.*$/, "")] ?? []), mode];
const DIR = join(import.meta.dirname, ".");
export const answer = (name: string): Raw => JSON.parse(readFileSync(join(DIR, `${name}.json`), "utf8")) as Raw;

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const stateOf = (v: unknown): string | null => {
  const s = text(v)?.toLowerCase() ?? null;
  if (s === null) return null;
  if (/lock|upgrade/.test(s)) return "locked";
  if (/\bselected\b|checked/.test(s)) return "selected";
  if (/\bon\b/.test(s)) return "on";
  if (/\boff\b/.test(s)) return "off";
  return null;
};
/** "Quick answers (3.5 Flash-Lite)" as label and description; "More uploads > Google Photos" as its path and label. */
const entry = (raw: Raw, outerGroups: readonly string[] = []): ReadingEntry => {
  let label = text(raw["label"]) ?? "";
  let description = text(raw["description"]);
  const path: string[] = [];
  const group = text(raw["group"]);
  if (group && !outerGroups.includes(group)) path.push(group);
  const nested = label.split(" > ");
  if (nested.length > 1) {
    path.push(...nested.slice(0, -1));
    label = nested.at(-1)!;
  }
  // A second reading writes the menu's own line in the label's parenthesis and its own remarks in the description.
  const paren = /^(.*?) \(([^()]+)\)$/.exec(label);
  if (paren) {
    label = paren[1]!;
    description = paren[2]!;
  }
  return { label, description, path, state: stateOf(raw["state"]) };
};

const EFFORT_GROUPS = ["Effort", "Thinking level"];
/** A legacy reading recorded only where a control was; it was read without moving it, so found is current (card s4). */
const asFound = (value: string | null) => ({ found: value, current: value });
const selected = (models: readonly ReadingEntry[]) => {
  const label = models.find((m) => m.state === "selected")?.label ?? null;
  return { modelFound: label, modelCurrent: label };
};
const submenuHeader = (raw: Raw) => /submenu/i.test(text(raw["description"]) ?? "") || /^Effort \(current/.test(text(raw["label"]) ?? "");

/** A first reading (card x): one mode, the one the page was found in, named by the caller from the reading's notes. */
export function fromFirstReading(raw: Raw, foundMode: string): Reading {
  const picker = ((raw["modelPicker"] as Raw | undefined)?.["entries"] ?? []) as Raw[];
  const menu = ((raw["toolsMenu"] as Raw | undefined)?.["entries"] ?? []) as Raw[];
  const efforts = picker.filter((e) => EFFORT_GROUPS.includes(text(e["group"]) ?? ""));
  const mode: ReadingMode = {
    mode: foundMode,
    via: viaOf(text(raw["site"]) ?? "", foundMode),
    address: null,
    models: picker.filter((e) => !efforts.includes(e) && !submenuHeader(e)).map((e) => entry(e, ["Select model"])),
    effort: efforts.length
      ? { label: text(efforts[0]!["group"]), kind: "effort" as const, values: efforts.map((e) => ({ label: text(e["label"])!, note: text(e["limit"]) ?? text(e["description"]) })), positions: null, ...asFound(text(efforts.find((e) => stateOf(e["state"]) === "selected")?.["label"])) }
      : null,
    tools: menu.filter((e) => !submenuHeader(e)).map((e) => entry(e)),
    ...selected(picker.filter((e) => !efforts.includes(e)).map((e) => entry(e, ["Select model"]))),
  };
  return { site: text(raw["site"]) ?? "", reached: text(raw["reached"]) ?? "", foundMode, plan: text(((raw["planLines"] ?? []) as unknown[])[0]), modes: [mode], temporaryChat: null, memory: null };
}

/** The effort control's label where a second reading gives none. */
const EFFORT_LABEL: Record<string, string> = { "gemini.google.com": "Thinking level", "claude.ai": "Effort" };

/** A second reading (card x2): every mode, read with the switch on it. */
export function fromSecondReading(raw: Raw): Reading {
  const site = text(raw["site"]) ?? "";
  const modes = ((raw["modes"] ?? []) as Raw[]).map((m): ReadingMode => {
    const efforts = ((m["effort"] ?? []) as Raw[]).filter((e) => !/toggle/i.test(text(e["description"]) ?? ""));
    const slider = efforts.length === 1 ? /^(.+?) slider, (\d+) positions \(value text "([^",]+)/.exec(text(efforts[0]!["label"]) ?? "") : null;
    const values = slider
      ? []
      : efforts.map((e) => {
          const { label, description } = entry(e);
          return { label, note: description && !/submenu/i.test(description) ? description : null };
        });
    return {
      mode: text(m["mode"]) ?? "",
      via: viaOf(site, text(m["mode"]) ?? ""),
      address: text(m["address"]),
      models: ((m["models"] ?? []) as Raw[]).map((e) => entry(e)),
      effort: slider
        ? { label: slider[1]!, kind: "effort" as const, values: [], positions: Number(slider[2]), ...asFound(slider[3]!) }
        : efforts.length
          ? { label: EFFORT_LABEL[site] ?? null, kind: "effort" as const, values, positions: null, ...asFound(values.find((_, i) => stateOf(efforts[i]!["state"]) === "selected")?.label ?? null) }
          : null,
      tools: ((m["tools"] ?? []) as Raw[]).map((e) => entry(e, ["+ menu"])),
      ...selected(((m["models"] ?? []) as Raw[]).map((e) => entry(e))),
    };
  });
  const temporary = raw["temporaryChat"] as Raw | undefined;
  const defaults = (raw["defaultsOn"] ?? []) as Raw[];
  const memoryOn = defaults.some((d) => /^(Memory|Personal Intelligence)\b/.test(text(d["label"]) ?? "") && stateOf(d["state"]) === "on");
  return {
    site,
    reached: text(raw["reached"]) ?? "",
    foundMode: text(raw["foundMode"]),
    plan: null,
    modes,
    temporaryChat: temporary?.["found"] === true && text(temporary["label"]) ? { label: text(temporary["label"])!.replace(/\s*\([^)]*\)$/, "") } : null,
    memory: memoryOn ? "on" : null,
  };
}
