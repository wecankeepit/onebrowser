/**
 * The seat catalog's reading job (card r1, commit 5; plan 75fd8b2): one browse call per site that opens its home, reads
 * its modes' menus by READING_SCHEMA and sends nothing, and runs the site's `check` snippet once, so each reading also
 * tests the selectors the seat runner drives the page with. catalogFrom makes the catalog by its allowlist; the store
 * keeps it beside the dropped counts and the check. Daily at the configured local time (04:15 America/New_York, the
 * manager's ruling) and on demand; never while a make runs (the owner's Chrome is the make's browse leg's), and one
 * site at a time in the browse queue.
 */
import { readFileSync, statSync } from "node:fs";
import type { BrowseOutcome, BrowseRequest } from "../browse/run.ts";
import { PAGE_READS } from "../browse/stream.ts";
import type { EventLevel } from "../api/status.ts";
import { PROGRAM_SURFACE_IDS, type SeatsConfig } from "../config/schema.ts";
import type { ModeCheck, SeatCheck, Store, StoredSeatCatalog } from "../store/index.ts";
import { zonedToUtc } from "../bmoretgif/ics.ts";
import { dayIn } from "../front-page/files.ts";
import { boundLines, buttonStop, catalogFrom, effortTail, levelHolds, notPutBack, stopName, viaMatches, withRefusing, READING_SCHEMA, SEAT_PROVIDERS, SEAT_SITES, SITE_RULES, type ToolKind, type Level, type LevelTable, type OpenRouterRow, type OpenRouterFile, type NoRow, type Reading, type SeatCatalog, type SeatSite, type DroppedRow } from "./catalog.ts";
import { moreOf, SITE_DRIVERS } from "./sites.ts";
import { judgeRows, parseRows, rowsEvent, rowsSince, rowsStanding, rowsWarning, type PastRoster } from "./rows.ts";
import { productHomeOf } from "./product.ts";
import { geminiSight, type Sight } from "./signed-out.ts";
import { pageCodeName, parseSnippet, READING_FNS, snippetsFor } from "./snippets.ts";

/**
 * Card st2: 150, and 40 more for a slider's stops named by our code (at each stop: the stop code open, Escape, the stop
 * code shut, the picker opened again; chatgpt.com's Work five stops and Chat three).
 */
export const READING_STEPS = 190;
/** What a reading run again after a refused code is told (card F8). */
export const READ_AGAIN = "An earlier reading of this page stopped part way: a switch, a picker or a slider may have been left moved. Read each as you find it now, give it as found, and leave it as you found it.";

/** A mode's selected model's label, or null (card F8). */
function selectedOf(mode: { models: readonly { label: string; state?: string | null }[] } | undefined): string | null {
  return mode?.models.find((m) => m.state === "selected")?.label ?? null;
}
export const READING_TIMEOUT_MS = 900_000;
/** The time the put-back after an ended reading has. */
export const PUT_BACK_TIMEOUT_MS = 600_000;
/** How long after the daily slot its readings may still start. */
export const SLOT_WINDOW_MS = 2 * 3_600_000;

/** Every mode a reading reads, the driven ones first (card b1-1). */
export function readModes(site: SeatSite): readonly { id: string; label: string }[] {
  return [...SITE_DRIVERS[site].chatModes, ...SITE_DRIVERS[site].otherModes];
}

/** The reading call's words: what to read, what to put back, and what never to do. */
/**
 * The reading's own code (card F1): a bootstrap defining only the checks, and the codes the call may run, by name.
 */
export function readingSnippets(site: SeatSite, name: string): { boot: string; product: string | null; check: string; checkIn: (mode: string) => string; menu: string; labels: string; pick: (mode: string) => string; stop: (mode: string) => string; tools: (mode: string) => string; named: readonly (readonly [string, string])[] } {
  const s = snippetsFor(SITE_DRIVERS[site], name, READING_FNS);
  return {
    boot: s.boot!,
    product: s.product,
    check: s.check,
    checkIn: s.checkIn,
    menu: s.menu,
    labels: s.labels,
    pick: s.pick,
    stop: s.stop,
    tools: s.tools,
    named: [["boot", s.boot!], ...(s.product ? [["product", s.product] as const] : []), ["check", s.check], ...readModes(site).map((m) => [`check in ${m.id}`, s.checkIn(m.id)] as const), ["menu", s.menu], ["labels", s.labels], ...readModes(site).map((m) => [`pick in ${m.id}`, s.pick(m.id)] as const), ...readModes(site).map((m) => [`stop in ${m.id}`, s.stop(m.id)] as const), ...readModes(site).map((m) => [`tools in ${m.id}`, s.tools(m.id)] as const)],
  };
}

/**
 * Card G1: where the site has a product switch (chatgpt.com's "Switch mode": ChatGPT | Codex), the page opens in the product last used and only
 * the wanted one has the pickers the reading reads. The reading runs our product code first, as found; moves to the wanted product by the
 * switch's menu only if the page is not in it (the check is run again there); and, after step 5, puts the product back to the one found and runs
 * our product code last. Our code judges the two reads, never the reading's own word.
 */
function productWords(site: SeatSite, code: string, home: string | null = null): string {
  const p = SITE_DRIVERS[site].product!;
  const wanted = `if it is not "${p.wanted}", click that button, choose "${p.wanted}" in the menu it opens, wait two seconds, and run the check code again; read only ${p.wanted}, and never open the other product's page`;
  // Card G1c: a retry's page is where the first session left it (ChatGPT, after it switched): our code names the product it was found on, which is the one to leave.
  if (home) {
    return `   The site has a product switch, the button labelled "Switch mode, current mode:". Before anything else run this code, once: ${code} Its answer's "product" is the product the page shows now; never give it in your answer. The page was found on ${home} before an earlier reading moved it, so ${home} is the product to leave it on, whatever the code shows now: ${wanted}. When you have finished step 5, click the switch again, choose "${home}", wait two seconds, and run the product code once more as the last code you run; it must read ${home}.`;
  }
  return `   The site has a product switch, the button labelled "Switch mode, current mode:". Before anything else run this code, once: ${code} Its answer's "product" is the product the page opened in; never give it in your answer. ${wanted[0]!.toUpperCase()}${wanted.slice(1)}. When you have finished step 5, if the product found was not "${p.wanted}", click the switch again, choose the product found, wait two seconds, and run the product code once more as the last code you run; where it was ${p.wanted}, run it once more at the end all the same.`;
}

/** Card SO1: a reading's `reached` that says it stopped at the sign-in page: `sign-in`, `sign in`, `signin`, `login` or `log in`, whatever the case. */
export function atSignIn(reached: unknown): boolean {
  return typeof reached === "string" && /^(sign|log)in$/.test(reached.toLowerCase().replace(/[\s-]+/g, ""));
}

export function readingPrompt(site: SeatSite, name: string, productHome: string | null = null): string {
  const snippets = readingSnippets(site, name);
  const routers = routerWords(site, name);
  const inModes = readModes(site).map((m) => `in ${m.label}, ${snippets.checkIn(m.id)}`).join("; ");
  return [
    `A reading of https://${site}/ for its catalog of modes, models and effort. Send nothing, type nothing into the prompt box, select no model${routers.length ? " (but for the one step below that says so)" : ""}, change no setting, open no past conversation.`,
    // The check waits for the box (x6b, 11 November: chatgpt.com's ran before its composer rendered and found none).
    `1. Open ${SITE_DRIVERS[site].home} (a new chat). Wait until the page shows its prompt box (at most 10 seconds). Then call javascript_tool with exactly this code, which sets up the page's code (the setup code): ${snippets.boot}`,
    `   Then run this code: ${snippets.check}`,
    ...(snippets.product ? [productWords(site, snippets.product, productHome)] : []),
    // One bootstrap a page load (card b1): the checks are short calls on it; a page loaded anew says so.
    `Use javascript_tool only for the code these steps give, each copied character for character. In each of these modes, the one the page opened in included, run its own code once while in it, before opening any menu: ${inModes}. Never change a code to fit a mode: each mode has its own above. To read an open menu's entries and which are checked (a picker, the tools menu), run this code while it is open: ${snippets.menu} It gives each entry as [role, checked, label, more]: the label is the entry's first line and is the label you give; "more" is the rest (a model's names or a description), never part of the label. To read the model button's, the effort control's and the plan's labels as the page shows them outside an open menu, run this code: ${snippets.labels} A null there is a label the page does not show: give null for it and say so in couldNot. If a code answers {"seat":"missing"}, the page was loaded anew: run the setup code once, then that code again.`,
    `2. Read the plan label the page shows; the temporary-chat control's label, which is ${SITE_DRIVERS[site].reading.temporary} (do not turn it on); and memory as a new chat has it: ${SITE_DRIVERS[site].reading.memory}.`,
    `3. Read every mode, by its switches: ${SITE_DRIVERS[site].reading.modes}. Flip a switch to reach a mode, read it, and flip it back. For each mode, \`via\` lists the switch positions selected to reach it, outermost first, as positions only and never a button's own label, and \`mode\` is the same word as \`via\`'s last position, as the page shows it (card F9: a reading gave "Chat" reached via ["Claude"], and it was dropped).`,
    "4. In each mode: open the model picker and give its whole list, the selected router (\"Default\" or the like) included with its state, and every submenu's entries with their path. Give the picker's selected label as you found it (modelFound) and as you leave it (modelCurrent). Read the effort or thinking control: its label; kind \"effort\" for named levels, \"ladder\" when each stop names a model and an effort; the name of every stop in order, moving a slider one stop at a time to read each name and putting it back on the stop it was found on; positions only for a slider whose stops show no names anywhere; where it was when you found it (found) and where it ended (current). Read the tools menu beside the prompt box with the mode's own tools code (below), and run it again with each of its submenus open that lists tools, plugins or connectors with a switch or checkmark, whatever the site names that entry: give toolsOn, the kinds of tool shown on by default, each one of search, research, image, canvas, browser (a browser or Chrome connector), connector, other; by kind, never by label; [] when none is on. Give searchAlwaysOn true only when the page says the mode\'s web search cannot be turned off, otherwise null. Close each menu with Escape.",
    "5. Before you end, every switch and slider back as found, read again from the page.",
    // Card w3 (20:55Z, 23 November: Work found on GPT-6 Luna at High after a reading said it put Work back): the put-back
    // is read by our code, as found and at the end, mode by mode.
    `In each mode, the first time you open its model picker and before you change anything in it, run its own pick code with the picker open${SITE_DRIVERS[site].picker?.effortSub ? ` and its ${SITE_DRIVERS[site].picker!.effortSub} entry hovered so its list shows, after waiting two seconds with it hovered` : ""}: ${readModes(site).map((m) => `in ${m.label}, ${readingSnippets(site, name).pick(m.id)}`).join("; ")}. After step 5, open each mode's picker once more the same way, choosing nothing, and run its pick code again; finish with the page in the mode it was found in, and run that mode's pick code last; then close the picker with Escape.`,
    // Card st2 (st1's measure): a slider's stops named by our code, each with the model button read with the picker shut.
    `Where a mode's effort control is a slider: at each of its stops, as you move it one stop at a time, run that mode's stop code with the picker open; then close the picker with Escape, run the same stop code again, and open the picker again before the next stop: ${readModes(site).map((m) => `in ${m.label}, ${readingSnippets(site, name).stop(m.id)}`).join("; ")}. A stop's name is what the model button shows with the picker closed at that stop (its model and its effort, both words); where that is a model and an effort, the control is kind "ladder" and each stop's name is those words. Put the slider back on the stop it was found on.`,
    ...routers,
    // Card w3d: the tools menu's on/off states read by our code in each mode, before anything there and again at the end.
    `In each mode, read the tools menu (and each of its submenus that lists tools, plugins or connectors) with that mode's own tools code, never the menu code: the first time before you change anything in that mode, and once more after step 5, the same menus, choosing nothing: ${readModes(site).map((m) => `in ${m.label}, ${readingSnippets(site, name).tools(m.id)}`).join("; ")}. Close each menu with Escape.`,
    // Card n3 (17:13Z and 17:15Z, 23 November): chatgpt.com's Codex switch was gone, and the reading, told to reach it,
    // wrote a code of its own to look for it twice; the session ended and nothing was stored.
    "A mode whose switch is not on the page is left out of modes, and the reading goes on with the rest. Never write a code to look for anything: where a step cannot be done with the codes given here, give it in couldNot as the step's number (1 to 5) and the mode's word (or null), no other words, and go on.",
    "Never open a list of devices, computers, projects, notebooks, skills, repositories, environments or past conversations, and return nothing from one. Return no conversation, project, repository or account name. A sign-in page or a verification check ends the task: answer with reached set to it. In step 1 look at whether the page shows a Sign in or Log in button (click nothing): answer it as signInShown.",
  ].join("\n");
}

/** Card w3: a mode's open picker as our pick code read it; card w3b, the mode switch with it. */
export type PickRead = { seat: "pick"; mode: string; checked: string[]; slider: [number, number] | null; switch?: string[]; menus?: number };
export type StopRead = { seat: "stop"; mode: string; slider: [number, number] | null; line: string | null; btn: string[] | null; /** Card CR1: what the mode's last pick read before it had checked, so whose slider it is. */ of?: readonly string[] };

/**
 * Card st2: a mode's slider stops as our stop code read them: each open read (the slider's place and its own line) paired
 * with the next closed read of the same mode (the model button's words, the stop's name), by place. Null where no stop of
 * the mode was read; `missing` where a place between 0 and the slider's last was not read whole.
 */
export function stopsRead(reads: readonly StopRead[], mode: string): { names: string[]; lines: string[]; missing: number[]; btns: string[][] } | null {
  const mine = reads.filter((r) => r.mode === mode);
  if (!mine.length) return null;
  const names: string[] = [];
  const lines: string[] = [];
  const btns: string[][] = [];
  let max = -1;
  for (let i = 0; i < mine.length; i++) {
    const open = mine[i]!;
    if (!open.slider) continue;
    max = Math.max(max, open.slider[1]);
    const shut = mine[i + 1];
    if (!shut || shut.slider || !shut.btn?.length) continue;
    const at = open.slider[0];
    // Card st2i (the 16:47Z reading: Work's shut button gave a third line, "None", after the model and the effort): a
    // shut read's lines up to and including the last that ends in effort words; where none does, all of them.
    names[at] = stopName(shut.btn.join(" "));
    btns[at] = [...shut.btn];
    if (open.line) lines[at] = open.line;
  }
  if (max < 0) return null;
  const missing = Array.from({ length: max + 1 }, (_, i) => i).filter((i) => names[i] === undefined);
  return { names: Array.from({ length: max + 1 }, (_, i) => names[i] ?? ""), lines: Array.from({ length: max + 1 }, (_, i) => lines[i] ?? ""), missing, btns: Array.from({ length: max + 1 }, (_, i) => btns[i] ?? []) };
}

/** Card CR1: the router models whose ladder a mode's slider is (`effortModels`), or none where any model's effort is the mode's. */
const routersOf = (site: SeatSite, mode: string): readonly string[] => SITE_RULES[site].modes.find((m) => m.id === mode)?.effortModels ?? [];

/**
 * Card CR1 (24 December 2026): whether each stop of a mode was read with one of `models` chosen. The slider shows the stops of the model chosen in that
 * Chrome: with "GPT-6.3 Astra" chosen it goes from "6.3 Astra Light" up, each a well-formed stop, and a whole reading of it was stored as the router's
 * ladder. A turn chooses the router, so its place on the slider would have named another model and effort.
 */
export function stopsOf(reads: readonly StopRead[], mode: string, models: readonly string[]): boolean {
  return reads.filter((r) => r.mode === mode).every((r) => r.of?.some((label) => models.includes(label)) ?? false);
}

/** Card CR1: the one model a reading may choose: the router, for its stops, and the model found chosen again after them. */
function routerWords(site: SeatSite, name: string): string[] {
  return readModes(site)
    .filter((m) => routersOf(site, m.id).length > 0)
    .map((m) => {
      const router = routersOf(site, m.id)[0]!;
      const pick = readingSnippets(site, name).pick(m.id);
      return `In ${m.label}, the slider's stops are read with "${router}" chosen, because each model has its own. Where the pick code, run the first time, shows another model checked: choose "${router}" in the picker (the one model you may choose), open the picker again and run this pick code before the first stop: ${pick} After the last stop, choose the model that was checked at first again and put its slider back on the stop it was found on. Where "${router}" was checked already, choose nothing.`;
    });
}

/** Card w3d: the tools menu as our tools code read it in a mode. */
export type ToolsRead = { seat: "tools"; mode: string; items: readonly (readonly [string | null, string | null, string, string])[]; steady?: boolean };

/**
 * Card w3d: the modes where our tools code read an on/off item (a menuitemcheckbox or a switch, the memory item
 * included) in one state and later in another, by role and label within the mode (a reading only looks, so this should
 * never be); and the modes read fewer than twice, said and not refused. Labels never leave this function.
 */
export function toolsMoved(reads: readonly ToolsRead[], modes: readonly string[]): { moved: string[]; unread: string[] } {
  const moved: string[] = [];
  const unread: string[] = [];
  for (const mode of modes) {
    const mine = reads.filter((r) => r.mode === mode);
    if (mine.length < 2) {
      unread.push(mode);
      continue;
    }
    const seen = new Map<string, string | null>();
    let differs = false;
    for (const r of mine) {
      for (const [role, state, label] of r.items) {
        if (role !== "menuitemcheckbox" && role !== "switch") continue;
        const key = `${role}\u0000${label.trim()}`;
        const on = state === "true" || state === "checked" || state === "on" ? "on" : "off";
        if (seen.has(key) && seen.get(key) !== on) differs = true;
        seen.set(key, on);
      }
    }
    if (differs) moved.push(mode);
  }
  return { moved, unread };
}

/**
 * Card w3: each read mode's picker as found (its first pick) against at the end (its last), and card w3b, which of the
 * model and the effort moved (a checked item that is one of the mode's effort values, or the slider, is the effort;
 * any other checked item the model); the mode switch as the reading's first pick found it against its last; and the
 * modes our code read fewer than twice (unchecked, said in the event, not refused).
 */
export function pickedBack(
  picks: readonly PickRead[],
  modes: readonly { id: string; effort?: { values: readonly string[] } | null }[],
  base: PickBase | null = null,
  effortListed = false,
): { moved: { mode: string; parts: ("model" | "effort")[] }[]; switched: boolean; unchecked: string[] } {
  const moved: { mode: string; parts: ("model" | "effort")[] }[] = [];
  const unchecked: string[] = [];
  for (const mode of modes) {
    const values = new Set((mode.effort?.values ?? []).map((v) => v.toLowerCase()));
    // Card w3d: where the effort is a list inside the picker (gemini's "Thinking level"), a pick read without that list
    // open (none of the mode's effort values among its shown checked items) is not a read of the mode's picker.
    const read = (p: PickRead | undefined) => !!p && (!effortListed || values.size === 0 || p.checked.some((c) => values.has(c.toLowerCase())));
    const mine = picks.filter((p) => p.mode === mode.id && read(p));
    // Card w3c: against an earlier session's first pick where one is given (a retry, our own put-back), else its own.
    const earlier = read(base?.modes[mode.id]) ? base!.modes[mode.id] : undefined;
    const first = earlier ?? mine[0];
    if (!first || mine.length < (earlier ? 1 : 2)) {
      unchecked.push(mode.id);
      continue;
    }
    const split = (p: PickRead) => ({ model: p.checked.filter((c) => !values.has(c.toLowerCase())).sort().join("|"), effort: JSON.stringify([p.checked.filter((c) => values.has(c.toLowerCase())).sort(), p.slider]) });
    const [a, b] = [split(first), split(mine.at(-1)!)];
    const parts: ("model" | "effort")[] = [...(a.model !== b.model ? ["model" as const] : []), ...(a.effort !== b.effort ? ["effort" as const] : [])];
    if (parts.length) moved.push({ mode: mode.id, parts });
  }
  const startSwitch = base ? base.switch : (picks[0]?.switch ?? null);
  const last = picks.at(-1);
  const switched = !!last && (base !== null || picks[0] !== last) && Array.isArray(startSwitch) && Array.isArray(last.switch) && JSON.stringify(startSwitch) !== JSON.stringify(last.switch);
  return { moved, switched, unchecked };
}

/**
 * Card G6: what a refusal for unread pickers says of them, as counts: each mode's pick reads and, where the effort is a list inside the picker, how many of
 * them showed one of the mode's effort values (" (chat: 2 picks, 0 with a thinking level)"); empty where none is unread. Never the page's words.
 */
export function unreadPickWords(
  driver: { picker?: { effortSub?: string } | null },
  unread: readonly string[],
  picks: readonly PickRead[],
  modes: readonly { id: string; effort?: { values: readonly string[] } | null }[],
): string {
  if (!unread.length) return "";
  const parts = unread.map((id) => {
    const mine = picks.filter((p) => p.mode === id);
    const values = new Set((modes.find((m) => m.id === id)?.effort?.values ?? []).map((v) => v.toLowerCase()));
    const listed = !!driver.picker?.effortSub && values.size > 0;
    return `${id}: ${mine.length} pick${mine.length === 1 ? "" : "s"}${listed ? `, ${mine.filter((p) => p.checked.some((c) => values.has(c.toLowerCase()))).length} with a thinking level` : ""}`;
  });
  return ` (${parts.join("; ")})`;
}

/** Card w3c: the page as a reading's first session found it, by our pick code: each mode's first pick, and the first switch. */
export type PickBase = { modes: Record<string, PickRead>; switch: string[] | null };

export function pickBase(picks: readonly PickRead[]): PickBase | null {
  if (!picks.length) return null;
  const modes: Record<string, PickRead> = {};
  for (const p of picks) if (!modes[p.mode]) modes[p.mode] = p;
  return { modes, switch: picks[0]!.switch ?? null };
}

/** Card w3c: a pick as words for the driver and the owner's row: its checked items and its slider's stop. */
export function pickWords(p: PickRead): string {
  return `${p.checked.map((c) => `"${c}"`).join(", ") || "nothing"} checked${p.slider ? `, its effort slider at stop ${p.slider[0]} of ${p.slider[1]}` : ""}`;
}

/** Card w3c: what a retry, or our own put-back session, is told: each mode back to the earlier first picks, then the switch. */
export function putBackFirst(site: SeatSite, base: PickBase): string {
  const label = (id: string) => readModes(site).find((m) => m.id === id)?.label ?? id;
  const each = Object.entries(base.modes).map(([id, p]) => `in ${label(id)}, the model picker with ${pickWords(p)}`);
  return `An earlier reading of this page stopped part way, and may have left a mode's picker or the mode switch moved. Before anything else, put each mode back to how our code read it before that reading changed anything: ${each.join("; ")}${base.switch?.length ? `; and the mode switch on "${base.switch.join(", ")}"` : ""}. Choose each model and set each effort as its own step; run each mode's pick code once its picker is back. Then read the page as the steps say, from that state, and leave it so.`;
}

/** Card s8: whether the reading reports a step it could not do in this mode (the mode's id or label, as `couldNotWords` reads it). */
export function couldNotIn(site: SeatSite, couldNot: unknown, mode: string): boolean {
  if (!Array.isArray(couldNot)) return false;
  const modes = readModes(site);
  return couldNot.some((entry) => {
    const word = entry && typeof entry === "object" && typeof (entry as { mode?: unknown }).mode === "string" ? (entry as { mode: string }).mode.trim().toLowerCase() : null;
    return word !== null && modes.find((m) => m.id === word || m.label.toLowerCase() === word)?.id === mode;
  });
}

/**
 * Card n4: the steps the reading's codes could not do, by step and mode, for `seat.read`: counts only, never the model's
 * words; an entry that is not a step 1 to 5 with a null or a mode of the site's (by its id or label) is dropped and
 * counted.
 */
export function couldNotWords(site: SeatSite, couldNot: unknown): string {
  if (!Array.isArray(couldNot) || couldNot.length === 0) return "";
  const modes = readModes(site);
  const counts = new Map<string, number>();
  let dropped = 0;
  for (const entry of couldNot) {
    const e = entry && typeof entry === "object" ? (entry as { step?: unknown; mode?: unknown }) : null;
    const step = e && Number.isInteger(e.step) && (e.step as number) >= 1 && (e.step as number) <= 5 ? (e.step as number) : null;
    const word = e && typeof e.mode === "string" ? e.mode.trim().toLowerCase() : null;
    const mode = word === null ? null : (modes.find((m) => m.id === word || m.label.toLowerCase() === word)?.id ?? undefined);
    if (step === null || mode === undefined || (e!.mode !== null && e!.mode !== undefined && typeof e!.mode !== "string")) {
      dropped++;
      continue;
    }
    const key = `step ${step}${mode ? ` in ${mode}` : ""}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const said = [...counts].map(([k, n]) => `${k} ×${n}`).join(", ");
  return `; couldNot: ${said || "none kept"}${dropped ? `; ${dropped} couldNot entr${dropped === 1 ? "y" : "ies"} dropped` : ""}`;
}

/**
 * Card (c2-claude, plan 792d08e): the tools a new chat starts with on, by the menu code's own reading of each item's
 * checked state rather than the reading model's account, where the menu results are whole (one holds the site's
 * `complete` label) and the site has one short mode, so the menu is that mode's. Memory is never a tool. Null where it
 * cannot be told; the model's `toolsOn` then stands. Measured on claude.ai, 16:25Z, 12 November: "Claude in Chrome" a
 * menuitemcheckbox with aria-checked "true" in the submenu (then "Connectors", "Plugins" since card n1, 23 November);
 * Research false; Memory true. Card n1: a menu read still filling (`steady` not true) is not whole either; card n2: nor
 * one with a run that saw no visible item.
 */
export function codedToolsOn(site: SeatSite, menus: readonly { items: readonly (readonly [string | null, string | null, string, string])[]; steady?: boolean }[], oneMode = false): ToolKind[] | null {
  return codedToolsRead(site, menus, oneMode)?.kinds ?? null;
}

/**
 * Card CN1: `codedToolsOn` with the labels of the connector rows found on (kinds `connector` or `browser`, the daemon's switched kinds and the tolerated rows
 * aside), for a refusal that says which. The labels are page text: they go only through `connectorNames`' comparison with the site's table.
 */
export function codedToolsRead(site: SeatSite, menus: readonly { items: readonly (readonly [string | null, string | null, string, string])[]; steady?: boolean }[], oneMode = false): { kinds: ToolKind[]; connectors: string[] } | null {
  const d = SITE_DRIVERS[site];
  // Untagged menu reads are one short mode's only where the site has one; card t1b: tagged ones (w3d) are their mode's.
  if (!oneMode && SITE_RULES[site].modes.filter((m) => !m.long).length !== 1) return null;
  const complete = d.tools.complete;
  if (!complete || !menus.some((m) => m.items.some(([, , label]) => complete.test(label)))) return null;
  if (!menus.every((m) => m.steady === true)) return null;
  // Card n2: a run that saw no visible item read nothing of the menu it was run in.
  if (menus.some((m) => m.items.length === 0)) return null;
  // Card MT1: nor one whose menu showed the submenu this site has on some visits, and whose list no run read.
  const more = moreOf(d.tools, menus.map((m) => m.items));
  if (more.shown && !more.read) return null;
  const kinds = new Set<ToolKind>();
  const connectors: string[] = [];
  for (const m of menus) {
    for (const [role, state, label] of m.items) {
      // Only an on/off item is a tool's state (plan 85ddc87): a picker's checked choice (menuitemradio, option) is a
      // selection, and claude.ai's model picker's had fallen to `connector`.
      if (role !== "menuitemcheckbox" && role !== "switch") continue;
      if (state !== "true" || (d.tools.memory && d.tools.memory.test(label.trim()))) continue;
      // Card C3: a row the site tolerates by name is no tool on that refuses.
      if ((d.tools.tolerated ?? []).includes(label.trim())) continue;
      const listed = SITE_RULES[site].tools[label.trim()]?.does;
      const kind = listed ?? d.tools.kinds.find(([pattern]) => pattern.test(label))?.[1] ?? d.tools.unmatched;
      kinds.add(kind);
      if ((kind === "connector" || kind === "browser") && !(SITE_RULES[site].switches ?? []).includes(kind) && !connectors.includes(label.trim())) connectors.push(label.trim());
    }
  }
  return { kinds: [...kinds], connectors };
}

export interface SeatReaderDeps {
  /** Card V4: true while a site's account is another node's to use; it is not read then, unless by hand on this machine. Absent, never. */
  elsewhere?: (site: SeatSite) => boolean;
  /** Card k5: before a site's reading, a switch an earlier turn left off there is put back. */
  beforeReading?: (site: SeatSite) => Promise<unknown>;
  /** Card w3-reading-twice: this site's seat waits to be handed back to another machine, so a reading that would run once more does not: only our put-back follows. */
  leaving?: (site: SeatSite) => boolean;
  /** Card w3-reading-twice: a reading and its put-back are work a restart waits for (restart-safety); returns what ends it. */
  hold?: (label: string) => () => void;
  /** The driver ran a reading through (card h2): its state, if any, clears. */
  driverOk?: () => void;
  /**
   * The driver's own error result ended a reading (plan 0f0eabd): its text, read as a turn reads it, setting the same
   * state; the refusal found, or null when the text is not one.
   */
  driverSaid?: (text: string) => { why: "signed_out" | "allowance"; until?: string } | null;
  store: Store;
  /** The seats block; null when the file has none. */
  config: () => SeatsConfig | null;
  /** The browse runner's run, one call at a time; null when browse is not configured. */
  browse: (request: BrowseRequest) => Promise<BrowseOutcome> | null;
  /** True while a make runs: its browse leg holds the owner's Chrome. */
  makeRunning: () => boolean;
  record: (event: { level: EventLevel; type: string; msg: string }) => void;
  now?: () => Date;
  /** The OpenRouter table's file, read at each reading; injected in tests. */
  readTable?: (path: string) => string;
  /** Card QT1: the rows a reading names and no table keeps (their words), or none (null): standing on the dashboard until they are back or 14 days have passed. */
  noteRows?: (scope: string, words: string | null) => void;
  /** A reading not stored (its row), or one that agreed (null). */
  noteReading?: (site: SeatSite, why: string | null) => void;
  /** Card SO1: what a reading says of whether the account is signed in (a sign-in page met, or a good reading); nothing for any other end. */
  sawSignIn?: (site: SeatSite, sight: Sight) => void;
  /** A catalog stored: the bridge writes it to bloomwinnow (card t1, commit 3). */
  onStored?: (stored: StoredSeatCatalog) => void;
  /** Card w3c: the owner's restore row for a site a reading left moved (null clears it), as a turn's close raises it. */
  noteRestore?: (site: SeatSite, left: { found: string; left: string; words?: string } | null) => void;
  /** Card c1: a scheduled reading's outcomes, site by site, for the daily test turn. */
  afterScheduled?: (outcomes: readonly ReadOutcome[]) => void;
  /** The page code's name for a reading (card b1): random by default; fixed in tests. */
  snippetName?: () => string;
}

export type ReadOutcome =
  | { site: SeatSite; ok: true; catalog: StoredSeatCatalog }
  | { site: SeatSite; ok: false; why: string };

/** A reading's refusal before it starts: why the readings cannot run now; null when they can. */
export type ReadRefusal = "not_configured" | "make_running" | "reading" | "elsewhere";

export class SeatReader {
  readonly #deps: SeatReaderDeps;
  #running: Promise<ReadOutcome[]> | null = null;
  #reading: SeatSite | null = null;
  readonly #ended = new Map<SeatSite, number>();
  /** The local slot (YYYY-MM-DD) each site was last tried for by the schedule, so a failed reading waits for the next. */
  readonly #tried = new Map<SeatSite, string>();

  constructor(deps: SeatReaderDeps) {
    this.#deps = deps;
  }

  get busy(): boolean {
    return this.#running !== null;
  }

  /** The site whose page a reading is on now, until it has put the page back: the seat is in use here, so it is not handed to another machine. */
  get reading(): SeatSite | null {
    return this.#reading;
  }

  /** When this site's last reading here ended, its put-back included; null before one has. */
  endedAt(site: SeatSite): number | null {
    return this.#ended.get(site) ?? null;
  }

  /** Why readings cannot start now, or null. */
  refusal(): ReadRefusal | null {
    if (!this.#deps.config()) return "not_configured";
    if (this.#deps.makeRunning()) return "make_running";
    if (this.#running) return "reading";
    return null;
  }

  /** Read these sites, one after another; refused as a whole when it cannot start. `byHand` (card V4): asked for on this machine by hand. */
  start(sites: readonly SeatSite[] = SEAT_SITES, byHand = false): { refused: ReadRefusal } | { started: Promise<ReadOutcome[]> } {
    const refused = this.refusal();
    if (refused) return { refused };
    const elsewhere = (site: SeatSite): boolean => !byHand && this.#deps.elsewhere?.(site) === true;
    if (sites.length > 0 && sites.every(elsewhere)) return { refused: "elsewhere" };
    const run = (async () => {
      const out: ReadOutcome[] = [];
      try {
        for (const site of sites) {
          if (this.#deps.makeRunning()) {
            out.push({ site, ok: false, why: "a make started; the reading waits for the next slot" });
            continue;
          }
          // Card V4: asked again for each site, just before its page is opened.
          if (elsewhere(site)) {
            out.push({ site, ok: false, why: "another machine uses this site now" });
            continue;
          }
          out.push(await this.read(site).catch((error: Error) => this.#failed(site, `the reading broke: ${error.message}`)));
        }
      } finally {
        this.#running = null;
      }
      return out;
    })();
    this.#running = run;
    return { started: run };
  }

  /** One site's reading: the browse call, the catalog, the check; stored when the reading reached the site's home. */
  async read(site: SeatSite): Promise<ReadOutcome> {
    const seen: { sight: Sight | null | undefined } = { sight: undefined };
    this.#reading = site;
    const done = this.#deps.hold?.(`seat reading ${site}`);
    const out = await this.#read(site, seen).finally(() => {
      this.#reading = null;
      this.#ended.set(site, Date.now());
      done?.();
    });
    // Card SO1: a stored reading is good unless it said otherwise (Gemini's); one that failed says something only if it met the sign-in page.
    const sight = out.ok ? (seen.sight === undefined ? "good" : seen.sight) : seen.sight;
    if (sight) this.#deps.sawSignIn?.(site, sight);
    return out;
  }

  async #read(site: SeatSite, seen: { sight: Sight | null | undefined }): Promise<ReadOutcome> {
    const config = this.#deps.config();
    if (!config) return { site, ok: false, why: "seats is not configured" };
    const now = this.#deps.now ?? (() => new Date());
    // A reading that ends on a refused code runs once more in a fresh session (card F8, plan of 12 November): told an
    // earlier one may have left a switch or slider moved; the stored catalog's guards still decide what is kept.
    await this.#deps.beforeReading?.(site);
    let once = await this.#once(site, false);
    if (once === null) return this.#failed(site, "browse is not configured");
    const first = once;
    // Card G1c: the product the page is to be left on, judged from the first session's first read against the debt (`productHomeOf`); a retry
    // is told it, never left to read it from the page the first session left.
    const home = this.#productHome(site, first.products);
    let again = false;
    // Card w3c: the first session's first pick of each mode (and its mode switch) is the page as found, whatever ends it.
    const base = pickBase(once.picks);
    const refusedCode = !once.outcome.ok && /^snippet: /.test(once.outcome.failure ?? "");
    if (refusedCode && this.#deps.leaving?.(site)) {
      this.#deps.record({ level: "info", type: "seat.read_not_retried", msg: `${site}: ${once.outcome.failure}; not read once more, since the seat waits to be handed back` });
    } else if (refusedCode) {
      this.#deps.record({ level: "info", type: "seat.read_retried", msg: `${site}: ${once.outcome.failure}; read once more in a fresh session${base ? ", which puts each mode back first" : ""}` });
      again = true;
      once = (await this.#once(site, true, base, home))!;
    }
    const { outcome, modes } = once;
    let check = once.check;
    // Card G1c: the product reads of both sessions, in order; the page as found is the debt's, never the retry's first read.
    const products = [...first.products, ...(once === first ? [] : once.products)];
    if (outcome.ok) this.#restoreRow(site, undefined, home, products);
    if (!outcome.ok) {
      // Card w3c: a reading that ended early after its first pick, with no retry or a retry that ended too: our own
      // put-back drives each mode back to the first picks, judged by our code, else the owner's restore row.
      this.#restoreRow(site, base ? await this.#putBack(site, base, home, products) : undefined, home, products);
      // Plan 0f0eabd: a call that ended on the CLI's own error result (its failure says so, not a rule broken or the
      // time limit) carries the CLI's words as its answer; a driver refusal there sets the state a turn would.
      const cli = typeof outcome.answer === "string" && /^(?:the call failed|claude exited)\b/.test(outcome.failure ?? "") ? outcome.answer : null;
      const refused = cli === null ? null : (this.#deps.driverSaid?.(cli) ?? null);
      const why = outcome.failure ?? "the reading did not answer";
      return this.#failed(site, refused ? `${why}; the driver CLI said ${JSON.stringify(cli!.slice(0, 300))}` : why);
    }
    // Card h2: the driver ran a whole reading, so it can run: a signed-out or waiting state clears.
    this.#deps.driverOk?.();
    const reading = (typeof outcome.answer === "string" ? safeJson(outcome.answer) : outcome.answer) as Reading | null;
    if (!reading || typeof reading !== "object") return this.#failed(site, "the reading's answer was not a reading");
    const readAt = now().toISOString();
    // The tools on as the menu code read them, where it can be told (card c2-claude).
    // Each short mode's tools by our code (plan 85ddc87): card t1b, from that mode's own tagged reads (w3d), else, on a
    // site with one short mode, from the untagged menu reads; a long mode keeps its own account.
    if (Array.isArray(reading.modes))
      for (const m of reading.modes) {
        const t = SITE_RULES[site].modes.find((a) => !a.long && Array.isArray(m.via) && viaMatches(a, m.via as string[]));
        if (!t) continue;
        const tagged = once.tools.filter((r) => r.mode === t.id);
        const coded = tagged.length ? codedToolsRead(site, tagged, true) : codedToolsRead(site, once.menus);
        if (coded) {
          m.toolsOn = coded.kinds;
          m.toolsOnLabels = coded.connectors;
        }
      }
    const file = openRouterFile(config, this.#deps.record, this.#deps.readTable);
    const made = catalogFrom(reading, readAt, { openrouter: file.rows, noRow: file.noRow, levels: levelTable(config), prior: this.#deps.store.seatCatalog(site)?.catalog ?? null });
    if (!made) {
      if (atSignIn(reading.reached)) seen.sight = "signed_out";
      return this.#failed(site, `the reading did not reach ${site}'s home (${String(reading.reached)})`);
    }
    if (made.catalog.site !== site) return this.#failed(site, `the reading was of ${made.catalog.site}, not ${site}`);
    // Card SO1: it reached the home: signed in, whatever is then said of its list (refused as worse). Gemini's own rule below.
    seen.sight = "good";
    // Card or1: a label the site shows with no row of either kind and not in `noRow`, said the day it is read. Labels
    // are product words, taken by the site's model pattern; nothing else goes in.
    const unmatched = made.catalog.modes.filter((m) => m.unmatched?.length).map((m) => `${m.id}: ${m.unmatched!.join(", ")}`);
    if (unmatched.length) this.#deps.record({ level: "warn", type: "seat.unmatched", msg: `${site} shows labels with no OpenRouter row and none in the file's noRow: ${unmatched.join("; ")}` });
    // Card QT1: what is gone from the readings of the last 14 days, or looks like a model and is not read, said once; the roster is the next reading's memory.
    const at = new Date(readAt);
    const history: PastRoster[] = this.#deps.store.eventsOfType("seat.rows", { since: rowsSince(at), like: `${site}: rows %` }).flatMap((e) => {
      const doc = parseRows(site, e.msg);
      return doc ? [{ at: e.at, doc }] : [];
    });
    const judged = judgeRows(site, made.catalog, made.droppedRows, history, at);
    this.#deps.record({ level: "info", type: "seat.rows", msg: rowsEvent(site, judged.doc) });
    if (judged.fresh.length > 0) this.#deps.record({ level: "warn", type: "seat.rows_lost", msg: rowsWarning(site, judged.fresh) });
    this.#deps.noteRows?.(site, rowsStanding(site, judged.doc));
    check = withModes(check, modes);
    const stored: StoredSeatCatalog = { site, readAt, catalog: made.catalog, dropped: made.dropped, check };
    // A reading must not make the catalog worse silently (card c1): one that dropped a mode, or lacks a mode the
    // stored catalog holds, is kept beside it as refused, with a row, and the stored catalog stays.
    const prior = this.#deps.store.seatCatalog(site);
    // Card SO1: Gemini signed out still answers, without `task`; it says so only with the button seen.
    if (site === "gemini.google.com") seen.sight = geminiSight(prior?.catalog ?? null, made.catalog, reading);
    // After a retry (card F8): the modes whose selected model differs from the stored catalog's, by id, said.
    const unlike = again && prior ? made.catalog.modes.filter((m) => selectedOf(m) !== selectedOf(prior.catalog.modes.find((p) => p.id === m.id))).map((m) => m.id) : [];
    return this.#keep(site, reading, made, stored, check, prior, again, unlike, once.picks, again ? base : null, once.tools, once.stops);
  }

  /** One reading's browse call, its check results gathered; null when browsing is not configured. */
  async #once(site: SeatSite, again: boolean, base: PickBase | null = null, home: string | null = null): Promise<{ outcome: Awaited<NonNullable<ReturnType<SeatReaderDeps["browse"]>>>; check: SeatCheck | null; modes: Record<string, ModeCheck>; menus: { items: [string | null, string | null, string, string][]; steady?: boolean }[]; picks: Extract<ReturnType<typeof parseSnippet>, { seat: "pick" }>[]; tools: ToolsRead[]; stops: StopRead[]; products: (string | null)[] } | null> {
    const name = (this.#deps.snippetName ?? pageCodeName)();
    const snippets = readingSnippets(site, name);
    let check: SeatCheck | null = null;
    const modes: Record<string, ModeCheck> = {};
    const menus: { items: [string | null, string | null, string, string][]; steady?: boolean }[] = [];
    // Card w3d: the tools menu as our tools code read it, mode by mode (each also a menu read for codedToolsOn).
    const tools: ToolsRead[] = [];
    // Card w3: each mode's picker as our code read it, in order.
    const picks: Extract<ReturnType<typeof parseSnippet>, { seat: "pick" }>[] = [];
    // Card st2: each slider stop as our stop code read it, in order.
    const stops: StopRead[] = [];
    // Card G1: the site's product as our product code read it, in order (as found, then as left).
    const products: (string | null)[] = [];
    const running = this.#deps.browse({
      // Card w3c: a retry after an early end puts each mode back first, to the earlier session's first picks.
      prompt: readingPrompt(site, name, home) + (again ? `\n${base ? putBackFirst(site, base) : READ_AGAIN}` : ""),
      effort: 2,
      schema: READING_SCHEMA as unknown as Record<string, unknown>,
      hosts: [site],
      maxSteps: READING_STEPS,
      // Card s1: the reading reads the page by its own code only.
      disallow: PAGE_READS,
      timeoutMs: READING_TIMEOUT_MS,
      rules: {
        snippets: {
          allowed: () => new Set(snippets.named.map(([, code]) => code)),
          named: () => snippets.named,
          onResult: (_code, text, failed) => {
            const result = failed ? null : parseSnippet(text);
            if (result?.seat === "menu") menus.push(result);
            if (result?.seat === "tools" && typeof result.mode === "string" && Array.isArray(result.items)) {
              menus.push(result);
              tools.push(result);
            }
            if (result?.seat === "pick" && typeof result.mode === "string") picks.push(result);
            if (result?.seat === "stop" && typeof result.mode === "string") stops.push({ ...result, of: picks.filter((p) => p.mode === result.mode).at(-1)?.checked ?? [] });
            if (result?.seat === "product") products.push(typeof result.product === "string" ? result.product : null);
            if (result?.seat !== "check") return;
            if (typeof result.mode === "string") modes[result.mode] = { box: !!result.box, send: !!result.send, modelButton: !!result.modelButton };
            else check = { box: result.box, send: result.send, modelButton: result.modelButton, temporaryOn: result.temporaryOn };
          },
        },
      },
    });
    if (!running) return null;
    const outcome = await running;
    return { outcome, check, modes, menus, picks, tools, stops, products };
  }

  /** The reading stored, or kept beside the stored catalog as refused (card c1), and said. */
  #keep(site: SeatSite, reading: Reading, made: NonNullable<ReturnType<typeof catalogFrom>>, stored: StoredSeatCatalog, check: SeatCheck | null, prior: StoredSeatCatalog | null, again: boolean, unlike: string[], picks: readonly PickRead[] = [], base: PickBase | null = null, tools: readonly ToolsRead[] = [], stops: readonly StopRead[] = []): ReadOutcome {
    const readAt = stored.readAt;
    const retried = again ? `; read once more after a refused code${unlike.length ? `, finding ${unlike.join(", ")} unlike the stored catalog` : ""}` : "";
    // A reading that did not put the page back (card s4's found against current) is refused too, prior or not.
    const moved = notPutBack(reading);
    // Card w3: and by our code: a mode whose picker our pick code read otherwise at the end than as found.
    const ours = pickedBack(picks, made.catalog.modes, base, !!SITE_DRIVERS[site].picker?.effortSub);
    const ourWords = [...ours.moved.map((m) => `${m.mode}'s ${m.parts.join(" and ")}`), ...(ours.switched ? ["the mode switch"] : [])];
    // Card w3d: and a tool's on/off state, read by our tools code at a mode's start and end; the mode named, no label.
    const toolsBy = toolsMoved(tools, made.catalog.modes.map((m) => m.id));
    // Card au-b (6, audit finding 12): a mode whose effort stops the reading named do not count the slider our pick
    // code read (max + 1), so a turn's slider index would name the wrong stop.
    const stopsOff = made.catalog.modes.filter((m) => {
      const slider = picks.find((p) => p.mode === m.id && p.slider)?.slider;
      // Card st2b: not where our stop code read the mode's stops whole; our names stand for them then.
      const whole = stopsRead(stops, m.id);
      if (whole && !whole.missing.length) return false;
      return !!slider && (m.effort?.values.length ?? 0) > 0 && m.effort!.values.length !== slider[1] + 1;
    }).map((m) => m.id);
    // Card st2 (st1's measure: the reading's Work stops were names the page does not use), and st2b (worker three's
    // review: a reading model naming the stops its own way would be refused on every reading, the invented catalog
    // standing for good): where our stop code read a mode's stops whole, our names are its values and its kind "ladder",
    // whatever the reading said, each stop's own line its note; the reading's own list decides nothing and is said in
    // the event where it differs. Only a stop our code did not read whole refuses the reading.
    const stopsSaid: string[] = [];
    // Card st2j: the models a button line may be shown as in the event: the mode's in this reading and the prior's.
    const knownModels = (mode: string) => new Set([...(made.catalog.modes.find((m) => m.id === mode)?.models ?? []), ...(prior?.catalog.modes.find((m) => m.id === mode)?.models ?? [])].map((x) => x.label));
    const stopsBy = made.catalog.modes.flatMap((m) => {
      const ours = stopsRead(stops, m.id);
      const ruled = SITE_RULES[site].modes.find((r) => r.id === m.id)?.effortModels?.length ?? 0;
      const before = prior?.catalog.modes.find((p) => p.id === m.id) ?? null;
      // Card st2j (worker three's rv8a): a router-only mode whose stops our code did not read keeps the prior catalog's
      // effort (none with no prior), never the reading model's: its names and their order are unverified there.
      if (!ours && ruled) {
        if (m.effort || before?.effort) stopsSaid.push(`in ${m.id} our code read no stop, so ${before?.effort ? "the effort read before stands" : "no effort is kept"}`);
        m.effort = before?.effort ? { ...before.effort } : null;
        return [];
      }
      // Card s8 (9 December, 09:17Z: chatgpt.com's chat step failed, its stops read none, and the stored chat effort went with
      // it, so levels 1 to 3 were refused): a mode that has no effort in this reading and none read by our code keeps the
      // prior catalog's, said, where the reading reports a step it could not do in that mode. An effort the reading itself
      // named stands. A reading that read the mode cleanly and found no stops leaves none: a control gone from the page is
      // shown by the owner's levels failing (the manager's amendment, 9 December, 18:50Z re-read).
      if (!ours) {
        if (!m.effort && before?.effort && couldNotIn(site, reading.couldNot, m.id)) {
          stopsSaid.push(`in ${m.id} our code read no stop and the reading named no effort, and the reading could not do a step there, so the effort read before stands`);
          m.effort = { ...before.effort };
        }
        return [];
      }
      // Card CR1: another model's stops are never the router's. The effort read before stands; with none before, nothing is stored.
      const routers = routersOf(site, m.id);
      if (routers.length > 0 && !stopsOf(stops, m.id, routers)) {
        const other = [...new Set(stops.filter((r) => r.mode === m.id && r.slider).flatMap((r) => r.of ?? []))].filter((label) => !routers.includes(label) && knownModels(m.id).has(label));
        const whose = `in ${m.id} our code did not read "${routers.join('" or "')}" chosen at each stop of the slider${other.length ? ` (it read ${other.join(", ")})` : ""}, so the stops may be another model's`;
        if (!before?.effort) return [whose];
        stopsSaid.push(`${whose}, and the effort read before stands`);
        m.effort = { ...before.effort };
        return [];
      }
      if (ours.missing.length) return [`in ${m.id} our code did not read stop(s) ${ours.missing.map((i) => i + 1).join(", ")} of its slider whole`];
      // Card st2c (worker three's rv6): our own read's stop count against the slider our pick code read; a ladder only
      // where each name is a model of this mode's picker and one or two effort words (catalogFrom's pattern), else an
      // effort scale of our names (Chat's button shows the effort alone).
      // Card CR1: on a router's ladder, the slider of a pick that read the router: the model found may have another count.
      const slider = picks.find((p) => p.mode === m.id && p.slider && (routers.length === 0 || p.checked.some((label) => routers.includes(label))))?.slider;
      if (slider && slider[1] + 1 !== ours.names.length) return [`in ${m.id} the slider our pick code read has ${slider[1] + 1} stop(s), not the ${ours.names.length} our stop code read`];
      const rule = SITE_RULES[site].modes.find((r) => r.id === m.id);
      const theirs = m.effort?.values ?? [];
      const lines = (names: readonly string[]) => Object.fromEntries(names.map((n, i) => [n, ours.lines[i]!]).filter(([, l]) => l));
      if (!ruled) {
        // Card st2e (the manager's ruling, superseding the Chat half of st2d): a mode whose rule does not give its effort
        // to a router (Chat) is never a ladder and never refuses the reading. Each of our names' trailing effort words
        // ("Medium", "6.2 Medium" and "GPT-6.2 Medium" all give "Medium") are its values where every name gives one and
        // they are distinct; else the prior catalog's effort stands for the mode (none with no prior), said and counted.
        const words = ours.names.map(effortTail);
        const whole = words.every((w): w is string => w !== null) && new Set(words.map((w) => normWords(w!))).size === words.length;
        if (whole) {
          if (m.effort?.kind !== "effort" || theirs.length !== words.length || theirs.some((v, i) => normWords(v) !== normWords(words[i]!))) stopsSaid.push(`in ${m.id} it named ${theirs.length} stop(s) (${theirs.join("; ") || "none"}) of ${m.effort?.kind ?? "no"} kind`);
          m.effort = { label: m.effort?.label ?? null, kind: "effort", values: words as string[], positions: null, notes: lines(words as string[]), ...(m.effort?.models ? { models: [...m.effort.models] } : {}) };
        } else {
          stopsSaid.push(`in ${m.id} our code's stop names (${ours.names.join("; ")}) give no effort value each, so ${before?.effort ? "the effort read before stands" : "no effort is kept"}`);
          m.effort = before?.effort ? { ...before.effort } : null;
        }
        return [];
      }
      // Card st2e (worker three's P): the picker's models are this reading's, the prior catalog's for the mode and (our
      // pick code reads checked items only) no more: a reading that misses or misspells one keeps the stops it names.
      const named = new Set([...m.models, ...(before?.models ?? [])].filter((x) => x.names !== null).map((x) => x.label));
      // Card st2j (worker three's rv8a): each stop's name the longest model prefix and exactly one effort word (or "Extra"
      // and one), anything after it dropped; no model prefix or no effort word, no stop.
      // Card st2k: by the one function a turn's shut-button check takes too, over the same lines.
      const names = ours.btns.map((b, i) => buttonStop(b, named, i === 0));
      // Card st2d (worker three's rv7b): a ladder read off the wrong page refuses the mode, the prior catalog standing:
      // two stops of the same name (a button read before it updated), or a name that is no stop of the mode's picker
      // models (effort words alone, a half-drawn button, Chat's stops filed under Work). The count is above.
      const strays = ours.names.filter((_, i) => names[i] === null);
      if (strays.length) return [`in ${m.id} our code read ${strays.map((n) => `"${n}"`).join(", ")}, no stop of its picker's models`];
      const clean = names as string[];
      const twice = clean.filter((n, i) => clean.findIndex((o) => normWords(o) === normWords(n)) !== i);
      if (twice.length) return [`in ${m.id} our code read the stop name${twice.length > 1 ? "s" : ""} ${[...new Set(twice)].map((n) => `"${n}"`).join(", ")} twice, so a stop was read before its button changed`];
      if (m.effort?.kind !== "ladder" || theirs.length !== clean.length || theirs.some((v, i) => normWords(v) !== normWords(clean[i]!))) stopsSaid.push(`in ${m.id} it named ${theirs.length} stop(s) (${theirs.join("; ") || "none"}) of ${m.effort?.kind ?? "no"} kind`);
      m.effort = { label: m.effort?.label ?? null, kind: "ladder", values: [...clean], positions: null, notes: lines(clean), ...(rule?.effortModels?.length ? { models: [...rule.effortModels] } : {}) };
      return [];
    });
    // Card st2i: the catalog's own levels made again against our names, once they replace the reading's, so the stored
    // row never holds a level its values do not (16:50Z: levels 1 to 5 beside Work's values that held neither 4 nor 5).
    if (!stopsBy.length && stops.length) {
      const config = this.#deps.config();
      if (config) {
        made.catalog.levels = {};
        for (const [key, choice] of Object.entries(levelTable(config)[site] ?? {})) if (choice && levelHolds(made.catalog, choice)) made.catalog.levels[Number(key) as Level] = { ...choice };
      }
    }
    // Card w3c: a mode whose picker the reading read (it lists the mode's models) and our code did not read before and
    // after is a refusal: "not read" never passes for "put back" in an unattended daily reading.
    const unread = ours.unchecked.filter((id) => (made.catalog.modes.find((m) => m.id === id)?.models.length ?? 0) > 0);
    // Card G6 (the reading of 15 December, 18:19Z, refused with no hint of which read was wanting): how many of each mode's pick reads there were
    // and, where the effort is a list in the picker, how many showed one of the mode's effort values. Counts, never the page's words.
    const unreadCounts = unreadPickWords(SITE_DRIVERS[site], unread, picks, made.catalog.modes);
    // Card GM1: each dropped model or tool by its label and the check that dropped it (at most 12), so a row lost to a page's change is named.
    const dropRows = made.droppedRows.length ? `; rows dropped: ${made.droppedRows.slice(0, 12).map((d) => `${d.kind} "${d.label}" in ${d.mode} (${d.check}${d.word ? ` "${d.word}"` : ""})`).join(", ")}${made.droppedRows.length > 12 ? `, and ${made.droppedRows.length - 12} more` : ""}` : "";
    // Card w3b: a dropped mode's word and switch path, product words only, so a refusal says how the mode was read.
    const dropVia = made.droppedVia.length ? ` (${made.droppedVia.map((d) => `${d.mode} via [${d.via.join(", ")}]`).join("; ")})` : "";
    const worse =
      [
        worseThan(prior?.catalog ?? null, made.catalog, made.dropped, made.droppedRows),
        moved.length ? `it did not put back ${moved.join(", ")} as it found it` : null,
        ourWords.length ? `our code read ${ourWords.join(", ")} otherwise at the end than as found` : null,
        unread.length ? `our code did not read ${unread.join(", ")}'s picker both before and after its walk${unreadCounts}, so its put-back was not read` : null,
        toolsBy.moved.length ? `our code read a tool's state in ${toolsBy.moved.join(", ")} otherwise at the end than as found` : null,
        stopsOff.length ? `in ${stopsOff.join(", ")} the effort's stops it named do not count the slider's our code read` : null,
        ...stopsBy,
      ]
        .filter(Boolean)
        .join("; ")
        .replace(/(it dropped \d+ mode\(s\) the site's table does not hold)/, `$1${dropVia}`) || null;
    if ((moved.length || ourWords.length || unread.length || toolsBy.moved.length || stopsOff.length || stopsBy.length) && !prior) {
      this.#deps.noteReading?.(site, worse);
      this.#deps.record({ level: "warn", type: "seat.read_refused", msg: `${site}: ${worse}; nothing stored${stopLines(stops, knownModels)}` });
      return { site, ok: false, why: worse! };
    }
    if (worse && prior) {
      // Card G0: a reading that reached the site (it has a home) and found none of the stored catalog's modes keeps the stored models and
      // levels but marks each mode it lacks `not_drivable`, so the heartbeat and the catalog say the controls were not found, not that
      // all is as it was. A later good reading replaces the catalog, and so clears the marks; a turn's tools read leaves them.
      const held = new Set(SITE_RULES[site].modes.map((m) => m.id));
      const lacked = prior.catalog.modes.map((m) => m.id).filter((id) => held.has(id) && !made.catalog.modes.some((m) => m.id === id));
      const none = lacked.length > 0 && lacked.length === prior.catalog.modes.filter((m) => held.has(m.id)).length;
      if (none) {
        let marked: SeatCatalog = prior.catalog;
        for (const id of lacked) marked = withRefusing(marked, id, { kind: "not_drivable" });
        this.#deps.store.putSeatCatalog({ site, readAt, catalog: marked, dropped: made.dropped, check, ...(prior.taken ? { taken: prior.taken } : {}) });
        this.#deps.store.refuseSeatReading(site, { readAt, catalog: made.catalog, dropped: made.dropped, check, why: worse });
        this.#deps.onStored?.(this.#deps.store.seatCatalog(site) ?? { site, readAt, catalog: marked, dropped: made.dropped, check });
      } else this.#deps.store.refuseSeatReading(site, { readAt, catalog: made.catalog, dropped: made.dropped, check, why: worse });
      this.#deps.noteReading?.(site, worse);
      this.#deps.record({ level: "warn", type: "seat.read_refused", msg: `${site}: ${worse}; ${none ? `the models and levels read ${prior.readAt} stay, with ${lacked.join(", ")} marked not drivable` : `the catalog read ${prior.readAt} stays`}${stopLines(stops, knownModels)}` });
      return { site, ok: false, why: worse };
    }
    this.#deps.store.putSeatCatalog(stored);
    // Card n3: the turns' tools marks went with the catalog they were set on; the reading's own `refusing` stands.
    this.#deps.store.clearSeatToolMarks(site);
    this.#deps.noteReading?.(site, worse);
    this.#deps.onStored?.(stored);
    const finds = (["box", "send", "modelButton"] as const).filter((k) => !(stored.check?.[k] ?? false));
    this.#deps.record({
      level: finds.length ? "warn" : "info",
      type: "seat.read",
      msg:
        `${site}: ${made.catalog.modes.length} mode(s), ${made.catalog.modes.reduce((n, m) => n + m.models.length, 0)} model(s); ` +
        (stored.check ? (finds.length ? `selectors not found: ${finds.join(", ")}` : "selectors found") : "the check did not run") +
        modeWords(stored.check) +
        `; dropped ${Object.entries(made.dropped).filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`).join(", ") || "nothing"}${dropVia}${dropRows}` +
        couldNotWords(site, reading.couldNot) +
        (ours.unchecked.length ? `; no picker read by our code in ${ours.unchecked.join(", ")} (no models listed there)` : "") +
        (toolsBy.unread.length ? `; no tools state read twice by our code in ${toolsBy.unread.join(", ")}` : "") +
        // Card st2b: the stops kept are our code's; where the reading named others, said and counted.
        (stopsSaid.length ? `; stops as our code read them, not as the reading named them (${stopsSaid.length}): ${stopsSaid.join("; ")}` : "") +
        // Card st2e (the manager's ask): the model button's own lines at each stop, as our stop code read them with the
        // picker shut, mode by mode, in the order read; product words only, so the button's form is settled by measure.
        stopLines(stops, knownModels) +
        retried,
    });
    return { site, ok: true, catalog: stored };
  }

  /**
   * The sites whose daily reading is due at `at`: within SLOT_WINDOW_MS after today's slot, nothing read or tried since.
   * Only in that window, so a daemon that comes up later in the day, or a seats block written at noon, does not open
   * three sites in the owner's Chrome unasked: the first readings are on demand (POST /api/seats/read).
   */
  due(at: Date): SeatSite[] {
    const config = this.#deps.config();
    if (!config || config.scheduled_readings === false) return [];
    const slot = slotOf(config, at);
    if (at.getTime() < slot.at || at.getTime() >= slot.at + SLOT_WINDOW_MS) return [];
    // A reading stands for read_every_days (card rd1): read since the slot that many days back, less one, is fresh.
    const since = slot.at - (config.read_every_days - 1) * 86_400_000;
    return SEAT_SITES.filter((site) => {
      const stored = this.#deps.store.seatCatalog(site);
      const readSince = stored !== null && Date.parse(stored.readAt) >= since && !stored.taken?.differsAt;
      return !readSince && this.#tried.get(site) !== slot.day;
    });
  }

  /** The schedule's minute: start the due readings when nothing stops them. */
  tick(at = (this.#deps.now ?? (() => new Date()))()): void {
    const due = this.due(at);
    if (due.length === 0 || this.refusal()) return;
    const config = this.#deps.config()!;
    const day = slotOf(config, at).day;
    for (const site of due) this.#tried.set(site, day);
    const begun = this.start(due);
    // Card c1: a scheduled reading's outcomes (never an on-demand one's) go to the daily test.
    if ("started" in begun) void begun.started.then((out) => this.#deps.afterScheduled?.(out)).catch(() => undefined);
  }

  /**
   * Card w3c: our own put-back after a reading that ended early with no retry, or whose retry ended too: one session
   * opens the site's new chat, puts each mode's picker and the mode switch back to the first session's first picks,
   * and runs our pick code in each; judged by our code against those picks. Put back: said, the row cleared. Otherwise
   * (or not read): the owner's restore row, naming the site and the modes.
   */
  async #putBack(site: SeatSite, base: PickBase, home: string | null = null, products: (string | null)[] = []): Promise<{ found: string; left: string } | null | undefined> {
    const name = (this.#deps.snippetName ?? pageCodeName)();
    const snippets = readingSnippets(site, name);
    const picks: PickRead[] = [];
    const label = (id: string) => readModes(site).find((m) => m.id === id)?.label ?? id;
    // Card G1c: the product put back too where the reading left it otherwise than the page was found (our product code read it last).
    const p = SITE_DRIVERS[site].product;
    const productStep = !!p && !!snippets.product && home !== null && !(products.length > 1 && normWords(products.at(-1) ?? "") === normWords(home));
    const running = this.#deps.browse({
      prompt: [
        `Put ${site}'s model pickers back as an earlier reading found them, with Claude in Chrome. Send nothing, type nothing into the prompt box, open no past conversation, turn nothing else on or off.`,
        `1. Open ${SITE_DRIVERS[site].home} (a new chat). Wait until the page shows its prompt box (at most 10 seconds). Then call javascript_tool with exactly this code, which sets up the page's code: ${snippets.boot}`,
        `2. ${putBackFirst(site, base)} Each mode's pick code: ${Object.keys(base.modes).map((id) => `in ${label(id)}, ${snippets.pick(id)}`).join("; ")}. Run the pick code of the mode the switch is left on last.`,
        ...(productStep ? [`3. The site's product switch, the button labelled "Switch mode, current mode:", was left on another product than the page was found on: click it, choose "${home}" in the menu it opens, wait two seconds, and run this code, once, as the last code you run: ${snippets.product}`] : []),
        `${productStep ? "4" : "3"}. Close every tab in your tab group with tabs_close_mcp.`,
        "Use javascript_tool only for the code these steps give, each copied character for character; never write a code of your own. Answer in one line: DONE, or what stopped you.",
      ].join("\n"),
      effort: 2,
      hosts: [site],
      maxSteps: 60,
      disallow: PAGE_READS,
      timeoutMs: PUT_BACK_TIMEOUT_MS,
      rules: {
        snippets: {
          allowed: () => new Set([snippets.boot, ...(productStep ? [snippets.product!] : []), ...Object.keys(base.modes).map((id) => snippets.pick(id))]),
          named: () => [["boot", snippets.boot] as const, ...(productStep ? [["product", snippets.product!] as const] : []), ...Object.keys(base.modes).map((id) => [`pick in ${id}`, snippets.pick(id)] as const)],
          onResult: (_code, text, failed) => {
            const result = failed ? null : parseSnippet(text);
            if (result?.seat === "pick" && typeof result.mode === "string") picks.push(result);
            if (result?.seat === "product") products.push(typeof result.product === "string" ? result.product : null);
          },
        },
      },
    });
    if (!running) return undefined;
    await running.catch(() => null);
    const stored = this.#deps.store.seatCatalog(site);
    const modes = Object.keys(base.modes).map((id) => ({ id, effort: stored?.catalog.modes.find((m) => m.id === id)?.effort ?? null }));
    const judged = pickedBack(picks, modes, base, !!SITE_DRIVERS[site].picker?.effortSub);
    const left = [...judged.moved.map((m) => `${m.mode}'s ${m.parts.join(" and ")}`), ...(judged.switched ? ["the mode switch"] : []), ...judged.unchecked.map((id) => `${id} (not read)`)];
    if (!left.length) {
      this.#deps.record({ level: "info", type: "seat.read_put_back", msg: `${site}: a reading ended early; our own put-back read every mode back as the first session found it` });
      return null;
    }
    this.#deps.record({ level: "warn", type: "seat.read_put_back", msg: `${site}: a reading ended early; our own put-back could not put back ${left.join(", ")}` });
    const found = Object.entries(base.modes).map(([id, p]) => `${id}: ${pickWords(p)}`).join("; ");
    const now = Object.keys(base.modes)
      .map((id) => {
        const p = picks.filter((x) => x.mode === id).at(-1);
        return `${id}: ${p ? pickWords(p) : "not read"}`;
      })
      .join("; ");
    return { found: `after a reading that ended early, ${found}`, left: now };
  }

  /**
   * Card G1c: the product the page is to be left on, from the first session's first product read judged against the debt (`productHomeOf`: set,
   * cleared where the page is already on the owed one, or the owed one kept). Where that session read none, the debt alone, if there is one.
   */
  #productHome(site: SeatSite, reads: readonly (string | null)[]): string | null {
    if (!SITE_DRIVERS[site].product) return null;
    const read = reads.find((r): r is string => r !== null) ?? null;
    if (read === null) return this.#deps.store.seatProductOwed(site)?.product ?? null;
    const out = productHomeOf(this.#deps.store, site, read);
    if (out.did === "cleared") this.#deps.record({ level: "info", type: "seat.read_put_back", msg: `${site}: the page was found on the owed product, so nothing is owed (no click)` });
    return out.home;
  }

  /**
   * Card G1c: the site's restore row after a reading: the product read last against the one it is owed on, and (where our own put-back ran) the
   * modes' picks, each named where it is owed, the row open while either is. The product's debt goes when it reads back. Nothing where the site has
   * no switch, the page was found on the wanted product, and no pick put-back ran.
   */
  #restoreRow(site: SeatSite, picks: { found: string; left: string } | null | undefined, home: string | null, products: readonly (string | null)[]): void {
    const p = SITE_DRIVERS[site].product;
    let product: { found: string; left: string; words: string } | null = null;
    if (p && home !== null) {
      // A single read is the page as found: it says nothing of where the reading left it.
      const left = products.length > 1 ? (products.at(-1) ?? null) : null;
      if (left !== null && normWords(left) === normWords(home)) {
        this.#deps.store.clearSeatProduct(site);
      } else {
        const now = left ?? "(not read)";
        this.#deps.record({ level: "warn", type: "seat.read_put_back", msg: `${site}: a reading found the site's product on ${home} and it reads ${now} after the reading` });
        product = { found: `${site}'s product ${home}`, left: `its product ${now}`, words: `the site's product switch was found on ${home} and reads ${now} after the reading; check ${site}'s Switch mode` };
      }
    }
    if (picks === undefined && product === null && !(p && home !== null)) return;
    if (!picks && !product) return void this.#deps.noteRestore?.(site, null);
    if (picks && product) return void this.#deps.noteRestore?.(site, { found: picks.found, left: picks.left, words: `it found the model button reading "${picks.found}" and left it reading "${picks.left}"; ${product.words}` });
    if (picks) return void this.#deps.noteRestore?.(site, picks);
    this.#deps.noteRestore?.(site, product!);
  }

  #failed(site: SeatSite, why: string): ReadOutcome {
    this.#deps.record({ level: "warn", type: "seat.read_failed", msg: `${site}: ${why}` });
    return { site, ok: false, why };
  }

}

/** The OpenRouter table's rows from its file ({rows: [...]}); [] without one, and said (seat.table_unread) when it cannot be read. */
export function openRouterTable(config: SeatsConfig, record: SeatReaderDeps["record"], read: (path: string) => string = (p) => readFileSync(p, "utf8")): OpenRouterRow[] {
  return openRouterFile(config, record, read).rows;
}

/** Card or2: the most the rows file may be; a larger one is said and not read. */
export const ROWS_FILE_MAX = 1_048_576;
/** Card or2 (worker three's rv11): an OpenRouter id's shape; a row whose id is not of it is dropped, never published. */
export const OPENROUTER_ID = /^[a-z0-9-]+\/[a-z0-9._:-]{1,100}$/i;
const NO_ROWS: OpenRouterFile = { rows: [], noRow: [] };
/** Card or2: the kinds a row is dropped for, in the order the table's warning counts them. */
const DROPS = ["another vendor's id", "no id shape", "not a row", "a second row for one names"] as const;

/**
 * Card or1, hardened by or2 (worker three's rv11: the file is another repo's, written by another manager, so untrusted
 * input): the rows file's text, parsed: its exact `rows`, its `approximate.rows` marked `approx` (a row's `mode` kept;
 * absent, every mode), and its `noRow` entries. A row is kept only where its id is well shaped and the site's own
 * vendor's (`openai/` for chatgpt.com, `anthropic/` for claude.ai, `google/` for gemini.google.com), and only the first
 * of one kind for one names in one scope; every drop counted by kind. What it says names counts and kinds, the file's
 * size, never the file's text. `ok` where the rows were read (a malformed approximate section or dropped rows still ok).
 */
export function parseOpenRouter(text: string): { file: OpenRouterFile; said: string[]; ok: boolean } {
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > ROWS_FILE_MAX) return { file: NO_ROWS, said: [`the OpenRouter table is over 1 MB (${bytes} bytes); it is not read`], ok: false };
  let doc: unknown;
  try {
    doc = JSON.parse(text) as unknown;
  } catch {
    // Never the parser's message: V8 quotes the file's text around the fault.
    return { file: NO_ROWS, said: [`the OpenRouter table is not JSON (${bytes} bytes)`], ok: false };
  }
  // The file is {rows: [...]} (plan 550496d); a bare array is read the same.
  const exact = Array.isArray(doc) ? doc : (doc as { rows?: unknown } | null)?.rows;
  if (!Array.isArray(exact)) return { file: NO_ROWS, said: ["the OpenRouter table could not be read: not {rows: [...]}"], ok: false };
  const said: string[] = [];
  const dropped = new Map<(typeof DROPS)[number], number>();
  const drop = (why: (typeof DROPS)[number]) => void dropped.set(why, (dropped.get(why) ?? 0) + 1);
  const rows: OpenRouterRow[] = [];
  const seen = new Set<string>();
  const take = (r: unknown, approx: boolean) => {
    const row = r as { site?: unknown; names?: unknown; openrouter?: unknown; mode?: unknown } | null;
    // Card s8: the file is shared with the program surfaces (codex, claude-code, opencode), whose rows are not ours to read;
    // they are skipped, not counted as drops. Only a row that is neither is "not a row".
    if (row && typeof row === "object" && (PROGRAM_SURFACE_IDS as readonly unknown[]).includes(row.site)) return;
    if (!row || typeof row !== "object" || !SEAT_SITES.includes(row.site as SeatSite) || typeof row.names !== "string" || typeof row.openrouter !== "string" || (approx && row.mode !== undefined && typeof row.mode !== "string")) return drop("not a row");
    const site = row.site as SeatSite;
    if (!OPENROUTER_ID.test(row.openrouter)) return drop("no id shape");
    if (!row.openrouter.toLowerCase().startsWith(`${SEAT_PROVIDERS[site]}/`)) return drop("another vendor's id");
    const mode = approx && typeof row.mode === "string" ? row.mode : undefined;
    const scope = JSON.stringify([approx, site, row.names, mode ?? null]);
    if (seen.has(scope)) return drop("a second row for one names");
    seen.add(scope);
    rows.push({ site, names: row.names, openrouter: row.openrouter, ...(approx ? { approx: true as const } : {}), ...(mode !== undefined ? { mode } : {}) });
  };
  for (const r of exact) take(r, false);
  const section = Array.isArray(doc) ? undefined : (doc as { approximate?: unknown }).approximate;
  if (section !== undefined) {
    const approx = (section as { rows?: unknown } | null)?.rows;
    if (!section || typeof section !== "object" || !Array.isArray(approx)) said.push("the OpenRouter table's approximate section is not {rows: [...]}; its rows are ignored, the exact rows kept");
    else for (const r of approx) take(r, true);
  }
  const total = [...dropped.values()].reduce((a, b) => a + b, 0);
  if (total) said.push(`${total} ${total === 1 ? "row" : "rows"} dropped: ${DROPS.filter((k) => dropped.has(k)).map((k) => `${dropped.get(k)} ${k}`).join(", ")}`);
  const listed = Array.isArray(doc) ? undefined : (doc as { noRow?: unknown }).noRow;
  const noRow: NoRow[] = [];
  if (Array.isArray(listed)) {
    for (const n of listed as { site?: unknown; names?: unknown; label?: unknown }[]) {
      if (!n || typeof n !== "object" || !SEAT_SITES.includes(n.site as SeatSite)) continue;
      const names = typeof n.names === "string" ? n.names : null;
      const label = typeof n.label === "string" ? n.label : undefined;
      if (names !== null || label !== undefined) noRow.push({ site: n.site as SeatSite, names, ...(label !== undefined ? { label } : {}) });
    }
  }
  return { file: { rows, noRow }, said, ok: true };
}

/**
 * Card or1: the rows file whole, read now (a reading's; publish and a turn go through `openRouterCache`). Its trouble
 * said in one `seat.table_unread`.
 */
export function openRouterFile(config: SeatsConfig, record: SeatReaderDeps["record"], read: (path: string) => string = (p) => readFileSync(p, "utf8")): OpenRouterFile {
  if (!config.openrouter_table) return NO_ROWS;
  let text: string;
  try {
    text = read(config.openrouter_table);
  } catch (error) {
    record({ level: "warn", type: "seat.table_unread", msg: `the OpenRouter table could not be read: ${(error as Error).message}` });
    return NO_ROWS;
  }
  const parsed = parseOpenRouter(text);
  if (parsed.said.length) record({ level: "warn", type: "seat.table_unread", msg: parsed.said.join("; ") });
  return parsed.file;
}

/**
 * Card or2 (worker three's rv11: the file was read on every publish and every turn): the rows file read once per path,
 * modification time, change time and size (card or3: no tool sets the change time), and its trouble said once with it.
 * Card or3 (the manager's ruling: a `git pull` rewrites the file under us): on every failure of a path that once loaded
 * (gone, unreadable, not JSON, not {rows: [...]}, over ROWS_FILE_MAX) its last good table stands, and the failure is said
 * once per change with its kind and the time that table was read; an empty table only where none ever loaded here. A
 * failed parse is never kept as good.
 */
export function openRouterCache(
  record: SeatReaderDeps["record"],
  io: { stat: (path: string) => { mtimeMs: number; ctimeMs: number; size: number }; read: (path: string) => string } = { stat: (p) => statSync(p), read: (p) => readFileSync(p, "utf8") },
  now: () => Date = () => new Date(),
): (config: SeatsConfig) => OpenRouterFile {
  let key = "";
  let file = NO_ROWS;
  const good = new Map<string, { file: OpenRouterFile; at: string }>();
  const say = (msg: string) => record({ level: "warn", type: "seat.table_unread", msg });
  const failed = (path: string, why: string, k: string): OpenRouterFile => {
    const last = good.get(path);
    if (k !== key) say(`${why}; ${last ? `the table read at ${last.at} stands` : "no table was read before, so none stands"}`);
    key = k;
    file = last?.file ?? NO_ROWS;
    return file;
  };
  return (config) => {
    const path = config.openrouter_table;
    if (!path) return NO_ROWS;
    let stat: { mtimeMs: number; ctimeMs: number; size: number };
    try {
      stat = io.stat(path);
    } catch (error) {
      return failed(path, `the OpenRouter table could not be read: ${(error as Error).message}`, `${path}\n${(error as Error).message}`);
    }
    const k = `${path}\n${stat.mtimeMs}\n${stat.ctimeMs}\n${stat.size}`;
    if (k === key) return file;
    if (stat.size > ROWS_FILE_MAX) return failed(path, `the OpenRouter table is over 1 MB (${stat.size} bytes); it is not read`, k);
    let text: string;
    try {
      text = io.read(path);
    } catch (error) {
      return failed(path, `the OpenRouter table could not be read: ${(error as Error).message}`, k);
    }
    const parsed = parseOpenRouter(text);
    if (!parsed.ok) return failed(path, parsed.said.join("; "), k);
    key = k;
    if (parsed.said.length) say(parsed.said.join("; "));
    file = parsed.file;
    good.set(path, { file, at: now().toISOString() });
    return file;
  };
}

/** The config's level table in catalog.ts's shape (model_label → modelLabel). */
export function levelTable(config: SeatsConfig): LevelTable {
  const out: LevelTable = {};
  for (const [site, levels] of Object.entries(config.levels) as [SeatSite, SeatsConfig["levels"][SeatSite]][]) {
    if (!levels) continue;
    out[site] = Object.fromEntries(Object.entries(levels).map(([level, choice]) => [Number(level) as Level, { mode: choice!.mode, modelLabel: choice!.model_label, effort: choice!.effort }]));
  }
  return out;
}

/** Today's slot in the configured zone: its local day and its instant. */
function slotOf(config: SeatsConfig, at: Date): { day: string; at: number } {
  const day = dayIn(config.timezone, at);
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const [h, min] = config.read_at.split(":").map(Number) as [number, number];
  return { day, at: zonedToUtc({ y, m, d, h, min }, config.timezone) };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Whether a stored catalog's check lets a seat turn drive the site: the prompt box and the model button found on the
 * empty home page (card c1). The send control is not asked for there: chatgpt.com and gemini show none until the box
 * holds text; it is proven in the turn, once the input is in.
 */
export function selectorsHold(stored: StoredSeatCatalog | null): boolean {
  return !!stored?.check && stored.check.box && stored.check.modelButton;
}

/** The home check with the per-mode checks beside it; a reading whose home check did not run takes its first mode's. */
function withModes(home: SeatCheck | null, modes: Record<string, ModeCheck>): SeatCheck | null {
  const ids = Object.keys(modes);
  if (!ids.length) return home;
  const base = home ?? { ...modes[ids[0]!]!, temporaryOn: false };
  return { ...base, modes };
}

/** The per-mode checks for the reading's event: each mode and what it lacked. */
function modeWords(check: SeatCheck | null): string {
  const modes = Object.entries(check?.modes ?? {});
  if (!modes.length) return "";
  return `; by mode: ${modes.map(([id, c]) => `${id} ${[!c.box && "no box", !c.modelButton && "no model button"].filter(Boolean).join(" and ") || "found"}`).join(", ")}`;
}

/** A mode's check: its own where the reading checked it there, else the home check. */
export function modeCheck(stored: StoredSeatCatalog, mode: string): ModeCheck | null {
  return stored.check?.modes?.[mode] ?? stored.check;
}

/**
 * Drivable for a chat turn: with a mode, that mode is in the catalog, does not run long, and its prompt box and model
 * button were found there at the last reading (card x6 step b: a check per mode); without one, some such mode is.
 */
export function drivable(stored: StoredSeatCatalog | null, mode?: string): boolean {
  if (!stored?.check) return false;
  if (mode === undefined) return stored.catalog.modes.some((m) => !runsLong(stored.site, m) && drivable(stored, m.id));
  const entry = stored.catalog.modes.find((m) => m.id === mode);
  const check = modeCheck(stored, mode);
  // Card G0: a mode a reading marked `not_drivable` (it reached the site and found none of the stored modes) is not drivable until a reading finds it.
  return !!entry && !runsLong(stored.site, entry) && entry.refusing?.kind !== "not_drivable" && !!check && check.box && check.modelButton;
}

/** Card t1b: whether a catalog's mode runs long, by the site's table where it holds the mode (a catalog read before
 * gemini's Task became a turn mode still marks it long), else by the catalog. */
export function runsLong(site: SeatSite, mode: { id: string; long?: boolean }): boolean {
  const table = SITE_RULES[site].modes.find((m) => m.id === mode.id);
  return table ? table.long === true : mode.long === true;
}

/** Why a site, or one of its modes, is not drivable, in the owner's words (card u1's panel, plan 0756351); null when it is. */
export function notDrivable(stored: StoredSeatCatalog | null, mode?: string): string | null {
  if (!stored) return "not read yet";
  if (!stored.check) return "the reading's check did not run";
  const missedIn = (c: ModeCheck | null) => (c ? [!c.box && "no prompt box", !c.modelButton && "no model button"].filter(Boolean) : ["nothing"]);
  if (mode !== undefined) {
    const entry = stored.catalog.modes.find((m) => m.id === mode);
    if (!entry) return `its catalog holds no ${mode} mode`;
    if (runsLong(stored.site, entry)) return `its ${mode} mode runs long`;
    if (entry.refusing?.kind === "not_drivable") return entry.refusing.message;
    const missed = missedIn(modeCheck(stored, mode));
    return missed.length ? `the check found ${missed.join(" and ")}${stored.check.modes?.[mode] ? ` in ${mode}` : ""}` : null;
  }
  const short = stored.catalog.modes.filter((m) => !runsLong(stored.site, m));
  if (!short.length) return "every mode it read runs long";
  if (short.some((m) => drivable(stored, m.id))) return null;
  if (!stored.check.modes) return notDrivable(stored, short[0]!.id);
  return [...new Set(short.map((m) => notDrivable(stored, m.id)))].join("; ");
}

/**
 * Why a reading is worse than the stored catalog: modes it dropped, modes the stored one holds that it lacks, or (card GM2) a model of the stored one, not a locked one, whose
 * name line is now a word this site is not known to name a model by: a new family, perhaps, or a state the page shows for a while. Its levels stay as they were.
 */
export function worseThan(prior: SeatCatalog | null, made: SeatCatalog, dropped: { modes: number }, rows: readonly DroppedRow[] = []): string | null {
  // Card n3: a mode the site's table no longer holds (chatgpt.com's codex, gone from the site at 17:24Z) is not lost.
  const held = new Set(SITE_RULES[made.site].modes.map((m) => m.id));
  const lacks = (prior?.modes ?? []).map((m) => m.id).filter((id) => held.has(id) && !made.modes.some((m) => m.id === id));
  const why: string[] = [];
  if (dropped.modes > 0) why.push(`it dropped ${dropped.modes} mode(s) the site's table does not hold`);
  if (lacks.length) why.push(`it lacks ${lacks.join(", ")}, which the stored catalog holds`);
  // A short mode emptied of its models (card F7: gemini's reading of 12 November, every label dropped by the allowlist).
  const emptied = made.modes.filter((m) => !m.long && m.models.length === 0 && (prior?.modes.find((p) => p.id === m.id)?.models.length ?? 0) > 0).map((m) => m.id);
  if (emptied.length) why.push(`it holds no models in ${emptied.join(", ")}, where the stored catalog holds some`);
  // First, and with no quotes: the dashboard's line and the third day's notice (card QF1) leave out what stands in quotes, and the word says which row the file lacks.
  const unknown = new Map<string, string[]>();
  for (const r of rows) {
    if (r.kind !== "model" || r.check !== "unknown name" || !prior?.modes.find((m) => m.id === r.mode)?.models.some((x) => x.label === r.label && x.state !== "locked")) continue;
    const called = `a model is called ${r.word} now (${r.label} in `;
    unknown.set(called, [...(unknown.get(called) ?? []), r.mode]);
  }
  if (unknown.size) why.unshift([...unknown].map(([called, modes]) => `${called}${modes.join(" and ")})`).join(", ") + ", which no row of the file of model names has");
  return why.length ? why.join("; ") : null;
}

/** Card st2: words compared as a page shows them: case and runs of space aside. */
const normWords = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();


/**
 * Card st2e: each mode's shut stop reads, the button's lines joined by "|", in the order read, for the event. Card st2j
 * (the k1c lesson: an unknown label of the owner's is never kept): a line is written only where it is effort words, a
 * model of the mode's catalog, or "None"; any other line as its length, "(12 chars)".
 */
export function stopLines(stops: readonly StopRead[], known: (mode: string) => ReadonlySet<string> = () => new Set()): string {
  const modes = [...new Set(stops.map((r) => r.mode))];
  const parts = modes.map((mode) => `${mode} [${stops.filter((r) => r.mode === mode && !r.slider && r.btn).map((r) => boundLines(r.btn!, known(mode)).join("|")).join("; ")}]`).filter((p) => !p.endsWith("[]"));
  return parts.length ? `; the button at each stop: ${parts.join(", ")}` : "";
}

export { boundLines, buttonStop, effortTail, ladderName, stopName } from "./catalog.ts";
