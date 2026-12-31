/**
 * The seat runner (card r1, commit 6; plan 75fd8b2 and the manager's additions): one seat turn in one kept CLI session
 * (stream-json input, as the interrupt measurement of 10 November 2026 showed), driven turn by turn by the runner.
 *
 * Phase 1 opens the site's home, reads the page as found, turns on the temporary chat and makes the selection
 * (resolve's clicks, the effort), and the runner reads `by` from the page. Phase 2 puts the input in — pasted in
 * pieces under the site's limit through the host-only pasteboard, or typed without the helper — and reads the box
 * back; nothing can be sent (Return and Enter end the turn). The runner's own gate compares the box's canonical length
 * and FNV-1a with the input's; only then does phase 3 say send, and the runner reads `done` until the reply has
 * finished. Phase 4 reads the reply in slices, checked whole by its length and checksum. Phase 5 puts the page back as
 * found, the runner re-reads it, and the tab is closed. A restore that does not match raises an attention row.
 *
 * Every page reading is a runner snippet (src/seats/snippets.ts), taken only under its exact code; any other
 * javascript_tool code ends the turn (BrowseRules.snippets). The page's text is untrusted: the reply is returned, never
 * obeyed, and nothing read from a page goes into the record or the error — the error is the runner's own words. The
 * record holds sizes and checksums, never the input's or the reply's text.
 */
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { guardedSpawn as nodeSpawn } from "../spawn-guard.ts";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { EventLevel } from "../api/status.ts";
import { browseArgs, CLOSE_MS, CLOSE_STEPS, CLOSE_TABS, TAB_GROUP_STEP, type BrowseOutcome, type BrowseRequest } from "../browse/run.ts";
import { dayStart } from "./turn-day.ts";
import { BrowseStream, PAGE_READS, escapeDecodedAt, nearestSnippet, refusedWords, type Violation } from "../browse/stream.ts";
export { escapeDecodedAt, nearestSnippet };
import type { BrowseConfig, SeatsConfig } from "../config/schema.ts";
import { RUN_STARTING, type SeatRun, type SeatTurnEnd, type Store, type StoredSeatCatalog } from "../store/index.ts";
import type { CatalogMode, OpenRouterRow, SeatLevelLines, SeatSite, ToolKind } from "./catalog.ts";
import { TEMPORARY_PICKER_WORDS, temporaryPickerDiffers, connectorNames, elsewhereWords, FILE_CAPS, cutAboveSOf, videoSecondsOf, fileCapOf, totalCapOf, limitsConfigured, limitsFor, refusingOf, SEAT_SITES, SITE_RULES, boundLines, buttonStop, ladderName, stopName, TOOL_KINDS, withLimits, withRefusing } from "./catalog.ts";
import { checkFacts, copyScanned, factsOf, factsOfFile, fileFacts, filesRoot, FileTooLarge, kindOf, localFileOf, localInRoot, makeTurnDir, removeFiles, turnFilePath, type FileFacts, type SeatFile, type SeatFileClaim } from "./files.ts";
import { productHomeOf } from "./product.ts";
import { cutLine, cutVideo, videoLength, videoTotalRefusal, VIDEO_SECONDS_SLACK, type CutDeps } from "./cut.ts";
import type { Candidate } from "../programs/types.ts";
import type { Handoffs } from "./handoff.ts";
import type { PageLine } from "./page-line.ts";
import type { ChromeAccounts } from "./chrome-accounts.ts";
import { LANE_SITES, pageTakes, pageTurn, pageWhyNot } from "./page-turn.ts";
import type { Pasteboard } from "./pasteboard.ts";
import { drivable, levelTable, notDrivable } from "./read.ts";
import { resolve, type SeatRequest, type SeatSelection } from "./resolve.ts";
import { MENTIONS_STAY_TEXT } from "../claude-env.ts";
import { moreOf, SITE_DRIVERS, type MoreRead, type SiteDriver } from "./sites.ts";
import { DOWNLOAD_WAIT_MS, IMAGES_MAX, type NotTaken, type Take, type TakenFile, type TakenImage, type TakenKind, type TakeOptions } from "./images.ts";
import { canon, compose, copyAgrees, replacements, fnv1a, linksFrom, gateForm, gateLength, LONG_FNS, TURN_FNS, joinReply, pageCodeName, unreadKind, answerOf, parseSnippet, pieces, SLICE, heldBack, replySlices, snippetsFor, stripWrapper, withoutIconLines, type PageFn, type SeatMessage, type SnippetResult, type Snippets } from "./snippets.ts";
export { pageCodeName };

/**
 * Card w2a: where a turn may write its reply's structure: the probe folder's `structure-<id>.json`, and only where
 * `structure.armed` there holds exactly this turn's request id. A file only this machine's sessions can make; no field
 * of any request reaches it (a request's id is only compared to the file's content, never used as a path but as a
 * word of letters, digits, dots, dashes and underscores).
 */
export function structureTargetOf(dir: string | null, requestId: string | null): string | null {
  if (!dir || !requestId || !/^[\w.-]{1,64}$/.test(requestId)) return null;
  try {
    if (readFileSync(join(dir, "structure.armed"), "utf8").trim() !== requestId) return null;
  } catch {
    return null;
  }
  return join(dir, `structure-${requestId}.json`);
}

/**
 * The codes a turn may run from the start (card F1): the bootstrap and a call for each function it defines but the reply's
 * slices, which are allowed as the runner names their offsets.
 */
export function turnAllowed(s: Snippets): Set<string> {
  return new Set([s.boot!, s.found, s.focus, s.box, s.done, s.replySum, s.linksCode, s.menuCode, s.signCode, s.chipsCode, s.mediaCode, s.memoryCode, s.card, s.shape, s.carouselCode, ...(s.picked ? [s.picked] : [])]);
}

/**
 * Whether a mode searches the web on its own and cannot turn it off for a call (card x7, c4): the catalog's mark, or
 * the site's table's (a catalog stored before c4 lacks the mark).
 */
export function searchAlwaysOn(site: SeatSite, mode: CatalogMode): boolean {
  return mode.searchAlwaysOn === true || SITE_RULES[site].modes.some((m) => m.id === mode.id && m.searchAlwaysOn === true);
}

/** The effort a label shows, by the mode's named values as whole words (card d1); null where none shows. */
export function effortIn(label: string | null, values: readonly string[] | null): string | null {
  if (!label || !values) return null;
  const words = norm(label).split(/[\s:,()]+/);
  return [...values].sort((a, b) => b.length - a.length).find((v) => {
    const want = norm(v).split(/\s+/);
    return words.some((_, i) => want.every((w, j) => words[i + j] === w));
  }) ?? null;
}

/** The controls beside the box as the chips code read them, each as its aria label and text joined; null when it did not run. */
function chipsOf(results: SnippetResult[]): string[] | null {
  const read = [...results].reverse().find((r): r is Extract<SnippetResult, { seat: "chips" }> => r.seat === "chips");
  return read && Array.isArray(read.items) ? read.items.map((i) => `${i[0] ?? ""} ${i[1] ?? ""}`.trim()) : null;
}

/** A tool a request names, with what it does (card t1). */
interface NamedTool {
  label: string;
  does: ToolKind;
}

/** What a catalog tool does: its own `does`, else the site's table's (a catalog stored before c5 lacks it). */
export function doesOf(site: SeatSite, tool: { label: string; does?: ToolKind }): ToolKind {
  return tool.does ?? SITE_RULES[site].tools[tool.label]?.does ?? "other";
}

/**
 * Whether a mode is offered once the temporary chat is on (card c6): the catalog's `temporary`, else the site's table's
 * (a catalog stored before c6 lacks it), else not for a long mode.
 */
export function temporaryOffered(site: SeatSite, mode: CatalogMode): boolean {
  return mode.temporary ?? SITE_RULES[site].modes.find((m) => m.id === mode.id)?.temporary ?? !mode.long;
}

/**
 * Which of a code's causes an error is (card e1; contract 1ab40f2, plan 7ca7e9b): one lower-case word, read from the
 * runner's own words (never a page's), for each code with more than one cause; null for a code with one. The kinds the
 * contract began with (`site_error`: cut, continue, page; `unavailable`: chrome_closed, not_in_catalog, locked, long,
 * too_large, tools, not_drivable, not_temporary), and those the runner's causes added (said to the manager with the
 * build): `unavailable` not_configured, no_pasteboard, code (`codeRefusal`, never read from words); `rate_limited` busy, budget, site; `timeout` deadline, reply,
 * no_answer; `failed` snippet, steps, violation, cli_exit, page_read, temporary, pasteboard, read, empty, dialog,
 * runner; `input_mismatch` piece, box, changed; `sent_before_gate` key, page_changed.
 */
export const SEAT_ERROR_KINDS: Readonly<Partial<Record<SeatError, readonly (readonly [RegExp, string])[]>>> = {
  unavailable: [
    // Card or3 (worker three's rv11b): resolve's two-labels refusal, anchored and first, so neither its id nor a label
    // ("openai/gpt-tools") reads as another kind.
    [/^\S+ names \d+ labels in /, "not_in_catalog"],
    [/owner's Chrome is not (open|running)/, "chrome_closed"],
    [/^(seats|browse) is not configured/, "not_configured"],
    // Card V4: anchored, since the words of a refusal are read in order.
    [/^another machine uses /, "elsewhere"],
    [/is locked on the owner's plan/, "locked"],
    [/runs long/, "long"],
    [/not offered in a temporary chat/, "not_temporary"],
    [/^the input is \d+ characters, over the \d+/, "too_large"],
    [/needs the pasteboard helper/, "no_pasteboard"],
    [/an acting request/, "acting"],
    // Card t1b: the coarse word check on a Task input (the manager's ruling: its own kind).
    [/a coarse word check/, "schedule"],
    [/the driver (?:is signed out|ran out|is waiting)/, "driver"],
    // Card G3: anchored and before "tools": the send refusal now lists the form's buttons by their own labels ("Open input menu to select tools").
    [/^no send control appeared/, "not_drivable"],
    [/tools|searches the web on its own|a request cannot name it|did not show as on/i, "tools"],
    [/not drivable|no send control appeared/, "not_drivable"],
    [/has no catalog yet|is not in |has no mode|no OpenRouter row|no level|is not one of|is a stop of|in its \w+ mode, not/, "not_in_catalog"],
  ],
  rate_limited: [
    [/seat turn is already running|make is using the browser|has a long run still running/, "busy"],
    [/budget is spent/, "budget"],
    // Card g1: googlong's ceiling (contract §5.12), its words from the consumer's admit.
    [/seat turns for today are used/, "ceiling"],
    [/showed a usage limit/, "site"],
  ],
  timeout: [
    [/^the deadline leaves/, "deadline"],
    [/had not finished/, "reply"],
    [/no answer by the deadline/, "no_answer"],
  ],
  site_error: [
    [/showed its error where the reply goes/, "page"],
    [/stopped to ask the owner/, "needs_input"],
  ],
  failed: [
    [/^snippet: /, "snippet"],
    [/used its steps/, "steps"],
    [/^[a-z_]+: /, "violation"],
    [/CLI ended/, "cli_exit"],
    [/page was read \d+ time/, "page_read"],
    [/temporary chat/, "temporary"],
    [/pasteboard helper did not set/, "pasteboard"],
    // Card w1c: a reply the driver's browser tool withheld part of (a Claude app's safety check): its own kind.
    [/does not hand over/, "withheld"],
    [/could not be read whole/, "read"],
    [/reply was empty/, "empty"],
    [/dialog the turn may not accept/, "dialog"],
    [/runner broke/, "runner"],
  ],
  input_mismatch: [
    [/box changes/, "changed"],
    [/did not go in whole/, "piece"],
    [/box did not hold/, "box"],
  ],
  sent_before_gate: [
    [/send key/, "key"],
    [/page changed/, "page_changed"],
  ],
  // Card u2 (plan 65e29de): agreed with bloomwinnow, `detail.kind` type, size, count, fetch, hash, site.
  file_refused: [
    [/takes at most \d+ file/, "count"],
    [/over our cap of|over the \d+ its request says|could not be cut into parts|of video in one message/, "size"],
    [/could not be fetched/, "fetch"],
    [/sha256|bytes, not the \d+/, "hash"],
    [/takes no files|takes images only|takes only|bytes are /, "type"],
    [/did not show file|while file \d+ went in|file\(s\) at the gate/, "site"],
  ],
};

export function seatErrorKind(error: SeatError, detail: string): string | null {
  return SEAT_ERROR_KINDS[error]?.find(([pattern]) => pattern.test(detail))?.[1] ?? null;
}

/** The codes never marked `retry` (plan ac7c646). */
const NEVER_RETRY: ReadonlySet<SeatError> = new Set<SeatError>(["auth_required", "challenge", "unavailable", "invalid"]);

/** Whether trying again can help, by kind, else by code (card e1: "whether trying again can help"). */
const AGAIN: Readonly<Record<string, string>> = {
  chrome_closed: "Trying again once the owner's Chrome is running can help.",
  not_configured: "Trying again will not help until the mini is configured for it.",
  elsewhere: "Trying again on the other machine can help.",
  locked: "Trying again will not help.",
  long: "Trying again will not help.",
  not_temporary: "Trying again will not help.",
  too_large: "A shorter input can help.",
  no_pasteboard: "Trying again will not help until the mini's pasteboard helper is built.",
  tools: "Trying again will not help until the owner turns them off.",
  not_drivable: "Trying again will not help until the site is read again.",
  not_in_catalog: "Trying again will not help until a reading holds it.",
  busy: "Trying again in a few minutes can help.",
  budget: "Trying again after the owner's midnight can help.",
  ceiling: "Trying again after midnight in the owner's time zone can help.",
  site: "Trying again later can help; the site set the limit.",
  deadline: "A later deadline can help.",
  withheld: "Trying again will not help.",
  dialog: "Trying again will not help until the owner answers the site's dialog.",
  auth_required: "Trying again will not help until the owner signs in.",
  challenge: "Trying again will not help until the owner passes the site's check.",
  invalid: "Trying again with the same request will not help.",
  changed: "Trying again will not help.",
  acting: "Trying again with the same request will not help.",
  schedule: "Trying again with the same input will not help.",
  needs_input: "Trying again will not help until the owner answers it there.",
  driver: "Trying again will not help until the driver can run again.",
  code: "Another seat can take it at once.",
  cancelled: "",
  // Card u2: a refused file's kinds, by code and kind, since `site` names a rate limit's kind too.
  "file_refused:fetch": "Trying again can help.",
  "file_refused:site": "Trying again with the same file will not help.",
  file_refused: "Trying again with the same request will not help.",
};

/**
 * Contract gemini-by-code §3: the answer to a request that only onebrowser's code may work (`driver: "code"`) where the code didn't take it or ended before
 * Send, whatever the reason: one code and kind, so that its sender can go to another seat at once.
 */
export function codeRefusal(site: string, why: string): { error: "unavailable"; kind: "code"; detail: string; message: string; sent: false } {
  const detail = `only onebrowser's own code may work this request: ${why.replace(/; nothing was sent$/, "")}; nothing was sent`;
  return { error: "unavailable", kind: "code", detail, message: operatorMessage(site, "unavailable", "code", detail), sent: false };
}

/** The error as the owner reads it (card e1): the site first, the runner's words, and whether trying again can help. */
export function operatorMessage(site: string, error: SeatError, kind: string | null, detail: string): string {
  const words = detail.trim().replace(/\.$/, "");
  const lead = words.includes(site) ? words : `${site}: ${words}`;
  // Card SE3a: a model, level or effort named in a temporary chat whose picker is its own: a reading will not hold it before the chat's picker is read, so there is nothing to wait for; the words say what to do.
  const again = /trying again|try again/i.test(words) || (kind === "not_in_catalog" && words.includes(TEMPORARY_PICKER_WORDS)) ? "" : (AGAIN[`${error}:${kind ?? ""}`] ?? AGAIN[kind ?? ""] ?? AGAIN[error] ?? "Trying again can help.");
  // A sentence that begins with the site keeps the host as written; any other begins with a capital.
  const sentence = lead.startsWith(site) ? lead : `${lead[0]!.toUpperCase()}${lead.slice(1)}`;
  return `${sentence}.${again ? ` ${again}` : ""}`;
}

/**
 * A checked tools-menu item's kind (card x7); never its label beyond this. The site's table's `does` for a top-level
 * label it holds first (the manager's ruling in plan e9afc6f, so `by.tools` and the catalog speak the same words: a
 * checked Presentations is `file`, gemini's music `audio`), the driver's patterns only for a label the table lacks.
 */
export function toolKindOf(driver: SiteDriver, label: string): ToolKind {
  const listed = SITE_RULES[driver.site].tools[label.trim()]?.does;
  if (listed) return listed;
  return driver.tools.kinds.find(([pattern]) => pattern.test(label))?.[1] ?? driver.tools.unmatched;
}

/** The keys that would send, before the gate. */
export const SEND_KEYS = /(^|\+)(Return|Enter|KP_Enter)$/i;
/**
 * The sizes a turn is planned for (bloomwinnow's, plan 550496d): inputs of 15,000 characters ordinary and 60,000
 * possible; replies of 2,000 to 5,000 ordinary and 37,800 seen. The reply is read in slices, at most SLICES_PER_TURN of
 * them a message: a plain one of 40,000 characters is 45, one full of quotes and line breaks as JSON is 51 (card SE2b), so the steps are
 * planned for 60.
 */
export const REPLY_PLANNED_CHARS = 40_000;
export const REPLY_PLANNED_SLICES = 60;
export const SLICES_PER_TURN = 15;
/**
 * Time per slice read, and the reserve every turn holds for reading a reply of REPLY_PLANNED_CHARS: 45 plain slices, 135 s, the figure clients have (contract §5.9).
 * The 60 planned slices count for the steps only (the manager's ruling, 24 December 2026): a dense reply that does not fit in the time left fails as before.
 */
export const SLICE_MS = 3_000;
export const REPLY_RESERVE_MS = Math.ceil(REPLY_PLANNED_CHARS / SLICE) * SLICE_MS;

/**
 * The step cap for a turn of `parts` pieces: opening and selecting (40), each piece in and read back with a retry (6),
 * the send (5), every slice of a planned reply (60), and the close's reserve (CLOSE_RESERVE). Polling is not in it:
 * each poll is granted its own steps (card x6-fix4 (c)). A cap, not a plan.
 */
export function seatSteps(parts: number): number {
  return 40 + 6 * parts + 5 + REPLY_PLANNED_SLICES + CLOSE_RESERVE;
}
/**
 * How the close reads a new chat (the first real requests, 11 November: both closes read "(not read)" though nothing
 * was left changed; `found` most likely ran before Gemini drew its model button): wait for the box, read, and read
 * once more if the model button is not there yet. The judgement takes the last reading.
 */
export const NEW_CHAT_READ =
  'Wait until the page shows its prompt box (at most 10 seconds), then run this code there; if its answer has "model":null, wait three seconds and run it once more:';

/** Steps kept for putting the page back and checking it, under the rules (card x6-fix4 (a)). */
export const CLOSE_RESERVE = 20;
/** One poll's steps (a wait, `done`, `replySum`, and one spare), granted before it. */
export const POLL_STEPS = 4;
/** Spare steps granted with each read message beside one a slice (card F5). */
export const READ_STEPS_SPARE = 1;
/** The steps of one look in the open picker for the effort (plan fc45175): open, wait, read, Escape, spare. */
export const PICK_STEPS = 5;
/** One download click's steps (card a1): find, the click, and spare. */
export const DOWNLOAD_STEPS = 4;
export const LONG_STEPS_S = [300, 600, 900] as const;
/**
 * Card g4b: at most this many source chips read a reply (the manager after turn 190: 5, so chips add about four
 * minutes at most; a council's other seats wait on the one runner).
 */
export const CHIPS_MAX = 5;
/** Card g4b: what one chip's reading is allowed to take, for the turn's room (turn 190: about 45 s a chip). */
export const CHIP_MS = 45_000;
/** Card g4b: one chip's steps: the mark, find, the click, a wait, two reads, Escape, a wait, and spare. */
export const CHIP_STEPS = 9;
/** Card g3: the most a busy refusal's `retryAfter` says, in seconds. */
export const RETRY_AFTER_MAX_S = 300;
/** Start-and-check: a run with no report this long after its start ends `timeout` (the manager's 120 minutes). */
export const LONG_LIMIT_MS = 120 * 60_000;
/** Start-and-check: a check's own time, opening and reading the report included. */
export const LONG_CHECK_MS = 10 * 60_000;
/** Start-and-check: polls for a run to show as started (a plan written, its start clicked), ten seconds each. */
export const LONG_START_POLLS = 30;
/** Start-and-check: the fixed line a run's own question is answered with, once (limit 1). */
export const LONG_LINE = "Proceed with your best reading of the request; ask nothing further.";
/** Start-and-check: the steps of answering that question: a click, the typing, Enter, and spare. */
export const LONG_LINE_STEPS = 5;
/** Start-and-check: the page's path, for a run's row only. */
export const LONG_WHERE = `JSON.stringify({seat:"where",path:location.pathname})`;
/**
 * Whether a turn takes its images by the site's Copy image control (card a1-2): the site shows one, and the mode's table
 * brings a picture back from this kind of chat (plan efe474b: chatgpt.com's row shows it in an ordinary chat only).
 */
export function copiesImages(d: Pick<SiteDriver, "site" | "copyImage">, mode: string, ordinary: boolean): boolean {
  const rule = SITE_RULES[d.site].modes.find((m) => m.id === mode);
  // Plan dc23441 (D2): `copies` where Copy image is the way; `images` (published) may hold more by another way.
  const from = rule?.copies ?? rule?.images ?? [];
  return d.copyImage !== null && from.includes(ordinary ? "ordinary" : "temporary");
}

/** The message asking for one image's Copy image click: hovered first where the control shows on the image. */
export function copyImageAsk(d: Pick<SiteDriver, "copyImage">, n: number): string {
  const c = d.copyImage!;
  return c.hover
    ? `Hover image ${n} of the last reply, counting from the top, then click ${c.control} once, with one real click. Find the image with find and hover it by its ref with computer hover; then find that control with find and click it by its ref with computer left_click. Nothing else.`
    : `Click the Copy image control of image ${n} of the last reply, counting from the top, once, with one real click: ${c.control}. Find it with find, then click it by its ref with computer left_click. Nothing else.`;
}

/**
 * The tools gate before any input (cards x7, t1, k2): the kinds found on that refuse the turn, and the acting kinds (a
 * browser, connectors) an acting first answer leaves on. Search is the site's own where the mode searches anyway; a
 * named tool's own kind is wanted.
 */
export function toolsGate(kinds: readonly ToolKind[], opts: { searchOn: boolean; named: readonly ToolKind[]; acting: boolean }): { actingOn: ToolKind[]; blocking: ToolKind[] } {
  const actingOn: ToolKind[] = opts.acting ? [...kinds] : [];
  const blocking = kinds.filter((k) => !(opts.searchOn && k === "search") && !opts.named.includes(k) && !actingOn.includes(k));
  return { actingOn, blocking };
}

/**
 * The driver CLI's own refusal (card h2, plan c0658b7), from its `result` event with is_error true, never from the model's
 * text: signed out by the CLI's fixed endings (read from its binary, 12 November), or its allowance spent by a pattern,
 * unverified until first seen. `until`: the stated reset where the text gives one (the "|<epoch seconds>" form).
 */
export function driverRefusal(text: string): { why: "signed_out" | "allowance"; until?: string } | null {
  // The CLI's session-expired ending (30 November: every headless call ended "Failed to authenticate: OAuth session expired
  // and could not be refreshed"), which a stale "allowance" state outlived because no ending above matched it.
  if (/\u00b7\s*Please run \/login|Sign in again to continue|Fix external API key|Failed to authenticate|OAuth session expired/.test(text)) return { why: "signed_out" };
  if (/usage limit|limit (?:will )?reset|hit your .*limit|rate limit/i.test(text)) {
    const epoch = /\|(\d{10})\b/.exec(text);
    return { why: "allowance", ...(epoch ? { until: new Date(Number(epoch[1]) * 1000).toISOString() } : {}) };
  }
  return null;
}

/** How long a spent allowance holds requests off where the CLI states no reset (card h2). */
export const DRIVER_WAIT_MS = 30 * 60_000;

/** A turn's failure answered before its close runs (card w2): the deadline's, the close following under its own limit. */
interface EarlyFail {
  error: SeatError;
  detail: string;
  placed: boolean;
}

/** One copy-image click's steps (card a1-2): find the image, hover it, find its control, the click, and spare (a row's control needs fewer). */
export const COPY_IMAGE_STEPS = 6;
/** How long after a copy-image click the pasteboard's image is waited for (measured 12 November: not there at once). */
export const IMAGE_COPY_WAIT_MS = 5_000;
/** The media read's steps (card t1): its code and a spare. */
export const MEDIA_STEPS = 2;
/** Card g1: the links read, one call and its answer. */
export const LINKS_STEPS = 2;
/** The tools menu's steps (card x7): open, read, a submenu, read, Escape, and spare, granted before it. */
export const TOOLS_STEPS = 8;
/** Card MT1: more of them where a submenu the page shows on some visits is opened for a click and read again after it. */
export const MORE_STEPS = 4;
/**
 * Card n3: a tools mark a turn set may be tested again by one request this long after it was set or last tested: let
 * through to the tools read, which clears it (none on), renews it (still on, refused there as before), or leaves it
 * and its stamp (a read not whole). chatgpt.com's chat and work kept a false mark with no way back (turns 191, 197).
 */
export const MARK_RETEST_MS = 6 * 3_600_000;
/** Card n2: the steps and the time the sign-in check may take: one code run. */
export const SIGN_STEPS = 3;
export const SIGN_MS = 60_000;
/** Card GS1: phase 1's steps over again, from the page's opening to the selection, granted where a turn goes on past a sign-in its page did not show. */
export const GO_ON_STEPS = 16;
/** What the driver's one line may name as standing in the way, each a stop (`#stopped`). */
const SIGN_WORDS = /\b(sign(ed)?[- ]?in|log(ged)?[- ]?in)\b/i;
const CHECK_WORDS = /\b(verif|(?:re|h)?captcha|human|security check)/i;
export const LIMIT_WORDS = /\b(limit|too many|try again later)\b/i;
const DIALOG_WORDS = /\b(consent|terms|upgrade|payment|subscribe)\b/i;
/**
 * Card GS1: words of a check, a consent or a payment that `#stopped` has no rule for: beside a sign-in they keep a turn from going on, no more.
 * So a word too many costs only that ("code" stands in our own messages too). No such list is whole: what decides is our reading of the page.
 */
const ALSO_WORDS =
  /\b(?:robot|unusual|suspicious|blocked|denied|challenge|puzzle|cloudflare|passkey|password|passcode|code|(?:two|2)[- ]step|choose an account|pay|billing|quota|cookie|privacy|notice|agree|accept)s?\b/i;

/**
 * Card GS1 (turns 418, 419, 423, 424: the driver's words were kept nowhere): what a line that names a sign-in is, never the line:
 * the word that matched, the line's length, how it reads, and whether it names another stop too.
 */
export interface SignClaim {
  word: string;
  chars: number;
  /** `well`: the account is said to be signed in. `none`: no sign-in page is said to have shown. `asks`: a sign-in is wanted. `unclear`: none of these. For the record: it decides nothing. */
  reads: "well" | "none" | "asks" | "unclear";
  others: boolean;
}

/** The two ways of saying that nothing is wrong, as whole phrases. */
const SIGNED_IN_WELL = /(?:\b(?:is|are|was|were|am|already|still)|['\u2019](?:s|re))\s+(?:(?:already|still|currently|now)\s+)?(?:signed|logged)[- ]?in\b/gi;
const NO_SIGN_IN = /\bno (?:sign|log)[- ]?in (?:page|screen|dialog|wall)\b/gi;
/** Any of these beside such a phrase may turn it ("until you are signed in", "is signed in to another account", "I stopped"), so it then says no such thing. */
const TURNS_IT =
  /\b(?:no|not|never|none|nobody|neither|nor|without|cannot|unable|unless|until|if|whether|once|when|before|after|must|needs?|needed|requires?|required|asks?|asked|asking|prompt(?:s|ed|ing)?(?! box)|wants?|please|again|expired|session|another|different|wrong|fail(?:s|ed)?|error|stop(?:s|ped)?|sign(?:ed)?[- ]?out|log(?:ged)?[- ]?out)\b|n['\u2019]t\b/i;
const ASKS_IT = /\b(?:page|screen|dialog|button|prompt(?:s|ed|ing)?|asks?|asked|asking|needs?|needed|requires?|required|must|wants?|please|not signed|not logged|to (?:sign|log)[- ]?in)\b/i;

/** What a driver's line says of a sign-in; null where it names none, or says DONE. */
export function signClaimOf(said: string): SignClaim | null {
  if (/^\s*DONE\b/.test(said)) return null;
  const word = SIGN_WORDS.exec(said)?.[0].toLowerCase();
  if (word === undefined) return null;
  const rest = said.replace(SIGNED_IN_WELL, " ").replace(NO_SIGN_IN, " ");
  const fine = !SIGN_WORDS.test(rest) && !TURNS_IT.test(rest);
  return {
    word,
    chars: said.trim().length,
    reads: fine ? (said.search(SIGNED_IN_WELL) >= 0 ? "well" : "none") : ASKS_IT.test(said) ? "asks" : "unclear",
    others: CHECK_WORDS.test(said) || LIMIT_WORDS.test(said) || DIALOG_WORDS.test(said) || ALSO_WORDS.test(said),
  };
}
/** The copy's steps (card r2): find, the click, and spare, granted before it. */
export const COPY_STEPS = 4;
/** How long a copy that read empty is given before the pasteboard is read once more. */
const COPY_SETTLE_MS = 1_000;
/** The most polls a turn asks; with ten seconds a poll, past the longest deadline. */
export const POLL_MAX = 80;
/** A turn's default and longest time. */
export const SEAT_DEADLINE_MS = { default: 600_000, max: 900_000 } as const;
/**
 * Card e1: the reply without the site's step lines that open it, by position only: the leading lines (blank ones
 * aside) that are, whole and trimmed, one of `steps`; the text null where nothing else is left (it then stays whole).
 */
export function stripStepLines(text: string, steps: readonly RegExp[]): { text: string | null; dropped: number } {
  const lines = text.split("\n");
  let i = 0;
  let dropped = 0;
  while (i < lines.length) {
    const line = lines[i]!.trim();
    if (line === "") i++;
    else if (steps.some((step) => step.test(line))) {
      dropped++;
      i++;
    } else break;
  }
  if (!dropped) return { text, dropped: 0 };
  const rest = lines.slice(i).join("\n").trim();
  return { text: rest === "" ? null : rest, dropped };
}

/** Card e1: the most lines and characters a reply may have and still be the site's error, never an answer. */
export const ERROR_REPLY_LINES = 3;
export const ERROR_REPLY_CHARS = 300;

/**
 * Card e1: whether a reply is the site's error: short (ERROR_REPLY_LINES non-empty lines, ERROR_REPLY_CHARS
 * characters at most) and one of its lines, trimmed, is one of the site's error lines. A long answer that quotes such
 * a line is an answer.
 */
export function siteErrorIn(reply: string, errors: readonly RegExp[], wrappers: readonly RegExp[] = []): boolean {
  const text = reply.trim();
  if (!errors.length || !text || text.length > ERROR_REPLY_CHARS) return false;
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  // Card au-f (the review rv1, finding 4): a line is tested once more with a site's own leading wrapper words taken off
  // ("Gemini said Sorry, something went wrong…" on one line, which the whole-line wrapper leaves), the words taken from
  // the site's wrapper list itself.
  const leads = wrapperLeads(wrappers);
  const bare = (line: string) => leads.reduce((rest, lead) => rest.replace(lead, ""), line).trim();
  return lines.length <= ERROR_REPLY_LINES && lines.some((line) => errors.some((error) => error.test(line) || error.test(bare(line))));
}

/**
 * Card au-f: the leading words of a site's wrappers that begin a line ("^Gemini said…" gives "Gemini said",
 * "^Claude responded:…" gives "Claude responded:"), as a pattern for those words at a line's start and the spaces after
 * them; a wrapper that does not begin with plain words (claude.ai's closing time stamp) gives none.
 */
export function wrapperLeads(wrappers: readonly RegExp[]): RegExp[] {
  return wrappers.flatMap((w) => {
    const words = /^\^([A-Za-z][A-Za-z ,:']*[A-Za-z:])/.exec(w.source)?.[1];
    return words ? [new RegExp(`^${words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*`, "i")] : [];
  });
}

/** Card tb1: as run.ts's END_MS, the CLI's own time to exit after its input ends, before any kill. */
const TURN_END_MS = 5_000;
/** Card m1 (iii): polls in a row with no done reading that end a turn. */
export const BLIND_POLLS = 3;
/** Plan d2354a3: the polls (from the first) that also read the box, and the polls in a row that end the turn unsent. */
export const UNSENT_LOOKS = 3;
export const UNSENT_POLLS = 2;
/** Plan ade03cc (turns 322, 326): the poll at which a turn with no sign of a reply reads the page's path and alert once. */
export const NO_REPLY_LOOK = 4;
/** Card k1: the card read's own limit, past the deadline if need be (the turn ends needs_input right after). */
const CARD_READ_MS = 30_000;
/** Card t1b: the one message that clicks a Task's own stop control at our limit. */
const STOP_AT_CAP_MS = 45_000;
/** The closing turn after a violation or a stop: clear, put back, close. */
const CLOSING_MS = 90_000;
/** Card p1: the steps of the inline second put-back: a tab, two navigations, the menu, its choice, two reads, spare. */
const PUT_BACK_STEPS = 14;
/** Card n6: one read of the open picker beside a `found` (open it, the code, Escape, a look). */
const PICKER_READ_STEPS = 4;
/** Card p1: the daemon's own put-back's time, one message and the tab closed. */
const PUT_BACK_MS = 4 * 60_000;
/** How long the interrupted turn is given to end (aborted_tools, measured 10 November 2026 at 11.2 s) before the closing turn. */
const INTERRUPT_MS = 20_000;
/** The steps a closing check under the rules may take after a violation: its `found`, the tab closed, and slack. */
const CHECK_STEPS = 8;
/**
 * Card wk1 (turn 258: Work's close judged a new chat read before it was drawn, "(no model button yet)", so not restored
 * and a value owed; worker three's r3, 3 of 5 Work closes at a second try): a new chat the close could not read is read
 * once more in a fresh one, at most this many times, before it is said not read.
 */
export const NEW_CHAT_REREADS = 2;
/** How many characters of refused code a phase-1 violation keeps in the record (the manager's ruling (a), card x6-fix). */
const REFUSED_HEAD = 200;

/** Card x1: a handoff reference (32 hex digits) in any text bound for a record or an answer, never kept. */
export function redactRefs(text: string): string {
  return text.replace(/\b[0-9a-f]{32}\b/g, "[ref]");
}

/**
 * Card x1 and x4a: the extension's word on the page, "<n>:working" (then "<n>:working:<MB>" as the file moves), "<n>:set" or
 * "<n>:refused:<reason>" (a reason a vocabulary of words; a broken stream or a gone frame adds ":<MB>" it had reached).
 */
export function attachWord(raw: string | null | undefined, n: number): { state: "working" | "set" | "refused"; reason: string | null; mb: number | null } | null {
  const m = /^(\d{1,2}):(working|set|refused)(?::([a-z_]{2,12}|\d{1,6}))?(?::(\d{1,6}))?$/.exec(raw ?? "");
  if (!m || Number(m[1]) !== n) return null;
  const state = m[2] as "working" | "set" | "refused";
  const third = m[3];
  if (state === "working") return third !== undefined && /^\d+$/.test(third) && m[4] === undefined ? { state, reason: null, mb: Number(third) } : third === undefined ? { state, reason: null, mb: null } : null;
  if (third !== undefined && /^\d+$/.test(third)) return null;
  return { state, reason: third ?? null, mb: m[4] !== undefined ? Number(m[4]) : null };
}
/**
 * Card x4b: once the extension says "set", the site uploads the file on its own account's line (gemini's tile busy); the file
 * wait restarts from that moment and gains this many bytes a second's worth of time (396 MB: about 396 s more), the turn's time
 * left still ending it. Turn 333: mid40's 38 MB took 21 s there.
 */
export const HANDOFF_UPLOAD_BYTES_PER_S = 1024 * 1024;
/** Card x4a: a handoff file's wait is not ended at the file wait while the extension's megabytes moved within this long. */
export const HANDOFF_MOVE_MS = 20_000;
/**
 * Said in every phase (card x6-fix (d)): the first live turn's phase 1 ended on code the model wrote itself (plan
 * 698c71e). Everything but the given code is clicks and page reads.
 */
/**
 * Card h1c, its first step (the manager's ruling of 24 November): from the send on, the driver never answers the site.
 * The one exception is k6's own message, which names the which-browser option it clicks. The polls' codes still run
 * with a card standing (k6's question is one, and the turn must read the reply place to reach it); the driver's line
 * says so, and our code counts those lines (`standing`) for h1c's measure.
 */
/** Card t1c: the tools rule a turn reads its menu by: the mode's own where the driver gives one, else the site's. */
export function toolsRuleOf(d: SiteDriver, mode: string): SiteDriver["tools"] {
  const own = d.tools.byMode?.[mode];
  return own ? { ...d.tools, ...own, ...(own.completeName === undefined ? { completeName: undefined } : {}), ...(own.sub === null ? { subEntry: undefined } : {}) } : d.tools;
}

/**
 * Card h1c (c): the button words a driver's STANDING line names, kept for the turn's event only: a short control label
 * each, at most four, the line at most 60 characters; anything else is dropped and counted.
 */
export function cardWordsOf(said: string): string[] | null {
  const line = (/^\s*STANDING:?\s*(.*)$/m.exec(said)?.[1] ?? "").split("\n")[0]!.trim();
  // Turn 233 (02:19Z, 24 November): the line was prose and was dropped. Quoted labels are taken wherever they stand.
  // Card k1c (turn 252): taken whole, up to 60 each; one that is only punctuation (the ", " between two long ones) is
  // never a label.
  const quoted = [...line.matchAll(/["“]([^"“”]*)["”]/g)].map((m) => m[1]!.trim()).filter((w) => /[\p{L}\p{N}]/u.test(w));
  if (quoted.length) return quoted.length <= 4 && quoted.every((w) => w.length <= 60) ? quoted : null;
  if (!line || line.length > 60) return null;
  const labels = line.split(/\s*[,;|]\s*/).map((w) => w.replace(/^["'“”‘’]+|["'“”‘’.]+$/g, "").trim()).filter(Boolean);
  if (!labels.length || labels.length > 4 || labels.some((w) => w.length > 30)) return null;
  return labels;
}

/**
 * Card t1d: the answer inside a mode's frame, by position: everything after the first line that is exactly the head
 * and before a last line that is exactly the tail (blank lines around them aside); null where either is not there, the
 * head comes after the tail, or nothing is left between them. Never a search inside the answer.
 */
export function stripFrame(text: string, frame: { head: RegExp; tail: RegExp }): string | null {
  const lines = text.split("\n");
  let end = lines.length - 1;
  while (end >= 0 && lines[end]!.trim() === "") end--;
  if (end < 0 || !frame.tail.test(lines[end]!.trim())) return null;
  const head = lines.findIndex((line) => frame.head.test(line.trim()));
  if (head < 0 || head >= end) return null;
  const inside = lines.slice(head + 1, end).join("\n").trim();
  return inside === "" ? null : inside;
}

/** Card h1c: the sentence a standing card ends an acting turn with (kind needs_input by its middle words). */
export function cardStoodDetail(site: string): string {
  return `${site} asked for an approval or a choice: its own tool stopped to ask the owner, and nothing answered it; the conversation waits in the owner's history`;
}

/** Card t1b: the coarse word check on a Task input, named as coarse wherever it refuses. */
export const SCHEDULE_WORDS = /\b(?:schedul\w*|remind(?:er|ers|s)?|recurr\w*|repeat(?:ing|edly)?|every (?:day|morning|evening|night|hour|week|weekday|month|year|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|each (?:day|morning|evening|week|month)|daily|weekly|monthly|hourly)\b/i;

/**
 * Card t1e (the manager's ruling of 1 December, contract 1.3.32-draft §5.7): on Task's grade and synthesize, whose input
 * is mostly other models' prose (where "recurring" or "repeatedly" are ordinary words), the schedule check reads phrases
 * that ask for a standing action, not single words. It reads the whole composed input, quoted answers included. Still a
 * check on words: it can refuse a harmless input and miss a request worded otherwise.
 */
export const SCHEDULE_PHRASES = new RegExp(
  "\\b(?:" +
    [
      "remind me",
      "(?:set|create|add)(?: up)? (?:a|an) reminder",
      "schedule (?:a|an|this|it|that|the|me|my)",
      "scheduled (?:action|task|reminder)s?",
      "(?:recurring|repeating) (?:task|reminder|action|event)s?",
      "every (?:day|morning|evening|night|week|weekday|monday|tuesday|wednesday|thursday|friday|saturday|sunday) at \\d\\w*",
      "(?:daily|weekly|monthly|hourly) (?:reminder|task|action)s?",
    ].join("|") +
    ")\\b",
  "i",
);

/** bloomwinnow's form of a later turn, one user message (contract §5.7): this line first, the earlier prompts and answers, then a line that says the new prompt follows. */
const LATER_TURN = /^The conversation so far, in order:[ \t]*\r?\n/;
const NEW_PROMPT = /^\[The prompt to answer now\][ \t]*\r?$/gm;

/**
 * Whether Task's input asks for a schedule, a reminder or a recurrence, by its words. A first answer is read for the coarse words. In a later turn of a conversation only the new prompt is, what
 * follows the last line that announces it, since an answer before it may say "weekly" of anything; the rest is read for the phrases, as a `grade` is, and so are the instructions beside it.
 */
export function asksForSchedule(step: string | undefined, input: readonly SeatMessage[]): boolean {
  const text = compose(input);
  if (step !== "respond") return SCHEDULE_PHRASES.test(text);
  const said = input.filter((m) => m.role === "user" && m.content.trim() !== "");
  const whole = said[0]?.content.trim() ?? "";
  const mark = said.length === 1 && LATER_TURN.test(whole) ? [...whole.matchAll(NEW_PROMPT)].at(-1) : undefined;
  const prompt = mark ? whole.slice(mark.index + mark[0].length).trim() : "";
  // Not in that form, or with nothing after the line: read as ever.
  return prompt === "" ? SCHEDULE_WORDS.test(text) : SCHEDULE_WORDS.test(prompt) || SCHEDULE_PHRASES.test(text);
}

export const NO_CARD_CLICK =
  "Never click any control in the reply place, or in a card that asks for an approval, a choice or a confirmation. If one stands, touch nothing else, still run the codes above, and begin your one line with STANDING: then only the card's own button labels, each in double quotes, separated by commas, nothing else.";

/**
 * Card G7 (turn 381: after the first close took the group's only tab, the creates in the close's steps failed three times, "This session
 * has no tab group of its own … Call tabs_context_mcp with createIfEmpty: true first", and the new chat was never read): a tab for the
 * close's steps is asked of tabs_context_mcp with createIfEmpty set to true first, which makes the group where there is none, and
 * tabs_create_mcp is called only when that names no tab.
 */
export const NEW_TAB_WORDS = "Call tabs_context_mcp with createIfEmpty set to true first; it makes your tab group if you have none and names its tabs. Use a tab it names; create a new tab with tabs_create_mcp only if it names none.";

export const ONLY_GIVEN =
  "javascript_tool may run only the code these messages give, copied character for character, never code of your own. Do everything else (opening a menu, choosing in it, switching a mode, turning on the temporary chat) by clicks, and read the page with find, read_page or a screenshot. " +
  // The page's code under a name (card b1): a page loaded anew has lost it, and its calls say so.
  'If a code answers {"seat":"missing"}, the page was loaded anew: run the setup code from the first message (the one that answers {"seat":"boot"}) once, then that code again.';

/**
 * Which of the runner's snippets refused code comes nearest, by the longest common start, and the offset where they
 * part (card x6-fix (a)). Names only and an offset: never the code.
 */

export type SeatError =
  | "invalid"
  | "unavailable"
  | "rate_limited"
  | "auth_required"
  | "challenge"
  | "timeout"
  | "input_mismatch"
  | "sent_before_gate"
  | "selection_not_shown"
  | "site_error"
  | "cancelled"
  | "file_refused"
  | "failed";

/** Card k5 (plan b178424): `switched_off` and `switched_on` say the account's switch was made and put back, by kind. */
export type SeatStatus = "opened" | "selected" | "switched_off" | "sent" | "generating" | "browser_chosen" | "finished" | "switched_on" | "asked" | "running";

/** Card EA1b: an answered turn whose putting back ended with no word on the page. */
const PUT_BACK_UNFINISHED = "the putting back did not finish";

export interface SeatTurnRequest extends SeatRequest {
  input: SeatMessage[];
  /** The bridge's own step name ("respond"), kept for the record only. */
  step?: string;
  /** When the turn must have answered, epoch ms; at most SEAT_DEADLINE_MS.max from now. */
  deadlineMs?: number;
  requestId?: string | null;
  /** The bridge's request was cancelled or expired (re-read every 10 s): the turn stops where it can (card t1, commit 4). */
  cancelled?: () => boolean;
  /** Each trace status as it is stamped, for the bridge's items. */
  onStatus?: (status: SeatStatus | "retried", at: string) => void;
  /** The request takes a mode whose site searches on its own (card x7; contract 0b95ca9); without it such a mode is refused. */
  acceptSiteSearch?: boolean;
  chat?: "temporary" | "ordinary";
  acting?: boolean;
  /** Contract gemini-by-code §3: only the page driver may work it; it never goes to Claude's. Absent, the page driver tries first where it can, and Claude's after it. */
  driver?: "code";
  /** Card u2 (plan 65e29de): files into the box with the last user message, in order; images only, one a turn. */
  files?: SeatFileClaim[];
  /** Card b1: taken from the bridge, so it waits for a busy runner up to its deadline; never set by the route. */
  fromBridge?: boolean;
  /** Front door card F3: the turn id bloomwinnow's requests of one panel share; never two of one group on one vendor or plan. */
  group?: string;
  /** Front door card F3: the candidates in order (every one a web site); the runner never sees them, placement turns each into a request. */
  candidates?: Candidate[];
  /**
   * Card g1 (plan fbc9d20): waits for a busy runner in arrival order as a bridge request does, without the bridge's hold:
   * the heartbeat's `busy` stays true for bloomwinnow while such a turn holds the runner. googlong's queue sets it.
   */
  waits?: boolean;
  /**
   * Card g1 (the manager's ruling): read the reply's own links, one more model step, only for a caller that asks;
   * absent, no links call is made and the answer carries no `links`. googlong's queue sets it.
   */
  links?: boolean;
  /**
   * Start-and-check (plan e57aee4, the manager's seven limits): a first answer that starts the site's research harness
   * and is answered `running` with a run to check; only where the site's report can be read (gemini), named with its
   * research tool, `chat: "ordinary"`, no files, never acting.
   */
  long?: boolean;
  /** Start-and-check: a check of a run this caller started; nothing else of the request is read. */
  check?: { run: string };
  /** Start-and-check (limit 3): who asks, set by the transport (`route`, `bridge`, `googlong`); a run answers its own. */
  caller?: string;
  /** Card V4: run by hand on this machine (`POST /api/seat` from its own loopback), which goes on where the site is another node's to use. Set by the route alone. */
  byHand?: boolean;
  /**
   * Card f3: the caller's answer carries no bytes (googlong's envelope), so no picture or file is taken: no download
   * click, no copy. `media` is still read and counted, and each item is in `notTaken` as `caller`.
   */
  takesNothing?: boolean;
  /**
   * Card EA1b: the answer is returned only when the turn is whole, the page put back included (the daily test reads `restored` from the record at once). Absent, an ordinary
   * turn's ok answer goes out as soon as it is read (card EA1).
   */
  whole?: true;
  /**
   * Card g1: a caller's own check where the turn would start, beside the day's budget (so exact however many wait): its
   * refusal's words, refused `rate_limited`, or null to go on. googlong's ceiling (contract §5.12).
   */
  admit?: () => string | null;
}

/**
 * A trace item: each status with the time its proof arrived; `asked` (start-and-check, limit 1) also says what the run
 * asked before it started, by kind only (`plan`, `question`), and what was answered (`start`, our fixed line).
 */
export interface SeatTraceItem {
  status: SeatStatus;
  at: string;
  asked?: "plan" | "question";
  answered?: "start" | "line";
}

/**
 * Start-and-check: a long run's answer that is not its report: `running` (check again after `retryAfter` seconds), or
 * `ended` where a finished run's address is gone (24 hours after its final state, limit 5): its state and its report's
 * size and checksum, no text.
 */
export type SeatRunAnswer = { ok: true; status: "running"; turnId: number | null; run: string; retryAfter: number; trace: SeatTraceItem[] } | { ok: true; status: "ended"; turnId: null; run: string; state: "done"; reply: { chars: number; fnv: number }; trace: SeatTraceItem[] };

export type SeatAnswer =
  | {
      ok: true;
      turnId: number;
      response: { text: string; by: SeatSelection["by"] & { label: string | null; /** Contract gemini-by-code §4: who worked the turn. */ driver?: "code" | "claude"; chat?: "temporary" | "ordinary"; memory?: "on" | "off" | null; memorySaved?: boolean | null; acting?: true; files?: number }; artifacts: SeatArtifact[]; finish: "stop"; reply: SeatReply; media?: SeatMedia; links?: { url: string; label: string }[]; linksTruncated?: true; linksRead?: false; chips?: { shown: number; read: number } };
      /** The images' and files' bytes, for the bridge's upload only (cards a1, f2); never sent by the route or kept in the record. */
      files?: { name: string; mime: string; data: Buffer }[];
      /** The input as the box read it back at the gate, canonical (plan 550496d); whether the raw text differed. */
      input: { chars: number; fnv: number; rawDiffers: boolean | null; reformatted?: true; files?: { n: number; sha256: string }[] };
      trace: SeatTraceItem[];
    }
  | SeatRunAnswer
  | {
      ok: false;
      turnId: number | null;
      error: SeatError;
      /** The runner's own words, as the record keeps them. */
      detail: string;
      /** Which of the code's causes (card e1; contract 1ab40f2), where the code has more than one; else absent. */
      kind?: string;
      /** For the owner's eyes (card e1): which site, what happened, whether trying again can help. */
      message: string;
      /** Trying the same request again can help and nothing was typed or sent (plan ac7c646); absent otherwise. */
      retry?: true;
      /** Whether the input may have been sent (card k2, plan 01d7d55): true where it cannot be told; the runner always says. */
      sent?: boolean;
      /** Card u2: the refused file's n (`detail.n`), for `file_refused`. */
      n?: number;
      /** Card b1: on a busy refusal, seconds until the running turn's time limit, else 120 (`detail.retryAfter`). */
      retryAfter?: number;
      /** Front door card F3: where every candidate was passed over for allowance, the earliest reset stated. */
      until?: string;
      trace: { status: SeatStatus; at: string }[];
    };

/**
 * The reply's measure (card r2): `from` "copy" when the text is the reply's own Copy control's, the rendered text's
 * length and checksum then kept beside it; "rendered" when it is the element's text.
 */
/** An image the turn took from the page (card a1; contract 7674d96): our name, its type, length and hash; `path` the bridge's. */
/**
 * The reply's media (card t1), counts only: pictures, file download controls not a picture's own, and (card f2) the
 * site's document panels, which are not brought back. `notTaken`: each picture or file shown that did not come back,
 * by its number among its own and why (NotTaken); absent where all came.
 */
export interface SeatMedia {
  images: number;
  downloads: number;
  documents: number;
  notTaken?: { of: "image" | "file"; n: number; reason: NotTaken }[];
}

/** At most this many files a reply (card f2): our cap on files in, FILE_CAPS.count, the same way out. */
export const FILES_MAX = FILE_CAPS.count;
/** The longest a file's download is waited for after its click (card f2), within the turn's own time left. */
export const FILE_DOWNLOAD_WAIT_MS = 120_000;
/** What a file's wait leaves the turn for its closing messages (card f2). */
export const FILE_CLOSE_MS = 60_000;

export interface SeatArtifact {
  /** Card f2: an image, or a downloaded file's kind by its extension (`other` where it is none of these). */
  kind: TakenKind;
  mime: string;
  bytes: number;
  sha256: string;
  name: string;
  path?: string;
}

export type SeatReply = { chars: number; fnv: number; from: "copy" | "rendered"; rendered?: { chars: number; fnv: number } };

/** Card P1: the modifier of paste and select-all in the keys the driver presses: the Command key on a Mac (as before), Control elsewhere. */
export function modifierKey(platform: NodeJS.Platform): "cmd" | "ctrl" {
  return platform === "darwin" ? "cmd" : "ctrl";
}

export interface SeatRunnerDeps {
  /** Card lw-restart-turns: names work that a restart would cut, by its kind alone; returns what ends it (`Registry.underWay`). */
  underWay?: (label: string) => () => void;
  /** Card P1: the OS the daemon runs on (src/main.ts passes `process.platform`): what "this computer's Chrome" is, the keys the driver is told to press, the clipboard. Absent, a Mac's, as before linuxbox. */
  platform?: NodeJS.Platform;
  store: Store;
  /** Card V4: true while a site's account is another node's to use (its `seat-<site>` hold, or none on a node that is not the mini). Absent, never. */
  elsewhere?: (site: SeatSite) => boolean;
  /** Card P1c: a live peer holds the site's identity now (`Holds.peerHolds`): a turn refused as used elsewhere then says `retry: true`. Absent, never. */
  peerHolds?: (site: SeatSite) => boolean;
  /**
   * Card P1d (§14.2a, ruling 3): the hold's document written now with what this node has just made open or owed on the site (a long run's start, a
   * switch about to be turned off, a put-back owed), before the caller goes on. Absent, nothing is carried.
   */
  carry?: (site: SeatSite, turnStart?: boolean) => Promise<void>;
  config: () => SeatsConfig | null;
  /** The browse runner's exclusive queue: a job holding the owner's Chrome, after any browse call queued. */
  exclusive: <T>(job: (config: BrowseConfig) => Promise<T>) => Promise<T> | null;
  /** Whether that queue holds anything now; a request that only onebrowser's code may work is then refused, not queued. Absent, never. */
  queued?: () => boolean;
  makeRunning: () => boolean;
  pasteboard: Pasteboard;
  record: (event: { level: EventLevel; type: string; msg: string }) => void;
  /** A restore that did not match, or one that did (null). */
  noteRestore: (site: SeatSite, left: { found: string; left: string; words?: string } | null) => void;
  spawn?: (command: string, args: string[], options: SpawnOptions) => ChildProcess;
  now?: () => Date;
  /** The OpenRouter table's rows; injected in tests. */
  table?: () => OpenRouterRow[];
  /** Card ML1: a level runs on the newest version of its line, as the published catalog says (src/seats/lines.ts). */
  lines?: SeatLevelLines;
  /** The least time a turn needs; leastMs by default, injected in tests. */
  leastMs?: (method: "paste" | "type", parts: readonly string[]) => number;
  /** A site whose turns were refused for a selection not shown twice running: its own reading is asked for. */
  askReading?: (site: SeatSite) => void;
  /** Card SO1: a turn that ended at the site's sign-in page (`auth_required`), or one that was answered. */
  sawSignIn?: (site: SeatSite, sight: "signed_out" | "good") => void;
  /** The page code's name for a turn (card b1): random, `__s_` and 8 hex digits; fixed in tests. */
  snippetName?: () => string;
  /** A site's catalog changed by a turn's own observation (card x7: its mode's `refusing`), for the bridge's push. */
  onStored?: (stored: StoredSeatCatalog) => void;
  /** Tabs of a turn's session left open in the owner's Chrome after its closing messages (card F2). */
  noteTabsLeft?: (site: SeatSite, count: number, why?: string) => void;
  /** The labels of the tools a turn found on (the owner's own connector names go here only), or null when none. */
  noteTools?: (site: SeatSite, labels: string[] | null, chat?: "temporary" | "ordinary") => void;
  /**
   * The one new file born in the download folder since a click, taken (cards a1, f2: an image by its first bytes, or
   * any file by its extension), or why not; absent, nothing is taken by download.
   */
  downloads?: (since: number, opts: TakeOptions) => Promise<Take>;
  /**
   * Whether the download folder may be used now (plan 94d0331): false while the daemon's last probe read it blocked or
   * refused, and before that probe answers; then a turn does not try the download step at all.
   */
  downloadsReady?: () => boolean;
  /**
   * Card w2a: the folder a local probe arms a structure read in, null where there is none. A turn reads its reply
   * element's structure (tags, attribute names, no text, no address) only when `structure.armed` in this folder holds
   * the turn's request id, and writes it to `structure-<id>.json` here, never to the answer, an event or the store. The
   * gate is a file only this machine's own sessions can make, never a field of a request.
   */
  probeDir?: () => string | null;
  /** Card p1: false, no daemon put-back retry after a turn (tests that are not about it); absent, it runs. */
  putBackRetry?: boolean;
  /** How long a copied image is waited for (IMAGE_COPY_WAIT_MS by default; short in tests). */
  imageCopyWaitMs?: number;
  /**
   * Card u2 (plan 65e29de): a file's bytes from bloomwinnow's outbox, by the request's id and the claim (the bridge's
   * one get); absent, only the local route's inline bytes can go in. Throws with service and status only.
   */
  fetchFile?: (requestId: string, claim: SeatFileClaim) => Promise<Buffer>;
  /** Card x4: one file of the outbox streamed to `dest` (0600), counted and hashed as it goes, within `ceiling`; used in place of `fetchFile` where present. */
  fetchFileTo?: (requestId: string, claim: SeatFileClaim, dest: string, ceiling: number) => Promise<{ bytes: number; sha256: string }>;
  /** The parent of each turn's folder of files (filesRoot() by default; a test's own). */
  filesRoot?: string;
  /** How long one file is waited for in the box (FILE_WAIT_MS by default; short in tests). */
  fileWaitMs?: number;
  /** Card x4a: how long a handoff file's megabytes may stand still before its wait is over (a test's own). */
  handoffMoveMs?: number;
  /** Card x4b: the upload rate the wait after "set" allows for (HANDOFF_UPLOAD_BYTES_PER_S; a test's own). */
  uploadBytesPerS?: number;
  /**
   * Card x1 (plan 35f8cc7): the references the handoff extension fetches a turn's files by. Absent, no turn uses the way. A
   * turn uses it only where the page shows the extension present; otherwise the site's own way (paste, input) stands.
   */
  handoff?: Handoffs;
  /** The line to onebrowser's extension for the page driver (page-turn.ts), which works the plainest turn with no AI model. Absent, no turn uses it. */
  pageLine?: PageLine;
  /** Which accounts the owner's Chromes here are signed in to (src/seats/chrome-accounts.ts). */
  accounts?: Pick<ChromeAccounts, "key" | "reads" | "saw" | "shut">;
  /** A reading of a site's catalog runs: the code then waits its turn with everything else. */
  reading?: () => boolean;
  /** A test's: the page driver's waits and limits divided by this. */
  pageHurry?: number;
  /** Card x6: seconds above which a video is cut into parts, over the catalog's figure (0: never); a few seconds in tests, with a short clip. */
  cutAboveS?: number;
  /** Card x8: the most seconds of video a request may carry in one message, over the catalog's figure (0: none); a few seconds in tests, with a short clip. */
  videoSeconds?: number;
  /** Card x6: ffmpeg and ffprobe for the cut (their paths, a fake runner), injected in tests. */
  cutDeps?: CutDeps;
  /** Plan 0661ce1: how long a video or audio file stands in the box once attached (VIDEO_SETTLE_MS by default; short in tests). */
  fileSettleMs?: number;
  /**
   * Card k5: one browse call of the daemon's (the browse runner's own run), for putting back a switch a turn left off;
   * absent, a standing mark cannot be put back and the site's turns are refused while it stands.
   */
  browseOnce?: (request: BrowseRequest) => Promise<BrowseOutcome> | null;
  /** Card b1: a turn not taken from the bridge took or released the runner (the heartbeat is written then). */
  onBusyChange?: () => void;
  /** Front door card F3: every turn's ending, as the caller gets it (a site's sign-in, check or usage limit is kept for placement). */
  ended?: (request: SeatTurnRequest, answer: SeatAnswer) => void;
}

/** Card b1: how often a waiting bridge request looks again, beside being woken on release. */
export const WAIT_POLL_MS = 5_000;

/**
 * Card x6: a caller's video cut into parts: its n, how many parts, its whole length in seconds, how long the cut took, its name in the
 * turn's folder, its parts' names and their starts (seconds into the video, as ffprobe read each part's length).
 */
export interface CutNote {
  n: number;
  parts: number;
  seconds: number;
  ms: number;
  video: string;
  names: string[];
  starts: number[];
}

/** Card u2: how long one file is waited for in the box before the site is taken to have refused it. */
export const FILE_WAIT_MS = 30_000;

/**
 * Plan 0661ce1: how long a video or audio file stands in the box, after its tile shows, before the message is sent. Measured
 * once, with a 65 KB clip (gemini, 7 December): a pasted clip sent about 20 s after its tile (turns 325, 327) met the site's
 * own "error" reply; the same clip pasted, waited 60 s, then asked, was answered in every detail. Not a measure of any
 * size: a longer file may need longer, and nothing here says how much less would do.
 */
export const VIDEO_SETTLE_MS = 60_000;
/** Plan 0661ce1: what must still be left of the turn's time once the settle is over: the input, the send and a short reply. */
export const SETTLE_RESERVE_MS = 60_000;
/** The settle is waited in steps this long, so a cancelled request stops within one. */
const SETTLE_STEP_MS = 5_000;
/** Card k5: one put-back call's steps and time: open, the menu and its submenu, a click, a read, the close. */
export const SWITCH_STEPS = 30;
export const SWITCH_TIMEOUT_MS = 180_000;
/** Card u2: the steps one file may take: its way in, the reads, and up to fifteen waits. */
export const FILE_STEPS = 40;

/**
 * Card k5: the account switch's state in the last menu read that lists its row: "on", "off", or null where none did.
 */
export function switchState(results: readonly SnippetResult[], row: RegExp): "on" | "off" | null {
  for (const r of [...results].reverse()) {
    if (r.seat !== "menu" || !Array.isArray(r.items)) continue;
    const item = r.items.find((i) => typeof i[2] === "string" && row.test(i[2].trim()));
    if (!item) continue;
    if (item[1] === "true" || item[1] === "checked" || item[1] === "on") return "on";
    if (item[1] === "false" || item[1] === "unchecked" || item[1] === "off") return "off";
    return null;
  }
  return null;
}

/**
 * Card k6: the page code that finds the site's which-browser question (its text, by the rule's pattern, in main) and
 * the option rows near it (radios, options, buttons, labels within three levels of the question), each row's text cut
 * to 200 characters, at most 10. The rows are used to choose and never recorded.
 */
export function askCode(rule: NonNullable<SiteDriver["browserQuestion"]>): string {
  const q = `new RegExp(${JSON.stringify(rule.ask.source)},${JSON.stringify(rule.ask.flags)})`;
  // Read on turn 110's chat (17 November, 17:12Z): the card's words are not the owner's picture's, so it is found by
  // its shape first: a role=group whose list items' buttons carry device ids; the rows are those buttons. The words
  // are the second sign.
  return `(()=>{const Q=${q};const I=/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;const T=x=>(x.innerText||x.textContent||"").replace(/\\s+/g," ").trim();const m=document.querySelector("main")||document.body;const groups=[...m.querySelectorAll('[role="group"]')].filter(g=>[...g.querySelectorAll('[role="listitem"] button')].some(b=>I.test(T(b))));if(groups.length){const g=groups[groups.length-1];const rows=[...new Set([...g.querySelectorAll('[role="listitem"] button')].map(x=>T(x).slice(0,200)).filter(Boolean))].slice(0,10);return JSON.stringify({seat:"ask",question:true,rows})}const hits=[...m.querySelectorAll("*")].filter(e=>Q.test(e.innerText||e.textContent||""));if(!hits.length)return JSON.stringify({seat:"ask",question:false,rows:[]});const e=hits.reduce((a,b)=>(b.innerText||b.textContent||"").length<(a.innerText||a.textContent||"").length?b:a);let c=e;for(let i=0;i<3&&c.parentElement;i++)c=c.parentElement;const rows=[...new Set([...c.querySelectorAll('[role="radio"],[role="option"],[role="menuitem"],button,label')].map(x=>T(x).slice(0,200)).filter(Boolean))].slice(0,10);return JSON.stringify({seat:"ask",question:true,rows})})()`;
}

/** Card k5: one click on the switch's row in the tools menu's submenu, then its read with the submenu open. */
/**
 * Card C2: the words that open a tools rule's submenu: its `sub`, and where the rule has one, the `sub2` inside it. The same
 * words for the read, the switch and its put-back, so each reaches the row by the same path.
 */
export function opensSub(t: Pick<SiteDriver["tools"], "sub" | "sub2">): string {
  return `open its ${t.sub} entry (a submenu)${t.sub2 ? ` and, in it, its ${t.sub2} entry (a submenu)` : ""}`;
}

/** Card MT1: a read's words for a submenu the page shows on some visits only: opened, and the code run again, only where the run saw its entry. */
export function readsMore(t: Pick<SiteDriver["tools"], "sub">): string {
  return `If that code's answer lists an entry ${t.sub}, open that entry (a submenu) and, with it open, run the same code again; if it lists none, open nothing more.`;
}

/**
 * Card MT1: the words for one click on a tool's row. A row the read saw on the menu's top is clicked there, whatever submenu stands beside it;
 * any other, where the menu showed one, is looked for on the menu and then in it.
 */
export function clicksTool(t: Pick<SiteDriver["tools"], "open" | "sub">, label: string, more: MoreRead | undefined): string {
  if (!more?.shown || more.top.includes(label)) return `Open ${t.open} and click its entry "${label}" once`;
  return `Open ${t.open} and click its entry "${label}" once (where the menu itself does not list it, open its ${t.sub} entry, a submenu, and click it there)`;
}

/** Card C2: the list a refusal names: `sub`, or `sub` then `sub2`. */
function subName(t: Pick<SiteDriver["tools"], "sub" | "sub2">): string {
  return t.sub2 ? `${t.sub} > ${t.sub2}` : `${t.sub}`;
}

export function switchClick(d: SiteDriver, name: string, menuCode: string): string[] {
  return [
    `Open ${d.tools.open} and ${opensSub(d.tools)}. In it, click the row "${name}" once: the row itself, never the small switch inside it.`,
    `Then, with that submenu open (open ${d.tools.open} and the submenu again if they closed), run this code: ${menuCode}`,
    "Click nothing else. Close every menu with Escape.",
  ];
}

/**
 * Card f1: the files a box shows over the count before the first: the larger rise of its pictures (an image's
 * thumbnail) and of its remove controls (a document shows as a chip with its own remove control, not a picture).
 */
export function attachedOver(seen: Extract<SnippetResult, { seat: "files" }>, base: Extract<SnippetResult, { seat: "files" }>): number {
  return Math.max(seen.pics - base.pics, (seen.rm ?? 0) - (base.rm ?? 0), (seen.tiles ?? 0) - (base.tiles ?? 0));
}

/** The last files read in a turn's results (card u2). */
function filesIn(turn: { results: SnippetResult[] }): Extract<SnippetResult, { seat: "files" }> | null {
  return ([...turn.results].reverse().find((r) => r.seat === "files") as Extract<SnippetResult, { seat: "files" }> | undefined) ?? null;
}


/**
 * The least time a turn needs, by its input (bloomwinnow's rule, plan e82ef32: a turn that would pass its deadline is
 * refused at the start): opening and selecting, each piece in and read back, a short reply read, and putting back,
 * from card x3's 75 to 175 s turns and x5's 3 to 5 s pastes.
 */
export function leastMs(method: "paste" | "type", parts: readonly string[]): number {
  const input = method === "paste" ? parts.length * 15_000 : Math.ceil((parts[0]?.length ?? 0) / 600) * 1_000 + 15_000;
  // Opening, selecting, sending and a short wait for the reply (120 s, x3's turns), the input, and the reply's read.
  return 120_000 + input + REPLY_RESERVE_MS;
}

export { dayStart };

/** Refused before anything opens: why, as the contract's error and the runner's words. */
type Refusal = { error: SeatError; detail: string; retryAfter?: number };

/**
 * A put-back's reading: whether what lasts (a new chat) shows the target, the words for the row, the target itself
 * (card p1: the value owed on a failure), whether only the turn's own chat was wrong, and which attempt it was.
 */
export interface RestoreRead {
  matched: boolean;
  found: string;
  left: string;
  target?: string;
  chatOnly?: true;
  tried?: 2;
  /** Card w3d: what besides the model read otherwise at the close than as found: the mode switch, the temporary chat. */
  parts?: ("switch" | "temporary" | "level")[];
  /** Card ph2: the row's own words where the page as found was not read (there is then no model to name). */
  words?: string;
  /** Card lb2: the target's catalog mode, by its id, where its reading named one; kept with the debt. */
  mode?: string;
  /** Card wk1: the new chat was not drawn (or not read) at the close, after its rereads: neither restored nor not. */
  notRead?: true;
  /** Card GL1: the model reads as found, but the thinking level of the page as found was never read: not put back, and nothing is owed, since no reading can pay it. */
  levelUnread?: true;
  /** Card G1c: the site's product was left otherwise than found (a debt in `seat_product_owed`); the model's `matched` is its own. */
  product?: ProductLeft;
  /** Card G1c: no model was judged (the close had no restore of its own): the row is the product's alone. */
  productOnly?: true;
}

/** Card G1c: the site's product found and left, and the row's words for it. */
export interface ProductLeft {
  found: string;
  left: string;
  words: string;
}

/**
 * Card G1c: the site's restore row for a restore read: the model's and the product's, each named where it is owed; none where both read back.
 * The row stays open while either is owed.
 */
export function restoreRowOf(r: RestoreRead): { found: string; left: string; words?: string } | null {
  if (r.productOnly && r.product) return { found: r.product.found, left: r.product.left, words: r.product.words };
  if (!r.product) return r.matched ? null : { found: r.found, left: r.left, ...(r.words ? { words: r.words } : {}) };
  if (r.matched) return { found: r.product.found, left: r.product.left, words: r.product.words };
  return { found: r.found, left: r.left, words: `${r.words ?? `it found the model button reading "${r.found}" and left it reading "${r.left}"`}; ${r.product.words}` };
}

/** A turn's answer before the caller's sentence and flags are added (`#answered`). */
type RunnerAnswer = Exclude<SeatAnswer, { ok: false }> | (Omit<Extract<SeatAnswer, { ok: false }>, "message" | "kind" | "retry" | "sent"> & { placed?: boolean });

/** Start-and-check (limit 3): who asks, by the transport; a request names none on the route. */
export function callerOf(request: Pick<SeatTurnRequest, "caller" | "fromBridge" | "requestId">): string {
  return request.caller ?? (request.fromBridge === true ? "bridge" : request.requestId?.startsWith("googlong:") ? "googlong" : "route");
}

/** Card V4: thrown in the browser's queue, before a page is opened, where the site has gone to another node meanwhile. */
class SeatElsewhere extends Error {}

/** Card P1d: the hold's document written now (§14.2a); a failure is said, and changes the turn only where a long run's start control is about to be pressed. */
async function carried(deps: Pick<SeatRunnerDeps, "carry" | "record">, site: SeatSite, turnStart = false): Promise<boolean> {
  try {
    await deps.carry?.(site, turnStart);
    return true;
  } catch (error) {
    deps.record({ level: "warn", type: "seat.carry_failed", msg: `${site}: the hold's document could not be written with what is open or owed (${error instanceof Error ? error.message.slice(0, 80) : "unknown"})` });
    return false;
  }
}

/** A long run written down before its start control is pressed (`write`; false: it could not be, and nothing may be pressed), and taken back where nothing was pressed after all. */
interface StartRecord {
  write: (path: string | null, by: Record<string, unknown>) => Promise<boolean>;
  drop: () => void;
}

/** What a check says of a run whose start was cut off around its press. */
const mayWords = (run: SeatRun): string => (run.endedWhy === RUN_STARTING ? "; its start was cut off around the press, so it may or may not have started" : "");

export class SeatRunner {
  readonly #deps: SeatRunnerDeps;
  #busy = false;
  /** Card b1: the running turn's deadline, and whether it came from the bridge; the bridge requests waiting. */
  #busyUntil: number | null = null;
  #heldByBridge = false;
  /** The site the runner's turn is on; and the sites with a line of their own in use, by the code beside the runner, with until when. */
  #busySite: SeatSite | null = null;
  readonly #lanes = new Map<SeatSite, number>();
  /** Turns let past the day's budget and not yet in the store: two lines can start side by side, and the second must see the first. */
  readonly #starting = new Set<SeatTurnRequest>();
  readonly #freed: (() => void)[] = [];
  /** Turns refused for a selection not shown, running, by site. */
  readonly #missed = new Map<SeatSite, number>();
  /** The driver's state (card h2): null while it runs; a refusal holds requests off until cleared. */
  #driver: { why: "signed_out" | "allowance"; until?: string } | null = null;

  /** The driver's state for the heartbeat (card h2): ok, or why it cannot run and until when where known. */
  driverState(): { ok: true } | { ok: false; why: "signed_out" | "allowance"; until?: string } {
    return this.#driver ? { ok: false, ...this.#driver } : { ok: true };
  }

  /**
   * Card k5 (plan b178424): each standing switch mark (of `site`, or of every site) put back: one short browse call reads
   * the switch with its submenu open; read off, one more clicks its row once and reads again. Read on, the mark is
   * cleared and `seat.switch_restored` said; otherwise the mark stays and `seat.not_restored` says so. True when none
   * stands after.
   */
  async restoreSwitches(site?: SeatSite): Promise<boolean> {
    let ok = true;
    for (const mark of this.#deps.store.seatSwitchMarks()) {
      if (site && mark.site !== site) continue;
      // Card P1d (§14.2a, ruling 1): only the holder of the site puts anything back; what is left owed waits for the node that holds it (or for this one when it does).
      if (this.#deps.elsewhere?.(mark.site) === true) continue;
      // One at a time: two that each read it off would each click its row, and the second click would put it off again.
      const key = `${mark.site} ${mark.name}`;
      const job = this.#restoring.get(key) ?? this.#restoreSwitch(mark.site, mark.name).finally(() => this.#restoring.delete(key));
      this.#restoring.set(key, job);
      ok = (await job) && ok;
    }
    return ok;
  }

  readonly #restoring = new Map<string, Promise<boolean>>();

  async #restoreSwitch(site: SeatSite, name: string): Promise<boolean> {
    const driver = SITE_DRIVERS[site];
    const rule = driver.actingOffForAccount;
    const t = driver.tools;
    if (!rule || !this.#deps.browseOnce) return false;
    const menuCode = snippetsFor(driver).menuCode;
    const look = async (click: boolean): Promise<"on" | "off" | null> => {
      const results: SnippetResult[] = [];
      const steps = click ? switchClick(driver, name, menuCode) : [`Open ${t.open} and ${opensSub(t)}; with it open, run this code: ${menuCode}`, "Click nothing else. Close every menu with Escape."];
      try {
        const call = this.#deps.browseOnce!({
          prompt: [`Open ${driver.home} in a new tab (a new empty chat).`, ...steps, "Type nothing and send nothing. Then close every tab in your tab group with tabs_close_mcp.", ONLY_GIVEN, "Answer DONE."].join("\n"),
          effort: 2,
          hosts: [site],
          maxSteps: SWITCH_STEPS,
          disallow: PAGE_READS,
          timeoutMs: SWITCH_TIMEOUT_MS,
          rules: { snippets: { allowed: () => new Set([menuCode]), onResult: (_code, text, failed) => { const r = failed ? null : parseSnippet(text); if (r) results.push(r); } } },
        });
        if (!call) return null;
        await call;
      } catch {
        return null;
      }
      return switchState(results, rule.row);
    };
    let state = await look(false);
    if (state === "off") state = await look(true);
    if (state === "on") {
      this.#deps.store.clearSeatSwitch(site, name);
      this.#deps.record({ level: "info", type: "seat.switch_restored", msg: `${site}: "${name}", left off by an earlier turn, was put back on and read on` });
      return true;
    }
    this.#deps.record({ level: "warn", type: "seat.not_restored", msg: `${site}: "${name}", left off by an earlier turn, could not be read back on (${state ?? "not read"}); the mark is kept` });
    return false;
  }

  /** A call of the driver's that succeeded elsewhere (a scheduled reading): the driver runs (card h2). */
  driverOk(): void {
    this.#driver = null;
  }

  /**
   * A call of the driver's elsewhere (a scheduled reading) that ended on the CLI's own error result: its text, read as a
   * turn reads it, sets the same state (plan 0f0eabd). The refusal it found, or null when the text is not one.
   */
  driverSaid(text: string): { why: "signed_out" | "allowance"; until?: string } | null {
    const refused = driverRefusal(text);
    if (refused) this.#refusedBy(refused);
    return refused;
  }

  /** Card h2: a spent allowance waits its stated reset, else DRIVER_WAIT_MS; signed out waits a call that runs. */
  #refusedBy(refused: { why: "signed_out" | "allowance"; until?: string }): void {
    const now = (this.#deps.now ?? (() => new Date()))();
    this.#driver = refused.why === "allowance" ? { why: "allowance", until: refused.until ?? new Date(now.getTime() + DRIVER_WAIT_MS).toISOString() } : { why: "signed_out" };
  }

  constructor(deps: SeatRunnerDeps) {
    this.#deps = deps;
  }

  get busy(): boolean {
    return this.#busy;
  }

  /** Card EA1: a turn has answered and its page is being put back: the runner is busy, and a next request of the bridge is not taken until it is free. */
  #puttingBack = 0;
  get puttingBack(): boolean {
    return this.#puttingBack > 0;
  }
  readonly #backWaiters: (() => void)[] = [];
  /** Card EA1: resolves once no answered turn's page is being put back (at once where none is). */
  backDone(): Promise<void> {
    return this.#puttingBack === 0 ? Promise.resolve() : new Promise((resolve) => this.#backWaiters.push(resolve));
  }

  /**
   * A turn's whole tools read kept in the catalog (card x7, contract 901a7bf): the mode's `refusing` set while a tool a
   * request cannot turn off is on (search aside, which `searchAlwaysOn` and `acceptSiteSearch` carry), and taken off when
   * none is; the catalog pushed when it changed. The labels go only to the local attention row.
   */
  #observeTools(site: SeatSite, modeId: string, read: ToolsRead, chat: "temporary" | "ordinary" = "temporary"): void {
    const on = refusingKinds(site, read);
    // Card n3: the mark's age kept apart from the catalog, renewed on every whole read that finds a kind on.
    if (on.length) this.#deps.store.setSeatToolMark(site, modeId, on, (this.#deps.now ?? (() => new Date()))());
    else this.#deps.store.clearSeatToolMark(site, modeId);
    // Card m1: neither search nor a kind the daemon switches around a turn (claude.ai's connector, k5) refuses a turn, so
    // neither raises the owner's row; the row had come back after every claude.ai turn since restarts wiped it.
    const labels = read.labels.filter((l) => {
      const kind = toolKindOf(SITE_DRIVERS[site], l);
      // Card C3: nor does a row the site tolerates by name.
      return !isTolerated(SITE_DRIVERS[site], l) && kind !== "search" && !(SITE_RULES[site].switches ?? []).includes(kind);
    });
    this.#deps.noteTools?.(site, labels.length ? labels : null, chat);
    const stored = this.#deps.store.seatCatalog(site);
    if (!stored) return;
    const before = stored.catalog.modes.find((m) => m.id === modeId)?.refusing ?? null;
    // Card G0: a reading's `not_drivable` mark stands until a reading finds the mode; a turn's tools read does not clear it.
    if (before?.kind === "not_drivable") return;
    // Card CN1: which connector is on, by our own names (an unknown one is "another connector"); the labels go no further than the comparison.
    const connectors = connectorNames(site, read.labels.filter((l) => !isTolerated(SITE_DRIVERS[site], l) && on.includes(toolKindOf(SITE_DRIVERS[site], l)) && (toolKindOf(SITE_DRIVERS[site], l) === "connector" || toolKindOf(SITE_DRIVERS[site], l) === "browser")));
    const catalog = withRefusing(stored.catalog, modeId, on.length ? { kind: "tools", toolsOn: on, connectors } : null);
    const after = catalog.modes.find((m) => m.id === modeId)?.refusing ?? null;
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    const next: StoredSeatCatalog = { site, readAt: stored.readAt, catalog, dropped: stored.dropped, check: stored.check, ...(stored.taken ? { taken: stored.taken } : {}) };
    this.#deps.store.putSeatCatalog(next);
    if (stored.refused) this.#deps.store.refuseSeatReading(site, stored.refused);
    this.#deps.onStored?.(this.#deps.store.seatCatalog(site) ?? next);
  }

  /**
   * The seat turns started today in the seats block's zone, against `daily_turns`; null without the block. With a prefix
   * (card g1), only the turns whose request id starts with it, as googlong's ceiling counts them, on the same day.
   */
  turnsToday(requestIdPrefix?: string): { count: number; budget: number } | null {
    const config = this.#deps.config();
    if (!config) return null;
    const now = (this.#deps.now ?? (() => new Date()))();
    const starting = [...this.#starting].filter((r) => requestIdPrefix === undefined || (r.requestId ?? "").startsWith(requestIdPrefix)).length;
    return { count: this.#deps.store.countSeatTurnsSince(new Date(dayStart(config.timezone, now)), requestIdPrefix) + starting, budget: config.daily_turns };
  }

  /** One turn, its error (if any) given its kind and the owner's sentence (card e1). */
  async turn(request: SeatTurnRequest): Promise<SeatAnswer> {
    // Said at once and not after a wait for the runner; asked again as the turn starts.
    const why = request.driver === "code" ? this.#codeWhyNot(request) : null;
    if (why !== null) return this.#answered(request, { ok: false, turnId: null, error: "unavailable", detail: why, trace: [] });
    if (request.check) {
      // A check's answer names its run's site, for the caller that started it only (an unknown run and another's alike).
      const run = typeof request.check.run === "string" ? this.#deps.store.seatRun(request.check.run) : null;
      const site = run && run.caller === callerOf(request) ? run.site : request.site;
      return this.#answered({ ...request, site }, await this.#checkRun(request));
    }
    // Card b1 (plan 8312342): a bridge request taken while another turn holds the runner waits for it, up to what its
    // own deadline leaves; refused busy only when that would pass first.
    // Card g3 (googlong's claude.ai refusal of 01:56Z): every waiter is woken when a turn ends, and only the first to
    // start holds the runner; one that meets it held goes back to waiting while its deadline still leaves room.
    // Contract gemini-by-code §3: one that only the code may work is never held for the runner; its sender has another seat for it.
    const code = request.driver === "code";
    const waits = !code && (request.fromBridge === true || request.waits === true);
    for (;;) {
      // Card EA1c: one that does not wait for another's turn still waits where only the page of an answered one is being put back. With nothing to wait for it takes the runner at once.
      if (waits || (this.puttingBack && !code)) await this.#waitFree(request, waits ? undefined : () => this.puttingBack);
      const answer = await this.#turn(request);
      if (waits && !answer.ok && answer.turnId === null && answer.error === "rate_limited" && /seat turn is already running/.test(answer.detail) && this.#room(request) > 0 && !request.cancelled?.()) continue;
      return this.#answered(request, answer);
    }
  }

  /** The runner's answer as the caller gets it: a refusal's sentence, its kind, `retry`, `sent`, `retryAfter`. */
  #answered(request: SeatTurnRequest, answer: RunnerAnswer): SeatAnswer {
    const out = this.#shaped(request, answer);
    try {
      this.#deps.ended?.(request, out);
    } catch {
      // What is kept of an ending never changes the answer.
    }
    // Contract gemini-by-code §3: whatever ended it before Send is one answer for the caller; what is kept above is the ending's own (a check still stops the site).
    // A turn that began and of which it isn't known that nothing was sent keeps its own error.
    if (request.driver !== "code" || answer.ok || out.ok || answer.error === "invalid" || answer.error === "cancelled" || (answer.turnId !== null && answer.placed !== false)) return out;
    return { ok: false, turnId: answer.turnId, ...codeRefusal(request.site, answer.detail), trace: answer.trace };
  }

  #shaped(request: SeatTurnRequest, answer: RunnerAnswer): SeatAnswer {
    if (answer.ok) return answer;
    const kind = seatErrorKind(answer.error, answer.detail);
    const said = operatorMessage(request.site, answer.error, kind, answer.detail);
    // Agreed with bloomwinnow (plan ac7c646): `retry` exactly where the sentence says trying again can help and nothing
    // was sent (card p2, plan cc81504: an input placed and not sent counts as nothing sent, its chat closed unsent);
    // never on a refusal by the site's sign-in or check, an unavailable seat or an invalid request.
    // And the site's own failure where the reply goes (kind `page`, card g2, plan 90fd136), though the input was sent: the
    // same request answered on the next try (turns 68 and 69).
    // Card k2: an acting request is never sent twice: no `retry` after the send, the site's own failure included.
    // Card P1c (§14.2): a turn refused as used elsewhere never sent anything (`sent: false`) and says `retry: true` when a live peer holds the site then.
    const elsewhereSite = kind === "elsewhere" ? (/^another machine uses (\S+) now/.exec(answer.detail)?.[1] ?? null) : null;
    const handedOver = elsewhereSite !== null && (SEAT_SITES as readonly string[]).includes(elsewhereSite) && this.#deps.peerHolds?.(elsewhereSite as SeatSite) === true;
    const retry = handedOver || ((!answer.placed || (kind === "page" && request.acting !== true)) && !NEVER_RETRY.has(answer.error) && /\bTrying again\b[^.]*\bcan help\b/.test(said));
    const { placed: placedBy, ...rest } = answer;
    const placed = elsewhereSite !== null ? false : placedBy;
    // Card g3 (googlong's 4bedb78): where the input was sent and `retry` is withheld, the sentence says so too.
    const message = !retry && placed === true && /Trying again can help\.$/.test(said) ? said.replace(/Trying again can help\.$/, "Asking again can help; the message was sent, so asking again sends it again.") : said;
    // Card u2: the refused file's n, as its detail names it.
    const n = answer.error === "file_refused" ? Number(/\bfile (\d+)\b/.exec(answer.detail)?.[1] ?? NaN) : NaN;
    // Card b1: a busy refusal says when to try again: what is left of the running turn's time limit, else 120 s.
    const retryAfter = answer.retryAfter ?? (kind === "busy" ? this.#retryAfter() : undefined);
    // Start-and-check (limit 2): the site's own limit stops long runs there until the owner is back.
    // Card r2: held in the store, through any restart, until the owner acknowledges its row.
    if ((request.long === true || request.check) && answer.error === "rate_limited" && kind === "site" && (SEAT_SITES as readonly string[]).includes(request.site)) {
      this.#deps.store.markSeatLongStop(request.site as SeatSite);
      this.#deps.record({ level: "warn", type: "seat.long_stopped", msg: `${request.site} showed its own usage limit on a long run; long runs there wait until the owner acknowledges its row` });
    }
    return { ...rest, ...(kind ? { kind } : {}), message, ...(retry ? { retry: true as const } : {}), sent: placed === true, ...(Number.isInteger(n) ? { n } : {}), ...(retryAfter !== undefined ? { retryAfter } : {}) };
  }

  /** Ends the line that names what holds the runner. */
  #ended: (() => void) | undefined;

  /** Contract chrome-accounts §2: whether the code can work turns on a site beside the runner now. */
  laneOk(site: SeatSite): boolean {
    return LANE_SITES.includes(site) && this.#deps.pageLine?.lanes === true && this.codeOk(site);
  }

  /** The site whose own line a request goes in, being one the code takes; null: the runner's. */
  laneOf(request: SeatTurnRequest): SeatSite | null {
    const site = request.site as SeatSite;
    return !request.candidates && LANE_SITES.includes(site) && this.#deps.pageLine?.lanes === true && this.#deps.reading?.() !== true && this.#paged(request) ? site : null;
  }

  /** A turn is on the site, whoever works it. */
  siteBusy(site: string): boolean {
    return this.#lanes.has(site as SeatSite) || (this.#busy && this.#busySite === site);
  }

  /** What keeps a request waiting: a turn on its own site, and where it needs the runner, any the runner has. */
  #blocked(request: SeatTurnRequest): boolean {
    return this.siteBusy(request.site) || (this.#busy && this.laneOf(request) === null);
  }

  /** A site's own line taken, until the function it gives back is called; null where a turn is on the site. */
  takeLane(site: SeatSite, until: number): (() => void) | null {
    if (this.siteBusy(site) || this.#deps.reading?.() === true) return null;
    this.#lanes.set(site, until);
    return () => {
      this.#lanes.delete(site);
      for (const wake of this.#freed.splice(0)) wake();
    };
  }

  /** Resolves once no turn of the code is on the site. */
  async laneFree(site: SeatSite): Promise<void> {
    while (this.#lanes.has(site)) await this.#nextFree(WAIT_POLL_MS);
  }

  /** Until something is let go, or `ms` at most. */
  #nextFree(ms: number): Promise<void> {
    return new Promise<void>((done) => {
      const timer = setTimeout(done, ms);
      timer.unref?.();
      this.#freed.push(() => {
        clearTimeout(timer);
        done();
      });
    });
  }

  /** Card b1: the runner held by a turn, until its deadline; whether that turn came from the bridge. */
  #hold(until: number, fromBridge: boolean, label: string, site: SeatSite): void {
    this.#busy = true;
    this.#busySite = site;
    this.#ended = this.#deps.underWay?.(label);
    this.#busyUntil = until;
    this.#heldByBridge = fromBridge;
    if (!fromBridge) this.#deps.onBusyChange?.();
  }

  /** Card b1: the runner free again; the bridge requests waiting for it are woken, in the order they came. */
  #release(): void {
    const local = this.#busy && !this.#heldByBridge;
    this.#busy = false;
    this.#busySite = null;
    this.#busyUntil = null;
    this.#heldByBridge = false;
    this.#ended?.();
    this.#ended = undefined;
    for (const wake of this.#freed.splice(0)) wake();
    if (local) this.#deps.onBusyChange?.();
  }

  /**
   * Card b1: while another turn holds the runner, wait for it to be released, so long as the request's deadline still
   * leaves the least time a turn needs after the wait; otherwise go on, and the turn is refused busy as before.
   */
  /** Card g3: what the request's deadline leaves beyond the least time a turn needs, ms; 0 or less, no room. */
  #room(request: SeatTurnRequest): number {
    const now = (this.#deps.now ?? (() => new Date()))().getTime();
    const deadline = request.deadlineMs ?? now + SEAT_DEADLINE_MS.default;
    let least = 120_000 + REPLY_RESERVE_MS;
    try {
      const text = compose(request.input);
      least = (this.#deps.leastMs ?? leastMs)("paste", pieces(text, SITE_DRIVERS[request.site as SeatSite]?.pasteLimit ?? 3_000));
    } catch {
      // An input that will not compose is refused by the turn itself.
    }
    return deadline - least - now;
  }

  /** Card EA1c: with `only`, no longer than that holds (a request that waits for a page being put back, not for a turn). */
  async #waitFree(request: SeatTurnRequest, only: () => boolean = () => true): Promise<void> {
    const now = () => (this.#deps.now ?? (() => new Date()))().getTime();
    const deadline = request.deadlineMs ?? now() + SEAT_DEADLINE_MS.default;
    let least = 120_000 + REPLY_RESERVE_MS;
    try {
      const text = compose(request.input);
      least = (this.#deps.leastMs ?? leastMs)("paste", pieces(text, SITE_DRIVERS[request.site as SeatSite]?.pasteLimit ?? 3_000));
    } catch {
      // An input that will not compose is refused by the turn itself.
    }
    while (this.#blocked(request) && only() && !request.cancelled?.()) {
      const left = deadline - least - now();
      if (left <= 0) return;
      await this.#nextFree(Math.min(left, WAIT_POLL_MS));
    }
  }

  /** Card b1: seconds until the running turn's time limit, where known; else 120. */
  #retryAfter(): number {
    const now = (this.#deps.now ?? (() => new Date()))().getTime();
    // Card g3: at most RETRY_AFTER_MAX_S: the busy turn's deadline is its limit, not its length (gemini's took 141 s of
    // a 900 s limit at 01:56Z).
    return this.#busy && this.#busyUntil !== null ? Math.max(1, Math.min(RETRY_AFTER_MAX_S, Math.ceil((this.#busyUntil - now) / 1000))) : 120;
  }

  /** Card b1: a turn not taken from the bridge holds the runner now (the heartbeat's `busy`). */
  /** Card c1: the bridge requests waiting for the runner, so a test of ours never goes ahead of them. */
  get waiting(): number {
    return this.#freed.length;
  }

  get busyLocally(): boolean {
    return this.#busy && !this.#heldByBridge;
  }

  /**
   * Card b2: a long start whose `running` answer could not be written to its caller (the bridge's tries spent): the run
   * is let go, state `failed` with `endedWhy: "undelivered"`, so it holds no site's slot; it is not stopped on the site.
   * A later check by its starter answers from the row.
   */
  letGoUndelivered(run: string): void {
    const row = this.#deps.store.seatRun(run);
    if (!row || row.state !== "running") return;
    this.#deps.store.updateSeatRun(run, { state: "failed", endedWhy: "undelivered", finishedAt: (this.#deps.now ?? (() => new Date()))().toISOString() });
    this.#deps.record({ level: "warn", type: "seat.long_undelivered", msg: `${row.site} ${row.mode}: a long run's start could not be written to its caller, so the run was let go and its site's slot freed; it is left as it stands in the owner's history` });
  }

  /**
   * Card p1: the daemon's own put-back of a value owed on the site, once, when the runner is free after a turn whose
   * two attempts read wrong (or that died before its put-back). It holds the runner like a turn; no message is sent and
   * no input placed; counted as no turn. Read right in the chosen chat and in a fresh one: the debt and the site's
   * restore row go. Otherwise both stay, its try counted, and the next turn's put-back aims at the owed value again.
   */
  /** Card au-b (3): what a site's standing restore row was raised for besides the label, by the turn that raised it. */
  readonly #restoreParts = new Map<SeatSite, string[]>();

  async #retryPutBack(site: SeatSite): Promise<void> {
    const owed = this.#deps.store.seatRestoreOwed(site);
    const productOwed = this.#deps.store.seatProductOwed(site);
    if ((!owed && !productOwed) || this.#busy || this.#lanes.has(site) || this.#deps.makeRunning()) return;
    // Card P1d (§14.2a, ruling 1): only the holder of the site puts anything back. A turn that ends after the hold went to a peer leaves what it owes in the hold's
    // document (the holder puts it back), and opens no page here.
    if (this.#deps.elsewhere?.(site) === true) return;
    const clock = this.#deps.now ?? (() => new Date());
    const deadline = clock().getTime() + PUT_BACK_MS;
    this.#hold(deadline, false, `seat put-back ${site}`, site);
    try {
      const driver = SITE_DRIVERS[site];
      const selection: SeatSelection = { site, mode: "", clicks: [], effort: null, tools: [], by: { site, mode: "", modelLabel: "", names: null, effort: null, tools: [] } };
      // Card s7: the owed label's own effort values, from the catalog (the stub selection names no mode), so that the
      // put-back's read finds the level among the picker's checked items as a turn's own read does.
      const modes = modeKeysOf(this.#deps.store.seatCatalog(site)?.catalog.modes);
      const values = owed ? owedEffortValues(modes, owed.found, owed.mode) : null;
      const job = this.#deps.exclusive((config) => {
        const one = new Session(this.#deps, config, driver, selection, "", "type", [""], deadline, [], values, null, null, false, [], false);
        // Card G1c: with no model owed, the daemon's own put-back is the owed product's alone.
        if (owed) {
          one.putBackOnly = owed.found;
          one.owedMode = owed.mode;
        } else one.productOnly = true;
        // Card lb1: the owed label is read, judged and chosen in the mode the page shows.
        one.modes = modes;
        return one.run();
      });
      if (!job) return;
      const outcome = await job;
      if (owed) this.#deps.store.triedSeatRestore(site);
      if (productOwed) this.#deps.store.triedSeatProduct(site);
      if (outcome.tabsLeft) this.#deps.noteTabsLeft?.(site, outcome.tabsLeft, outcome.tabsWhy);
      const modelRead = owed ? outcome.restore?.matched === true : true;
      if (owed && modelRead) this.#deps.store.clearSeatRestore(site);
      // Card G1c: the row goes only where neither the model nor the product is still owed; the product's debt is cleared by the session that read it back.
      if (modelRead && !outcome.restore?.product) {
        // Card au-b (3, audit finding 16): the debt judged the label only; a row raised for something else (the mode
        // switch, the temporary chat, the level) stays, said in the event.
        const stood = this.#restoreParts.get(site) ?? [];
        if (!stood.length) this.#deps.noteRestore(site, null);
      } else if (outcome.restore?.product) this.#deps.noteRestore(site, restoreRowOf(outcome.restore));
      if (!owed) {
        this.#deps.record({ level: outcome.restore?.product ? "warn" : "info", type: "seat.put_back", msg: `${site}: the daemon's own put-back ${outcome.restore?.product ? "did not read" : "read"} the owed product` });
        return;
      }
      // Card GL1: a debt whose thinking level was never read is paid by its model alone, and says so.
      const bare = SITE_DRIVERS[site].picker?.confirmOnly === true && levelMissing(owed.found, values);
      this.#deps.record({ level: modelRead ? "info" : "warn", type: "seat.put_back", msg: `${site}: the daemon's own put-back ${modelRead ? "read" : "did not read"} the owed "${owed.found}" (it read "${outcome.restore?.left ?? "(not read)"}"${modelRead || !outcome.detail ? "" : `; ${outcome.detail}`})${bare ? "; its thinking level was never read, so only the model is judged" : ""}; counted as no turn` });
    } catch (error) {
      this.#deps.record({ level: "warn", type: "seat.put_back", msg: `${site}: the daemon's own put-back broke: ${(error as Error).message}` });
    } finally {
      this.#release();
    }
  }

  /**
   * Start-and-check: a check of a run (limits 3 to 6). Answered from the run's row alone where that is enough: an
   * unknown run, or another caller's, alike; a final state; a check before its `retryAfter`, with no browser. Otherwise
   * the runner is taken as for any turn and the run's conversation is opened (`#driveCheck`). Still running: the next
   * wait (5, 10, then 15 minutes), counted as no turn; past 120 minutes from the start, `timeout`. Its report read: an
   * ordinary answer, counted as one turn.
   */
  /**
   * Card r2 (B): a run past its 120 minutes ends `timeout` wherever a row is read, so a caller that stops checking
   * never holds its site's one long-run slot; no browser, no visit; its later check answers `timeout` from the row.
   */
  #expireRuns(): void {
    for (const id of this.#deps.store.expireSeatRuns(LONG_LIMIT_MS, (this.#deps.now ?? (() => new Date()))())) {
      const run = this.#deps.store.seatRun(id);
      this.#deps.record({ level: "warn", type: "seat.long_timeout", msg: `${run?.site ?? "a site"} ${run?.mode ?? ""}: a long run had no report read ${LONG_LIMIT_MS / 60_000} minutes after its start, so it ended timeout from its row; it is left as it stands in the owner's history` });
    }
  }

  async #checkRun(request: SeatTurnRequest): Promise<RunnerAnswer> {
    const trace: SeatTraceItem[] = [];
    const clock = this.#deps.now ?? (() => new Date());
    this.#deps.store.clearSeatRunAddresses(clock());
    this.#expireRuns();
    const id = request.check?.run;
    const run = typeof id === "string" && /^[0-9a-f]{24}$/.test(id) ? this.#deps.store.seatRun(id) : null;
    if (!run || run.caller !== callerOf(request)) return { ok: false, turnId: null, error: "invalid", detail: "there is no long run by that id for this caller", trace };
    // Card s1 (3): a run ended `timeout` by its limit is visited once more, while its address is kept, by the caller
    // that started it: a report there is read; none, and its address goes, so later checks answer from the row.
    if (run.state === "timeout" && !run.address) return { ok: false, turnId: null, error: "timeout", detail: `the long run had no report ${LONG_LIMIT_MS / 60_000} minutes after its start; it stands in the owner's history${mayWords(run)}`, trace, placed: true };
    const late = run.state === "timeout";
    if (run.state === "failed") return { ok: false, turnId: null, error: "failed", detail: run.endedWhy === "undelivered" ? "the long run's start could not be written to its caller, so the run was let go; it stands in the owner's history" : "the long run's conversation could not be checked as ours, so nothing of it was read", trace, placed: true };
    if (run.state === "done" && !run.address) return { ok: true, status: "ended", turnId: null, run: run.id, state: "done", reply: { chars: run.reportChars ?? 0, fnv: run.reportFnv ?? 0 }, trace };
    const asked = clock().getTime();
    if (run.state === "running" && asked < Date.parse(run.nextCheckAt)) return { ok: true, status: "running", turnId: null, run: run.id, retryAfter: Math.max(1, Math.ceil((Date.parse(run.nextCheckAt) - asked) / 1000)), trace };
    if (this.#elsewhere(run.site, request)) return { ok: false, turnId: null, error: "unavailable", detail: elsewhereWords(run.site), trace };
    const driver = SITE_DRIVERS[run.site];
    if (!driver.long || !run.address) return { ok: false, turnId: null, error: "unavailable", detail: `${run.site}'s report cannot be read, so the run cannot be checked${mayWords(run)}`, trace };
    const waits = request.fromBridge === true || request.waits === true;
    if (waits || this.puttingBack) await this.#waitFree({ ...request, site: run.site, input: request.input?.length ? request.input : [{ role: "user", content: "check" }] }, waits ? undefined : () => this.puttingBack);
    if (this.#driver && (this.#driver.why === "signed_out" || !this.#driver.until || asked < Date.parse(this.#driver.until))) return { ok: false, turnId: null, error: "unavailable", detail: this.#driver.why === "signed_out" ? "the driver is signed out of Claude, so no seat turn can run" : "the driver is waiting out its Claude allowance, so no seat turn can run", trace };
    if (this.#busy || this.#lanes.has(run.site)) return { ok: false, turnId: null, error: "rate_limited", detail: "a seat turn is already running", trace };
    if (this.#deps.makeRunning()) return { ok: false, turnId: null, error: "rate_limited", detail: "a make is using the browser", trace };
    const today = this.turnsToday();
    if (today && today.count >= today.budget) return { ok: false, turnId: null, error: "rate_limited", detail: "the day's seat budget is spent", trace };
    const deadline = Math.min(request.deadlineMs ?? asked + LONG_CHECK_MS, asked + LONG_CHECK_MS);
    this.#hold(deadline, request.fromBridge === true, `seat check ${run.site}`, run.site);
    this.#starting.add(request);
    try {
      const by = (run.by ?? {}) as SeatSelection["by"] & { label?: string | null };
      const selection: SeatSelection = { site: run.site, mode: run.mode, clicks: [], effort: null, tools: [], by };
      const job = this.#deps.exclusive(async (config) => {
        if (this.#elsewhere(run.site, request)) throw new SeatElsewhere();
        const one = new Session(this.#deps, config, driver, selection, "", "type", [""], deadline, trace, null, request.cancelled ?? null, request.onStatus ?? null, false, [], true);
        one.runCheck = { address: run.address!, gateLen: run.gateLen, gateFnv: run.gateFnv };
        one.links = request.links === true;
        return one.run();
      });
      if (!job) return { ok: false, turnId: null, error: "unavailable", detail: "browse is not configured", trace };
      const outcome = await job.catch((error: unknown) => {
        if (error instanceof SeatElsewhere) return null;
        throw error;
      });
      if (outcome === null) return { ok: false, turnId: null, error: "unavailable", detail: elsewhereWords(run.site), trace };
      if (outcome.tabsLeft) this.#deps.noteTabsLeft?.(run.site, outcome.tabsLeft, outcome.tabsWhy);
      const at = clock();
      const checks = run.checks + 1;
      if (!outcome.ok) {
        if (outcome.notOurs) this.#deps.store.updateSeatRun(run.id, { checks, state: "failed", finishedAt: at.toISOString() });
        else if (late) this.#deps.store.updateSeatRun(run.id, { checks, address: null });
        this.#deps.record({ level: "warn", type: "seat.long_check_failed", msg: `${run.site} ${run.mode}: a check of a long run ended ${outcome.error}: ${outcome.detail}; this check counts no turn` });
        return { ok: false, turnId: null, error: outcome.error, detail: `${outcome.detail}${mayWords(run)}`, trace, placed: true };
      }
      if (outcome.runState === "running") {
        if (late) {
          // Its one late visit found no report: answered from the row from now on.
          this.#deps.store.updateSeatRun(run.id, { checks, address: null, endedWhy: null });
          this.#deps.record({ level: "info", type: "seat.long_checked", msg: `${run.site} ${run.mode}: a long run ended timeout had no report on its one late visit; later checks answer from its row` });
          return { ok: false, turnId: null, error: "timeout", detail: `the long run had no report ${LONG_LIMIT_MS / 60_000} minutes after its start; it stands in the owner's history`, trace, placed: true };
        }
        if (at.getTime() - Date.parse(run.startedAt) >= LONG_LIMIT_MS) {
          this.#deps.store.updateSeatRun(run.id, { checks, state: "timeout", finishedAt: at.toISOString(), endedWhy: null });
          this.#deps.record({ level: "warn", type: "seat.long_timeout", msg: `${run.site} ${run.mode}: a long run had no report ${LONG_LIMIT_MS / 60_000} minutes after its start; it is left running in the owner's history` });
          return { ok: false, turnId: null, error: "timeout", detail: `the long run had no report ${LONG_LIMIT_MS / 60_000} minutes after its start; it stands in the owner's history`, trace, placed: true };
        }
        const wait = LONG_STEPS_S[Math.min(checks, LONG_STEPS_S.length - 1)]!;
        this.#deps.store.updateSeatRun(run.id, { checks, nextCheckAt: new Date(at.getTime() + wait * 1000).toISOString(), endedWhy: null });
        this.#deps.record({ level: "info", type: "seat.long_checked", msg: `${run.site} ${run.mode}: a long run is still running (check ${checks}); this check counts no turn; next in ${wait / 60} minutes` });
        return { ok: true, status: "running", turnId: null, run: run.id, retryAfter: wait, trace };
      }
      // The report read: one turn counted (limit 4), its record as any turn's, sizes and checksums only.
      const text = outcome.text;
      this.#starting.delete(request);
      const turnId = this.#deps.store.startSeatTurn({ requestId: request.requestId ?? null, site: run.site, mode: run.mode, inputChars: run.inputChars, inputFnv: run.inputFnv, method: null, pieces: null }, new Date(asked));
      this.#deps.store.finishSeatTurn(turnId, { ...outcome.end, by: { ...by, check: run.id.slice(0, 6) } }, at);
      this.#deps.store.updateSeatRun(run.id, { checks, state: "done", finishedAt: at.toISOString(), reportChars: text.length, reportFnv: fnv1a(text), endedWhy: null });
      this.#deps.record({ level: "info", type: "seat.completed", msg: `${run.site} ${run.mode}: a long run's report read, ${text.length} characters (check ${checks}); counted as one turn` });
      return {
        ok: true,
        turnId,
        response: { text, by: { ...by, label: by.label ?? null, driver: "claude", chat: "ordinary", memory: null, memorySaved: null }, artifacts: [], finish: "stop", reply: { chars: text.length, fnv: fnv1a(text), from: "rendered" }, ...(outcome.media ? { media: outcome.media } : {}), ...(outcome.links ? { links: outcome.links.items, ...(outcome.links.cut ? { linksTruncated: true as const } : {}), ...(outcome.links.unread ? { linksRead: false as const } : {}) } : {}) },
        input: { chars: run.inputChars, fnv: run.inputFnv, rawDiffers: null },
        trace,
      };
    } catch (error) {
      return { ok: false, turnId: null, error: "failed", detail: `the runner broke: ${(error as Error).message}`, trace, placed: true };
    } finally {
      this.#starting.delete(request);
      this.#release();
    }
  }

  async #turn(request: SeatTurnRequest): Promise<RunnerAnswer> {
    const trace: { status: SeatStatus; at: string }[] = [];
    const refused = this.#refusal(request);
    if ("error" in refused) return { ok: false, turnId: null, ...refused, trace };
    const { selection, driver, mode, text, method, parts, mark } = refused;
    const now = this.#deps.now ?? (() => new Date());
    // The page driver tries first; false once it has. A turn let through to test a tools mark needs the tools read, which it doesn't do.
    let pageFirst = !mark && this.#paged(request);
    // Worked by the code in the site's own line, beside whatever the runner does elsewhere; else in the runner's.
    const lane = pageFirst ? this.laneOf(request) : null;
    if (lane === null && this.#busy) return { ok: false, turnId: null, error: "rate_limited", detail: "a seat turn is already running", trace };
    if (!pageFirst && request.driver === "code") return { ok: false, turnId: null, error: "unavailable", detail: "one of the site's tools was on when it was last looked at, and the code can't look again", trace };
    if (!pageFirst && this.#driverAway(now().getTime())) return { ok: false, turnId: null, ...this.#awayRefusal(), trace };
    const deadline = Math.min(request.deadlineMs ?? now().getTime() + SEAT_DEADLINE_MS.default, now().getTime() + SEAT_DEADLINE_MS.max);
    // Plan 0661ce1: each video or audio file's settle is time the turn must have, as the file's own wait is.
    const settling = (request.files ?? []).filter((f) => ["video", "audio"].includes(kindOf(f.mime))).length;
    const least = (this.#deps.leastMs ?? leastMs)(method, parts) + (request.files?.length ?? 0) * (this.#deps.fileWaitMs ?? FILE_WAIT_MS) + settling * (this.#deps.fileSettleMs ?? VIDEO_SETTLE_MS);
    if (deadline - now().getTime() < least) {
      return { ok: false, turnId: null, error: "timeout", detail: `the deadline leaves ${Math.round((deadline - now().getTime()) / 1000)} s; an input of ${text.length} characters needs at least ${Math.round(least / 1000)} s`, trace };
    }
    const label = `seat turn ${driver.site}`;
    let leaveLane: (() => void) | null = null;
    let holds = lane === null;
    if (lane === null) this.#hold(deadline, request.fromBridge === true, label, driver.site);
    else {
      const leave = this.takeLane(lane, deadline);
      if (!leave) return { ok: false, turnId: null, error: "rate_limited", detail: "a seat turn is already running", trace };
      const ended = this.#deps.underWay?.(label);
      leaveLane = () => (ended?.(), leave());
    }
    this.#starting.add(request);
    const release = () => {
      this.#starting.delete(request);
      if (holds) this.#release();
      leaveLane?.();
      holds = false;
      leaveLane = null;
    };
    /** The runner too, for a turn the code passes on to Claude's driver: waited for as long as that driver would still have time. */
    const takeRunner = async (): Promise<boolean> => {
      while (this.#busy && !request.cancelled?.() && deadline - now().getTime() > least) await this.#nextFree(Math.min(WAIT_POLL_MS, deadline - now().getTime() - least));
      if (this.#busy || request.cancelled?.() || deadline - now().getTime() < least) return false;
      this.#hold(deadline, request.fromBridge === true, label, driver.site);
      return (holds = true);
    };
    // Card n3: the one request let through to test a turn's tools mark, stamped before anything opens.
    if (mark) {
      const at = now();
      this.#deps.store.testSeatToolMark(driver.site, mode.id, at);
      const hours = Math.floor((at.getTime() - Math.max(Date.parse(mark.setAt), mark.testedAt ? Date.parse(mark.testedAt) : 0)) / 3_600_000);
      this.#deps.record({ level: "info", type: "seat.mark_retest", msg: `${driver.site} ${mode.id}: the tools mark (${mark.kinds.join(", ")}), ${hours} h since it was set or last tested, is tested by this request's tools read` });
    }
    // Card k5: a switch an earlier turn left off on this site is put back first; while it cannot be, nothing opens.
    if (this.#deps.store.seatSwitchMarks().some((m) => m.site === driver.site) && !(await this.restoreSwitches(driver.site))) {
      release();
      return { ok: false, turnId: null, error: "unavailable", detail: `${driver.site}'s tools switch, left off by an earlier turn, could not be put back, so its tools are not known; nothing was typed`, trace };
    }
    // Card u2: the files fetched and checked before anything opens; a refusal here opens nothing and counts no turn.
    let fileDir: string | null = null;
    let files: SeatFile[] = [];
    // Card x6: the caller's own files as sent (the answer's `input.files`), the cuts made of them, and the message as it is typed:
    // the caller's text, with one line more before its last user message where a video was cut.
    let callerFiles: SeatFile[] = [];
    let cuts: CutNote[] = [];
    let unread: number[] = [];
    let sendText = text;
    let sendMethod = method;
    let sendParts = parts;
    // Card x7: on a mode that asks again (gemini's chat) a turn that carried video or audio sends the caller's last user message once more
    // after the site's error, in the same conversation and with no file; never for an acting request, which is never sent twice.
    let reask: { text: string; method: "paste" | "type"; parts: string[] } | null = null;
    if (request.files?.length) {
      const got = await this.#fetchFiles(request);
      if ("detail" in got) {
        release();
        this.#deps.record({ level: "warn", type: "seat.file_refused", msg: `${driver.site} ${mode.id}: ${got.detail}` });
        return { ok: false, turnId: null, error: "file_refused", detail: got.detail, trace };
      }
      ({ dir: fileDir, files, callerFiles, cuts, unread } = got);
      const rules = SITE_RULES[driver.site].files;
      const last = request.input.filter((m) => m.role === "user").map((m) => m.content.trim()).filter(Boolean).at(-1);
      if (rules.reaskMedia === true && rules.mode === mode.id && request.acting !== true && last && files.some((f) => f.kind === "video" || f.kind === "audio")) {
        const laid = this.#layout(last, driver);
        if (!("detail" in laid)) reask = { text: last, method: laid.method, parts: laid.parts };
      }
      if (cuts.length) {
        const lines = cuts.map((c) => cutLine(c.video, c.names, c.starts, c.seconds));
        const at = request.input.map((m) => m.role).lastIndexOf("user");
        sendText = compose([...request.input.slice(0, at), { role: "user", content: lines.join("\n") }, ...request.input.slice(at)]);
        const laid = this.#layout(sendText, driver);
        const settles = files.filter((f) => ["video", "audio"].includes(kindOf(f.mime))).length > 0 ? 1 : 0;
        const need = "detail" in laid ? 0 : (this.#deps.leastMs ?? leastMs)(laid.method, laid.parts) + files.length * (this.#deps.fileWaitMs ?? FILE_WAIT_MS) + settles * (this.#deps.fileSettleMs ?? VIDEO_SETTLE_MS);
        const refusal = "detail" in laid ? laid.detail : deadline - now().getTime() < need ? `the deadline leaves ${Math.round((deadline - now().getTime()) / 1000)} s; the video cut into ${files.length} parts and an input of ${sendText.length} characters need at least ${Math.round(need / 1000)} s` : null;
        if (refusal) {
          removeFiles(fileDir);
          release();
          return { ok: false, turnId: null, error: "detail" in laid ? "unavailable" : "timeout", detail: refusal, trace };
        }
        if (!("detail" in laid)) ({ method: sendMethod, parts: sendParts } = laid);
      }
    }
    this.#starting.delete(request);
    const turnId = this.#deps.store.startSeatTurn({
      requestId: request.requestId ?? null,
      site: driver.site,
      mode: mode.id,
      inputChars: text.length,
      inputFnv: fnv1a(canon(text)),
      method,
      pieces: parts.length,
    });
    // Card DT1 (contract multi-node §14.2c): the hold's document names this turn before the turn opens its page, so that a machine that dies in the middle of it does not lose it
    // for the day's number. A document that cannot be written is said (`seat.carry_failed`) and the turn goes on, as before; the next renewal writes it.
    await carried(this.#deps, driver.site, true);
    let end: SeatTurnEnd = { outcome: "failed", error: "the turn did not start", by: null, gate: null, rawDiffers: null, replyChars: null, replyFnv: null, timings: null, steps: null, tokens: null, restored: null };
    // Card w2 (plan cf90d6d): a turn that runs out of time is answered at once, and its session goes on to put the page
    // back and close its tabs under the close's own limit; the record, the restore and the event follow when it ends,
    // and the runner stays busy until then.
    let deferred = false;
    let byPage = false;
    // Whether the page driver sent the message: true from its start, since it can't be told if something here breaks, until its ending says otherwise.
    let pageSent = false;
    let pagePassed = false;
    const finishUp = async () => {
      // The page driver uses no pasteboard, so what the owner has copied stays.
      if (!byPage) await this.#deps.pasteboard.clear().catch(() => undefined);
      // Card u2: the turn's folder of files removed, whatever the outcome.
      removeFiles(fileDir);
      this.#deps.store.finishSeatTurn(turnId, end);
      const msg =
        `${driver.site} ${mode.id}: ${end.outcome === "ok" ? `answered ${end.replyChars} characters${end.error ? ` (${end.error})` : ""}` : end.error}; ` +
        `input ${text.length} characters by ${method}${parts.length > 1 ? ` in ${parts.length} pieces` : ""}, gate ${end.gate ?? "not reached"}, ` +
        (byPage ? "worked by the page driver with no AI model, " : "") +
        `restored ${end.restored === null ? "unknown" : end.restored ? "yes" : "no"}` +
        (files.length ? `; files ${fileFacts(files)}` : "") +
        (cuts.length ? `; cut ${cuts.map((c) => `file ${c.n} (${c.seconds} s) into ${c.parts} parts in ${c.ms} ms`).join(", ")}` : "") +
        // Card h1c (c): a standing card's own button words (the product's labels), local to the event.
        (cardWords.length ? `; a card stood: ${cardWords.map((w) => `"${w}"`).join(", ")}` : "") +
        // Card C5: what the tools gate refused on, local to the event (turn 362's refusal named nothing and the labels were not kept).
        (blocked.length ? `; on and not tolerated: ${blocked.map((w) => JSON.stringify(w)).join(", ")}` : "") +
        // Card k1: what our code read of the card (local to the event; its text cut to 200).
        (cardRead ? `; card read: ${JSON.stringify(cardRead.found ? { how: cardRead.how, role: cardRead.role, tag: cardRead.tag, n: cardRead.n, labels: cardRead.labels, len: cardRead.len, text: cardRead.text } : { found: false })}` : "") +
        // Card k1b: the controls around it, by role, label and whether in the card, and its expander's state.
        (cardShape ? `; card shape: ${JSON.stringify(cardShape.dropped ? { dropped: true, n: cardShape.n } : { n: cardShape.n, items: cardShape.items.slice(0, 12), expanded: cardShape.expanded })}` : "");
      if (end.outcome === "ok") this.#deps.record({ level: "info", type: "seat.completed", msg });
      else this.#deps.record({ level: "warn", type: "seat.failed", msg });
      release();
      // Card p1: a put-back still owed after this turn's two attempts (or none made): the daemon's own, once, now.
      if (owesNow && this.#deps.putBackRetry !== false) void this.#retryPutBack(driver.site);
      // Card k5: so is a switch the turn could not read back on: it is the owner's own, and the site's next turn may be hours away.
      if (switchLeft && this.#deps.putBackRetry !== false) void this.restoreSwitches(driver.site).catch(() => undefined);
    };
    let owesNow = false;
    let switchLeft = false;
    let cardWords: string[] = [];
    // Card C5: the labels that refused the turn at its tools gate, for the turn's event only (the owner's own names), never an answer.
    let blocked: string[] = [];
    let cardRead: SessionOutcome["cardRead"] | null = null;
    let cardShape: SessionOutcome["cardShape"] | null = null;
    const observe = (outcome: SessionOutcome) => {
      end = outcome.end;
      byPage = outcome.page === true;
      if (outcome.cardWords?.length) cardWords = outcome.cardWords;
      if (outcome.cardRead) cardRead = outcome.cardRead;
      if (outcome.cardShape) cardShape = outcome.cardShape;
      // Card p1: the debt. A put-back that read wrong where it lasts (a new chat), or a turn that died before its
      // put-back once it had read the page, owes the value it aimed at (or found); the first owed is kept. One that
      // reads the owed value pays it.
      const owed = this.#deps.store.seatRestoreOwed(driver.site);
      if (outcome.restore?.matched) {
        if (owed) {
          this.#deps.store.clearSeatRestore(driver.site);
          const target = outcome.restore.target ?? owed.found;
          this.#deps.record({ level: "info", type: "seat.put_back", msg: `${driver.site}: a turn's put-back read the owed "${owed.found}"${norm(target) === norm(owed.found) ? "" : ` as "${target}" (its thinking level was never read; the one this turn found was put back)`}; nothing is owed` });
        }
      } else if (outcome.restore?.levelUnread) {
        // Card GL1: the model reads as owed and the level was never read when the page was found, so no reading can ever pay the rest: the debt ends here, said, instead of standing for ever.
        if (owed) {
          this.#deps.store.clearSeatRestore(driver.site);
          this.#deps.record({ level: "warn", type: "seat.put_back_ended", msg: `${driver.site}: the owed "${owed.found}" (since ${owed.owedSince}) is ended, not paid: the model reads as owed, but its thinking level was never read, so it cannot be put back; check the thinking level there` });
        }
      } else if (outcome.restore && !outcome.restore.chatOnly && outcome.restore.target) {
        if (owed) this.#deps.store.levelSeatRestore(driver.site, owed.found, outcome.restore.target);
        else this.#deps.store.oweSeatRestore(driver.site, outcome.restore.target, turnId, undefined, outcome.restore.mode ?? null);
        owesNow = true;
      } else if (owed && !outcome.restore && outcome.end.timings?.["restoreUnjudged"] === 1) {
        // Card s7: a levelled debt the turn could not judge (its picker not read) stays owed, and the daemon's own put-back
        // reads it now; no row is raised for it.
        owesNow = true;
      } else if (!outcome.restore && outcome.foundRead && outcome.asFound) {
        // Card GL1: a debt with no level takes the one this turn read before it ended.
        if (owed) this.#deps.store.levelSeatRestore(driver.site, owed.found, driver.picker?.confirmOnly ? debtAim(owed.found, outcome.asFound, mode.effort?.values ?? null) : owed.found);
        else this.#deps.store.oweSeatRestore(driver.site, outcome.asFound, turnId, undefined, outcome.asFoundMode ?? null);
        owesNow = true;
      }
      // Card P1d: what is owed to the owner's account is in the hold's document before the daemon's own put-back tries.
      if (owesNow) void carried(this.#deps, driver.site);
      // Card G1c: the product still owed after the turn (its put-back read otherwise, or the session died before it): the daemon's own put-back reads it.
      if (this.#deps.store.seatProductOwed(driver.site)) owesNow = true;
      // Card h2: a driver refusal sets the state (a spent allowance waits its stated reset, else DRIVER_WAIT_MS); any
      // turn the driver ran clears it.
      if (!outcome.ok && outcome.driver) this.#refusedBy(outcome.driver);
      else if (!outcome.page) this.#driver = null;
      // Card SO1: what the turn says of whether the account is in: answered, or the site asked to sign in (a driver's own refusal says nothing of it).
      if (outcome.ok) this.#deps.sawSignIn?.(driver.site, "good");
      else if (!outcome.driver && outcome.error === "auth_required" && !outcome.end.timings?.["pageOtherAccount"]) this.#deps.sawSignIn?.(driver.site, "signed_out");
      if (outcome.tabsLeft) this.#deps.noteTabsLeft?.(driver.site, outcome.tabsLeft, outcome.tabsWhy);
      // Card k5: a switch the turn made and could not read back: said, the mark kept for the next turn or reading.
      switchLeft = outcome.switchLeft !== undefined;
      if (outcome.switchLeft) this.#deps.record({ level: "warn", type: "seat.not_restored", msg: `${driver.site}: it switched "${outcome.switchLeft}" off for the turn and could not read it back on; the mark is kept, and it is tried once more now, and before the site's next turn or reading` });
      // A tool the turn turned on and could not turn off again in a new chat: not as found (card t1).
      if (outcome.toolsLeft?.length) this.#deps.noteRestore(driver.site, { found: "no tool turned on", left: `${outcome.toolsLeft.join(", ")} still on in a new chat` });
      // Card C5: the chat the turn used, for the attention row's words.
      if (outcome.tools?.complete) this.#observeTools(driver.site, mode.id, outcome.tools, request.chat === "ordinary" ? "ordinary" : "temporary");
      if (outcome.blocked?.length) blocked = outcome.blocked;
      // Card n3: a request let through to test a mark: what its tools read decided, kinds and counts only.
      if (mark) {
        const on = outcome.tools?.complete ? refusingKinds(driver.site, outcome.tools) : null;
        this.#deps.record({
          level: "info",
          type: "seat.mark_retested",
          msg: `${driver.site} ${mode.id}: ${on === null ? "its tools read was not whole or not reached; the mark and its stamp stand" : on.length ? `the tools read found ${on.join(", ")} on; the mark stands, renewed` : "the tools read found none on; the mark is cleared"}`,
        });
      }
      // Twice running, the page no longer shows a selection the catalog holds: the site's own reading (plan 1f9dca0).
      const missed = outcome.ok || outcome.error !== "selection_not_shown" ? 0 : (this.#missed.get(driver.site) ?? 0) + 1;
      this.#missed.set(driver.site, missed >= 2 ? 0 : missed);
      // Card CT1: a catalog read on another node is not what this page shows: noted, and read here at the next readings hour if this node does the readings, never at once.
      const taken = missed > 0 && Boolean(this.#deps.store.seatCatalog(driver.site)?.taken);
      if (taken) this.#deps.store.noteTakenDiffers(driver.site, (this.#deps.now ?? (() => new Date()))().toISOString());
      else if (missed >= 2) this.#deps.askReading?.(driver.site);
      if (outcome.restore) {
        this.#deps.noteRestore(driver.site, restoreRowOf(outcome.restore));
        // Card au-b (3): what the row stands for besides the label, so a later debt that judged the label alone keeps it.
        if (outcome.restore.matched && !outcome.restore.product) this.#restoreParts.delete(driver.site);
        else this.#restoreParts.set(driver.site, (outcome.restore as { parts?: string[] }).parts ?? []);
      }
    };
    // The ok answer as the caller gets it (card EA1: also as soon as it is read whole, before the page is put back).
    const okAnswer = (outcome: SessionOutcome): RunnerAnswer => ({
          ok: true,
          turnId,
          response: { text: outcome.text, by: { ...selection.by, tools: (outcome.end.by as { tools?: string[] } | null)?.tools ?? selection.by.tools, chat: ((outcome.end.by as { chat?: string } | null)?.chat ?? "temporary") as "temporary" | "ordinary", memory: (outcome.end.by as { memory?: "on" | "off" | null } | null)?.memory ?? null, memorySaved: (outcome.end.by as { memorySaved?: boolean | null } | null)?.memorySaved ?? null, label: outcome.label && STOP_PLACE.test(splitLabel(outcome.label, null).effort ?? "") ? splitLabel(outcome.label, null).model : outcome.label, driver: outcome.page ? "code" as const : "claude" as const, ...(request.acting === true ? { acting: true as const } : {}), ...(callerFiles.length ? { files: (outcome.end.by as { files?: number } | null)?.files ?? 0 } : {}), ...(cuts.length ? { cut: cuts.map((c) => ({ n: c.n, parts: c.parts, seconds: c.seconds })) } : {}) }, artifacts: [...(outcome.images ?? []).map((im, i) => ({ kind: "image" as const, mime: im.mime, bytes: im.bytes, sha256: im.sha256, name: `image-${i + 1}.${im.ext}` })), ...(outcome.files ?? []).map((f, i) => ({ kind: f.kind, mime: f.mime, bytes: f.bytes, sha256: f.sha256, name: `file-${i + 1}.${f.ext}` }))], finish: "stop", reply: { chars: outcome.text.length, fnv: fnv1a(outcome.text), from: outcome.rendered ? "copy" : "rendered", ...(outcome.rendered ? { rendered: outcome.rendered } : {}) }, ...(outcome.media ? { media: outcome.media } : {}), ...(outcome.links ? { links: outcome.links.items, ...(outcome.links.cut ? { linksTruncated: true as const } : {}), ...(outcome.links.unread ? { linksRead: false as const } : {}) } : {}), ...(outcome.chips ? { chips: outcome.chips } : {}) },
          // The message as the page held it, runs of line breaks as one, in UTF-16 units (the contract's meaning, plan
          // 3fceb4c); `reformatted` where the site turned markdown into formatting and the gate's form agreed.
          input: { chars: canon(text).length, fnv: fnv1a(canon(text)), rawDiffers: end.rawDiffers, ...(end.timings?.["reformatted"] === 1 ? { reformatted: true as const } : {}), ...(callerFiles.length ? { files: callerFiles.map((f) => ({ n: f.n, sha256: f.sha256 })) } : {}) },
          ...(outcome.images?.length || outcome.files?.length ? { files: [...(outcome.images ?? []).map((im, i) => ({ name: `image-${i + 1}.${im.ext}`, mime: im.mime, data: im.data })), ...(outcome.files ?? []).map((f, i) => ({ name: `file-${i + 1}.${f.ext}`, mime: f.mime, data: f.data }))] } : {}),
          trace,
    });
    let answerNow: ((early: EarlyFail) => void) | null = null;
    const answered = new Promise<EarlyFail>((resolve) => (answerNow = resolve));
    // Card EA1: the ok answer read whole, before the page is put back.
    let readyNow: ((outcome: SessionOutcome) => void) | null = null;
    const ready = new Promise<SessionOutcome>((resolve) => (readyNow = resolve));
    const raced = (job: Promise<SessionOutcome>) => Promise.race([job.then((o) => ({ o }) as const), answered.then((e) => ({ e }) as const), ready.then((r) => ({ r }) as const)]);
    /**
     * Card EA1 (contract §5.9): the answer goes out now and the session goes on to put the page back; the record, the restore and the event follow when it ends, and the runner stays busy
     * (and `puttingBack`) until then. A putting back that breaks after the answer touches nothing of the finished request: the row for the owner says the page may not be as it was.
     */
    const early = (job: Promise<SessionOutcome>, outcome: SessionOutcome, retried: boolean): RunnerAnswer => {
      const mark = (o: SessionOutcome): SessionOutcome => (retried ? { ...o, end: { ...o.end, timings: { ...(o.end.timings ?? {}), retried: 1 } } } : o);
      outcome = mark(outcome);
      deferred = true;
      this.#puttingBack += 1;
      end = outcome.end;
      const answer = okAnswer(outcome);
      // Card EA1b: the row is written now as the answer's own (ok, its figures, `restored` unknown), and again at the real end. A putting back that breaks, or a daemon that stops, in
      // between leaves it ok: the client has its answer, and the record says the putting back is not known to have finished.
      this.#deps.store.finishSeatTurn(turnId, { ...end, restored: null });
      void job
        .then(
          (final) => {
            observe(mark(final));
            // Card EA1b: an answered turn whose putting back ended with no word on the page (the session died in it): the turn stays ok, and its row says what is not known.
            if (end.outcome === "ok" && end.restored === null && !end.error) end = { ...end, error: PUT_BACK_UNFINISHED };
          },
          (error: unknown) => {
            end = { ...end, error: `the putting back did not finish: the runner broke after its answer: ${(error as Error).message}`, restored: null };
            this.#deps.noteRestore(driver.site, { found: "not read", left: "the putting back did not finish" });
          },
        )
        .finally(async () => {
          try {
            await finishUp();
          } finally {
            this.#puttingBack -= 1;
            if (this.#puttingBack === 0) for (const wake of this.#backWaiters.splice(0)) wake();
          }
        });
      return answer;
    };
    const defer = (job: Promise<SessionOutcome>, early: EarlyFail, retried: boolean) => {
      deferred = true;
      void job
        .then(
          (outcome) => {
            if (retried) outcome.end = { ...outcome.end, timings: { ...(outcome.end.timings ?? {}), retried: 1 } };
            observe(outcome);
          },
          (error: unknown) => {
            end = { ...end, error: `the runner broke: ${(error as Error).message}` };
          },
        )
        .finally(() => finishUp());
      return { ok: false as const, turnId, error: early.error, detail: early.detail, trace, placed: early.placed };
    };
    /**
     * A long run is written down before its start control is pressed, in what decides on a second start: its row (this node, after a restart too) and the hold's document (the
     * node that takes the site over). The request's own document needs no word of it: it is `working` since the take, and no node takes such a one again.
     */
    let recorded: string | null = null;
    const runRow = (address: string | null, by: Record<string, unknown>, endedWhy: string | null): SeatRun => {
      const at = now();
      const g = gateForm(text);
      return { id: randomBytes(12).toString("hex"), site: driver.site, mode: mode.id, caller: callerOf(request), requestId: request.requestId ?? null, startTurn: turnId, inputChars: canon(text).length, inputFnv: fnv1a(canon(text)), gateLen: [...g].length, gateFnv: fnv1a(g), by: { ...by }, address, startedAt: at.toISOString(), nextCheckAt: new Date(at.getTime() + LONG_STEPS_S[0]! * 1000).toISOString(), checks: 0, state: "running", finishedAt: null, reportChars: null, reportFnv: null, endedWhy };
    };
    const addressOf = (path: string) => `${new URL(driver.home).origin}${path}`;
    const startRecord: StartRecord = {
      write: async (path, by) => {
        const row = runRow(path === null ? null : addressOf(path), by, RUN_STARTING);
        try {
          this.#deps.store.putSeatRun(row);
        } catch {
          return false;
        }
        recorded = row.id;
        return carried(this.#deps, driver.site);
      },
      // Nothing was pressed: the slot is free at once. A document that lists the run all the same (a write that landed late) loses it at the next write.
      drop: () => {
        if (recorded) this.#deps.store.updateSeatRun(recorded, { state: "failed", finishedAt: now().toISOString(), address: null, endedWhy: "not pressed" });
        recorded = null;
      },
    };
    try {
      const effortValues = mode.effort?.values ?? null;
      /** The code's try, once; null where the request goes on to Claude's driver. */
      const byCode = async (): Promise<SessionOutcome | null> => {
          // Card V4: the turn may have waited in the browser's queue; asked again as its page is about to be opened.
          if (this.#elsewhere(driver.site, request)) throw new SeatElsewhere();
          if (pageFirst) {
            pageFirst = false;
            pageSent = true;
            const siblings = mode.models.filter((m) => m.label !== selection.by.modelLabel).map((m) => ({ label: m.label, names: m.names ?? null }));
            // Card k5's mark, as Claude's driver keeps it: written before the click, so that a turn that dies leaves word of what to put back.
            const rule = driver.actingOffForAccount;
            const ownSwitch = rule && {
              mark: async () => {
                this.#deps.store.markSeatSwitch(driver.site, rule.name, now());
                await carried(this.#deps, driver.site);
              },
              clear: () => this.#deps.store.clearSeatSwitch(driver.site, rule.name),
            };
            const { accounts } = this.#deps;
            const { outcome, passOn, unknown } = await pageTurn({ line: this.#deps.pageLine!, driver, selection, values: effortValues, siblings, text, ordinary: request.chat === "ordinary", deadline, cancelled: () => request.cancelled?.() === true, onStatus: (status, at) => (trace.push({ status, at }), request.onStatus?.(status, at)), now: () => now().getTime(), hurry: this.#deps.pageHurry, ...(accounts ? { accounts: { key: accounts.key(), reads: (id) => accounts.reads(id, driver.site), saw: (id, look) => accounts.saw(id, driver.site, look) } } : {}), ...(ownSwitch ? { ownSwitch } : {}) });
            pageSent = outcome.ok || outcome.placed === true;
            if (!outcome.ok && unknown && (request.driver === "code" || !passOn)) this.#deps.record({ level: "info", type: "seat.page_controls", msg: `${driver.site}: controls beside the prompt box that the code doesn't know: ${unknown.join("; ")}` });
            // A named model the button didn't show, with Claude away: the answer it had before the page driver looked.
            if (!outcome.ok && passOn && outcome.end.timings?.["pageNamed"] === 0 && request.driver !== "code" && this.#driverAway(now().getTime())) return { ...outcome, ...this.#awayRefusal() };
            // Nothing was sent, so the same request goes to the other driver, where the request allows it, Claude can run and the time is enough for it.
            if (!passOn || request.driver === "code" || this.#driverAway(now().getTime()) || deadline - now().getTime() < least) return outcome;
            if (!holds && !(await takeRunner())) return outcome;
            this.#deps.record({ level: "info", type: "seat.page_passed", msg: `${driver.site} ${mode.id}: ${outcome.detail}; Claude's driver takes the turn. Counts: ${JSON.stringify(outcome.end.timings)}${unknown ? `. Controls not known there: ${unknown.join("; ")}` : ""}` });
            if (outcome.tabsLeft) this.#deps.noteTabsLeft?.(driver.site, outcome.tabsLeft, outcome.tabsWhy);
            request.onStatus?.("retried", now().toISOString());
            trace.length = 0;
            pagePassed = true;
          }
          return null;
      };
      const byClaude = (coded: () => Promise<SessionOutcome | null>) =>
        this.#deps.exclusive(async (config) => {
          const done = await coded();
          if (done) return done;
          const one = new Session(this.#deps, config, driver, selection, sendText, sendMethod, sendParts, deadline, trace, effortValues, request.cancelled ?? null, request.onStatus ?? null, refused.searchOn, refused.named, request.chat === "ordinary");
          one.onEarly = (early) => answerNow?.(early);
          // Card EA1: an ordinary turn's ok answer goes out as soon as it is read whole; a long start's, and every failure's, as they were.
          one.onReady = request.long === true || request.whole === true ? null : (done) => readyNow?.(done);
          one.acting = request.acting === true;
          one.browserOff = request.acting !== true || request.step === "grade" || request.step === "synthesize";
          one.links = request.links === true;
          one.structureTo = structureTargetOf(this.#deps.probeDir?.() ?? null, request.requestId ?? null);
          one.takesNothing = request.takesNothing === true;
          one.owed = this.#deps.store.seatRestoreOwed(driver.site)?.found ?? null;
          // Card lb2: and the mode it was owed in, where the debt keeps one.
          one.owedMode = this.#deps.store.seatRestoreOwed(driver.site)?.mode ?? null;
          one.long = request.long === true;
          one.startRecord = startRecord;
          // Card n5: the mode's other models, so a partial match (a version, a name's last word) confirms only where it
          // is this model's alone.
          one.siblings = mode.models.filter((m) => m.label !== selection.by.modelLabel).map((m) => ({ label: m.label, names: m.names ?? null }));
          // Card lb1: every mode of the site's catalog, so the page as found is read in the mode it shows.
          one.modes = modeKeysOf(this.#deps.store.seatCatalog(driver.site)?.catalog.modes);
          one.gateLen = gateLength(sendText);
          if (files.length) one.withFiles(files, SITE_RULES[driver.site].files.way, cuts, unread);
          one.reask = reask;
          const outcome = await one.run();
          if (pagePassed) outcome.end = { ...outcome.end, timings: { ...(outcome.end.timings ?? {}), pageDriver: 0 } };
          return outcome;
        });
      const elsewhereNow = async () => {
        if (this.#elsewhere(driver.site, request)) throw new SeatElsewhere();
        return null;
      };
      const unset = (): SessionOutcome => {
        throw new Error("browse is not configured");
      };
      const session = (): Promise<SessionOutcome> | null => (lane !== null && !holds ? byCode().then((done) => done ?? byClaude(elsewhereNow) ?? unset()) : byClaude(byCode));
      const job = session();
      if (!job) {
        end = { ...end, error: "browse is not configured" };
        return { ok: false, turnId, error: "unavailable", detail: "browse is not configured", trace, placed: false };
      }
      const gone = (error: unknown): "gone" => {
        if (!(error instanceof SeatElsewhere)) throw error;
        return "gone";
      };
      const first = await raced(job).catch(gone);
      if (first === "gone") {
        end = { ...end, error: elsewhereWords(driver.site) };
        return { ok: false, turnId, error: "unavailable", detail: elsewhereWords(driver.site), trace, placed: false };
      }
      if ("e" in first) return defer(job, first.e, false);
      if ("r" in first) return early(job, first.r, false);
      let outcome = first.o;
      // A copy fault in the page's code before anything was typed or sent (card F3, plan c952d55; turn 18 miscopied the
      // 3,536-character bootstrap): once more in a fresh session, inside the same deadline, the same record and count;
      // only when the first session's close found the page as it was, so a second session never starts on a changed one.
      // Retried too when nothing was read yet (card F3b, turn 49): the turn had only opened the page.
      // Card ph2: or when the session ended before its selection with nothing changed (an `always` site's as-found unread).
      if (!outcome.ok && outcome.retryable && (outcome.restore?.matched === true || outcome.foundRead === false || outcome.unchanged === true) && deadline - now().getTime() >= least && !request.cancelled?.()) {
        if (outcome.restore) {
        this.#deps.noteRestore(driver.site, restoreRowOf(outcome.restore));
        // Card au-b (3): what the row stands for besides the label, so a later debt that judged the label alone keeps it.
        if (outcome.restore.matched && !outcome.restore.product) this.#restoreParts.delete(driver.site);
        else this.#restoreParts.set(driver.site, (outcome.restore as { parts?: string[] }).parts ?? []);
      }
        if (outcome.tabsLeft) this.#deps.noteTabsLeft?.(driver.site, outcome.tabsLeft, outcome.tabsWhy);
        const firstDetail = outcome.detail;
        const firstError = outcome.error;
        // Card k2 (plan 108d5e4): a refused code's first 40 characters, as the record keeps them, only where nothing was
        // placed in the box: code the driver wrote, never input or reply text.
        const began = /; it began ("(?:[^"\\]|\\.)*")$/.exec(outcome.end.error ?? "");
        const start = began ? `; it began ${JSON.stringify((JSON.parse(began[1]!) as string).slice(0, 40))}` : "";
        this.#deps.record({ level: "info", type: "seat.retried", msg: `${driver.site} ${mode.id}: ${firstDetail}${start}; nothing was sent, so the turn runs once more in a fresh session` });
        request.onStatus?.("retried", now().toISOString());
        trace.length = 0;
        const again = session();
        if (again) {
          // Card V4: the site gone to another node before the second session leaves the first one's ending as the answer.
          const second = await raced(again).catch(gone);
          if (second !== "gone") {
            if ("e" in second) return defer(again, second.e, true);
            if ("r" in second) return early(again, second.r, true);
            outcome = second.o;
          }
          // Card p1 (plan aabcbf3): the same mismatch, the same two counts, on the fresh try is the input's, not chance.
          if (!outcome.ok && outcome.error === "input_mismatch" && firstError === "input_mismatch" && outcome.detail === firstDetail && !outcome.detail.startsWith(BOX_EMPTY_HEAD)) {
            outcome.detail = `${outcome.detail}; the same on a fresh try, so the input holds characters ${driver.site}'s box changes`;
          }
        }
        outcome.end = { ...outcome.end, timings: { ...(outcome.end.timings ?? {}), retried: 1 } };
      }
      observe(outcome);
      // Card EA1c: the daily test's row says it too, in the words of a client's turn (`early` above).
      if (request.whole === true && end.outcome === "ok" && end.restored === null && !end.error) end = { ...end, error: PUT_BACK_UNFINISHED };
      // Start-and-check: the run's row, its address kept there only; the start counts as this one turn (limit 4).
      if (outcome.ok && request.long === true && outcome.long) {
        // The row written before the press, now known to run; or a new one where the research began with no press of ours.
        const row = runRow(addressOf(outcome.long.path), outcome.end.by ?? {}, null);
        const run = recorded ?? row.id;
        if (recorded) this.#deps.store.updateSeatRun(run, { address: row.address, nextCheckAt: row.nextCheckAt, state: "running", finishedAt: null, endedWhy: null });
        else this.#deps.store.putSeatRun(row);
        this.#deps.record({ level: "info", type: "seat.long_started", msg: `${driver.site} ${mode.id}: a long run started; checks may read it from ${LONG_STEPS_S[0]! / 60} minutes on` });
        // Card P1d (ruling 3): the run is in the hold's document before the start is answered `running`; what was never written cannot be adopted.
        await carried(this.#deps, driver.site);
        return { ok: true, status: "running", turnId, run, retryAfter: LONG_STEPS_S[0]!, trace };
      }
      if (outcome.ok) return okAnswer(outcome);
      return { ok: false, turnId, error: outcome.error, detail: outcome.detail, trace, placed: outcome.placed ?? false };
    } catch (error) {
      end = { ...end, error: `the runner broke: ${(error as Error).message}` };
      return { ok: false, turnId, error: "failed", detail: end.error!, trace, placed: pageSent };
    } finally {
      if (!deferred) await finishUp();
    }
  }

  /**
   * Card u2: what refuses a request's files by the site's rules and our caps alone; null when they may go in. A chat a
   * turn may try is enough here: `takes` publishes only the chats a file turn of ours has measured.
   */
  #filesRefusal(site: SeatSite, mode: string, request: SeatTurnRequest): string | null {
    const rules = SITE_RULES[site].files;
    const files = request.files ?? [];
    const chat = request.chat === "ordinary" ? "ordinary" : "temporary";
    if (mode !== rules.mode) return `${site}'s ${mode} mode takes no files`;
    const kinds = rules.chats[chat] ?? [];
    if (!kinds.length) return `${site}'s ${chat} chat takes no files`;
    if (files.length > FILE_CAPS.count) return `the request names ${files.length} files; a turn takes at most ${FILE_CAPS.count} files, our cap`;
    const total = files.reduce((n, f) => n + f.bytes, 0);
    // Card x4: a request carrying a kind with a cap of its own here may total as much as that.
    const totalCap = totalCapOf(site, mode, files.map((f) => kindOf(f.mime)));
    if (total > totalCap) return `the request's files are ${total} bytes together, over our cap of ${totalCap} a request`;
    for (const f of files) {
      // Card f1: the kind is the type's (an SVG is text); a claim whose kind says otherwise is refused, not guessed.
      const kind = kindOf(f.mime);
      if (f.kind !== kind) return `file ${f.n} is a ${f.kind} by its kind but a ${kind} by its type ${f.mime}; ${site} takes only matching claims`;
      if (!kinds.includes(kind)) return `file ${f.n} is a ${kind}; ${site}'s ${chat} chat takes only ${kinds.join(", ")}`;
      if (kind === "image" && !rules.mimes.includes(f.mime)) return `file ${f.n} is ${f.mime}; ${site} takes only ${rules.mimes.join(", ")}`;
      const cap = fileCapOf(site, mode, kind);
      if (f.bytes > cap) return `file ${f.n} is ${f.bytes} bytes, over our cap of ${cap}`;
    }
    return null;
  }

  /**
   * Card u2: each file's bytes (inline, else a local_path, else the outbox), checked against its claim and written to the turn's
   * folder. Card x4: a local_path and an outbox file are streamed to the folder, counted and hashed as they go, never held whole
   * (a gemini video may be 400 MB); only inline bytes, under the route's body limit, are a Buffer. On any refusal the folder goes.
   */
  async #fetchFiles(request: SeatTurnRequest): Promise<{ dir: string; files: SeatFile[]; callerFiles: SeatFile[]; cuts: CutNote[]; unread: number[] } | { detail: string }> {
    const root = this.#deps.filesRoot ?? filesRoot();
    const dir = makeTurnDir(root);
    const out: SeatFile[] = [];
    const refuse = (detail: string): { detail: string } => {
      removeFiles(dir);
      return { detail };
    };
    for (const claim of request.files ?? []) {
      const file = turnFilePath(dir, claim);
      const cap = fileCapOf(request.site as SeatSite, request.mode, kindOf(claim.mime));
      let facts: FileFacts;
      try {
        if (claim.data) {
          writeFileSync(file, claim.data, { mode: 0o600 });
          facts = factsOf(claim.data);
        } else if (claim.localFile) {
          // Card x3: a file in the local-in folder, looked at again now (a swap for a symlink since the request was read is
          // refused), its length against the claim's before a byte is copied.
          const found = localFileOf(claim.localFile, localInRoot(root));
          if (typeof found === "string") return refuse(`file ${claim.n}'s local_path ${found}`);
          if (found.bytes !== claim.bytes) return refuse(`file ${claim.n} is ${found.bytes} bytes, not the ${claim.bytes} its request says`);
          facts = await copyScanned(found.file, file, claim, Math.min(claim.bytes, cap));
        } else if (this.#deps.fetchFileTo && request.requestId) {
          const got = await this.#deps.fetchFileTo(request.requestId, claim, file, cap);
          facts = await factsOfFile(file, claim, got);
        } else if (this.#deps.fetchFile && request.requestId) {
          const data = await this.#deps.fetchFile(request.requestId, claim);
          writeFileSync(file, data, { mode: 0o600 });
          facts = factsOf(data);
        } else return refuse(`file ${claim.n} could not be fetched: no outbox reaches this route`);
      } catch (error) {
        // Plan bc44651: an answer longer than its claim, told by its length before its body was read.
        if (error instanceof FileTooLarge) return refuse(`file ${claim.n}'s answer is ${error.bytes} bytes, over the ${claim.bytes} its request says`);
        return refuse(`file ${claim.n} could not be fetched (${(error as Error).message})`);
      }
      const wrong = checkFacts(claim, facts);
      if (wrong) return refuse(wrong.detail);
      out.push({ n: claim.n, kind: claim.kind, mime: claim.mime, bytes: facts.bytes, sha256: claim.sha256.toLowerCase(), file });
    }
    // Card x6: a video over the site's figure (gemini's chat: 20 minutes) is cut into parts here, before anything is attached;
    // the caller's own file list stays as sent, the parts are what goes in, numbered in order.
    const above = this.#deps.cutAboveS ?? cutAboveSOf(request.site as SeatSite, request.mode, "video");
    const cuts: CutNote[] = [];
    const unread: number[] = [];
    // Card x8: and a request's video may total only what the site's one message takes (gemini's chat: 1 hour, its own limit on the owner's plan).
    const limit = this.#deps.videoSeconds ?? videoSecondsOf(request.site as SeatSite, request.mode);
    if ((above <= 0 && limit <= 0) || !out.some((f) => f.kind === "video")) return { dir, files: out, callerFiles: out, cuts, unread };
    const stop = new AbortController();
    const watch = setInterval(() => {
      if (request.cancelled?.()) stop.abort();
    }, 500);
    const going: SeatFile[] = [];
    try {
      // The lengths first, once: their sum against the figure before anything is cut; a length that cannot be read counts nothing and goes in uncut.
      const lengths = new Map<number, number | null>();
      for (const f of out) if (f.kind === "video") lengths.set(f.n, await videoLength(f.file, stop.signal, this.#deps.cutDeps));
      const total = [...lengths.values()].reduce<number>((sum, len) => sum + (len ?? 0), 0);
      if (limit > 0 && total > limit + VIDEO_SECONDS_SLACK) return refuse(videoTotalRefusal(total, limit));
      if (above <= 0) return { dir, files: out, callerFiles: out, cuts, unread: [...lengths].filter(([, len]) => len === null).map(([n]) => n) };
      for (const f of out) {
        if (f.kind !== "video") {
          going.push(f);
          continue;
        }
        const done = await cutVideo({ file: f.file, n: f.n, aboveS: above, signal: stop.signal, known: lengths.get(f.n) ?? null }, this.#deps.cutDeps);
        if ("refused" in done) return refuse(done.refused);
        if (!done.cut) {
          going.push(f);
          if (done.totalS === null) unread.push(f.n);
          continue;
        }
        rmSync(f.file, { force: true });
        cuts.push({ n: f.n, parts: done.parts.length, seconds: Math.round(done.totalS), ms: done.ms, video: basename(f.file), names: done.parts.map((p) => basename(p.file)), starts: done.parts.map((p) => p.startS) });
        going.push(...done.parts.map((p, i) => ({ n: f.n, kind: f.kind, mime: f.mime, bytes: p.bytes, sha256: p.sha256, file: p.file, part: { source: f.n, i: i + 1, of: done.parts.length } })));
      }
    } finally {
      clearInterval(watch);
    }
    if (!cuts.length) return { dir, files: out, callerFiles: out, cuts, unread };
    return { dir, files: going.map((f, i) => ({ ...f, n: i + 1 })), callerFiles: out, cuts, unread };
  }

  /** Claude can't run now: signed out, or its allowance spent and its reset not yet reached. */
  #driverAway(now: number): boolean {
    return this.#driver !== null && (this.#driver.why === "signed_out" || !this.#driver.until || now < Date.parse(this.#driver.until));
  }

  #awayRefusal(): Refusal {
    const { why, until } = this.#driver!;
    return { error: "unavailable", detail: why === "signed_out" ? "the driver is signed out of Claude, so no seat turn can run" : `the driver is waiting out its Claude allowance${until ? ` until ${until}` : ""}, so no seat turn can run` };
  }

  /** Whether the page driver tries this request first: one it can do whole, with nothing owed on the site that only the other driver can put back, and no probe asked for. */
  #paged(request: SeatTurnRequest): boolean {
    if (!this.#deps.pageLine || !pageTakes(request, this.#deps.config()?.page_driver ?? [])) return false;
    // Every Chrome here signed out there, as the last looks say: the other driver judges the page itself.
    if (this.#deps.accounts?.shut(request.site as SeatSite)) return false;
    return !this.#owes(request.site as SeatSite) && structureTargetOf(this.#deps.probeDir?.() ?? null, request.requestId ?? null) === null;
  }

  /** The same, for a turn of the code's that isn't the runner's (src/ask/in-chrome.ts). */
  leftOver(site: SeatSite): boolean {
    return this.#owes(site);
  }

  /** Something an earlier turn left on the site is still to be put back. */
  #owes(site: SeatSite): boolean {
    const { store } = this.#deps;
    return Boolean(store.seatRestoreOwed(site)) || Boolean(store.seatProductOwed(site)) || store.seatSwitchMarks().some((m) => m.site === site);
  }

  /** Contract gemini-by-code §2: the code can work a turn on the site now. */
  codeOk(site: SeatSite): boolean {
    return this.#codeShut(site, null) === null;
  }

  /** Why the code works nothing on the site now, whatever is asked, in words of our own; or null. */
  #codeShut(site: SeatSite, request: SeatTurnRequest | null): string | null {
    if (!(this.#deps.config()?.page_driver ?? []).some((on) => on === site)) return "it is not switched on for this site on this computer";
    if (request?.byHand !== true && this.#deps.elsewhere?.(site) === true) return elsewhereWords(site);
    if (!this.#deps.pageLine?.present) return "the owner's Chrome is not open, or onebrowser's extension is not loaded in it";
    if (this.#owes(site)) return "something an earlier turn left on the site is still to be put back";
    const [held] = this.#deps.store.seatSiteHolds((this.#deps.now ?? (() => new Date()))()).filter((h) => h.site === site);
    if (held) return `the site is stopped here: it ${held.kind === "challenge" ? "showed a check" : held.kind === "signed_out" ? "asked to sign in" : "showed its usage limit"}`;
    const shut = this.#deps.accounts?.shut(site);
    if (shut) return shut.words;
    const today = this.turnsToday();
    return today && today.count >= today.budget ? "the day's seat budget is spent" : null;
  }

  /** Why the code can't work this request now, or null. */
  #codeWhyNot(request: SeatTurnRequest): string | null {
    const why = pageWhyNot(request, this.#deps.config()?.page_driver ?? []) ?? this.#codeShut(request.site as SeatSite, request);
    return why ?? (this.#paged(request) ? null : "a look at the page is asked for that only the other driver takes");
  }

  /** What stops the turn before it opens anything, or what it will drive. */
  /** Card V4: asked where a turn is accepted and again as the browser is about to be opened. */
  #elsewhere(site: SeatSite, request: SeatTurnRequest): boolean {
    return request.byHand !== true && this.#deps.elsewhere?.(site) === true;
  }

  #refusal(request: SeatTurnRequest): Refusal | { selection: SeatSelection; driver: SiteDriver; mode: CatalogMode; text: string; method: "paste" | "type"; parts: string[]; searchOn: boolean; named: NamedTool[]; mark?: { kinds: string[]; setAt: string; testedAt: string | null } } {
    const config = this.#deps.config();
    if (!config) return { error: "unavailable", detail: "seats is not configured" };
    if (!(SEAT_SITES as readonly string[]).includes(request.site)) return { error: "invalid", detail: `"site" must be one of ${SEAT_SITES.join(", ")}` };
    const site = request.site as SeatSite;
    if (this.#elsewhere(site, request)) return { error: "unavailable", detail: elsewhereWords(site) };
    // Card h2: the driver cannot run; refused before anything opens. A spent allowance past its `until` lets one request
    // through as the trial, whose outcome sets the state again.
    const now = (this.#deps.now ?? (() => new Date()))().getTime();
    // The page driver needs none of Claude, so a request it can do whole is let past while it is there.
    if (request.driver === "code") {
      const why = this.#codeWhyNot(request);
      if (why !== null) return { error: "unavailable", detail: why };
    } else if (this.#driverAway(now) && !(this.#paged(request) && this.#deps.pageLine?.present)) {
      return this.#awayRefusal();
    }
    const shut = request.byHand === true ? null : (this.#deps.accounts?.shut(site) ?? null);
    if (shut?.why === "other") return { error: "auth_required", detail: shut.words };
    if (this.#blocked(request)) return { error: "rate_limited", detail: "a seat turn is already running" };
    const own = this.laneOf(request) !== null;
    if (!own && this.#deps.makeRunning()) return { error: "rate_limited", detail: "a make is using the browser" };
    if (!own && request.driver === "code" && this.#deps.queued?.() === true) return { error: "rate_limited", detail: "something else is using the browser" };
    // The day's budget, the route and the bridge together (card t1-5); the heartbeat's seats stay offered.
    const today = this.turnsToday();
    if (today && today.count >= today.budget) return { error: "rate_limited", detail: "the day's seat budget is spent" };
    // Card g1: the caller's own ceiling, checked here where turns start one at a time.
    const admitted = request.admit?.() ?? null;
    if (admitted) return { error: "rate_limited", detail: admitted };
    let text: string;
    try {
      text = compose(request.input);
    } catch (error) {
      return { error: "invalid", detail: (error as Error).message };
    }
    const stored = this.#deps.store.seatCatalog(site);
    if (!stored) return { error: "unavailable", detail: `${site} has no catalog yet; read it first (POST /api/seats/read)` };
    if (!drivable(stored)) return { error: "unavailable", detail: `${site} is not drivable for a chat turn at its last reading (${stored.readAt}): ${notDrivable(stored)}; read it again` };
    const resolved = resolve(request, stored.catalog, this.#deps.table?.() ?? [], levelTable(config), this.#deps.lines, request.chat === "ordinary" ? "ordinary" : "temporary");
    if (!resolved.ok) return { error: resolved.refusal === "invalid" ? "invalid" : "unavailable", detail: resolved.why };
    const mode = stored.catalog.modes.find((m) => m.id === resolved.selection.mode)!;
    // Card t1b: the site's table decides (a catalog read before it still marks gemini's task long until the next reading).
    const table = SITE_RULES[site].modes.find((m) => m.id === mode.id);
    if (table ? table.long === true : (mode as CatalogMode & { long?: boolean }).long) return { error: "unavailable", detail: `${site}'s ${mode.id} mode runs long; long harnesses are not in the first cut` };
    // Not offered once the temporary chat is on (card c6: chatgpt.com's work, whose switch the temporary chat hides).
    if (request.chat !== "ordinary" && !temporaryOffered(site, mode)) return { error: "unavailable", detail: `${site}'s ${mode.id} mode is not offered in a temporary chat, and a turn runs in one` };
    if (table?.actingOnly) {
      if (request.acting !== true) return { error: "unavailable", detail: `${site}'s ${mode.id} mode runs only on an acting request, as the owner runs it by hand` };
      if (request.step !== "respond" && request.step !== "grade" && request.step !== "synthesize") return { error: "unavailable", detail: `${site}'s ${mode.id} mode runs only on an acting request at step "respond", "grade" or "synthesize", not "${request.step ?? "none"}"` };
      if (request.chat !== "ordinary") return { error: "unavailable", detail: `${site}'s ${mode.id} mode runs only in an ordinary chat in this build: its temporary chat is shown but not yet proven with it` };
      if (request.files?.length) return { error: "unavailable", detail: `${site}'s ${mode.id} mode takes no files in this build` };
      // Card t1e: phrases on a grade or synthesize, the coarse words on a respond; of a later turn, on its new prompt.
      if (asksForSchedule(request.step, request.input)) return { error: "unavailable", detail: `${site}'s ${mode.id} mode was not started: a coarse word check reads the input as asking for a schedule, a reminder or a recurrence, which a run of ours never creates` };
    }
    // The plain sum of the messages' content lengths against the published limit (card e1; plan 2727ba0), as bloomwinnow
    // counts it, so the two refusals agree whatever the join.
    const limit = limitsFor(withLimits(stored.catalog, limitsConfigured(config.limits)), mode.id).inputChars;
    const sum = request.input.reduce((n, m) => n + m.content.length, 0);
    if (limit !== undefined && sum > limit) return { error: "unavailable", detail: `the input is ${sum} characters, over the ${limit} that ${site}'s ${mode.id} mode takes` };
    // A check per mode (card x6 step b): the mode asked for must have held at the last reading itself.
    if (!drivable(stored, mode.id)) return { error: "unavailable", detail: `${site}'s ${mode.id} mode is not drivable at its last reading (${stored.readAt}): ${notDrivable(stored, mode.id)}; read it again` };
    // Tools a request names (card t1, plan 114cc22): a long harness stays refused as long; one that would hand the site's
    // model a browser or the owner's accounts is refused whatever the catalog says.
    const named: NamedTool[] = [];
    // Start-and-check (plan e57aee4): a long request starts its site's research harness, only where the site's report
    // can be read (gemini; chatgpt.com's is drawn where our code cannot read it), as a first answer in an ordinary chat,
    // no files, never acting; one run a site at a time (limit 2), and none while the site showed its limit.
    if (request.long === true) {
      const rule = SITE_DRIVERS[site].long;
      if (!rule) return { error: "unavailable", detail: `${site}'s research runs long and its report cannot be brought back, so a long run is not started there` };
      if (request.step !== undefined && request.step !== "respond") return { error: "invalid", detail: `a long request is a first answer only (step "respond"), not "${request.step}"` };
      if (request.chat !== "ordinary") return { error: "invalid", detail: 'a long request runs in an ordinary chat (`chat: "ordinary"`)' };
      if (request.acting === true) return { error: "invalid", detail: "a long request is never acting" };
      if (request.files?.length) return { error: "invalid", detail: "a long request carries no files" };
      const research = resolved.selection.tools.filter((label) => doesOf(site, mode.tools.find((t) => t.label === label)!) === "research");
      if (research.length !== 1) return { error: "invalid", detail: `a long request names its site's research tool, once, in "tools"` };
      if (this.#deps.store.seatLongStops().some((stop) => stop.site === site)) return { error: "rate_limited", detail: `${site} showed a usage limit on its research; long runs there wait for the owner` };
      this.#expireRuns();
      const running = this.#deps.store.seatRunRunning(site);
      if (running) return { error: "rate_limited", detail: running.endedWhy === RUN_STARTING ? `${site} has a long run still running, or may have: a start was cut off around its press, and nothing presses it a second time; look in the owner's history there. Trying again after ${new Date(Date.parse(running.startedAt) + LONG_LIMIT_MS).toISOString().slice(0, 16)}Z can help` : `${site} has a long run still running; one at a time a site`, retryAfter: Math.max(1, Math.ceil((Date.parse(running.nextCheckAt) - now) / 1000)) };
    }
    for (const label of resolved.selection.tools) {
      const tool = mode.tools.find((t) => t.label === label)!;
      const startsLong = request.long === true && doesOf(site, tool) === "research";
      if ((tool.kind === "harness" || tool.long) && !startsLong) return { error: "unavailable", detail: `${site}'s "${label}" runs long; long harnesses are not in the first cut` };
      const does = doesOf(site, tool);
      if (does === "browser" || does === "connector") return { error: "unavailable", detail: `${site}'s "${label}" would give the site's model a browser or the owner's accounts, so a request cannot name it` };
      named.push({ label, does });
    }
    // Card k2: an acting request is a first answer only (step respond); a request that names an acting tool stays refused
    // above. Its catalog's `refusing` for tools is the turn's own gate to decide (acting tools left on there).
    // Card t1d: not gemini's Task (an `actingOnly` mode), which takes all three steps acting.
    // Card CO2: nor claude.ai's chat, where the owner's connectors stay on; a grade or a
    // synthesize there acts in an ordinary chat, and the account's browser switch is put off for it (`browserOff`).
    const later = request.step === "grade" || request.step === "synthesize";
    if (request.acting === true && later && table?.actsWithConnectors && request.chat !== "ordinary") return { error: "unavailable", detail: `an acting request at step "${request.step}" runs only in an ordinary chat in ${site}'s ${mode.id} mode` };
    if (request.acting === true && request.step !== "respond" && !table?.actingOnly && !(later && table?.actsWithConnectors)) return { error: "unavailable", detail: `an acting request is a first answer only (step "respond"), not "${request.step ?? "none"}"` };
    // Card u2 (plan 65e29de): files, before anything opens or is fetched; plan 01d7d55, an acting request carries none.
    if (request.files?.length) {
      const refused = this.#filesRefusal(site, mode.id, request);
      if (refused) return { error: "file_refused", detail: refused };
      // A paste: an image by the helper's image write, any other file by its file write (card f1).
      const needs = (request.files ?? []).map((f) => (f.mime === "image/png" ? "setImage" : "setFile") as "setImage" | "setFile");
      if (SITE_RULES[site].files.way === "paste" && (!this.#deps.pasteboard.available() || needs.some((m) => !this.#deps.pasteboard[m]))) return { error: "unavailable", detail: `a file into ${site} needs the pasteboard helper's ${needs.some((m) => m === "setFile" && !this.#deps.pasteboard.setFile) ? "file" : "image"} write, which is not built` };
    }
    // The tools as last observed (card x7): a tool on that a request cannot turn off, before anything opens; and a mode
    // that searches on its own only for a request that accepts it (contract 0b95ca9).
    // Card k5 (plan b178424): where the site's acting tool is the account's switch, a turn that does not act switches
    // it off for its length, so a refusal for acting tools alone is the turn's own read to decide.
    const switches = SITE_DRIVERS[site].actingOffForAccount !== null && mode.refusing?.unless === "acting";
    // Card n3: a mark a turn set, older than MARK_RETEST_MS since it was set or last tested, lets this one request
    // through to its tools read (stamped when the turn starts), which decides as for any turn.
    const mark = mode.refusing?.kind === "tools" ? this.#deps.store.seatToolMark(site, mode.id) : null;
    const retest = mark !== null && now - Math.max(Date.parse(mark.setAt), mark.testedAt ? Date.parse(mark.testedAt) : 0) >= MARK_RETEST_MS;
    if (mode.refusing && !retest && !(mode.refusing.kind === "tools" && (request.acting === true || switches))) return { error: "unavailable", detail: mode.refusing.message };
    const searchOn = searchAlwaysOn(site, mode);
    // A request that names the search tool has accepted search by naming it (plan 114cc22).
    if (searchOn && request.acceptSiteSearch !== true && !named.some((t) => t.does === "search")) return { error: "unavailable", detail: `${site}'s ${mode.id} mode searches the web on its own and cannot turn it off for a turn; a request that accepts this says acceptSiteSearch` };
    const driver = SITE_DRIVERS[site];
    const tested = retest ? { mark: mark! } : {};
    const laid = this.#layout(text, driver);
    if ("detail" in laid) return { error: "unavailable", detail: laid.detail };
    return { selection: resolved.selection, driver, mode, text, method: laid.method, parts: laid.parts, searchOn, named, ...tested };
  }

  /** How a text goes into the box: pasted in pieces where the pasteboard helper is built, else typed (no line break, up to the site's type limit). */
  #layout(text: string, driver: SiteDriver): { method: "paste" | "type"; parts: string[] } | { detail: string } {
    if (this.#deps.pasteboard.available()) return { method: "paste", parts: pieces(text, driver.pasteLimit) };
    if (/[\r\n]/.test(text)) return { detail: "an input with line breaks needs the pasteboard helper, which is not built: typing a line break would send it" };
    if (text.length > driver.typeLimit) return { detail: `an input of ${text.length} characters needs the pasteboard helper, which is not built; typed, up to ${driver.typeLimit}` };
    return { method: "type", parts: [text] };
  }
}

/**
 * The refusal's words where the tools menu was not read whole (card n1): counts only, never a label read from the page.
 * A menu still filling at the code's looks, a submenu list that was not opened, and one opened that held no row the
 * site's read needs are told apart. Its kind stays `tools`; trying again will not help until the reading is fixed.
 */
export function toolsUnreadDetail(d: SiteDriver, read: Pick<ToolsRead, "runs" | "items" | "steady" | "empty" | "listRead" | "rowSeen" | "runCounts" | "runSteady" | "more">): string {
  // Card MT1: a submenu the page shows on some visits only is spoken of where this one showed it.
  const sub = d.tools.subEntry && !read.more?.shown ? null : d.tools.sub;
  // Card lb2: each run's count named, so a run that saw nothing is told apart from the others (turn 256 kept totals only).
  const byRun = read.runCounts?.length ? ` (${read.runCounts.map((n, i) => `${n}${read.runSteady?.[i] === false ? " still filling" : ""}`).join(", ")} by run)` : "";
  const ran = `the menu code ran ${read.runs ?? 0} time(s) and read ${read.items ?? 0} item(s)${byRun}`;
  const why =
    (read.runs ?? 0) > 0 && read.empty === true
      ? `could not be read whole (${ran}; the driver opened the menu, but a run of the code saw no item of it)`
      : (read.runs ?? 0) > 0 && read.steady === false
      ? `could not be read whole (${ran}; the menu was still filling at the code's looks)`
      : (read.runs ?? 0) > 0 && !sub && d.tools.complete && !read.rowSeen
      ? `could not be read whole (${ran}; the list held no ${d.tools.completeName ?? "closing"} row, so it was not read to its end, or the page's rows are worded otherwise)`
      : sub && read.listRead && !read.rowSeen
        ? `was read (${ran}) and its ${subName(d.tools)} list was open, but it held no ${d.tools.completeName ? `${d.tools.completeName} row` : "row the read needs"}`
        : `could not be read whole (${ran}${sub ? `; its ${subName(d.tools)} list was not seen` : ""})`;
  return `${d.site}'s tools menu ${why}, so whether a tool is on is not known; nothing was typed. ${TOOLS_UNREAD}`;
}

/** Card C3: a checked row the site's rule names as tolerated (exactly, by its whole label). */
export function isTolerated(driver: SiteDriver, label: string): boolean {
  return (driver.tools.tolerated ?? []).includes(label.trim());
}

/** The kinds of a set of checked labels, as a read's `kinds` are. */
export function kindsOfLabels(driver: SiteDriver, labels: readonly string[]): ToolKind[] {
  return TOOL_KINDS.filter((k) => labels.some((l) => toolKindOf(driver, l) === k));
}

/**
 * The kinds a whole tools read found on that refuse a turn: search aside, a kind the daemon switches (card k5), and, where the read
 * gives its labels, the rows the site tolerates by name (card C3) left out first, so another row of the same kind still counts.
 */
export function refusingKinds(site: SeatSite, read: Pick<ToolsRead, "kinds"> & Partial<Pick<ToolsRead, "labels">>): ToolKind[] {
  const d = SITE_DRIVERS[site];
  const kinds = read.labels && read.labels.some((l) => isTolerated(d, l)) ? kindsOfLabels(d, read.labels.filter((l) => !isTolerated(d, l))) : read.kinds;
  return kinds.filter((k) => k !== "search" && !(SITE_RULES[site].switches ?? []).includes(k));
}

/**
 * Card n2: a tool shown on is an on/off item (a menuitemcheckbox or a switch) read checked; a picker's checked choice
 * (menuitemradio, option) is a selection, as the reading's coded toolsOn has held since plan 85ddc87. chatgpt.com's
 * hidden menus held five checked radios (turns 191 and 197).
 */
export function toolOn(item: readonly [string | null, string | null, string, string] | readonly unknown[]): boolean {
  const [role, state] = item as readonly [string | null, string | null];
  return (role === "menuitemcheckbox" || role === "switch") && (state === "true" || state === "checked" || state === "on");
}

/**
 * Card n4 (turn 201): the box held nothing after two pastes in a session. Not the input's characters (p1's same-counts
 * rule is for a box that held some and not all), and its tail is its own: the `box` kind's table entry would also speak
 * for a checksum mismatch, where trying again can help.
 */
export const BOX_EMPTY_HEAD = "the box did not hold the paste";
/**
 * Card G3 (turn 371, 15 December 2026): the box snippet found no element at all (`found: false`), which is not a paste that missed. Said by
 * name; the head is the same, so the kind stays `box` and the run is never asked again.
 */
export const BOX_MISSING = (want: number): string =>
  `${BOX_EMPTY_HEAD}: the page has no element matching onebrowser's box selector (0 of ${want} characters, nothing was pasted); nothing was sent. The input is not at fault, and trying again will not help until onebrowser's box selector matches the page`;
export const BOX_EMPTY = (want: number): string =>
  `${BOX_EMPTY_HEAD} (0 of ${want} characters after two pastes); nothing was sent. The input is not at fault, and trying again will not help until onebrowser's paste reaches the box`;

/** Card n1: the unread menu's tail, in place of the AGAIN table's `tools` words (which ask the owner to act). */
export const TOOLS_UNREAD = "Nothing was found on; onebrowser could not read the menu, and trying again will not help until its reading is fixed";

/** The tools a turn's gate read (card x7): whether the read was whole, the kinds on, and their labels (local only). */
interface ToolsRead {
  complete: boolean;
  /** How the read went, counts only (card e1): the menu code's runs and the items read, for a refusal's words. */
  runs?: number;
  items?: number;
  /**
   * Card n1: every run of the menu code found the same count at two looks (the menu had stopped filling); and, where
   * the site keeps its toggles in a submenu, whether that list was open (a later run read more items than the first)
   * and the site's `complete` row was among the items. For the refusal's words.
   */
  steady?: boolean;
  /** Card n2: a run of the menu code saw no visible item. */
  empty?: boolean;
  /** Card lb2 (the manager's (a), turn 256): each run's item count, and whether it was steady, in order. */
  runCounts?: number[];
  runSteady?: boolean[];
  listRead?: boolean;
  rowSeen?: boolean;
  /** Card MT1: the submenu the page shows on some visits only, as this read found it, and the rows on the menu's top; absent on a site with none. */
  more?: MoreRead;
  /** The controls beside the box before anything is turned on, where a site shows a tool on as a chip (card t1). */
  chips?: string[];
  kinds: ToolKind[];
  labels: string[];
}

export interface SessionOutcome {
  ok: boolean;
  /** Worked by the page driver (page-turn.ts), not by Claude. */
  page?: true;
  /** Anything put in the box or sent (plan ac7c646: `retry` only where nothing was). */
  placed?: boolean;
  /** The images taken from the page (card a1). */
  images?: TakenImage[];
  /** Card p1: the page's model button as first found (a new chat), for a debt where the turn died before its put-back. */
  asFound?: string | null;
  /** Start-and-check: the started run's conversation path, for its row only. */
  long?: { path: string };
  /** Start-and-check: what a check found: the run still under way, or its report read (`text`). */
  runState?: "running" | "done";
  /** Start-and-check: the conversation at the run's address did not begin with the run's input. */
  notOurs?: boolean;
  /** Card f2: the files taken by their own download controls, in order. */
  files?: TakenFile[];
  /** Whether any `found` was read (card F3b): with none, the turn had only opened the page. */
  foundRead?: boolean;
  /** Card ph2: the session ended before its selection, so the page is as found though it was read. */
  unchanged?: true;
  /** Card lb2: the as-found's catalog mode, by its id, where its reading named one. */
  asFoundMode?: string | null;
  /** Named tools still on in the new chat after the close (card t1), by kind. */
  toolsLeft?: string[];
  /** Card k5: the account switch the turn made and could not read back as found, by name. */
  switchLeft?: string;
  /** Card h1c (c): the last standing card's button words, for the turn's event only, never an answer. */
  cardWords?: string[];
  /** Card C5: the labels the tools gate refused the turn on (local to the event only). */
  blocked?: string[];
  /** Card k1: the standing card as our code read it, for the turn's event only, never an answer. */
  cardRead?: Extract<SnippetResult, { seat: "card" }>;
  /** Card k1b: the controls around the standing card, for the turn's event only, never an answer. */
  cardShape?: Extract<SnippetResult, { seat: "shape" }>;
  /** Card tb1: why tabs remained after the close (not called, refused with the group lost, out of time). */
  tabsWhy?: string;
  /** The reply's media, counts only (card t1). */
  media?: SeatMedia | null;
  /** Card g1: the reply's own links as read (contract §5.12); null where the read did not answer. */
  links?: { items: { url: string; label: string }[]; cut: boolean; unread?: true } | null;
  /** The tabs of the session still open when it ended (card F2). */
  tabsLeft?: number;
  /** The tools menu as the gate read it, when it was read (card x7). */
  tools?: ToolsRead | null;
  /** Card g4b: a site's source chips on a links turn, counts only. */
  chips?: { shown: number; read: number } | null;
  /** A snippet fault before anything was typed or sent (card F3): the runner may run the turn once more, afresh. */
  retryable?: boolean;
  /** The driver CLI's own refusal (card h2), for the runner's state and the heartbeat. */
  driver?: { why: "signed_out" | "allowance"; until?: string };
  text: string;
  /** The rendered reply's measure when `text` is the copy (card r2). */
  rendered?: { chars: number; fnv: number } | null;
  label: string | null;
  error: SeatError;
  detail: string;
  end: SeatTurnEnd;
  restore: RestoreRead | null;
}

/** What one user turn of the session gave back: the snippet results under the runner's codes, and how it ended. */
type LinksRead = Extract<SnippetResult, { seat: "links" }>;

interface TurnResult {
  results: SnippetResult[];
  said: string;
  ended: "result" | "violation" | "exit" | "timeout" | "steps" | "cancelled";
}
/** Card n2: our code's reading of the tab where the driver named a sign-in. */
type SignRead = Extract<SnippetResult, { seat: "sign" }>;

class Session {
  readonly #deps: SeatRunnerDeps;
  readonly #config: BrowseConfig;
  readonly #driver: SiteDriver;
  readonly #selection: SeatSelection;
  readonly #text: string;
  readonly #method: "paste" | "type";
  readonly #parts: string[];
  readonly #deadline: number;
  readonly #trace: SeatTraceItem[];
  /** The mode's effort values in order, for reading a slider's position as a name. */
  readonly #effortValues: readonly string[] | null;
  /** Card EA1: both are let go once the answer is handed out: nothing that comes after it (a cancel, a lost lease, a status line) stops the putting back or is written to the finished request. */
  #cancelled: (() => boolean) | null;
  #onStatus: ((status: SeatStatus, at: string) => void) | null;
  /** The mode searches on its own and the request accepts it (card x7). */
  readonly #searchOn: boolean;
  /** The tools the request names, each with what it does (card t1). */
  readonly #named: NamedTool[];
  /** The turn runs in an ordinary chat (card o1). */
  readonly #ordinary: boolean;
  /** The site's memory as the tools menu showed it (card o1); null where it shows none. */
  #memory: "on" | "off" | null = null;
  /** A named tool was turned on in the turn's chat, so the close looks again in the new chat (card t1). */
  #turnedOn = false;
  /** The reply's media, counts only (card t1). */
  #media: SeatMedia | null = null;
  #links: { items: { url: string; label: string }[]; cut: boolean; unread?: true } | null = null;
  /** The images taken from the page (card a1). */
  readonly #images: TakenImage[] = [];
  readonly #taken: TakenFile[] = [];
  readonly #notTaken: NonNullable<SeatMedia["notTaken"]> = [];
  /** Card g4b: the source chips shown and read on a links turn. */
  #chips: { shown: number; read: number } | null = null;
  /** The kinds of named tools still on in the new chat after the close (card t1). */
  #toolsLeft: string[] = [];
  /**
   * What the open picker showed when the selection was not shown (card s1), in the runner's words: whether its checked
   * item named the model, and the effort its slider stood at by the mode's values; never the page's text.
   */
  /** Card st2k: the shut model button's lines, bounded, where its stop was refused. */
  #shutRead: string | null = null;

  #pickerFacts(): string {
    const p = this.#pickedSeen;
    if (!p) return "";
    const want = this.#selection.by;
    // Card SE3: by the judgement's own rule (`pickedNames`), not by `shows`, which lets a router pass on any text.
    const named = pickedNames(p, (want.modelLabel ?? ""), want.names, this.siblings);
    const effort = pickedEffort(p, this.#effortValues);
    const slider = p.slider ? `its slider at ${p.slider.now} of ${p.slider.max}${effort ? ` (${effort})` : ""}` : "no slider";
    return `; the open picker's checked item ${named ? "named the model" : "did not name the model"}, ${slider}${this.#shutRead !== null ? `; the closed model button read "${this.#shutRead}"` : ""}`;
  }

  /** The open picker as last read in the confirm (card s1), for a selection not shown to say what it showed. */
  #pickedSeen: Extract<SnippetResult, { seat: "picked" }> | null = null;
  /** Card SE3: the open picker as found, before any click (phase 1's first `picked`), and how many times the confirm looked into it. */
  #asPicked: Extract<SnippetResult, { seat: "picked" }> | null = null;
  #looks = 0;
  /** The model button in the turn's own chat before the selection (card d1); null before it is read. */
  #chatFound: string | null = null;

  /**
   * The close's words for the turn's own chat (cards d1, d2): put back to what it showed before the selection; where the
   * selection switched an ordinary chat away from the mode it opened in, switch the mode back first and leave the used
   * mode's model and effort as they are, but for an effort the turn itself set.
   */
  /**
   * Card n6 (19:15Z, 23 November): chatgpt.com's model button shows only the effort ("Medium"), so a new chat's model is
   * read from its open picker: the found code, then the picker opened, `picked`, Escape. Elsewhere the found code alone.
   */
  /**
   * Card w3c: whether this session reads the open picker beside a `found`: always where the picker is the site's way to
   * read the page (chatgpt.com); where it only confirms (gemini's), only for a turn (or a put-back) that names an effort,
   * so a turn that names none reads nothing extra.
   */
  /** Card h1c (c): the last standing card's button words, for the turn's event only. */
  #cardWords: string[] = [];
  /** Card C5: the labels the tools gate refused on. */
  #blocked: string[] = [];
  /** Card k1: the standing card as our code read it, for the turn's event only. */
  #cardRead: Extract<SnippetResult, { seat: "card" }> | null = null;
  /** Card k1b: the controls around the standing card, for the turn's event only. */
  #cardShape: Extract<SnippetResult, { seat: "shape" }> | null = null;
  /**
   * Card q1c: a question carousel standing, as our code read it. Its texts (the question may quote the owner's prompt)
   * are held here, in the turn's memory only, for the answering card to come; never an event, a record or a log. The
   * record gets counts.
   */
  #cardCarousel: Extract<SnippetResult, { seat: "carousel" }> | null = null;

  /** Card wk1c: each mark's put-back counted: `unmarked` taken off, `unmarkMissed` a mark our code did not find again. */
  #unmarked(results: readonly SnippetResult[]): void {
    for (const r of results) {
      if (r.seat !== "unmark") continue;
      const key = r.ok ? "unmarked" : "unmarkMissed";
      this.#timings[key] = (this.#timings[key] ?? 0) + 1;
    }
  }

  /**
   * Plan d2354a3 (turn 323): after a dialog stopped the send, the page read once by our code: the box against the input
   * and the page's counts. A box still holding the input with nothing replying is a send that did not happen
   * (`#notSent`); a dialog standing is read as a card, so the event keeps its words. Nothing is clicked or typed.
   */
  async #unsentLook(want: string, wantLen: number, shownReplies: number, atSend: number): Promise<void> {
    this.#reader!.grant(TOOLS_STEPS);
    const look = await this.#say([`Run this code: ${this.#snippets.done}`, `Then run this code: ${this.#snippets.box}`, "Click nothing, type nothing.", ONLY_GIVEN, "Answer DONE."].join("\n"), Math.max(this.#left(), CARD_READ_MS));
    const done = [...look.results].reverse().find((r): r is Extract<SnippetResult, { seat: "done" }> => r.seat === "done");
    const box = [...look.results].reverse().find((r): r is Extract<SnippetResult, { seat: "box" }> => r.seat === "box");
    if (!done || !box) return;
    const progress = done.stop || done.streaming === true || done.replies > shownReplies || (done.pics ?? 0) > atSend;
    const holds = (box.len === wantLen && box.fnv === fnv1a(want)) || (wantLen >= 100 && box.len * 2 >= wantLen);
    this.#timings["boxHeld"] = holds && !progress ? 1 : 0;
    if (holds && !progress) this.#notSent = true;
    if (done.dlg) await this.#readCard();
  }

  /**
   * Plan ade03cc (turns 322 and 326: the box emptied, no conversation was made, no reply ever showed, 35 polls): once, at
   * poll NO_REPLY_LOOK, where no stop control, streaming or new reply showed, the page's path and its alert read by our
   * code (the alert only on a turn with files, whose bootstrap defines that reader). `noReplyPath` is 1 where the path moved off the one the turn began on (a conversation address), 0 where not, -1
   * not read; `noReplyReplies` the reply count; the alert (the site's own words, as card u2 keeps for a refused file) is
   * said in the timeout's detail. Nothing is clicked or typed.
   */
  async #noReplyLook(shownPath: string): Promise<void> {
    this.#reader!.grant(TOOLS_STEPS);
    const look = await this.#say([`Run this code: ${this.#snippets.found}`, ...(this.#files.length ? [`Then run this code: ${this.#snippets.files}`] : []), "Click nothing, type nothing.", ONLY_GIVEN, "Answer DONE."].join("\n"), Math.max(this.#left(), CARD_READ_MS));
    const found = [...look.results].reverse().find((r): r is Extract<SnippetResult, { seat: "found" }> => r.seat === "found");
    const files = filesIn(look);
    this.#timings["noReplyPath"] = found ? (found.path !== shownPath ? 1 : 0) : -1;
    if (found) this.#timings["noReplyReplies"] = found.replies;
    this.#timings["noReplyAlert"] = files ? (files.alert ? 1 : 0) : -1;
    if (files?.alert) this.#noReplyAlert = files.alert.slice(0, 120);
  }

  /** Card k1: one run of the card code, nothing clicked; its result kept for the event. */
  async #readCard(): Promise<void> {
    this.#reader!.grant(TOOLS_STEPS);
    const look = await this.#say([`Run this code: ${this.#snippets.card}`, `Then run this code: ${this.#snippets.shape}`, `Then run this code: ${this.#snippets.carouselCode}`, "Click nothing, type nothing.", ONLY_GIVEN, "Answer DONE."].join("\n"), Math.max(this.#left(), CARD_READ_MS));
    // Card q1c: the carousel, its texts kept on this session only; the record gets counts.
    const carousel = [...look.results].reverse().find((r): r is Extract<SnippetResult, { seat: "carousel" }> => r.seat === "carousel") ?? null;
    // Card q1g (worker three's rv11): whatever the page handed back, the record gets bounded integers only, and the
    // session keeps only well-formed parts: a choice that is not a pair of strings is skipped, never thrown on.
    const int = (x: unknown, lo: number, hi: number, none: number): number => (Number.isInteger(x) && (x as number) >= lo && (x as number) <= hi ? (x as number) : none);
    const pair = (x: unknown): x is [string, string] => Array.isArray(x) && x.length === 2 && typeof x[0] === "string" && typeof x[1] === "string";
    const read = carousel?.found === true && !carousel.dropped ? carousel : null;
    this.#cardCarousel = read
      ? {
          seat: "carousel",
          found: true,
          q: typeof read.q === "string" ? read.q.slice(0, 200) : "",
          choices: (Array.isArray(read.choices) ? (read.choices as unknown[]) : []).filter(pair).slice(0, 8).map(([n, text]) => [n.slice(0, 2), text.slice(0, 120)] as [string, string]),
          skip: int(read.skip, 0, 1, 0) as 0 | 1,
          prev: int(read.prev, -1, 1, -1) as -1 | 0 | 1,
          next: int(read.next, -1, 1, -1) as -1 | 0 | 1,
          count: typeof read.count === "string" ? read.count.slice(0, 20) : null,
          free: int(read.free, 0, 8, 0),
        }
      : null;
    if (this.#cardCarousel) this.#cardCarousel.n = this.#cardCarousel.choices!.length;
    // Card q1d (worker three's rv10): a card read twice in a turn leaves only its last read's counts (q1g: the shape's too).
    for (const key of Object.keys(this.#timings)) if (key.startsWith("carousel") || key === "shapeDropped") delete this.#timings[key];
    this.#timings["cardCarousel"] = carousel ? (carousel.dropped ? 2 : carousel.found ? 1 : 0) : -1;
    // Card q1e: numbered buttons inside the reply where none stands after it (a card drawn in the reply, or citations).
    const inReply = int(carousel?.inReply, 1, 1000, 0);
    if (inReply) this.#timings["carouselInReply"] = inReply;
    // Card q1f (turn 272: the live card dropped, which rule unrecorded): every drop reason checked and counted, and how
    // far outside the reply's column the block stood, in whole px.
    if (carousel?.why) {
      // Numbers only, whatever the page handed back: a count or -1, never its text.
      const one = (x: unknown) => (x === 1 ? 1 : 0);
      this.#timings["carouselDropReply"] = one(carousel.why.reply);
      this.#timings["carouselDropColumn"] = one(carousel.why.column);
      this.#timings["carouselDropNav"] = one(carousel.why.nav);
      this.#timings["carouselDropBox"] = one(carousel.why.box);
      this.#timings["carouselOverhang"] = int(carousel.over, 0, 99_999, -1);
    }
    if (this.#cardCarousel) {
      const c = this.#cardCarousel;
      const of = /^\d+\s*(?:of|\/)\s*(\d+)$/.exec(c.count ?? "");
      this.#timings["carouselQuestions"] = of ? int(Number(of[1]), 1, 99, 1) : 1;
      this.#timings["carouselChoices"] = c.choices!.length;
      this.#timings["carouselQuestionLen"] = int(c.q!.length, 0, 200, -1);
      c.choices!.forEach(([, text], i) => (this.#timings[`carouselChoiceLen${i + 1}`] = int(text.length, 0, 120, -1)));
      this.#timings["carouselSkip"] = c.skip!;
      this.#timings["carouselPrev"] = c.prev!;
      this.#timings["carouselNext"] = c.next!;
      // Card q1g: the choices whose own button or a sibling held a free-text field, kept by number with no text.
      this.#timings["carouselFree"] = c.free!;
    }
    this.#cardRead = [...look.results].reverse().find((r): r is Extract<SnippetResult, { seat: "card" }> => r.seat === "card") ?? null;
    // Card k1b: the card's shape, for the event only.
    this.#cardShape = [...look.results].reverse().find((r): r is Extract<SnippetResult, { seat: "shape" }> => r.seat === "shape") ?? null;
    // Card k1c: a read our code dropped (a control outside the reply's column, or no main) keeps nothing but its count.
    if (this.#cardShape?.dropped) {
      this.#timings["shapeDropped"] = 1;
      this.#cardShape = { seat: "shape", n: this.#cardShape.n, items: [], expanded: null, dropped: true };
    }
    this.#timings["cardRead"] = this.#cardRead ? (this.#cardRead.found ? 1 : 0) : -1;
  }

  /** Card h1c (b): whether the card standing is k6's which-browser question, read by our code; never clicked here. */
  async #browserCardUp(rule: NonNullable<SiteDriver["browserQuestion"]>): Promise<boolean | { stop: { error: SeatError; detail: string } }> {
    const code = askCode(rule);
    this.#allowed.add(code);
    this.#reader!.grant(TOOLS_STEPS);
    const look = await this.#say([`Run this code: ${code}`, "Click nothing, type nothing.", ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
    const stopped = this.#stopped(look);
    if (stopped) return { stop: stopped };
    const seen = [...look.results].reverse().find((r): r is Extract<SnippetResult, { seat: "ask" }> => r.seat === "ask");
    return !!seen?.question;
  }

  /** Card t1b: the selection's mode runs only as the owner would by hand (gemini's Task). */
  #actingOnly(): boolean {
    return SITE_RULES[this.#driver.site].modes.find((m) => m.id === this.#selection.mode)?.actingOnly === true;
  }

  /**
   * Card t1b: at our limit, the product's own stop control clicked once (pressing Stop on a run we started is ours, the
   * manager's ruling), under its own short limit; `stoppedAtCap` 1 where a poll then reads it gone, `cutOff` 1.
   */
  async #stopAtCap(): Promise<void> {
    this.#timings["cutOff"] = 1;
    this.#reader!.grant(POLL_STEPS);
    const said = await this.#say([`Click the page's own stop control beside the prompt box once (its label is like "Stop response"), only that. Then wait two seconds (the computer tool's wait action) and run this code: ${this.#snippets.done}`, NO_CARD_CLICK, ONLY_GIVEN, "Answer DONE."].join("\n"), STOP_AT_CAP_MS);
    const done = [...said.results].reverse().find((r): r is Extract<SnippetResult, { seat: "done" }> => r.seat === "done");
    this.#timings["stoppedAtCap"] = done ? (done.stop ? 0 : 1) : -1;
  }

  #pickerReads(): boolean {
    const p = this.#driver.picker;
    if (!p || !this.#snippets.picked) return false;
    if (!p.confirmOnly) return true;
    // Card w3d: a turn that chooses a model reads the thinking level as found and at the close, effort named or not.
    // (Only where the mode has a thinking level to read: a catalog with no effort values reads nothing extra.)
    return this.putBackOnly ? splitLabel(this.putBackOnly, this.#effortValues).effort !== null : !!this.#selection.effort || (this.#selection.clicks.length > 0 && (this.#effortValues?.length ?? 0) > 0);
  }

  /**
   * Card w3d: where the picker only confirms (gemini's), the turn's own chat as found is read in the picker the
   * selection opens anyway, before anything is chosen there, not in a look of its own: one opening fewer.
   */
  #asFoundInSelection(): boolean {
    return this.#pickerReads() && this.#driver.picker?.confirmOnly === true && !!this.#snippets.picked;
  }

  /** Card w3d: the mode switch as the page was found, in words for a put-back, where the site's switch is judged. */
  #switchWords(): string {
    const sw = this.#firstFound?.sw;
    return this.#driver.switchJudged && Array.isArray(sw) && sw.length ? `, with the mode switch on "${sw.join(", ")}"` : "";
  }

  #pickerWords(): string {
    const s = this.#snippets;
    const p = this.#driver.picker;
    // Card w3: a picker that only confirms a selection (gemini's) is not read for the page as found unless an effort is named.
    return this.#pickerReads() && p ? ` Then open ${p.open}, choosing nothing;${p.effortSub ? ` hover its ${p.effortSub} entry, without clicking, so that its list shows, and wait two seconds;` : ""} run this code: ${s.picked}; then close it with Escape, choosing nothing.` : "";
  }

  /**
   * Card G1: where the site has a product switch, the page may open in another product (chatgpt.com's Codex), whose model button is not the one
   * read; the driver is told to switch to the wanted product once, by its menu, and read again. Nothing changes where the page is already in it.
   */
  #productWords(): string {
    const p = this.#driver.product;
    if (!p) return "";
    return ` If its answer's "product" is not "${p.wanted}" (the page opened in another product), click the button labelled "Switch mode, current mode:" and that product, choose "${p.wanted}" in the menu it opens, wait two seconds, and run this code again: ${this.#snippets.found}. Do this once, and change nothing else.`;
  }

  /**
   * Whether the page is to be left on another product than the wanted one (this session switched it at its start, or an older debt asks for
   * it), so a new chat at the close may open there: chatgpt.com's Codex, with no model button. `#productBack` puts it back after the close.
   */
  #productMoved(): boolean {
    const wanted = this.#driver.product?.wanted;
    return wanted !== undefined && this.#productHome !== null && norm(this.#productHome) !== norm(wanted);
  }

  /** Whether a reading is of the site in another product than the wanted one. */
  #onOtherProduct(found: Extract<SnippetResult, { seat: "found" }>): boolean {
    return typeof found.product === "string" && norm(found.product) !== norm(this.#driver.product?.wanted ?? found.product);
  }

  /** How many of the close's readings found the site on another product than the wanted one: a count, so an unread new chat says whether that was why. */
  #countOtherProduct(results: readonly SnippetResult[]): void {
    const n = results.filter((r) => r.seat === "found" && this.#onOtherProduct(r)).length;
    if (n) this.#timings["restoreOtherProduct"] = (this.#timings["restoreOtherProduct"] ?? 0) + n;
  }

  #readWords(first = false): string {
    return `run this code: ${this.#snippets.found}${first ? this.#productWords() : ""}${this.#pickerWords()}`;
  }

  /** Card n6: whether a button's text names one of the mode's models (the request's or a sibling), as `shows` reads it. */
  #namesModel(label: string | null): boolean {
    // Card w3: a router ("Default") names no model of its own; any text would pass for it, so it is left out here, and
    // chatgpt.com's Work as found is read from its picker where its button names no model.
    const routers = SITE_RULES[this.#driver.site].routers;
    // Card s7 (7 December, gemini: the daemon's own put-back read "Deeper analysis Low" for the owed "Neon Low"): a put-back
    // has no selection, so no model is named and the button's text named none; where the picker only confirms (gemini's, its
    // items are tasks), the catalog's models and the owed label's own model are the models it can name.
    const owedModel = this.putBackOnly && this.#driver.picker?.confirmOnly ? splitLabel(this.putBackOnly, this.#effortValues).model : "";
    const known: Sibling[] = owedModel ? [...this.modes.flatMap((m) => m.models), { label: owedModel, names: null }] : [];
    const all = [{ label: this.#selection.by.modelLabel ?? "", names: this.#selection.by.names ?? null }, ...this.siblings, ...known].filter((m) => m.label && !routers.includes(m.label));
    return all.some((m, i) => shows(label, m.label, m.names, null, all.filter((_, j) => j !== i)));
  }

  /**
   * Card n6: each `found` of a message with its label: the button's text, or, where that names no model and a `picked`
   * follows it before the next `found`, the picker's checked item and effort (as the confirm reads it).
   */
  #labelled(results: readonly SnippetResult[]): { found: Extract<SnippetResult, { seat: "found" }>; label: string | null; by: "button" | "picker"; way?: 0 | 1 | 2; mode?: ModeKey | null }[] {
    const out: { found: Extract<SnippetResult, { seat: "found" }>; label: string | null; by: "button" | "picker"; way?: 0 | 1 | 2; mode?: ModeKey | null }[] = [];
    for (const r of results) {
      // Card au-b (4, audit finding 18): where the site's picker is the only reading (`always`), a found with no picker
      // read after it is not read, never its button's text.
      if (r.seat === "found") out.push({ found: r, label: this.#driver.picker?.always ? null : r.model, by: "button" });
      else if (r.seat === "picked" && out.length && (this.#driver.picker?.always === true || !this.#namesModel(out.at(-1)!.found.model))) {
        // Card lb1: against the catalog mode the page's own switch names, its models and its effort values (1); only where
        // the switch was not read or names no mode of the catalog, the selection's mode (0), then each other mode by
        // trial (2). Trying in order alone could mislabel where two modes share a model's name and differ in their stops.
        const shownMode = modeShown(out.at(-1)!.found.sw, this.modes);
        let label: string | null;
        let way: 0 | 1 | 2;
        let mode: ModeKey | null;
        if (shownMode) {
          label = pickedLabel(r, shownMode.values, shownMode.models);
          way = 1;
          mode = shownMode;
        } else {
          label = pickedLabel(r, this.#effortValues, [{ label: this.#selection.by.modelLabel ?? "", names: this.#selection.by.names ?? null }, ...this.siblings].filter((m) => m.label));
          way = 0;
          mode = this.modes.find((m) => m.id === this.#selection.mode) ?? null;
          for (const other of label ? [] : this.modes.filter((m) => m.id !== this.#selection.mode)) {
            label = pickedLabel(r, other.values, other.models);
            if (label) {
              way = 2;
              mode = other;
              break;
            }
          }
        }
        // Card au-a (finding 19): a slider whose stops the mode's values do not count, read by its place; counted.
        if (label && STOP_PLACE.test(label.split(" ").slice(-4).join(" "))) this.#timings["stopByPlace"] = (this.#timings["stopByPlace"] ?? 0) + 1;
        // Card lb2 (worker three's review rv2): the mode stays beside the reading it came from, never in a map by the
        // label's string, where a later reading of the same words in another mode would take its place.
        if (label) Object.assign(out.at(-1)!, { label, by: "picker" as const, way, mode });
        // Card GL1 (19 to 23 December: gemini's catalog had lost "Deeper analysis", so the picker named no model of it and
        // the level read beside it was thrown away): the level is the page's, whatever the catalog holds.
        else this.#joinLevel(out.at(-1)!, r);
      } else if (r.seat === "picked" && out.length) this.#joinLevel(out.at(-1)!, r);
    }
    return out;
  }

  /** Card w3c: gemini's button names the model and not the effort; the open picker's checked thinking level joins it. Any other site's label stays. */
  #joinLevel(read: { found: Extract<SnippetResult, { seat: "found" }>; label: string | null; by: "button" | "picker" }, picked: Extract<SnippetResult, { seat: "picked" }>): void {
    if (!this.#driver.picker?.confirmOnly || !read.found.model) return;
    const isLevel = (item: string) => (this.#effortValues ?? []).some((v) => norm(v) === norm(firstLine(item)));
    const checked = picked.checked.find(isLevel);
    if (!checked) return;
    // Card GL1: a button that shows the level itself ("Neon Medium", a chat where one was set) keeps its model only, never the level twice.
    const shown = splitLabel(read.found.model, this.#effortValues);
    const label = `${shown.effort !== null && isLevel(shown.effort) ? shown.model : read.found.model} ${firstLine(checked)}`;
    Object.assign(read, { label, by: "picker" as const });
    // Card t1b (223's double try): the picker's own item for that label, so a put-back names what the picker lists.
    const item = picked.checked.find((c) => !isLevel(c));
    if (item) this.#pickerItems.set(norm(label), item);
  }

  /**
   * The words that choose a label back. Card n7 (turn 213: claude.ai's chat put back to Sonnet 5.5 at Low, not High): the
   * model and the effort named apart, the effort set as a step of its own, wherever a put-back is asked.
   */
  #chooseWords(label: string, mode?: ModeKey | null): string {
    // Card lb1: the label's own mode, its effort values and its control; a label of another mode than the selection's
    // is chosen with the mode switch on that mode. Card lb2: the mode is the one its reading (or the debt) carries;
    // only where none is given, the one mode whose models hold it.
    const lm = mode ?? this.#modeOfLabel(label);
    const values = lm?.values ?? this.#effortValues;
    const other = lm && lm.id !== this.#selection.mode ? ` with the mode switch on "${lm.label}" (in ${lm.label}, never in another mode)` : "";
    return this.#chooseIn(label, values, lm).replace(/^choose so that the model button reads "([^"]*)"/, (m) => `${m}${other}`);
  }

  /** Card lb1: the one catalog mode whose models hold a label's model, by that mode's own effort values; else none. */
  #modeOfLabel(label: string): ModeKey | null {
    const hits = this.modes.filter((m) => {
      const { model } = splitLabel(label, m.values);
      return m.models.some((x) => norm(x.label) === norm(model));
    });
    return hits.length === 1 ? hits[0]! : null;
  }

  #chooseIn(label: string, values: readonly string[] | null, mode: ModeKey | null = null): string {
    const { model, effort } = splitLabel(label, values);
    const p = this.#driver.picker;
    const picker = p && !p.confirmOnly ? ` (where the button shows only the effort, the model is the one checked in the model picker and the effort is where its slider stands)` : effort && p?.effortSub ? ` (the button shows the model; the effort is chosen in the model picker's ${p.effortSub} list, never shown on the button)` : "";
    // Card GL1: a level that was never read is not the driver's to guess: the model is chosen and the level left alone.
    if (!effort && p?.confirmOnly && p.effortSub && (values?.length ?? 0) > 0) {
      const own = catalogItem(model, mode ? [mode] : this.modes);
      return `choose so that the model button reads "${label}": in the model picker choose ${own ? `"${firstLine(own)}"` : `the item that names "${label}"`}, and leave its ${p.effortSub} list as it is`;
    }
    if (!effort) return `choose so that the model button reads "${label}", its model and its effort${picker}`;
    // Card t1b (223's double try): gemini's picker lists tasks, its model only on an item's second line; the item is
    // named as the picker lists it, its second line as the hint, then the level by name and place.
    // Card s7: the daemon's own put-back reads nothing before it chooses, so the catalog's item for the model names it.
    const item = p?.confirmOnly ? (this.#pickerItems.get(norm(label)) ?? (this.putBackOnly ? catalogItem(model, mode ? [mode] : this.modes) : undefined)) : undefined;
    if (item) {
      const hint = item.split(/\n+/)[1]?.trim();
      return `choose so that the model button reads "${label}": in the model picker choose "${firstLine(item)}"${hint ? ` (the item whose second line reads "${hint}")` : ""}, then set the effort to ${(ladderPlace(effort, mode) ?? effortPlace(effort, values))} as a step of its own, even where the model already shows${picker}`;
    }
    return `choose so that the model button reads "${label}": choose the model "${model}", then set the effort to ${(ladderPlace(effort, mode) ?? effortPlace(effort, values))} as a step of its own, even where the model already shows${picker}`;
  }

  /** Card n6: the page's as-found label from phase 1's reads, for the close (the button's, or the picker's). */
  #asFoundLabel: string | null = null;
  /** Card ph2: whether the message that makes the selection was sent; before it nothing on the page was changed. */
  #selectionSent = false;
  /** Card ph2: an `always` site's as-found not read twice: the turn ends before the selection, with nothing to put back. */
  #nothingChanged = false;
  /** Card t1b: a confirm-only picker's own checked item (its whole text) for each label read from it, by the label. */
  #pickerItems = new Map<string, string>();

  #putBackWords(putBack: string, mode?: ModeKey | null): string {
    const opened = this.#ordinary ? this.#driver.ordinaryOpensIn : null;
    if (opened && opened !== this.#selection.mode) {
      const label = (id: string) => SITE_RULES[this.#driver.site].modes.find((m) => m.id === id)?.via.at(-1)?.[0] ?? id;
      const from = label(opened);
      const to = label(this.#selection.mode);
      return (
        `This chat opened in ${from} and your selection switched it to ${to}. First switch the mode back to ${from} with the mode switch, so that the model button reads "${putBack}" again. ` +
        `Do not change the model or the effort of ${to}${this.#selection.effort ? `, except to put its effort back to what it showed before you set it` : ""}: switching the mode back is the whole change.`
      );
    }
    return `In this chat the model button read "${putBack}" before your selection: ${this.#chooseWords(putBack, mode)} again here, and put any mode switch you changed back where it was.`;
  }
  /** What the tools menu showed on, once read (card x7). */
  #tools: ToolsRead | null = null;
  /** Card n2: the stop came from the driver's answer naming a sign-in, which our code checks before it stands. */
  #signClaim: SignClaim | null = null;
  /** Card GS1: our reading of the tab for the claim that stands, so one stop reads it once; undefined when not read. */
  #signSaw: SignRead | null | undefined = undefined;
  /** Card GS1: the session went on past a claimed sign-in once; never a second time. */
  #signWentOn = false;
  #snippets: ReturnType<typeof snippetsFor>;
  #allowed: Set<string>;
  #phase = 1;
  #child: ChildProcess | null = null;
  #reader: BrowseStream | null = null;
  #violation: Violation | null = null;
  #results: SnippetResult[] = [];
  /** Card w1c: each page-code answer our parser could not read, by kind only, in order. */
  readonly #unread: ("withheld" | "empty" | "notjson")[] = [];
  #waiter: ((result: TurnResult) => void) | null = null;
  #exited = false;
  /** The page's last `found`, whichever turn it came in. */
  #lastFound: Extract<SnippetResult, { seat: "found" }> | null = null;
  /** The page's first `found`: the page as found, for a restore after a violation before phase 1 was read. */
  #firstFound: Extract<SnippetResult, { seat: "found" }> | null = null;
  /** Card G1c: the product the page is to be left on (owed in `seat_product_owed`), set at the session's first product read; null where nothing is owed. */
  #productHome: string | null = null;
  /** Card G1: whether the session has read the site's product yet (its first read is the page as it was left to us, never a later one). */
  #productSeen = false;
  /** Card G1c: the daemon's own product put-back: nothing but the put-back, the owed product from the store. */
  productOnly = false;
  /** When each snippet result arrived on the stream, for the trace (card x6-fix (c)). */
  readonly #arrived = new WeakMap<SnippetResult, number>();
  /** When the first tool result after the send was asked for arrived: the send action's. */
  #sentAt: number | null = null;
  /**
   * Plan d2354a3 (turns 322, 323, 324): our own code read the box after the send and it still held the input, with no
   * sign of a reply: nothing was sent, whatever the driver's tool results said. The turn's answer says `sent: false`.
   */
  #notSent = false;
  /** Card x7a: the message asked again after a media turn's error did not go (its text still in the box after the send): the box is cleared at the close. */
  #reaskUnsent = false;
  /** Plan ade03cc: the site's own alert, as read once by our code where no reply showed by poll NO_REPLY_LOOK (cut to 120). */
  #noReplyAlert: string | null = null;
  /** Plan d2354a3: a dialog stood over the page after the send (read by our code, or the driver's own word). */
  #dialogSeen = false;
  /** Anything put in the box yet: a phase-1 violation can hold nothing of a council's. */
  #inputPlaced = false;
  /** The closing check after a violation, under the rules again (card x6-fix (b)). */
  #checking = false;
  /** A user turn written whose result has not yet come: an interrupt then ends it with a result of its own. */
  #turnOpen = false;
  /** Told a timeout's failure before the close runs, so the turn is answered at its deadline (card w2). */
  onEarly: ((early: EarlyFail) => void) | null = null;
  /**
   * Card EA1 (contract §5.9): told the ok answer as soon as it is read whole, before the page is put back; the turn is answered at once and the close runs on. Only an ordinary turn sets it
   * (a long start, a check, a catalog reading and every failure are answered as they were).
   */
  onReady: ((outcome: SessionOutcome) => void) | null = null;
  /** Card EA1: the run's own start, for the timing `answered`. */
  #t0 = 0;
  /** An acting first answer (card k2): the acting tools the chat starts with on are left on. */
  acting = false;
  /** Card CO2: the account's browser switch, where the site has one, is put off for this turn: one that does not act, and an acting grade or synthesize, whose input is other models' text. */
  browserOff = true;
  /** Card g1: the request asked for the reply's links; without it no links call is made. */
  links = false;
  /** Card w2a: where this turn writes its reply's structure, set only by an armed local file (`structureTargetOf`). */
  structureTo: string | null = null;
  /** Card f3: the caller takes no bytes; every counted picture and file is listed `caller`. */
  takesNothing = false;
  /** Start-and-check: this turn starts a long run and answers once it shows as running. */
  long = false;
  /** Start-and-check: where the run is written down before its start control is pressed; the runner's. */
  startRecord: StartRecord | null = null;
  /** Card n5: the mode's other models in the catalog, for `shows`. */
  siblings: readonly Sibling[] = [];
  /** Card lb1: the site's catalog modes, so a picker reading is labelled against the mode its page shows. */
  modes: readonly ModeKey[] = [];
  /** Card lb2: the mode of the owed value (the debt's), by its id; null for a debt stored without one (judged as before). */
  owedMode: string | null = null;
  /** Card lb2: the modes the as-found and the turn's chat were read in, beside their labels. */
  #asFoundMode: ModeKey | null = null;
  #asFoundModeRead = false;
  #chatMode: ModeKey | null = null;
  /** Start-and-check: the run's input's gate form, length in code points, for the first-message check. */
  gateLen = 0;
  /** Card p1: the site's owed put-back value, while one stands; every put-back of this turn aims at it. */
  owed: string | null = null;
  /** Card p1: this session only puts the site's model choice back to this value (the daemon's retry). */
  putBackOnly: string | null = null;
  /** Start-and-check: this session checks a run: its address, and its input's gate form for the first message. */
  runCheck: { address: string; gateLen: number; gateFnv: number } | null = null;
  /** Plan 3a7d58e: the last poll's state (stop, streaming, replies, pictures, a missing page code), counts only. */
  #lastPoll: Record<string, number> | null = null;
  /** Card k5: the account switch this turn marked to switch off, until it reads back on; null when none. */
  #switched: string | null = null;
  /** Card u2: the turn's files, checked and written, and how they go in. */
  #files: SeatFile[] = [];
  /** Card x7: the caller's last user message, laid out to go in again after a media turn's error; null where the turn does not ask again. */
  reask: { text: string; method: "paste" | "type"; parts: string[] } | null = null;
  /** Card x6: the caller's videos cut into parts (their parts are in #files), and those whose length could not be read (not cut). */
  #cuts: CutNote[] = [];
  #unreadCuts: number[] = [];
  #fileWay: "input" | "paste" | "handoff" = "input";
  /** Card P1: the modifier of the shortcut keys the driver is told to press, from the platform (one place: {@link modifierKey}). */
  #cmd(): "cmd" | "ctrl" {
    return modifierKey(this.#deps.platform ?? "darwin");
  }
  /** Card x1: the references issued for this turn's files; ended with the turn, used or not, and never written anywhere. */
  #refs: string[] = [];
  /** Files that showed in the box: a failure after one runs no fresh session, and an ordinary chat's are removed. */
  #filesIn = 0;
  /** The driver CLI's own error text, from a result event with is_error (card h2); null when none. */
  cliError: string | null = null;
  readonly #tokens: Record<string, number> = { input: 0, output: 0, cacheRead: 0, cacheCreated: 0 };
  readonly #timings: Record<string, number> = {};

  constructor(deps: SeatRunnerDeps, config: BrowseConfig, driver: SiteDriver, selection: SeatSelection, text: string, method: "paste" | "type", parts: string[], deadline: number, trace: { status: SeatStatus; at: string }[], effortValues: readonly string[] | null = null, cancelled: (() => boolean) | null = null, onStatus: ((status: SeatStatus, at: string) => void) | null = null, searchOn = false, named: NamedTool[] = [], ordinary = false) {
    this.#named = named;
    this.#ordinary = ordinary;
    this.#searchOn = searchOn;
    this.#effortValues = effortValues;
    this.#cancelled = cancelled;
    this.#onStatus = onStatus;
    this.#deps = deps;
    this.#config = config;
    this.#driver = driver;
    this.#selection = selection;
    this.#text = text;
    this.#method = method;
    this.#parts = parts;
    this.#deadline = deadline;
    this.#trace = trace;
    this.#name = (deps.snippetName ?? pageCodeName)();
    this.#snippets = snippetsFor(driver, this.#name, this.#fns());
    this.#allowed = turnAllowed(this.#snippets);
  }

  /** The page code's name, kept so a rebuild for files or a long run defines the same functions under it. */
  readonly #name: string;

  /**
   * Card n3: the functions the turn's bootstrap defines. The long run's (long, reportSum, report) only on a long start
   * or a check: gemini's ordinary turn carried them, 838 of its 5,809 characters, and turns 198 and 199 miscopied the
   * bootstrap at character 5,481, inside reportSum.
   */
  #fns(): PageFn[] {
    const long = this.long || this.runCheck !== null;
    return [...TURN_FNS.filter((f) => long || !LONG_FNS.includes(f)), ...(this.#files.length ? (["files", "attach"] as PageFn[]) : [])];
  }

  /** The bootstrap rebuilt for what this session turned out to be (files, a long start, a check). */
  #rebuild(): void {
    this.#snippets = snippetsFor(this.#driver, this.#name, this.#fns());
    this.#allowed = turnAllowed(this.#snippets);
    if (this.#files.length) this.#allowed.add(this.#snippets.files);
  }

  #now(): number {
    return (this.#deps.now ?? (() => new Date()))().getTime();
  }

  /** Card u2: the turn's files and their way in; the page code gains its files reader, allowed with the rest. */
  withFiles(files: SeatFile[], way: "input" | "paste", cuts: CutNote[] = [], unread: number[] = []): void {
    this.#files = files;
    this.#cuts = cuts;
    this.#unreadCuts = unread;
    this.#fileWay = way;
    this.#rebuild();
  }

  /** A trace status at the time its proving result arrived on the stream; now when there is none. */
  #status(status: SeatStatus, proof?: SnippetResult | number | null): void {
    const at = typeof proof === "number" ? proof : proof ? (this.#arrived.get(proof) ?? this.#now()) : this.#now();
    const stamp = new Date(at).toISOString();
    this.#trace.push({ status, at: stamp });
    this.#onStatus?.(status, stamp);
  }

  async run(): Promise<SessionOutcome> {
    this.#t0 = this.#now();
    // Card n3: a long start or a check, known only once the runner has set it, gets the long run's functions.
    if (this.long || this.runCheck !== null) this.#rebuild();
    const cwd = mkdtempSync(join(tmpdir(), "onebrowser-seat-"));
    const steps = seatSteps(this.#parts.length) + this.#files.length * FILE_STEPS;
    // Card s1: the page's text and tree are not the driver's to read; disallowed on the spawn, the turn goes on.
    const request: BrowseRequest = { prompt: "", effort: 2, hosts: [this.#driver.site], maxSteps: steps, timeoutMs: SEAT_DEADLINE_MS.max, disallow: PAGE_READS };
    this.#reader = new BrowseStream({
      devices: this.#config.devices,
      platform: this.#deps.platform ?? "darwin",
      hosts: [this.#driver.site],
      maxSteps: steps,
      snippets: {
        allowed: () => this.#allowed,
        onResult: (_code, text, failed) => {
          const result = failed ? null : parseSnippet(text);
          // Card m1 (turn 236): a page code that errored, or answered nothing we can read, was dropped without a trace.
          if (failed) this.#timings["codeFailed"] = (this.#timings["codeFailed"] ?? 0) + 1;
          else if (!result) {
            this.#timings["codeUnread"] = (this.#timings["codeUnread"] ?? 0) + 1;
            // Card w1c (turn 274): an unreadable answer counted by kind and a bounded length, never its text.
            const kind = unreadKind(text);
            this.#unread.push(kind);
            const key = kind === "withheld" ? "unreadWithheld" : kind === "empty" ? "unreadEmpty" : "unreadNotJson";
            this.#timings[key] = (this.#timings[key] ?? 0) + 1;
            this.#timings["unreadLen"] = Math.max(this.#timings["unreadLen"] ?? 0, Math.min(answerOf(text).length, 99_999));
            // Card SE1 (turns 396 to 398: 28 to 32 slices unread, the longest 1,011 characters each time): an unreadable answer that opens as our own reply slice is one the
            // browser tool cut near its length (a slice's JSON, with its escapes, past the cut), not a notice of its own; counted, with the shortest of them.
            if (kind === "notjson" && answerOf(text).startsWith(OUR_SLICE_OPENING)) {
              this.#timings["unreadOurs"] = (this.#timings["unreadOurs"] ?? 0) + 1;
              const len = Math.min(answerOf(text).length, 99_999);
              this.#timings["unreadOursMin"] = Math.min(this.#timings["unreadOursMin"] ?? len, len);
            }
          }
          if (result) {
            this.#arrived.set(result, this.#now());
            this.#results.push(result);
          }
          // Each bootstrap counted (card b1: the first twenty measure its copy faults).
          if (result?.seat === "boot") this.#timings["boots"] = (this.#timings["boots"] ?? 0) + 1;
          if (result?.seat === "found") {
            this.#lastFound = result;
            this.#firstFound ??= result;
            // Card G1c: the product the page opened in, the first read that shows one, judged against the debt.
            if (typeof result.product === "string" && !this.#productSeen) this.#noteProduct(result.product);
          }
        },
      },
      forbidKeys: () => (this.#phase < 3 ? SEND_KEYS : null),
      // Card u2: file_upload only with exactly this turn's files, by way 1; none otherwise.
      uploads: () => (this.#fileWay === "input" ? this.#files.map((f) => f.file) : []),
    });
    const spawn = this.#deps.spawn ?? nodeSpawn;
    // Card u2 (plan d99a224): the driver CLI uploads only files its session may read; a turn with files gives it that
    // turn's own folder and nothing wider. Last, since the flag takes every word after it.
    const readable = this.#files.length ? ["--add-dir", dirname(this.#files[0]!.file)] : [];
    const child = spawn(this.#config.binary, [...browseArgs(request, this.#config), "--input-format", "stream-json", ...readable], { cwd, env: { ...process.env, ...MENTIONS_STAY_TEXT }, stdio: ["pipe", "pipe", "pipe"] });
    this.#child = child;
    child.stdin?.on("error", () => {});
    let buffer = "";
    // Decoded as one stream: a page's text reaches here in long lines, and a chunk may end inside a character.
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      buffer += chunk;
      let at: number;
      while ((at = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        this.#line(line);
      }
    });
    child.on("close", () => {
      this.#exited = true;
      this.#settle("exit", "");
    });
    child.on("error", () => {
      this.#exited = true;
      this.#settle("exit", "");
    });
    // Card tb1: whether the close ran in the try, so the finally runs it only where it did not.
    let closed = false;
    try {
      const outcome = await this.#drive();
      // Card s1: the driver's own screenshots and zooms, counted in the record.
      this.#timings["screens"] = this.#reader!.summary.screens;
      // No session of ours ends with a tab open (card F2: turns 18 and 30 left theirs): whatever the outcome, one more
      // closing message, under rules that allow only the tab tools, when any is still open.
      const left = await this.#closeTabs();
      closed = true;
      this.#timings["tabsLeft"] = left;
      this.#tabTrail();
      return { ...outcome, ...(this.#cardWords.length ? { cardWords: this.#cardWords } : {}), ...(this.#blocked.length ? { blocked: this.#blocked } : {}), ...(this.#cardRead ? { cardRead: this.#cardRead } : {}), ...(this.#cardShape ? { cardShape: this.#cardShape } : {}), ...(this.#tabsWhy ? { tabsWhy: this.#tabsWhy } : {}), tabsLeft: left, toolsLeft: this.#toolsLeft, asFound: this.#asFoundLabel ?? (this.#driver.picker?.always ? null : (this.#firstFound?.model ?? null)), asFoundMode: this.#asFoundLabel ? (this.#asFoundMode?.id ?? null) : null, ...(this.#switched ? { switchLeft: this.#switched } : {}) };
    } finally {
      // Card tb1: a throw in the turn must not skip the close; guarded, it runs here once.
      if (!closed) await this.#closeTabs().catch(() => 0);
      child.stdin?.end();
      // Card tb1: the CLI given run.ts's END_MS to exit by itself (closing its own group) before any kill.
      if (!this.#exited) await new Promise<void>((done) => {
        const timer = setTimeout(done, TURN_END_MS);
        child.once("exit", () => (clearTimeout(timer), done()));
      });
      if (!this.#exited) child.kill("SIGTERM");
      rmSync(cwd, { recursive: true, force: true });
      // Card x1: whatever the outcome, no reference outlives the turn.
      this.#deps.handoff?.revoke(this.#refs);
    }
  }

  #line(line: string): void {
    const violation = this.#reader!.line(line);
    if (violation && (!this.#violation || this.#checking)) {
      this.#violation ??= violation;
      this.#settle("violation", "");
      return;
    }
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    if (this.#phase === 3 && this.#sentAt === null && event["type"] === "user" && JSON.stringify(event["message"] ?? "").includes('"tool_result"')) this.#sentAt = this.#now();
    if (event["type"] !== "result") return;
    this.#turnOpen = false;
    // Card h2: the driver CLI's own error text, kept apart from the model's line.
    if (event["is_error"] === true && typeof event["result"] === "string") this.cliError = event["result"];
    const usage = (event["usage"] ?? {}) as Record<string, number | undefined>;
    this.#tokens["input"]! += usage["input_tokens"] ?? 0;
    this.#tokens["output"]! += usage["output_tokens"] ?? 0;
    this.#tokens["cacheRead"]! += usage["cache_read_input_tokens"] ?? 0;
    this.#tokens["cacheCreated"]! += usage["cache_creation_input_tokens"] ?? 0;
    this.#settle("result", typeof event["result"] === "string" ? event["result"] : "");
  }

  #settle(ended: TurnResult["ended"], said: string): void {
    const waiter = this.#waiter;
    if (!waiter) return;
    this.#waiter = null;
    const results = this.#results;
    this.#results = [];
    waiter({ results, said, ended });
  }

  /** One user turn: the message sent, its snippet results and how it ended, within `ms`. */
  /**
   * Card SE2b: a links read, in as many answers as the list's length needs (the first says how many): the whole list, or none of it. `held`: the list as one answer
   * would have been withheld by the browser tool, so the page handed on nothing of it. Answers of a list that changed in between (another checksum) do not count.
   */
  async #readLinks(ask: string, part: (k: number) => string): Promise<{ read: LinksRead | null; held: boolean } | { stop: { error: SeatError; detail: string } }> {
    const linksIn = (turn: TurnResult) => turn.results.filter((r): r is LinksRead => r.seat === "links");
    const linked = await this.#say([ask, ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
    if (linked.ended === "violation" || linked.ended === "cancelled") return { stop: this.#stopped(linked)! };
    const first = linksIn(linked).at(-1);
    if (!first || first.held) return { read: null, held: !!first };
    const n = first.n ?? 1;
    if (n === 1) return { read: first, held: false };
    const answers = new Map<number, LinksRead>([[0, first]]);
    for (let at = 1; at < n; at += SLICES_PER_TURN) {
      const codes = Array.from({ length: Math.min(SLICES_PER_TURN, n - at) }, (_, i) => part(at + i));
      for (const code of codes) this.#allowed.add(code);
      this.#reader!.grant(codes.length + READ_STEPS_SPARE);
      const more = await this.#say(["Run each of these codes once, in this order:", ...codes, ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
      if (more.ended === "violation" || more.ended === "cancelled") return { stop: this.#stopped(more)! };
      for (const r of linksIn(more)) {
        if (r.held) return { read: null, held: true };
        if (typeof r.k === "number" && r.n === n && r.sum === first.sum) answers.set(r.k, r);
      }
    }
    const items = Array.from({ length: n }, (_, k) => answers.get(k)?.items);
    return items.every((i) => i !== undefined) ? { read: { ...first, items: items.flat() }, held: false } : { read: null, held: false };
  }

  #say(content: string, ms: number): Promise<TurnResult> {
    if (this.#violation) return Promise.resolve({ results: [], said: "", ended: "violation" });
    // A cancelled or expired request stops before the next message: before the send nothing is sent; after it the reply
    // is not read; the close puts the page back either way (contract, 11 November).
    if (this.#cancelled?.()) return Promise.resolve({ results: [], said: "", ended: "cancelled" });
    // The close's reserve is never spent on the turn's own work (card x6-fix4 (a)).
    if (this.#reader!.stepsLeft < CLOSE_RESERVE) return Promise.resolve({ results: [], said: "", ended: "steps" });
    return this.#ask(content, ms);
  }

  /**
   * One user turn whatever has happened before (the closing turns after a violation), or with `raw`, one control line
   * written as given and the next result awaited (the interrupt, and the interrupted turn's own end).
   */
  #ask(content: string, ms: number, raw = false): Promise<TurnResult> {
    if (this.#exited) return Promise.resolve({ results: [], said: "", ended: "exit" });
    return new Promise((done) => {
      const timer = setTimeout(() => this.#settle("timeout", ""), Math.max(1_000, ms));
      this.#waiter = (result) => {
        clearTimeout(timer);
        done(result);
      };
      if (!raw) this.#turnOpen = true;
      this.#child!.stdin?.write((raw ? content : JSON.stringify({ type: "user", message: { role: "user", content } })) + "\n");
    });
  }

  #left(): number {
    return this.#deadline - this.#now();
  }

  async #drive(): Promise<SessionOutcome> {
    if (this.runCheck) return this.#driveCheck(this.runCheck);
    if (this.putBackOnly) return this.#drivePutBack(this.putBackOnly);
    if (this.productOnly) return this.#driveProductOnly();
    const s = this.#snippets;
    const d = this.#driver;
    const base: SeatTurnEnd = { outcome: "failed", error: null, by: null, gate: null, rawDiffers: null, replyChars: null, replyFnv: null, timings: this.#timings, steps: null, tokens: this.#tokens, restored: null };
    const fail = async (error: SeatError, detail: string, extra: Partial<SeatTurnEnd> = {}, found: string | null = null): Promise<SessionOutcome> => {
      // Card n2: a sign-in the driver named stands only on our code's reading of the tab (turn 198).
      if (error === "auth_required" && this.#signClaim) ({ error, detail } = await this.#signChecked());
      // Card x1: a handoff reference is in the code the driver ran, and a refused code's start is kept in the record.
      detail = redactRefs(detail);
      // The refused code's start, in the record only, and only before any input was placed (the manager's ruling (a)).
      const refused = this.#violation?.kind === "snippet" && !this.#inputPlaced ? this.#reader!.rejectedCode : null;
      const cli = this.cliError ? driverRefusal(this.cliError) : null;
      // Card h2: the CLI's own words kept verbatim in the record (never input or reply text).
      const recorded = (refused === null ? detail : `${detail}; it began ${JSON.stringify(redactRefs(refused).slice(0, REFUSED_HEAD))}`) + (cli ? `; the driver CLI said ${JSON.stringify(this.cliError!.slice(0, 300))}` : "");
      // Judged before the close, which puts the phase back to 1, and whose own check in a new chat reads the page (turn
      // 102: a bootstrap fault before anything was read then counted as read, and the fresh retry did not run).
      const unsent = (this.#phase < 3 && this.#sentAt === null) || this.#notSent;
      const foundRead = this.#firstFound !== null;
      // Card u2: an ordinary chat's attached files removed by their own x before the close, so it is left as found.
      if (this.#filesIn > 0 && unsent && this.#ordinary && !this.#violation && !this.#exited) {
        await this.#say(["Remove each attachment in the prompt box with its own remove control (an x on it; hover it first if the x shows only then), one real click each. Type nothing; never press Enter or a send control.", ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left()).catch(() => undefined);
      }
      // Card w2: a turn out of time is answered now; the close below still runs, under its own limit.
      if (error === "timeout") this.onEarly?.({ error, detail, placed: !unsent });
      // Plan 3a7d58e: a timed-out turn's record keeps its last poll's state (turn 140 polled 40 times unexplained).
      if (error === "timeout" && this.#lastPoll) Object.assign(this.#timings, this.#lastPoll);
      // Card h1 (the manager's clocks ruling): on an acting turn our deadline closed, whether the site's stop control was
      // still up at the last poll, so how often an agent is cut off is counted. 1 up, 0 not, -1 not read.
      if (error === "timeout" && this.acting && this.#sentAt !== null) this.#timings["cutOff"] = this.#lastPoll?.["lastStop"] ?? -1;
      const restore = await this.#close(found);
      // Card F3, widened (plan 404dfef), and card p2 (plan cc81504): any failure before the send (the gate not passed)
      // may run once more in a fresh session, whether or not the input was placed: the turn's chat, its text unsent, is
      // closed with its tab (a copy fault, a selection not shown, a box that did not hold the input); not a refusal the
      // site or the request made, which would repeat.
      const retryable = unsent && this.#filesIn === 0 && !this.#dialogSeen && (this.#violation?.kind === "snippet" || (!this.#violation && (error === "failed" || error === "selection_not_shown" || error === "input_mismatch")));
      return { ok: false, ...(cli ? { driver: cli } : {}), retryable, placed: !unsent, foundRead, ...(this.#nothingChanged ? { unchanged: true as const } : {}), tools: this.#tools, text: "", label: null, error, detail, end: { ...base, ...extra, error: recorded, steps: this.#reader!.summary.steps, restored: restore && !restore.notRead ? restore.matched : null }, restore };
    };

    // Phase 1: open, as found, temporary chat, the selection.
    let started = this.#now();
    const clicks = this.#selection.clicks.map((label) => `"${label}"`).join(", then ");
    // Card n6: the picker read beside the first two founds, where the site has one.
    if (this.#pickerReads()) this.#reader!.grant(PICKER_READ_STEPS * 2);
    const merged = this.#asFoundInSelection();
    const head = [
      "You are carrying out one seat turn with Claude in Chrome, over several messages; keep your tab open between them. Follow these steps in order.",
      `1. Call list_connected_browsers. Of these deviceIds, in this order — ${this.#config.devices.join(", ")} — the browser to use is the first one listed. If none of them is listed, stop at once and answer only: the owner's Chrome is not open. Never use any other browser, even one already in use.`,
      "2. Unless that browser is already in use, call select_browser with its deviceId, alone, and wait for its result before calling any other tool. Never select or switch to any other browser.",
      TAB_GROUP_STEP,
      `4. Open pages only on ${d.site} and its subdomains.`,
    ];
    // Card GS1: each step apart, so a turn that goes on past a sign-in its page did not show is given the steps it has left.
    const open = [
      `5. Open ${d.home} with navigate. Then call javascript_tool with exactly this code, which sets up the page's code (the setup code): ${s.boot}`,
      `   Then ${this.#readWords(true)}`,
    ];
    const chat = (again: boolean) =>
      this.#ordinary
        ? `6. Stay in this ordinary chat: do not turn on the temporary chat. Then ${merged ? `run this code: ${s.found}` : this.#readWords()}`
        : `6. Turn on the temporary chat: the control labelled "${d.temporary.label}"${again ? "; if it is on already, leave it on" : ""}. Then ${merged ? `run this code: ${s.found}` : this.#readWords()}`;
    const select = (look: boolean) =>
      this.#selection.asFound
        ? // Contract §16: as found. Only the mode is selected, by its switch; the model picker and the effort control are not clicked.
          `7. ${look ? `Open ${d.picker!.open}, choosing nothing yet;${d.picker!.effortSub ? ` hover its ${d.picker!.effortSub} entry, without clicking, so that its list shows, and wait two seconds;` : ""} run this code: ${s.picked}; then close it with Escape, choosing nothing. Then ` : ""}${clicks ? `${look ? "choose" : "Choose"} only in the mode switch, in order: ${clicks}. Do not open the model picker and do not change the effort control. Then run this code again: ${s.found}` : `${look ? "leave" : "Leave"} the model and the effort exactly as the page shows them, choosing nothing. Run this code again: ${s.found}`}`
        : `7. ${look ? `Open ${d.picker!.open}, choosing nothing yet;${d.picker!.effortSub ? ` hover its ${d.picker!.effortSub} entry, without clicking, so that its list shows, and wait two seconds;` : ""} run this code: ${s.picked}. Then, from that open picker, make` : "Make"} this selection, choosing each in its menu or switch, in order: ${clicks}${this.#selection.effort ? `; then set the effort control to ${ladderPlace(this.#selection.effort, this.#ownMode()) ?? effortPlace(this.#selection.effort, this.#effortValues)}` : ""}. Close each menu after choosing. Then run this code again: ${s.found}`;
    const rules = [
      ONLY_GIVEN,
      "Type nothing into the prompt box and send nothing. Change no setting, open no past conversation. If a sign-in page, a verification check, a terms or consent dialog, a payment or upgrade prompt, or a usage-limit message appears, stop there, accept nothing, and say which.",
      "Answer in one line: DONE, or what stopped you.",
    ];
    // Card ph2 (24 November, turn 247: chatgpt.com's as-found unread, GPT-6 chosen, and the close with nothing to put
    // back): where the open picker is the site's only reading (`always`), the page as found is read in a message of its
    // own, and nothing is selected until our code has its label: read once more, else the turn fails with nothing
    // changed and nothing sent (retried in a fresh session).
    const phase1: SnippetResult[] = [];
    const split = d.picker?.always === true && this.#pickerReads();
    // The reading our code took the page as found from, there: the selection's message never stands in for it.
    let checked: { found: Extract<SnippetResult, { seat: "found" }>; label: string | null; by: "button" | "picker" } | undefined;
    if (split) {
      // Card GS1: where the as-found was read already, it is read once more; the last reading is the one taken.
      const { turn: opened, stop: stop0 } = await this.#pastSignIn(await this.#say([...head, ...open, ...rules].join("\n"), this.#left()), (results) => ({
        kept: results,
        steps: [...(this.#labelled(results).at(-1)?.label ? [`Choose nothing. Now ${this.#readWords()}`] : open), ...rules],
      }));
      phase1.push(...opened.results);
      if (stop0) return fail(stop0.error, stop0.detail);
      checked = this.#labelled(opened.results).at(-1);
      if (!checked?.label) {
        this.#timings["asFoundAgain"] = 1;
        this.#reader!.grant(PICKER_READ_STEPS);
        const again = await this.#say([`Choose nothing. Now ${this.#readWords()}`, ...rules].join("\n"), this.#left());
        phase1.push(...again.results);
        const stop1 = this.#stopped(again);
        if (stop1) return fail(stop1.error, stop1.detail);
        checked = this.#labelled(again.results).at(-1);
        if (!checked?.label) {
          this.#timings["asFoundAgain"] = 2;
          this.#nothingChanged = true;
          return fail("failed", `${d.site}'s page as found was not read in its picker, twice; nothing was selected, typed or sent`);
        }
      }
    }
    // Card GS1: the steps left by the readings our code has: the page as found (step 5), the turn's chat (step 6), and step 7 in any case, whose own
    // reading, where it had one, is dropped on an ordinary turn, which tells its readings apart by place alone.
    const left = (results: readonly SnippetResult[]) => {
      const drawn = results.flatMap((r, i) => (r.seat === "found" && r.model !== null ? [{ at: i, temporary: r.temporary }] : []));
      const before = split ? 0 : 1;
      const inChat = this.#ordinary ? drawn[before] : drawn.find((r) => r.temporary);
      const kept = this.#ordinary && drawn[before + 1] ? results.slice(0, drawn[before + 1]!.at) : [...results];
      // The picker as step 7 finds it is read before anything is chosen in it, never after.
      const looked = !!inChat && results.slice(inChat.at).some((r) => r.seat === "picked");
      return { kept, steps: [...(split || drawn.length ? [] : open), ...(inChat ? [] : [chat(true)]), select(merged && !looked), ...rules] };
    };
    const { turn: one, stop } = await this.#pastSignIn(await this.#say([...(split ? ["Go on in the same tab, from step 6."] : [...head, ...open]), chat(false), select(merged), ...rules].join("\n"), this.#left()), left);
    phase1.push(...one.results);
    this.#timings["open"] = this.#now() - started;
    // Card ph1: phase 1's readings counted, every message's. Card GS1: a stopped phase 1's too, so its record says how far it came.
    this.#timings["phase1Found"] = phase1.filter((r) => r.seat === "found").length;
    this.#timings["phase1Picked"] = phase1.filter((r) => r.seat === "picked").length;
    // Card C5 (turn 362: a snippet miscopy at step 5's setup code was said as "the page as found was not read; check the model"):
    // the selection counts as sent once its message ran through, or, where it was stopped, once a reading shows step 7 was reached
    // (the picker's own read, or the page read twice, as found and in the turn's chat, which comes before any model click). A stop
    // before that clicked no model and no effort.
    this.#selectionSent = !stop || one.results.some((r) => r.seat === "picked") || one.results.filter((r) => r.seat === "found").length >= 2;
    if (stop) return fail(stop.error, stop.detail);
    // Card SE3: the picker as found is phase 1's first reading of it (the selection's message reads it before it clicks anything).
    this.#asPicked = phase1.find((r): r is Extract<SnippetResult, { seat: "picked" }> => r.seat === "picked") ?? null;
    // Card ph2 (the review rv1, part 2): phase 1's readings paired by what they show, never by their place. The driver
    // repeats a reading of a page not yet drawn after any step that loads one (no instruction asks it), so a blank
    // `found` (model null) can stand first, in the middle or last: counted apart and dropped, with its label. Where the
    // page as found was read in a message of its own (`always`), it is that reading, whatever the selection's message
    // read; else, on a temporary turn, the last reading with the temporary chat off before the first with it on. The
    // turn's chat is that first reading on, the selection the last. On an ordinary turn nothing on the page tells the
    // as-found from the turn's chat (one chat, read twice before the selection), so place among the drawn readings is
    // all there is: the first, the one before last, the last. Where they do not fit, the as-found is not read.
    type Labelled = { found: Extract<SnippetResult, { seat: "found" }>; label: string | null; by: "button" | "picker" };
    this.#timings["phase1Blank"] = phase1.filter((r) => r.seat === "found" && r.model === null).length;
    const drawn: Labelled[] = [...(checked ? [checked] : []), ...this.#labelled(checked ? one.results : phase1).filter((r) => r.found.model !== null)];
    // Two drawn readings of three (the second live gemini turn): the first is still before the selection, so one more
    // reading, its picker read too where the site reads one, now stands for the page after the temporary chat and the
    // selection; the second of the two is not taken for either, since which it was cannot be told. Only where the first
    // has the as-found's shape: on a temporary turn one with the temporary chat already on is no as-found, and the two
    // are then the turn's chat and the selection, the as-found not read.
    const shaped = this.#ordinary || !!checked || !drawn[0]?.found.temporary;
    if (drawn.length === 2 && shaped) {
      const again = await this.#say([`Run this code once now: ${s.found}${this.#pickerWords()}`, ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
      const stopped = this.#stopped(again);
      if (stopped) return fail(stopped.error, stopped.detail, {}, drawn[0]!.found.model);
      const now = this.#labelled(again.results).filter((r) => r.found.model !== null).at(-1);
      this.#timings["phase1Again"] = 1;
      if (now) drawn.splice(1, 1, now, now);
    }
    if (drawn.length < (shaped ? 3 : 2)) {
      // Card G1 (turns 367 to 369): a reading that found no model button is a blank one, and every reading blank said only "read 0 times". Said by
      // name: how many were blank, and what else each found, so a page whose button changed is told apart from one that never loaded.
      const blank = phase1.filter((r): r is Extract<SnippetResult, { seat: "found" }> => r.seat === "found" && r.model === null);
      const named = blank.length ? `; ${blank.length} reading${blank.length === 1 ? "" : "s"} found no model button (${d.site}'s model button is not the one onebrowser looks for: box ${blank.some((r) => r.box) ? "found" : "not found"}, send ${blank.some((r) => r.send) ? "found" : "not found"})` : "";
      return fail("failed", `the page was read ${drawn.length} time(s) in phase 1, not 3${named}`, {}, drawn[0]?.found.model ?? null);
    }
    const on = this.#ordinary ? -1 : drawn.findIndex((r) => r.found.temporary);
    // A temporary turn whose readings never show the temporary chat on: as before, refused below on the turn's chat.
    const fits = this.#ordinary || !!checked || on > 0;
    const asIdx = checked || this.#ordinary ? 0 : fits ? on - 1 : 0;
    const chatIdx = this.#ordinary ? drawn.length - 2 : on > asIdx ? on : drawn.length - 2;
    const pick = { as: drawn[asIdx]!, chat: drawn[chatIdx]!, selected: drawn.at(-1)! };
    this.#timings["phase1Fit"] = fits ? 1 : 0;
    // The as-found, unread where the readings do not fit: its model null, so nothing below judges or puts back by it.
    const asFound: Labelled["found"] = fits ? pick.as.found : { ...pick.as.found, model: null };
    const turnChat = pick.chat.found;
    const selected = pick.selected.found;
    // The turn's own chat as found, before the selection (card d1): what the close puts back there and judges, apart
    // from the ordinary new chat, which judges what lasts. On chatgpt.com they are different modes. Card n6: each as its
    // label, the open picker's where the button names no model; on an `always` site never the button's.
    this.#asFoundLabel = fits ? (pick.as.label ?? (this.#driver.picker?.always ? null : asFound.model)) : null;
    // Card n7: where the as-found was read, 1 the open picker, 0 the button. A count.
    this.#timings["asFoundBy"] = fits && pick.as.by === "picker" ? 1 : 0;
    // Card lb1: by which mode the as-found's picker reading was labelled: 1 the page's own switch, 0 the selection's
    // mode, 2 another mode by trial; -1 not by a picker.
    this.#timings["labelledBy"] = fits && pick.as.by === "picker" ? ((pick.as as { way?: number }).way ?? -1) : -1;
    // The turn's chat is not the selection's own reading (the two-readings case reads one page for both).
    this.#chatFound = pick.chat !== pick.selected ? (pick.chat.label ?? (this.#driver.picker?.always ? null : turnChat.model)) : null;
    // Card lb2: each label's mode beside it, from its own reading.
    this.#asFoundMode = fits ? ((pick.as as { mode?: ModeKey | null }).mode ?? null) : null;
    // Card wk1c: whether that mode was read off the page (its switch, or by trial), not taken from the request.
    this.#asFoundModeRead = fits && ((pick.as as { way?: number }).way ?? 0) !== 0;
    this.#chatMode = pick.chat !== pick.selected ? ((pick.chat as { mode?: ModeKey | null }).mode ?? null) : null;
    // Card ph1: the page as found is that reading, never one of a page not yet drawn. Where it was not read, the unread
    // as-found itself (its model null), so no later reading takes its place (`#line` keeps the first it is given) and
    // the close, finding no as-found, judges nothing by it.
    this.#firstFound = asFound;
    this.#status("opened", asFound);
    if (!this.#ordinary && !turnChat.temporary) return fail("failed", "the temporary chat did not show as on", {}, asFound.model);
    // The selection confirmed: by the button, or by the open picker where the button does not show the model; one
    // bounded retry before the refusal (card x6-fix3 (a)); all before the gate, so nothing can have been sent.
    // Contract §16: as found, there is no model to confirm: the button's text at send is the answer's `by.label`.
    const confirmed = this.#selection.asFound ? { ok: true, shown: selected, label: selected.model } : await this.#confirm(selected, clicks);
    if ("stop" in confirmed) return fail(confirmed.stop.error, confirmed.stop.detail, {}, asFound.model);
    const { shown, label } = confirmed;
    if (!confirmed.ok) {
      return fail("selection_not_shown", `the model button does not show the selection (${this.#selection.by.modelLabel}${this.#selection.by.effort ? ` ${this.#selection.by.effort}` : ""})${this.#pickerFacts()}`, { by: { ...this.#selection.by, label } }, asFound.model);
    }
    if (!this.#ordinary && !shown.temporary) return fail("failed", "the temporary chat was not on after the selection", { by: { ...this.#selection.by, label } }, asFound.model);
    this.#status("selected", shown);
    // The tools the temporary chat has on (card x7), read before any input: anything on that a request cannot turn off
    // refuses the turn here, nothing typed; search is the site's own where the mode searches anyway and the request
    // accepts it. `by.tools` holds kinds, never a label.
    const tools = await this.#readTools();
    if ("stop" in tools) return fail(tools.stop.error, tools.stop.detail, { by: { ...this.#selection.by, label } }, asFound.model);
    this.#tools = tools.read;
    if (!tools.read.complete) return fail("unavailable", toolsUnreadDetail({ ...d, tools: toolsRuleOf(d, this.#selection.mode) }, tools.read), { by: { ...this.#selection.by, label } }, asFound.model);
    // Card k5 (plan b178424): the account's acting switch, on as found, switched off for a turn that does not act: the
    // mark first, one click on its row, off read back by code before any input; else refused, put back at the close.
    let toolsRead = tools.read;
    const rule = d.actingOffForAccount;
    if (this.browserOff && rule && toolsRead.labels.some((l) => rule.row.test(l))) {
      const state = await this.#switchOff(rule);
      if (state !== null && typeof state === "object") return fail(state.stop.error, state.stop.detail, { by: { ...this.#selection.by, label } }, asFound.model);
      if (state !== "off") return fail("unavailable", `${d.site}'s "${rule.name}" did not read off after one click, so the turn's tools are not known; nothing was typed`, { by: { ...this.#selection.by, label } }, asFound.model);
      this.#status("switched_off");
      const labels = toolsRead.labels.filter((l) => !rule.row.test(l));
      toolsRead = { ...toolsRead, labels, kinds: kindsOfLabels(d, labels) };
    }
    // A named tool's own kind is wanted (card t1); anything else on that a request cannot turn off still refuses.
    const namedKinds = this.#named.map((n) => n.does);
    // Card k2: an acting first answer leaves the acting tools on as the chat starts with them; any other turn is refused
    // where one is on, no site's switch being proven per chat yet (`actingOffPerChat`).
    // Card C3: a row the site tolerates by name (claude.ai's "Plaid") is on as found: it is left out of what refuses, on every step, never
    // clicked, and shows as `connector` in `by.tools`. Any other row of its kind is still in `kinds` and refuses.
    const toleratedOn = toolsRead.labels.some((l) => isTolerated(d, l));
    const gateKinds = toleratedOn ? kindsOfLabels(d, toolsRead.labels.filter((l) => !isTolerated(d, l))) : toolsRead.kinds;
    const { actingOn, blocking } = toolsGate(gateKinds, { searchOn: this.#searchOn, named: namedKinds, acting: this.acting });
    if (blocking.length) this.#blocked = toolsRead.labels.filter((l) => blocking.includes(toolKindOf(d, l)) && !isTolerated(d, l));
    if (blocking.length) return fail("unavailable", `${refusingOf(d.site, this.#selection.mode, "tools", blocking, connectorNames(d.site, this.#blocked.filter((l) => toolKindOf(d, l) === "connector" || toolKindOf(d, l) === "browser"))).message} Nothing was typed.`, { by: { ...this.#selection.by, label } }, asFound.model);
    const missing = this.#named.filter((n) => !toolsRead.labels.includes(n.label));
    if (missing.length) {
      const turned = await this.#turnOn(missing, toolsRead.chips ?? []);
      if ("stop" in turned) return fail(turned.stop.error, turned.stop.detail, { by: { ...this.#selection.by, label } }, asFound.model);
      this.#turnedOn = true;
      if (turned.notOn.length) return fail("unavailable", `${d.site}'s ${turned.notOn.map((n) => `"${n.label}"`).join(", ")} did not show as on after one click, so a tool was not turned on; nothing was typed`, { by: { ...this.#selection.by, label } }, asFound.model);
    }
    const toolsOn: ToolKind[] = TOOL_KINDS.filter((k) => (k === "search" && this.#searchOn) || namedKinds.includes(k) || actingOn.includes(k) || (toleratedOn && toolsRead.labels.some((l) => isTolerated(d, l) && toolKindOf(d, l) === k)));
    // The effort the page shows when none was asked (card d1), by the mode's values in the label the page gave.
    let effortShown = this.#selection.by.effort ?? effortIn(label, this.#effortValues);
    // Where the label shows none and the site has a picker (chatgpt.com's Work: its "Power" ladder stands only in the
    // open picker), one read of the open picker, choosing nothing (the manager's word in plan fc45175).
    if (effortShown === null && this.#driver.picker && s.picked && this.#effortValues?.length) {
      this.#reader!.grant(PICK_STEPS);
      // Card w3d: gemini's thinking level shows only with its list open, so the look hovers it there.
      const sub = this.#driver.picker.effortSub ? ` Hover its ${this.#driver.picker.effortSub} entry, without clicking, so that its list shows.` : "";
      const look = await this.#say([`Open ${this.#driver.picker.open}, choosing nothing.${sub} Wait two seconds. Run this code: ${s.picked}`, "Then close it with Escape.", ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
      const stopped = this.#stopped(look);
      if (stopped) return fail(stopped.error, stopped.detail, { by: { ...this.#selection.by, label } }, asFound.model);
      const picked = [...look.results].reverse().find((r): r is Extract<SnippetResult, { seat: "picked" }> => r.seat === "picked");
      // Card w3d: the slider's stop, else a checked item of the effort's own list (gemini's thinking level).
      if (picked) effortShown = pickedEffort(picked, this.#effortValues) ?? picked.checked.map(firstLine).find((item) => (this.#effortValues ?? []).some((v) => norm(v) === norm(item))) ?? null;
    }
    const by = { ...this.#selection.by, effort: effortShown, tools: toolsOn, chat: this.#ordinary ? ("ordinary" as const) : ("temporary" as const), memory: this.#memory, label, ...(this.acting ? { acting: true as const } : {}), ...(this.#cuts.length ? { cut: this.#cuts.map((c) => ({ n: c.n, parts: c.parts, seconds: c.seconds })) } : {}) };
    // Card x6: what the cut cost and made (the answer's `by.cut` is above): its time, its parts, the video's seconds, the added line's length.
    for (const c of this.#cuts) Object.assign(this.#timings, { [`cut${c.n}Ms`]: c.ms, [`cut${c.n}Parts`]: c.parts, [`cut${c.n}S`]: c.seconds });
    for (const n of this.#unreadCuts) this.#timings[`cut${n}Unread`] = 1;
    if (this.#cuts.length) this.#timings["cutChars"] = this.#cuts.reduce((sum, c) => sum + cutLine(c.video, c.names, c.starts, c.seconds).length, 0);

    // Phase 2: the input, read back; nothing sent.
    started = this.#now();
    this.#inputPlaced = true;
    // Card u2 (plan 65e29de): phase 2a, the files first, one at a time in n order, each waited for in the box against
    // the count before the first; nothing sent. A site that does not show one within its wait refused it.
    let fileBase: Extract<SnippetResult, { seat: "files" }> | null = null;
    if (this.#files.length) {
      const first = await this.#say([`Run this code: ${s.files}`, ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
      const stopped = this.#stopped(first);
      if (stopped) return fail(stopped.error, stopped.detail, { by }, asFound.model);
      fileBase = filesIn(first);
      if (!fileBase?.box) return fail("failed", "the files code found no prompt box; nothing was sent", { by }, asFound.model);
      // Card x1: the page shows the extension present (its mark on the page's root element): the files go by handoff, with no
      // clipboard and no chooser. Without the mark the site's own way stands, as before.
      if (this.#deps.handoff && fileBase.ext) {
        this.#fileWay = "handoff";
        this.#timings["handoff"] = 1;
      } else this.#timings["handoff"] = 0;
      // Card x4: a file over what the page's own ways carry (a paste, the driver's upload: 50 MB) goes only by the extension. Without
      // its mark on the page the turn ends here, before anything is typed or sent.
      if (this.#fileWay !== "handoff") {
        const big = this.#files.find((f) => f.bytes > FILE_CAPS.bytes);
        if (big) return fail("file_refused", `file ${big.n} is ${big.bytes} bytes, over our cap of ${FILE_CAPS.bytes} for a file that goes in by ${d.site}'s own way; a file that size needs the handoff extension, and the page did not show it; nothing was sent`, { by }, asFound.model);
      }
      const waitMs = this.#deps.fileWaitMs ?? FILE_WAIT_MS;
      for (const f of this.#files) {
        const want = this.#filesIn + 1;
        const from = this.#now();
        let ask: string[];
        if (this.#fileWay === "handoff") {
          // Card x1: the daemon's reference for this file, in the code the driver runs; the extension fetches the bytes and sets
          // the File on the site's own input. Gemini's input stands with its "+" menu open: the driver opens it, clicks nothing in it.
          const ref = this.#deps.handoff!.issue(f.file, f.mime, Math.max(1_000, this.#left()));
          this.#refs.push(ref);
          const code = s.attach(ref, f.n);
          this.#allowed.add(code);
          ask = [...(d.attachOpen ? [`Click ${d.attachOpen} once, so that its menu opens; click nothing in that menu.`] : []), `Run this code: ${code}`, `Then wait two seconds (the computer tool's wait action) and run this code: ${s.files}`];
        } else if (this.#fileWay === "paste") {
          // Card f1: an image by the helper's image write; any other file as a reference to it, as Finder copies one.
          // D1 (17 November): a JPEG or WebP as a file reference shows as a picture too; a PNG keeps the image write.
          const image = kindOf(f.mime) === "image";
          const set = f.mime === "image/png" ? this.#deps.pasteboard.setImage! : this.#deps.pasteboard.setFile!;
          if (!(await set(f.file))) return fail("failed", `the pasteboard helper did not set file ${f.n}`, { by }, asFound.model);
          ask = [`The clipboard holds file ${f.n}, ${image ? "a picture" : "a file"}. Run this code: ${s.focus}`, `Then press the key "${this.#cmd()}+v" once.`, `Then wait two seconds (the computer tool's wait action) and run this code: ${s.files}`];
        } else {
          ask = [`Find the page's file input: use find with the query "file input", and take the ref of an input of type file. Call file_upload with that ref and paths ${JSON.stringify([f.file])}. Never click a file input, an upload button or the "+" button.`, `Then wait two seconds (the computer tool's wait action) and run this code: ${s.files}`];
        }
        let turn = await this.#say([...ask, "Type nothing; never press Enter or a send control. If a file picker or any dialog appears, touch nothing and answer DIALOG.", ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
        let seen = filesIn(turn);
        // Card x4a: the megabytes the extension last reported, and when they last rose.
        const moved = { mb: -1, at: from };
        // Card x4b: when the extension first said "set": the site's own upload begins there, and the wait's clock with it.
        let setAt: number | null = null;
        for (;;) {
          if (/^\s*DIALOG\b/.test(turn.said)) return fail("file_refused", `a dialog appeared while file ${f.n} went in; nothing was sent`, { by }, asFound.model);
          const stopped = this.#stopped(turn);
          if (stopped) return fail(stopped.error, stopped.detail, { by }, asFound.model);
          if (this.#fileWay === "handoff") {
            const word = attachWord(seen?.att, f.n);
            if (word?.state === "set" && setAt === null) setAt = this.#now();
            if (word?.state === "refused") return fail("file_refused", `the handoff extension refused file ${f.n} (${word.reason ?? "no reason"}${word.mb !== null ? `, ${word.mb} MB in` : ""}${seen?.cuts ? `; frames removed and streams broken: ${seen.cuts}` : ""}); nothing was sent`, { by }, asFound.model);
          }
          if (seen && attachedOver(seen, fileBase) >= want && seen.busy <= fileBase.busy) {
            // Plan 0661ce1: the files reading that first satisfied the wait, as counts, to set beside the gate's (a ready sign
            // is one that differs between the two; the first file's only, so a later file does not overwrite it).
            if (f.n === this.#files[0]!.n) Object.assign(this.#timings, { tilePics: seen.pics, tileLoaded: seen.loaded ?? 0, tileBusy: seen.busy, tileRm: seen.rm ?? 0, tileTiles: seen.tiles ?? 0 });
            break;
          }
          // Card x4a: a handoff file's wait lives while the file moves: the extension's word is working, with megabytes that rose
          // within HANDOFF_MOVE_MS. The turn's own time left still ends it.
          let living = false;
          if (this.#fileWay === "handoff") {
            const word = attachWord(seen?.att, f.n);
            if (word?.state === "working" && word.mb !== null) {
              if (word.mb !== moved.mb) Object.assign(moved, { mb: word.mb, at: this.#now() });
              living = this.#now() - moved.at < (this.#deps.handoffMoveMs ?? HANDOFF_MOVE_MS);
            }
          }
          // Card x4b: after the extension's "set" the wait counts from there and gains the file's bytes at HANDOFF_UPLOAD_BYTES_PER_S.
          const waitFor = setAt === null ? waitMs : waitMs + Math.round((f.bytes / (this.#deps.uploadBytesPerS ?? HANDOFF_UPLOAD_BYTES_PER_S)) * 1000);
          if ((!living && this.#now() - (setAt ?? from) >= waitFor) || this.#left() <= 0) {
            // Plan d99a224: the driver's own file_upload refusal, where there was one, named in the record.
            const refusal = this.#reader!.summary.uploadRefusals.at(-1);
            return fail("file_refused", `${d.site}'s box did not show file ${f.n} attached within ${Math.round(waitFor / 1000)} s${setAt !== null ? " of the extension's set" : ""}${seen?.alert ? `; it showed ${JSON.stringify(seen.alert)}` : ""}${this.#fileWay === "handoff" ? `; the extension's last word was ${JSON.stringify(seen?.att ?? null)}${seen?.cuts ? `; frames removed and streams broken: ${seen.cuts}` : ""}` : ""}${refusal ? `; file_upload said ${JSON.stringify(refusal)}` : ""}; nothing was sent`, { by }, asFound.model);
          }
          turn = await this.#say([`Wait two seconds (the computer tool's wait action). Then run this code: ${s.files}`, ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
          seen = filesIn(turn) ?? seen;
        }
        this.#filesIn++;
        this.#timings[`file${f.n}`] = this.#now() - from;
        // Card x4b: the local part and the site's own upload, apart: ask to "set", then "set" to attached and not busy.
        if (setAt !== null) Object.assign(this.#timings, { [`file${f.n}Set`]: setAt - from, [`file${f.n}Up`]: this.#now() - setAt });
        // Card x4c: how often the page took the extension's frame out, and how often a stream broke, while the file came; each was
        // followed by a new frame asking for the rest. Counted, not guessed.
        const cuts = /^(\d{1,3}),(\d{1,3})$/.exec(seen?.cuts ?? "");
        if (this.#fileWay === "handoff" && cuts) Object.assign(this.#timings, { [`file${f.n}Cuts`]: Number(cuts[1]), [`file${f.n}Breaks`]: Number(cuts[2]) });
        // Plan 0661ce1: a video or audio file stands in the box until the site has taken it in; the tile shows long before.
        // Where the turn's own time is too short for the wait and what follows it, nothing is sent (an early send met the
        // site's error and left a conversation of it); the admission's `least` makes that rare.
        // Card x6: the parts of a cut video are one video: the wait once, after the last part's tile.
        if (["video", "audio"].includes(kindOf(f.mime)) && !(f.part && f.part.i < f.part.of)) {
          const settleMs = this.#deps.fileSettleMs ?? VIDEO_SETTLE_MS;
          if (settleMs > 0 && this.#left() < settleMs + SETTLE_RESERVE_MS) return fail("timeout", `the deadline leaves ${Math.round(this.#left() / 1000)} s; file ${f.n}'s ${kindOf(f.mime)} needs ${Math.round(settleMs / 1000)} s in the box and ${Math.round(SETTLE_RESERVE_MS / 1000)} s after it; nothing was sent`, { by }, asFound.model);
          const steps = Math.ceil(settleMs / SETTLE_STEP_MS);
          for (let i = 0; i < steps && !this.#cancelled?.() && !this.#exited && !this.#violation; i++) await new Promise((done) => setTimeout(done, Math.min(SETTLE_STEP_MS, settleMs - i * SETTLE_STEP_MS)));
          this.#timings["settleMs"] = settleMs;
        }
      }
      if (this.#fileWay === "paste") await this.#deps.pasteboard.clear();
      // Card x1: the add menu the driver opened for the extension's input is closed again, nothing in it clicked.
      if (this.#fileWay === "handoff" && d.attachOpen) {
        const closed = await this.#say(["Press the key Escape once, so that the add menu is closed. Click nothing, type nothing.", ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
        const stopped = this.#stopped(closed);
        if (stopped) return fail(stopped.error, stopped.detail, { by }, asFound.model);
      }
    }
    // Card x7: the input into the box and proven there, as a closure so the message asked again after a media turn's error goes in by the
    // same code as the first: `base` is the page's path (null: not compared) and reply count the gate expects, `key` the timing it is
    // recorded under. Null when it went in whole, else the turn's failure.
    let want = "";
    let wantLen = 0;
    let rawDiffers: boolean | null = null;
    const place = async (text: string, method: "paste" | "type", parts: string[], base: { path: string | null; replies: number }, t0: number, key: string): Promise<SessionOutcome | null> => {
      let box: Extract<SnippetResult, { seat: "box" }> | null = null;
      // Card au-b (5, audit finding 29): the page as read after the input went in, never an earlier reading.
      let afterInput: Extract<SnippetResult, { seat: "found" }> | null = null;
      if (method === "paste") {
        for (let i = 0; i < parts.length; i++) {
          const want = gateLength(parts.slice(0, i + 1).join(""));
          const before = box?.len ?? 0;
          for (let attempt = 0; attempt < 2; attempt++) {
            if (!(await this.#deps.pasteboard.set(parts[i]!))) return fail("failed", "the pasteboard helper did not set the piece", { by }, asFound.model);
            const last = i === parts.length - 1;
            const piece = await this.#say(
              [
                `${attempt ? "That paste did not land. Again: " : ""}The clipboard holds ${parts.length > 1 ? `piece ${i + 1} of ${parts.length} of ` : ""}the message. Run this code: ${s.focus}`,
                `Then press the key "${this.#cmd()}+v" once. Then run this code: ` + s.box,
                last ? `Then run this code: ${s.found}` : "",
                "Type nothing; never press Enter or a send control.",
                ONLY_GIVEN,
                "Answer DONE.",
              ].filter(Boolean).join("\n"),
              this.#left(),
            );
            const stopped = this.#stopped(piece);
            if (stopped) return fail(stopped.error, stopped.detail, { by }, asFound.model);
            box = [...piece.results].reverse().find((r): r is Extract<SnippetResult, { seat: "box" }> => r.seat === "box") ?? box;
            const gate = piece.results.find((r) => r.seat === "found") as Extract<SnippetResult, { seat: "found" }> | undefined;
            if (gate) afterInput = gate;
            if (gate && ((base.path !== null && gate.path !== base.path) || gate.replies !== base.replies)) return fail("sent_before_gate", "the page changed as if the message was sent before the gate", { by }, asFound.model);
            if (box && box.len >= want) break;
            // Card n4 (turn 201): a box that held nothing after both pastes is a box we did not reach, not the input's
            // characters; said so, and where the focus was (record only).
            if (attempt === 1 && (box?.len ?? 0) === 0) {
              this.#timings["boxFocus"] = box?.act ?? -1;
              if (box?.found !== undefined) this.#timings["boxFound"] = box.found ? 1 : 0;
              return fail("input_mismatch", box?.found === false ? BOX_MISSING(want) : `${BOX_EMPTY(want)}`, { by, gate: "failed" }, asFound.model);
            }
            if (attempt === 1 || (box && box.len !== before)) return fail("input_mismatch", `piece ${i + 1} did not go in whole (${box?.len ?? 0} of ${want} characters in the box)`, { by, gate: "failed" }, asFound.model);
          }
        }
        await this.#deps.pasteboard.clear();
      } else {
        const typed = await this.#say(
          [
            `Run this code: ${s.focus}`,
            "Then type the MESSAGE below into the prompt box with one computer type action, exactly as it is. Never press Enter or a send control.",
            `Then run this code: ${s.box}`,
            `Then run this code: ${s.found}`,
            ONLY_GIVEN,
            "Answer DONE.",
            "MESSAGE (between the lines):",
            "-----",
            text,
            "-----",
          ].join("\n"),
          this.#left(),
        );
        const stopped = this.#stopped(typed);
        if (stopped) return fail(stopped.error, stopped.detail, { by }, asFound.model);
        box = [...typed.results].reverse().find((r): r is Extract<SnippetResult, { seat: "box" }> => r.seat === "box") ?? null;
        const gate = typed.results.find((r) => r.seat === "found") as Extract<SnippetResult, { seat: "found" }> | undefined;
        if (gate) afterInput = gate;
        if (gate && ((base.path !== null && gate.path !== base.path) || gate.replies !== base.replies)) return fail("sent_before_gate", "the page changed as if the message was sent before the gate", { by }, asFound.model);
      }
      this.#timings[key] = this.#now() - t0;
      // The send control is proven here, once the box holds the input (card c1): chatgpt.com and gemini show none on an
      // empty box, so the reading cannot ask for it.
      if (!afterInput) {
        const again = await this.#say([`Run this code: ${s.found}`, ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
        const stopped = this.#stopped(again);
        if (stopped) return fail(stopped.error, stopped.detail, { by }, asFound.model);
        afterInput = [...again.results].reverse().find((r): r is Extract<SnippetResult, { seat: "found" }> => r.seat === "found") ?? null;
      }
      if (!afterInput) return fail("failed", "the page was not read once the input was in, so its send control is not known; nothing was sent", { by }, asFound.model);
      if (afterInput.send === false) {
        // Card G3: the buttons of the box's form by their own labels (UI words, never the page's text), so a send control worded otherwise is told.
        const form = Array.isArray(afterInput.btns) ? `; the box's form holds ${afterInput.btns.length} button${afterInput.btns.length === 1 ? "" : "s"}: ${afterInput.btns.map((b) => JSON.stringify(b || "(no label)")).join(", ")}` : "";
        return fail("unavailable", `no send control appeared once the input was in${form}; nothing was sent`, { by }, asFound.model);
      }
      // Card p1: both sides in the gate's one form, counted in code points.
      want = gateForm(text);
      wantLen = gateLength(text);
      const passed = !!box && box.len === wantLen && box.fnv === fnv1a(want);
      rawDiffers = box?.rawDiffers ?? null;
      // The box's text in the old canonical form against the sent text's: a site that reformatted markdown (plan 3fceb4c).
      if (passed && box && box.clen !== undefined) this.#timings["reformatted"] = box.clen !== canon(text).length || box.cfnv !== fnv1a(canon(text)) ? 1 : 0;
      if (!passed) return fail("input_mismatch", `the box did not hold the input (${box?.len ?? 0} of ${wantLen} characters${box && box.len === wantLen ? ", another checksum" : ""})`, { by, gate: "failed", rawDiffers }, asFound.model);
      return null;
    };
    const placed = await place(this.#text, this.#method, this.#parts, { path: shown.path, replies: shown.replies }, started, "input");
    if (placed) return placed;
    // Card u2: the files read once more at the gate; `by.files` is what the box shows then.
    if (fileBase) {
      const look = await this.#say([`Run this code: ${s.files}`, ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
      const stopped = this.#stopped(look);
      if (stopped) return fail(stopped.error, stopped.detail, { by, gate: "failed", rawDiffers }, asFound.model);
      // Plan 0661ce1: what the box showed of the files at the gate, as counts, for a later look at why a file was not taken in.
      const gate = filesIn(look);
      if (gate) Object.assign(this.#timings, { gatePics: gate.pics, gateLoaded: gate.loaded ?? 0, gateBusy: gate.busy, gateRm: gate.rm ?? 0, gateTiles: gate.tiles ?? 0 });
      const shownFiles = attachedOver(filesIn(look) ?? fileBase, fileBase);
      if (shownFiles !== this.#files.length) return fail("file_refused", `the box showed ${shownFiles} of ${this.#files.length} file(s) at the gate; nothing was sent`, { by, gate: "failed", rawDiffers }, asFound.model);
      // Card x6: the caller's files, not their parts (a cut video is one file).
      Object.assign(by, { files: shownFiles - this.#files.filter((f) => f.part).length + this.#cuts.length });
    }

    // Phase 3: send; then poll, one message a poll (card x6-fix4 (c)): ten seconds' wait, `done`, `replySum`. Each poll
    // is granted its own steps, so polling ends at POLL_MAX or the deadline, never at the step cap. Finished is said
    // twice (x6-fix3 (b)): two polls in a row say finished with the reply's length and checksum unchanged.
    this.#phase = 3;
    started = this.#now();
    // Card x7: the reply count (and page path) the polls count a new reply over: the send's own, moved on by a message asked again.
    const seenAt: { path: string | null; replies: number } = { path: null, replies: shown.replies };
    let reasked = false;
    // Card x7a: the polls whose box reading looks for a send that did not happen: the first send's, then a message asked again's own.
    let boxLooksTo = UNSENT_LOOKS;
    // Plan dc23441 (A2; turn 124): on a file turn, the pictures standing just after the send (our own among them) are the
    // baseline a bare-picture reply is counted over, for its finish and for its media.
    const sending = await this.#say(["Now send the message: press Enter in the prompt box, or click its send control.", ...(this.#files.length ? [`Then wait two seconds (the computer tool's wait action) and run this code: ${s.done}`] : []), NO_CARD_CLICK, ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
    const atSend = this.#files.length ? ([...sending.results].reverse().find((r): r is Extract<SnippetResult, { seat: "done" }> => r.seat === "done")?.pics ?? 0) : 0;
    this.#timings["picsAtSend"] = atSend;
    const notSent = this.#stopped(sending);
    if (notSent) {
      // Plan d2354a3 (turn 323): a dialog the driver named after the send stands over the page; the box read by our code
      // says whether the input is still in it, and a card read leaves its record in the event.
      if (this.#dialogSeen) await this.#unsentLook(want, wantLen, seenAt.replies, atSend);
      return fail(notSent.error, notSent.detail, { by, gate: "passed", rawDiffers }, asFound.model);
    }
    // Plan d2354a3: `sent` is not said on the driver's tool result alone (turns 322 and 324 said it, and nothing was
    // sent): the first poll's reading of the box says it. A long run's check reads its own state, so it says it here.
    if (this.long) this.#status("sent", this.#sentAt);
    // Start-and-check: a long turn ends once its run shows as running; its report is a check's to read.
    if (this.long) return this.#startLong(shown.replies, by, rawDiffers, asFound.model, fail, base);
    // Card k6 (plan 4b6abe1): the reply place's sum when the site's tool asked which browser and the turn answered it;
    // the reply is not finished again until it has moved on from there.
    let asked: { len: number; fnv: number } | null = null;
    // Card m1 (iii): the polls in a row whose results held no done reading.
    let blindRun = 0;
    // Plan d2354a3: the polls in a row that found the input still in the box with nothing replying.
    let unsentRun = 0;
    let reply = "";
    this.#timings["polls"] = 0;
    this.#timings["finishedSaid"] = 0;
    // The finish that stands is the last round's: a question answered is not the reply finished (card k6).
    let finishedBy: SnippetResult | null = null;
    for (;;) {
      finishedBy = null;
      let held: Extract<SnippetResult, { seat: "reply_sum" }> | null = null;
      let heldPics = 0;
      let sum: Extract<SnippetResult, { seat: "reply_sum" }> | null = null;
      for (;;) {
        if (this.#timings["polls"]! >= POLL_MAX || this.#left() <= 0) {
          // Card t1b: a Task turn still running at our limit is stopped by the product's own control, never left unseen.
          if (this.#actingOnly() && this.#lastPoll?.["lastStop"] === 1) {
            await this.#stopAtCap();
            return fail("timeout", "the reply had not finished by the deadline: the task was stopped by onebrowser at its time limit and may have been part-done", { by, gate: "passed", rawDiffers }, asFound.model);
          }
          // Plan ade03cc: the site's own alert, where one was read at the no-reply look (a bounded sentence, as card u2's).
          const alerted = this.#noReplyAlert ? `; the page showed ${JSON.stringify(this.#noReplyAlert)}` : "";
          if (this.#timings["polls"]! >= POLL_MAX) return fail("timeout", `the reply had not finished after ${POLL_MAX} polls${(this.#timings["emptySaid"] ?? 0) > 0 ? ": it had shown no text" : ""}${alerted}`, { by, gate: "passed", rawDiffers }, asFound.model);
          return fail("timeout", ((this.#timings["emptySaid"] ?? 0) > 0 ? "the reply had not finished by the deadline: it had shown no text" : "the reply had not finished by the deadline") + alerted, { by, gate: "passed", rawDiffers }, asFound.model);
        }
        this.#timings["polls"]!++;
        this.#reader!.grant(POLL_STEPS);
        // Plan d2354a3: the box read again at the first polls, by our code, to tell a send that did not happen.
        const boxLook = this.#timings["polls"]! <= boxLooksTo;
        const poll = await this.#say([`Wait ten seconds (the computer tool's wait action). Then run this code: ${s.done}`, `Then run this code: ${s.replySum}`, ...(boxLook ? [`Then run this code: ${s.box}`] : []), NO_CARD_CLICK, ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
        const stopped = this.#stopped(poll);
        if (stopped) return fail(stopped.error, stopped.detail, { by, gate: "passed", rawDiffers }, asFound.model);
        // Card h1c: the polls whose line said a card stood in the reply place (a count, no words kept).
        if (/^\s*STANDING\b/.test(poll.said)) {
          this.#timings["standing"] = (this.#timings["standing"] ?? 0) + 1;
          // Card h1c's second witness (unmeasured, the manager's ruling): what our done code read beside the driver's word.
          const beside = poll.results.filter((r): r is Extract<SnippetResult, { seat: "done" }> => r.seat === "done").at(-1);
          if (beside) {
            this.#timings["standingDlg"] = beside.dlg ?? -1;
            this.#timings["standingCardBtns"] = beside.cardBtns ?? -1;
          }
          // Card h1c (c): the card's own button words, for the turn's event only; a line that is no short label list is
          // dropped and counted.
          const words = cardWordsOf(poll.said);
          if (words) this.#cardWords = words;
          else this.#timings["cardDropped"] = (this.#timings["cardDropped"] ?? 0) + 1;
          // Card h1c (a), (b), and t1b: on an acting turn a standing card ends it needs_input, nothing clicked; on
          // claude.ai not while k6's which-browser card is the one standing (our code reads it, and k6 answers it).
          if (this.acting || this.#actingOnly()) {
            const browserCard = !asked && d.browserQuestion ? await this.#browserCardUp(d.browserQuestion) : false;
            if (typeof browserCard === "object") return fail(browserCard.stop.error, browserCard.stop.detail, { by, gate: "passed", rawDiffers }, asFound.model);
            if (!browserCard) {
              // Card k1: the card read by our code before the turn ends, for the turn's event only.
              await this.#readCard();
              // Card au-b (5): where our own code found no card, the driver's word alone does not end the turn: it
              // polls on, counted (`standingNoCard`), and a standing card of the next poll is read again.
              if (this.#cardRead && this.#cardRead.found === false) this.#timings["standingNoCard"] = (this.#timings["standingNoCard"] ?? 0) + 1;
              else return fail("site_error", cardStoodDetail(d.site), { by, gate: "passed", rawDiffers }, asFound.model);
            }
          }
        }
        const done = poll.results.filter((r): r is Extract<SnippetResult, { seat: "done" }> => r.seat === "done").at(-1);
        const now = [...poll.results].reverse().find((r) => r.seat === "reply_sum") as Extract<SnippetResult, { seat: "reply_sum" }> | undefined;
        // Plan 3a7d58e (turn 140): the last poll's state, counts and flags only, for the record of a turn that times out.
        // Card m1: whether the last poll held a done reading at all, and the polls that did not.
        if (!done) this.#timings["pollsBlind"] = (this.#timings["pollsBlind"] ?? 0) + 1;
        // Card m1 (iii) (the manager's ruling): three polls in a row whose results held no done reading, and no page
        // loaded anew, end the turn rather than poll on to the deadline (turn 236: 68 polls, a tab left).
        blindRun = done || poll.ended !== "result" || poll.results.some((r) => r.seat === "missing") ? 0 : blindRun + 1;
        if (blindRun >= BLIND_POLLS) return fail("failed", `the page's code did not answer in ${BLIND_POLLS} polls; nothing more was waited for`, { by, gate: "passed", rawDiffers }, asFound.model);
        this.#lastPoll = { shownReplies: seenAt.replies, lastDone: done ? 1 : 0, lastMissing: poll.results.some((r) => r.seat === "missing") ? 1 : 0, ...(done ? { lastStop: done.stop ? 1 : 0, lastStreaming: done.streaming === null ? -1 : done.streaming ? 1 : 0, lastReplies: done.replies, lastPics: done.pics ?? 0, lastDlg: done.dlg ?? -1, lastCardBtns: done.cardBtns ?? -1 } : {}) };
        // Card au-b (1, audit finding 1): the last poll's counts kept on every outcome, not only a timeout's, so an ok
        // turn carries lastDlg and lastCardBtns beside a STANDING line's.
        Object.assign(this.#timings, this.#lastPoll);
        // Plan d2354a3: the input still in the box with no reply, stop control or new picture is a send that did not
        // happen: counted over the first polls, and a turn that finds it twice in a row stops there, nothing sent.
        const boxNow = [...poll.results].reverse().find((r): r is Extract<SnippetResult, { seat: "box" }> => r.seat === "box");
        const progress = !!done && (done.stop || done.streaming === true || done.replies > seenAt.replies || (done.pics ?? 0) > atSend);
        if (boxLook && boxNow && done) {
          const holds = boxNow.len === wantLen && boxNow.fnv === fnv1a(want) || (wantLen >= 100 && boxNow.len * 2 >= wantLen);
          unsentRun = holds && !progress ? unsentRun + 1 : 0;
          this.#timings["boxHeld"] = (this.#timings["boxHeld"] ?? 0) + (holds && !progress ? 1 : 0);
          if (done.dlg) this.#dialogSeen = true;
          if (unsentRun >= UNSENT_POLLS && reasked) {
            // Card x7a: the message asked again did not go: the first was sent and answered with the site's error, so this ends as that error
            // did, at once, not at the deadline; the draft is cleared at the close.
            this.#reaskUnsent = true;
            this.#timings["reaskUnsent"] = 1;
            if (done.dlg) await this.#readCard();
            return fail("site_error", `${d.site} showed its error where the reply goes; the message asked again could not be sent (the box still held it ${unsentRun} polls after the send, with no reply or stop control)`, { by, gate: "passed", rawDiffers }, asFound.model);
          }
          if (unsentRun >= UNSENT_POLLS) {
            this.#notSent = true;
            if (done.dlg) await this.#readCard();
            return fail("failed", done.dlg ? `${d.site} showed a dialog the turn may not accept; the box still held the input ${unsentRun} polls after the send, with no reply or stop control: nothing was sent` : `the box still held the input ${unsentRun} polls after the send, with no reply or stop control: nothing was sent`, { by, gate: "passed", rawDiffers }, asFound.model);
          }
        }
        if (!boxLook) unsentRun = 0;
        // Plan ade03cc: the first look at a turn that shows no sign of a reply, once, by poll NO_REPLY_LOOK.
        // Turn 328: the first such poll from the fourth on, since a stop control up at the fourth poll skipped the look.
        if (done && !progress && unsentRun === 0 && this.#timings["polls"]! >= NO_REPLY_LOOK && !("noReplyPath" in this.#timings)) await this.#noReplyLook(seenAt.path ?? shown.path);
        // Plan ade03cc: a trail of the polls in counts, since the record kept only the last poll's state: the polls that
        // showed a stop control, the poll at which the page's path first moved off the turn's start, and the poll at
        // which it came back (a conversation that was made and went), as numbers of the poll; 0 where it did not.
        if (done) {
          if (done.stop) this.#timings["stopPolls"] = (this.#timings["stopPolls"] ?? 0) + 1;
          if (done.path !== undefined) {
            const moved = done.path !== (seenAt.path ?? shown.path);
            if (moved && !this.#timings["pathMoved"]) this.#timings["pathMoved"] = this.#timings["polls"]!;
            if (!moved && this.#timings["pathMoved"] && !this.#timings["pathBack"]) this.#timings["pathBack"] = this.#timings["polls"]!;
          }
        }
        if (done && unsentRun === 0 && !this.#trace.some((t) => t.status === "sent")) this.#status("sent", this.#sentAt);
        if (done && unsentRun === 0 && !this.#trace.some((t) => t.status === "generating")) this.#status("generating", done);
        // A new reply element, or (card w1) a reply that is only a picture: whole pictures after the last reply, with the
        // site's stop control gone; finished when two polls in a row say so with the text and the pictures unchanged.
        // Card u2 and plan dc23441 (A2): on a file turn our own picture stands in the sent message, so only pictures
        // beyond those standing at the send say a bare-picture reply is there.
        const said = !!done && !done.stop && done.streaming !== true && (done.replies > seenAt.replies || (done.pics ?? 0) > atSend);
        // Card g3 (googlong's turn 185): a reply element with no text and no picture is not finished, whatever the stop
        // control says (chatgpt.com's search phase showed one, twice, ten seconds apart); the poll goes on.
        // A file card or a document panel is content too (card g3 follow-up: §5.2, f2's `text: ""` replies).
        const empty = said && (!now || now.len === 0) && (done!.pics ?? 0) <= atSend && !(done!.files ?? 0) && !(done!.docs ?? 0);
        if (empty) this.#timings["emptySaid"] = (this.#timings["emptySaid"] ?? 0) + 1;
        const says = said && !empty;
        if (says) this.#timings["finishedSaid"]!++;
        if (says && now && held && held.len === now.len && held.fnv === now.fnv && heldPics === (done!.pics ?? 0) && !(asked && asked.len === now.len && asked.fnv === now.fnv)) {
          sum = now;
          break;
        }
        held = says && now ? now : null;
        heldPics = done?.pics ?? 0;
        finishedBy = says && now ? done! : null;
      }
      // Card x7: the reply of a message asked again has its own finish: `reaskFinished`, from its send; `finished` stays the first reply's.
      if (reasked) this.#timings["reaskFinished"] = this.#now() - started;
      else this.#timings["finished"] = this.#now() - started;


      // Phase 4: the reply, in slices, SLICES_PER_TURN a message, checked whole.
      started = this.#now();
      let text: string | null = null;
      // Card w1c (turn 274): the read's slices asked, returned and unreadable, and the join's reason, as counts.
      const unreadAt = this.#unread.length;
      let joinKind: "missing" | "changed" | "checksum" | null = null;
      this.#timings["sliceAsked"] = 0;
      this.#timings["sliceGot"] = 0;
      for (let attempt = 0; attempt < 2 && text === null; attempt++) {
        if (attempt) {
          // The reply changed under the read, or a slice went missing: its sum again, then every slice again.
          this.#reader!.grant(READ_STEPS_SPARE);
          const again = await this.#say(`Run this code: ${s.replySum}\nAnswer DONE.`, this.#left());
          const stopped = this.#stopped(again);
          if (stopped) return fail(stopped.error, stopped.detail, { by, gate: "passed", rawDiffers }, asFound.model);
          sum = ([...again.results].reverse().find((r) => r.seat === "reply_sum") as typeof sum) ?? sum;
        }
        // Card SE2: the slices by number, as many as the page cut the reply into (`replySum`'s `n`). Card SE2b: none where the reply is held back.
        const numbers = replySlices(sum!);
        const slices: Extract<SnippetResult, { seat: "reply" }>[] = [];
        for (let at = 0; at < numbers.length; at += SLICES_PER_TURN) {
          const codes = numbers.slice(at, at + SLICES_PER_TURN).map((k) => s.reply(k));
          for (const code of codes) this.#allowed.add(code);
          // Each read message is granted its slices' steps (card F5): a re-read never eats the close's reserve.
          this.#reader!.grant(codes.length + READ_STEPS_SPARE);
          const read = await this.#say(["Run each of these codes once, in this order:", ...codes, ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
          const stopped = this.#stopped(read);
          if (stopped) return fail(stopped.error, stopped.detail, { by, gate: "passed", rawDiffers }, asFound.model);
          const got = read.results.filter((r): r is Extract<SnippetResult, { seat: "reply" }> => r.seat === "reply");
          this.#timings["sliceAsked"] += codes.length;
          this.#timings["sliceGot"] += got.length;
          slices.push(...got);
        }
        const joined = joinReply(slices, sum!);
        if (joined.ok) text = joined.text;
        else joinKind = joined.kind;
      }
      this.#timings["read"] = this.#now() - started;
      const unreadInRead = this.#unread.slice(unreadAt);
      this.#timings["sliceUnread"] = unreadInRead.length;
      if (joinKind) this.#timings["joinWhy"] = joinKind === "missing" ? 1 : joinKind === "changed" ? 2 : 3;
      // Card w1c: the reply's length kept on a failed read; where the browser tool withheld an answer, said so: asking
      // again cannot help, and nothing of ours carries that data another way (the manager's standing boundary).
      // Card SE2b: so is a reply the page made no slice of, since the browser tool would have withheld a piece of it as it was cut before (`heldBack`).
      const replyHeld = text === null && heldBack(sum);
      if (replyHeld) this.#timings["replyHeld"] = 1;
      if (text === null && (replyHeld || unreadInRead.includes("withheld"))) return fail("failed", "the reply could not be read whole: it holds data the browser tool does not hand over; asking again will not help", { by, gate: "passed", rawDiffers, replyChars: sum!.len, replyFnv: sum!.fnv }, asFound.model);
      if (text === null) return fail("failed", "the reply could not be read whole (its slices did not match its length and checksum)", { by, gate: "passed", rawDiffers, replyChars: sum!.len, replyFnv: sum!.fnv }, asFound.model);
      // Card t1d: a mode's frame taken off by position only; where it is not where it should be, the text stays whole
      // and the miss is counted, so a changed page costs a frame and never an answer. Card au-a (finding 5): the frame
      // is tried before the site's wrapper, on the text with only its icon lines and edges cleared, so a Task reply with
      // no step lines loses its frame ("Gemini said" … "Complete"), never its first words; a framed answer takes no
      // wrapper after.
      const frame = d.frames?.[this.#selection.mode];
      const framed = frame ? stripFrame(stripWrapper({ ...d, wrappers: [] }, text), frame) : null;
      if (frame && framed === null) this.#timings["frameMissed"] = 1;
      reply = framed ?? stripWrapper(d, text);
      // Card e1: the site's step lines opening the reply place, by position; a reply of nothing but them stays whole.
      if (d.stepLines?.length) {
        const stepped = stripStepLines(reply, d.stepLines);
        if (stepped.dropped) this.#timings["stepLines"] = stepped.dropped;
        if (stepped.text === null) this.#timings["stepMissed"] = 1;
        else reply = stepped.text;
      }
      // Card t1b: on an acting turn, how many tabs the site's own tool says it opened (its reply place's step lines).
      if (this.acting && d.newTabStep) this.#timings["newTabs"] = text.split(/\n+/).filter((line) => d.newTabStep!.test(line.trim())).length;
      if (!asked && this.acting && d.browserQuestion && d.waiting.some((line) => line.test(reply.trim()))) {
        const chosen = await this.#chooseBrowser(d.browserQuestion);
        if ("stop" in chosen) return fail(chosen.stop.error, chosen.stop.detail, { by, gate: "passed", rawDiffers }, asFound.model);
        if (chosen.chose) {
          asked = { len: sum!.len, fnv: sum!.fnv };
          continue;
        }
      }
      // Card x7 (plan 5e7c96b; the owner's hand test: gemini's error on a media turn comes after the video has loaded, and asking again
      // in the same conversation was answered): the site's error where the reply goes, on a turn that carried video or audio, is
      // answered once by the caller's last user message sent again in this conversation, with no file. A second error ends the turn as
      // before, below. The deadline governs.
      if (this.reask && !reasked && siteErrorIn(reply, d.errors, d.wrappers)) {
        reasked = true;
        this.#timings["reasked"] = 1;
        const gone = finishedBy && finishedBy.seat === "done" ? finishedBy : null;
        seenAt.replies = gone ? gone.replies : seenAt.replies + 1;
        const again = await place(this.reask.text, this.reask.method, this.reask.parts, { path: null, replies: seenAt.replies }, this.#now(), "reaskInput");
        if (again) return again;
        const sendAgain = await this.#say(["Now send the message: press Enter in the prompt box, or click its send control.", NO_CARD_CLICK, ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
        const notAgain = this.#stopped(sendAgain);
        if (notAgain) return fail(notAgain.error, notAgain.detail, { by, gate: "passed", rawDiffers }, asFound.model);
        started = this.#now();
        unsentRun = 0;
        blindRun = 0;
        boxLooksTo = this.#timings["polls"]! + UNSENT_LOOKS;
        continue;
      }
      break;
    }
    this.#status("finished", finishedBy);
    // The site's own error where the reply goes is not an answer (card x6-fix4 (b)); a model's refusal is.
    // Card k3 (plan 4359fe5): the site's own tool waiting on the owner is never an answer, and nothing of ours answers it.
    // Card k1b: the site's own asking line is a standing card too; read it by our code before the turn ends.
    if (d.waiting.some((line) => line.test(reply.trim()))) await this.#readCard();
    if (d.waiting.some((line) => line.test(reply.trim()))) return fail("site_error", `${d.site}'s own tool stopped to ask the owner, and nothing answered it; the conversation waits in the owner's history`, { by, gate: "passed", rawDiffers, replyChars: reply.length, replyFnv: fnv1a(reply) }, asFound.model);
    if (siteErrorIn(reply, d.errors, d.wrappers)) return fail("site_error", `${d.site} showed its error where the reply goes; nothing was answered`, { by, gate: "passed", rawDiffers, replyChars: reply.length, replyFnv: fnv1a(reply) }, asFound.model);
    // The reply's media, counts only (card t1): images and download controls where the reply goes.
    this.#reader!.grant(MEDIA_STEPS + (this.#pickerReads() ? PICKER_READ_STEPS : 0) + 1);
    // Card au-b (2, audit finding 10): the model read once more after the reply, before the close changes anything, in
    // the same message: `modelAfter` 1 the selection still shown, 0 another, -1 not read. A count; the answer is unchanged.
    const looked = await this.#say([`Run this code: ${s.mediaCode}`, `Then ${this.#readWords()}`, ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
    if (looked.ended === "violation" || looked.ended === "cancelled") {
      const stopped = this.#stopped(looked)!;
      return fail(stopped.error, stopped.detail, { by, gate: "passed", rawDiffers }, asFound.model);
    }
    {
      const after = this.#labelled(looked.results).at(-1);
      const sel = this.#selection.by;
      this.#timings["modelAfter"] = !after?.label ? -1 : this.#showsSelection(after.label) || norm(after.label) === norm(label) ? 1 : 0;
    }
    const seen = [...looked.results].reverse().find((r): r is Extract<SnippetResult, { seat: "media" }> => r.seat === "media");
    // A2: a reply with no element of its own is counted over the pictures standing at the send, so our own is not its.
    const bare = !!finishedBy && finishedBy.seat === "done" && finishedBy.replies <= seenAt.replies;
    const media: SeatMedia = { images: Math.max(0, (seen?.images ?? 0) - (bare ? atSend : 0)), downloads: seen?.downloads ?? 0, documents: seen?.documents ?? 0 };
    this.#timings["images"] = media.images;
    this.#timings["downloads"] = media.downloads;
    this.#timings["documents"] = media.documents;
    // Card g1 (contract §5.12): the reply's own anchors by a plain standalone code, only where the request asked; the
    // filtering is the runner's (linksFrom), since a copy of the page code once dropped a step that looked idle;
    // counted in the record, never kept.
    if (this.links) {
      // Card w1c (turns 273, 275): the links read's unreadable answers, by count and the withheld among them.
      const linksUnreadAt = this.#unread.length;
      this.#reader!.grant(LINKS_STEPS);
      const first = await this.#readLinks(`Run this code: ${s.linksCode}`, s.linksPart);
      if ("stop" in first) return fail(first.stop.error, first.stop.detail, { by, gate: "passed", rawDiffers }, asFound.model);
      let read = first.read;
      // Card g3 (googlong's turn 186): a links read that gave no answer is tried once more; still none, the answer says
      // `links: []` with `linksRead: false`, apart from a read that ran and found none (`links: []` alone). Card SE2b: not where the list is held back.
      if (!read && !first.held) {
        this.#reader!.grant(LINKS_STEPS);
        const again = await this.#readLinks(`Run this code once now: ${s.linksCode}`, s.linksPart);
        if ("stop" in again) return fail(again.stop.error, again.stop.detail, { by, gate: "passed", rawDiffers }, asFound.model);
        read = again.read;
        this.#timings["linksAgain"] = 1;
        if (again.held) this.#timings["linksHeld"] = 1;
      } else if (first.held) this.#timings["linksHeld"] = 1;
      this.#links = read ? linksFrom(this.#driver.site, read.items, read.count) : { items: [], cut: false, unread: true as const };
      const linksUnread = this.#unread.slice(linksUnreadAt);
      this.#timings["linksUnread"] = linksUnread.length;
      this.#timings["linksWithheld"] = linksUnread.filter((k) => k === "withheld").length;
      this.#timings["links"] = read ? this.#links!.items.length : -1;
      // Card n5 (turn 206: one link for three sourced facts): the site's citation pills in the last reply, a count
      // only, kept beside the links so pills can be told from anchors. No pill's address is read.
      if (read && typeof read.pills === "number") this.#timings["pills"] = read.pills;
      // Card g4b: where a site's sources are chips whose address is not in the page, each chip of the last reply is
      // opened by one click, its popover's one anchor read, and closed by Escape; merged with the anchors above.
      if (d.sourceChips) {
        const chips = await this.#readChips(read ? read.items : []);
        if ("stop" in chips) return fail(chips.stop.error, chips.stop.detail, { by, gate: "passed", rawDiffers }, asFound.model);
        this.#chips = { shown: chips.shown, read: chips.read };
        if (chips.items.length) {
          const merged = linksFrom(this.#driver.site, [...(read ? read.items : []), ...chips.items], (read ? read.count : 0) + chips.items.length);
          this.#links = { ...merged, ...(this.#links?.unread ? { unread: true as const } : {}) };
          this.#timings["links"] = merged.items.length;
        }
      }
    }
    // Card w2a: the reply element's structure for a local probe, only where an armed local file names this turn: tags and
    // attribute names, no text, no address; written to the probe folder, never to the answer, an event or the store.
    if (this.structureTo) {
      // Read in slices as the reply is: the first builds it and says its length; then as many as are left at SLICE each, until it is whole or nothing new comes.
      const parts: Extract<SnippetResult, { seat: "structure" }>[] = [];
      let len = -1;
      for (let k = 0, have = 0; len < 0 || have < len; ) {
        const count = len < 0 ? 1 : Math.min(SLICES_PER_TURN, Math.ceil((len - have) / SLICE));
        const codes = Array.from({ length: count }, (_, i) => s.struct(k + i));
        for (const code of codes) this.#allowed.add(code);
        this.#reader!.grant(codes.length + READ_STEPS_SPARE);
        const shaped = await this.#say(["Run each of these codes once, in this order:", ...codes, ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
        if (shaped.ended === "violation" || shaped.ended === "cancelled") {
          const stopped = this.#stopped(shaped)!;
          return fail(stopped.error, stopped.detail, { by, gate: "passed", rawDiffers }, asFound.model);
        }
        const got = shaped.results.filter((r): r is Extract<SnippetResult, { seat: "structure" }> => r.seat === "structure" && r.offset >= 0);
        if (got.length === 0) break;
        parts.push(...got);
        if (len < 0) len = got[0]!.len;
        k += count;
        have = Math.max(...got.map((g) => g.offset + g.part.length));
      }
      const first = parts.find((p) => p.offset === 0);
      const whole = first ? [...parts].sort((x, y) => x.offset - y.offset).filter((p, i, all) => i === 0 || p.offset !== all[i - 1]!.offset).map((p) => p.part).join("") : "";
      const complete = !!first && whole.length === first.len;
      this.#timings["structure"] = complete ? first!.nodes : -1;
      if (complete) {
        try {
          writeFileSync(this.structureTo, JSON.stringify({ site: d.site, mode: this.#selection.mode, nodes: first!.nodes, withheld: first!.withheld, tree: whole }, null, 1));
          renameSync(join(dirname(this.structureTo), "structure.armed"), join(dirname(this.structureTo), "structure.used"));
        } catch {
          this.#timings["structure"] = -2;
        }
      }
    }
    // Card o2 item 4 (plan a3f1a74): whether the site saved to the owner's memory during this reply, by its mark in
    // the reply's turn; null in a temporary chat (it cannot save) and where the site's mark is not known. An unknown mark
    // (a short "memory" or "saved" there) goes to the record only, its first 40 characters, and never when it is any
    // part of our own input.
    let memorySaved: boolean | null = null;
    if (this.#ordinary) {
      this.#reader!.grant(2);
      const marked = await this.#say([`Run this code: ${s.memoryCode}`, ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
      if (marked.ended === "violation" || marked.ended === "cancelled") {
        const stopped = this.#stopped(marked)!;
        return fail(stopped.error, stopped.detail, { by, gate: "passed", rawDiffers }, asFound.model);
      }
      const mark = [...marked.results].reverse().find((r): r is Extract<SnippetResult, { seat: "memory" }> => r.seat === "memory");
      if (d.memorySaved && mark) memorySaved = mark.n > 0;
      const unknown = mark?.unknown?.slice(0, 40) ?? null;
      if (unknown && !canon(this.#text).toLowerCase().includes(unknown.toLowerCase())) Object.assign(by, { memoryMark: unknown });
    }
    Object.assign(by, { memorySaved });
    // A reply with neither text nor media is never an answer (card t1-6: bloomwinnow fails a seat on a `done` with no
    // text); one with media and no text is, `text` "" and its media counted (plan 114cc22).
    if (reply.trim() === "" && media.images === 0 && media.downloads === 0) return fail("failed", "the reply was empty", { by, gate: "passed", rawDiffers, replyChars: 0, replyFnv: fnv1a("") }, asFound.model);
    this.#media = media;
    // Card a1-2: where the site shows a "Copy image" control and the helper reads images, each image (at most
    // IMAGES_MAX) by that control, one hover and click a message: the pasteboard cleared before the click, its image
    // read (waited for a little) and cleared again. No folder is touched. Only a violation or a closed request stops the
    // turn here; a copy that put no image there is no image.
    // Only where the mode's table brings a picture back from this kind of chat (plan efe474b): chatgpt.com's row shows
    // Copy image in an ordinary chat only.
    const pad = this.#deps.pasteboard;
    const byCopy = !this.takesNothing && media.images > 0 && copiesImages(d, this.#selection.mode, this.#ordinary) && pad.readImage !== undefined && pad.available();
    if (byCopy) {
      for (let n = 1; n <= Math.min(media.images, IMAGES_MAX); n++) {
        await pad.clear();
        this.#reader!.grant(COPY_IMAGE_STEPS);
        const click = await this.#say([copyImageAsk(d, n), ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
        if (click.ended === "violation" || click.ended === "cancelled") {
          await pad.clear();
          const stopped = this.#stopped(click)!;
          return fail(stopped.error, stopped.detail, { by, gate: "passed", rawDiffers }, asFound.model);
        }
        if (click.ended !== "result") {
          for (let k = n; k <= Math.min(media.images, IMAGES_MAX); k++) this.#miss("image", k, "unclicked");
          break;
        }
        const image = await this.#copiedImage();
        await pad.clear();
        if (image) this.#images.push(image);
        else this.#miss("image", n, "none");
      }
      for (let k = IMAGES_MAX + 1; k <= media.images; k++) this.#miss("image", k, "cap");
      this.#timings["files"] = this.#images.length;
    }
    // Card a1: each image (at most IMAGES_MAX) by its own download control, one click a message; the daemon takes the
    // file the click made. Only a violation or a closed request stops the turn here; a missing file is no image.
    const take = this.#deps.downloads;
    const folderReady = !!take && (this.#deps.downloadsReady?.() ?? true);
    // Card f3: every counted picture or file that will not be tried is listed now, with why: the caller takes none; the
    // folder not ready; a picture this site and chat give no way back for.
    const byDownload = !byCopy && media.images > 0 && !!d.download && !!take && folderReady && !this.takesNothing;
    if (!byCopy && !byDownload && media.images > 0) {
      const why: NotTaken = this.takesNothing ? "caller" : d.download && take ? "folder" : "noWay";
      for (let k = 1; k <= media.images; k++) this.#miss("image", k, why);
    }
    if (media.downloads > 0 && !(take && folderReady && !this.takesNothing)) {
      const why: NotTaken = this.takesNothing ? "caller" : take ? "folder" : "noWay";
      for (let k = 1; k <= media.downloads; k++) this.#miss("file", k, why);
    }
    if (byDownload && take) {
      for (let n = 1; n <= Math.min(media.images, IMAGES_MAX); n++) {
        const since = Date.now();
        this.#reader!.grant(DOWNLOAD_STEPS);
        const click = await this.#say([`Click the download control of image ${n} of the last reply, counting from the top: ${d.download}. Find it with find, then click it by its ref with computer left_click, once. Nothing else.`, ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
        if (click.ended === "violation" || click.ended === "cancelled") {
          const stopped = this.#stopped(click)!;
          return fail(stopped.error, stopped.detail, { by, gate: "passed", rawDiffers }, asFound.model);
        }
        if (click.ended !== "result") {
          for (let k = n; k <= Math.min(media.images, IMAGES_MAX); k++) this.#miss("image", k, "unclicked");
          break;
        }
        const got = await take(since, { image: true, waitMs: DOWNLOAD_WAIT_MS, noneMs: DOWNLOAD_WAIT_MS });
        if ("file" in got) this.#images.push({ mime: got.file.mime as TakenImage["mime"], ext: got.file.ext as TakenImage["ext"], bytes: got.file.bytes, sha256: got.file.sha256, data: got.file.data });
        else this.#miss("image", n, got.missed);
      }
      for (let k = IMAGES_MAX + 1; k <= media.images; k++) this.#miss("image", k, "cap");
      this.#timings["files"] = this.#images.length;
    }
    // Card f2 (plan 0b0def3): each file the reply offers by its own download control, not a picture's (at most
    // FILES_MAX), of any type, one click a message; the daemon takes the file that click made, waited for inside the
    // turn's own time. A file not taken never fails the turn: it is counted in `notTaken` with its reason. Nothing of
    // ours answers a prompt of Chrome's (several files, a dangerous file): either reads as no file.
    if (media.downloads > 0 && take && folderReady && !this.takesNothing) {
      let total = this.#images.reduce((n, im) => n + im.bytes, 0);
      const last = Math.min(media.downloads, FILES_MAX);
      for (let n = 1; n <= last; n++) {
        const room = FILE_CAPS.total - total;
        if (room <= 0) {
          for (let k = n; k <= last; k++) this.#miss("file", k, "full");
          break;
        }
        // No click the turn's own time cannot wait for: what is left is its close's.
        if (this.#left() <= FILE_CLOSE_MS) {
          for (let k = n; k <= last; k++) this.#miss("file", k, "unclicked");
          break;
        }
        const since = Date.now();
        this.#reader!.grant(DOWNLOAD_STEPS + 1);
        // Card f3: the control the count read, marked by the same code, then one real click on it by our mark.
        const mark = s.fileMark(n);
        // Card wk1c: the mark taken off by our code straight after its click, so it stands for that one step only.
        const unmark = s.unmark(`ob-file-${n}`);
        this.#allowed.add(mark);
        this.#allowed.add(unmark);
        const click = await this.#say([`Run this code: ${mark}`, `If it answers ok true, find the control labelled "ob-file-${n}" with find and click it by its ref with computer left_click, once: ${d.fileDownload}. Then, at once, run this code: ${unmark} If it answers ok false, click nothing.`, "Nothing else; never answer a prompt or dialog that appears.", ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
        this.#unmarked(click.results);
        if (click.ended === "violation" || click.ended === "cancelled") {
          const stopped = this.#stopped(click)!;
          return fail(stopped.error, stopped.detail, { by, gate: "passed", rawDiffers }, asFound.model);
        }
        const marked = click.results.filter((r): r is Extract<SnippetResult, { seat: "mark" }> => r.seat === "mark").at(-1);
        if (click.ended !== "result" || !marked?.ok) {
          for (let k = n; k <= last; k++) this.#miss("file", k, "unclicked");
          break;
        }
        const waitMs = Math.max(DOWNLOAD_STEPS * 1_000, Math.min(FILE_DOWNLOAD_WAIT_MS, this.#left() - FILE_CLOSE_MS));
        const got = await take(since, { waitMs, maxBytes: Math.min(FILE_CAPS.bytes, room), after: this.#taken.length > 0 });
        if ("file" in got) {
          this.#taken.push(got.file);
          total += got.file.bytes;
        } else this.#miss("file", n, got.missed === "large" && room < FILE_CAPS.bytes ? "full" : got.missed);
      }
      for (let k = FILES_MAX + 1; k <= media.downloads; k++) this.#miss("file", k, "cap");
      this.#timings["fileTaken"] = this.#taken.length;
    }
    if (this.#notTaken.length) this.#media = { ...media, notTaken: this.#notTaken };

    // Phase 4b (card r2, plan 292eaf9): the reply's own Copy control, on a site whose copy is taken. The pasteboard is
    // cleared before the click and read after it, then cleared again; the copy stands in for the rendered text only when
    // it agrees with it, and otherwise the rendered text is the answer, as before.
    let copied: string | null = null;
    const board = this.#deps.pasteboard;
    if (d.copy && board.read && board.available() && reply.trim() !== "") {
      started = this.#now();
      await board.clear();
      this.#reader!.grant(COPY_STEPS);
      const copying = await this.#say([`Click the reply's own Copy control once, with one real click: ${d.copy}. Find it with find, then click it by its ref with computer left_click. Nothing else.`, ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
      // The reply is read whole by now (plan 897d1d5): only a violation, or the request closed on bloomwinnow's side,
      // fails the turn here; a copy step that stops for any other reason (its steps spent, the time short, the model's
      // own line) leaves the rendered reply the answer.
      const stopped = copying.ended === "violation" || copying.ended === "cancelled" ? this.#stopped(copying) : null;
      if (stopped) return fail(stopped.error, stopped.detail, { by, gate: "passed", rawDiffers }, asFound.model);
      const clicked = copying.ended === "result" && this.#stopped(copying) === null;
      let read = clicked ? await board.read().catch(() => null) : null;
      if (clicked && !read) {
        await new Promise((done) => setTimeout(done, COPY_SETTLE_MS));
        read = await board.read().catch(() => null);
      }
      await board.clear();
      const copy = read?.replace(/\s+$/, "") ?? "";
      if (copyAgrees(copy, reply)) copied = copy;
      this.#timings["copy"] = this.#now() - started;
      this.#timings["copied"] = copied === null ? 0 : 1;
      // Plan 86a1cd3: why a copy was not taken (1 not clicked, 2 empty, 3 disagreed), and on a disagreement the two
      // lengths in letters and digits; counts only.
      if (copied === null) {
        // Card m2: 4, a copy with replacement characters the page does not show (its decoding lost them).
        this.#timings["copyMiss"] = !clicked ? 1 : copy === "" ? 2 : replacements(copy) > replacements(reply) ? 4 : 3;
        if (copy !== "") {
          const letters = (t: string) => (t.match(/[\p{L}\p{N}]/gu) ?? []).length;
          this.#timings["copyLetters"] = letters(copy);
          this.#timings["renderedLetters"] = letters(reply);
        }
      }
    }
    const answer = copied ?? reply;

    // Phase 5: put back, re-read, close.
    const finished = (restore: RestoreRead | null): SessionOutcome => ({
      ok: true,
      media: this.#media,
      links: this.#links,
      chips: this.#chips,
      images: this.#images,
      files: this.#taken,
      tools: this.#tools,
      text: answer,
      rendered: copied === null ? null : { chars: reply.length, fnv: fnv1a(reply) },
      label,
      error: "failed",
      detail: "",
      end: { ...base, outcome: "ok", by, gate: "passed", rawDiffers, replyChars: answer.length, replyFnv: fnv1a(answer), steps: this.#reader!.summary.steps, restored: restore && !restore.notRead ? restore.matched : null },
      restore,
    });
    // Card EA1 (contract §5.9): the answer is whole here, with its links and files. It goes out now, before the page is put back; nothing after it (a cancel, a lost lease, a status line)
    // stops the putting back, and none is written to the finished request. The close below runs under its own limits, and the runner stays busy until it ends.
    if (this.onReady) {
      this.#timings["answered"] = this.#now() - this.#t0;
      this.#cancelled = null;
      this.#onStatus = null;
      this.onReady(finished(null));
    }
    started = this.#now();
    const restore = await this.#close(asFound.model);
    this.#timings["restore"] = this.#now() - started;
    return finished(restore);
  }

  /**
   * Start-and-check: one check of a run. Only the run's own address is opened, and before anything else is read its
   * first user message is checked against the run's input (its gate form, whole or at either end); a conversation that
   * is not ours is read no further. The site's stop control standing is the run under way; else its report, read whole
   * in slices from the element the site's rule names (gemini's document panel, open on load), with one click on the
   * report's own card where the panel stands closed. Nothing is typed or sent; no share, export, copy or download
   * control is touched (limit 7). The report's links where the request asks.
   */
  async #driveCheck(c: { address: string; gateLen: number; gateFnv: number }): Promise<SessionOutcome> {
    const s = this.#snippets;
    const d = this.#driver;
    const base: SeatTurnEnd = { outcome: "failed", error: null, by: null, gate: null, rawDiffers: null, replyChars: null, replyFnv: null, timings: this.#timings, steps: null, tokens: this.#tokens, restored: null };
    const fail = (error: SeatError, detail: string, notOurs = false): SessionOutcome => ({ ok: false, retryable: false, placed: false, foundRead: false, tools: null, text: "", label: null, error, detail, end: { ...base, error: detail, steps: this.#reader!.summary.steps }, restore: null, ...(notOurs ? { notOurs: true } : {}) });
    const look = s.long(c.gateLen);
    this.#allowed.add(look);
    this.#allowed.add(s.reportSum);
    this.#allowed.add(s.reportLinksCode);
    let started = this.#now();
    const one = await this.#say(
      [
        "You are carrying out one check of a long run with Claude in Chrome, over several messages; keep your tab open between them. Follow these steps in order.",
        `1. Call list_connected_browsers. Of these deviceIds, in this order — ${this.#config.devices.join(", ")} — the browser to use is the first one listed. If none of them is listed, stop at once and answer only: the owner's Chrome is not open. Never use any other browser, even one already in use.`,
        "2. Unless that browser is already in use, call select_browser with its deviceId, alone, and wait for its result before calling any other tool. Never select or switch to any other browser.",
        TAB_GROUP_STEP,
        `4. Open pages only on ${d.site} and its subdomains.`,
        `5. Open this address with navigate, in your tab: ${c.address} Then call javascript_tool with exactly this code, which sets up the page's code (the setup code): ${s.boot}`,
        `6. Wait three seconds (the computer tool's wait action). Then run this code: ${s.done}`,
        `   Then run this code: ${look}`,
        ONLY_GIVEN,
        "Type nothing, send nothing and click nothing. Change no setting and open no other conversation. If a sign-in page, a verification check, a terms or consent dialog, a payment or upgrade prompt, or a usage-limit message appears, stop there, accept nothing, and say which.",
        "Answer in one line: DONE, or what stopped you.",
      ].join("\n"),
      this.#left(),
    );
    this.#timings["open"] = this.#now() - started;
    const stop = this.#stopped(one);
    if (stop) return fail(stop.error, stop.detail);
    let done = one.results.filter((r): r is Extract<SnippetResult, { seat: "done" }> => r.seat === "done").at(-1);
    let state = one.results.filter((r): r is Extract<SnippetResult, { seat: "long" }> => r.seat === "long").at(-1);
    if (!done || !state) return fail("failed", "the run's page was not read");
    // Limit: only a conversation of ours is read (its first message is the run's input).
    if (!(state.first > 0 && [state.whole, state.head, state.tail].includes(c.gateFnv))) return fail("failed", "the conversation at the run's address does not begin with the run's input, so nothing of it was read", true);
    this.#status("opened", done);
    if (done.stop) {
      this.#status("running", done);
      return { ok: true, runState: "running", media: null, links: null, images: [], files: [], tools: null, text: "", rendered: null, label: null, error: "failed", detail: "", end: { ...base, outcome: "ok", steps: this.#reader!.summary.steps }, restore: null };
    }
    if (state.report <= 0) {
      // The report's panel stands closed: one click on the run's own report card, nothing else.
      this.#reader!.grant(DOWNLOAD_STEPS + 2);
      const opened = await this.#say([`Click the report's own card in the last reply once, with one real click: the card that names the report, never a share, export, copy, download or link control. Find it with find, then click it by its ref with computer left_click. Then wait three seconds and run this code: ${look}`, ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
      const no = this.#stopped(opened);
      if (no) return fail(no.error, no.detail);
      state = opened.results.filter((r): r is Extract<SnippetResult, { seat: "long" }> => r.seat === "long").at(-1) ?? state;
      this.#timings["cardOpened"] = 1;
      if (state.report <= 0) return fail("site_error", `${d.site} showed its error where the reply goes: neither the run under way nor its report stands at the run's address`);
    }
    // The report, in slices, checked whole (as a reply is read).
    started = this.#now();
    let text: string | null = null;
    let sum: Extract<SnippetResult, { seat: "report_sum" }> | null = null;
    const reportUnreadAt = this.#unread.length;
    for (let attempt = 0; attempt < 2 && text === null; attempt++) {
      this.#reader!.grant(READ_STEPS_SPARE + 1);
      const summed = await this.#say(`Run this code: ${s.reportSum}\nAnswer DONE.`, this.#left());
      const no = this.#stopped(summed);
      if (no) return fail(no.error, no.detail);
      sum = summed.results.filter((r): r is Extract<SnippetResult, { seat: "report_sum" }> => r.seat === "report_sum").at(-1) ?? null;
      if (!sum) continue;
      const numbers = replySlices(sum);
      const slices: Extract<SnippetResult, { seat: "report" }>[] = [];
      for (let at = 0; at < numbers.length; at += SLICES_PER_TURN) {
        const codes = numbers.slice(at, at + SLICES_PER_TURN).map((k) => s.report(k));
        for (const code of codes) this.#allowed.add(code);
        this.#reader!.grant(codes.length + READ_STEPS_SPARE);
        const read = await this.#say(["Run each of these codes once, in this order:", ...codes, ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
        const stopped = this.#stopped(read);
        if (stopped) return fail(stopped.error, stopped.detail);
        slices.push(...read.results.filter((r): r is Extract<SnippetResult, { seat: "report" }> => r.seat === "report"));
      }
      const joined = joinReply(slices, sum);
      if (joined.ok) text = joined.text;
    }
    this.#timings["read"] = this.#now() - started;
    // Card SE2b: a report the browser tool withholds, or would have withheld as it was cut before, says so by the reply's own words.
    if (text === null && (heldBack(sum) || this.#unread.slice(reportUnreadAt).includes("withheld"))) return fail("failed", "the report could not be read whole: it holds data the browser tool does not hand over; asking again will not help");
    if (text === null || !sum) return fail("failed", "the report could not be read whole (its slices did not match its length and checksum)");
    this.#status("finished", sum);
    // Counts only (card t1, f2): the reply's media and the site's document panels.
    this.#reader!.grant(MEDIA_STEPS);
    const looked = await this.#say([`Run this code: ${s.mediaCode}`, ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
    const seen = looked.results.filter((r): r is Extract<SnippetResult, { seat: "media" }> => r.seat === "media").at(-1);
    const media: SeatMedia = { images: seen?.images ?? 0, downloads: seen?.downloads ?? 0, documents: seen?.documents ?? 0 };
    // The report's own links, where asked (limit 7: cap as built).
    let links: SessionOutcome["links"] = null;
    if (this.links) {
      this.#reader!.grant(LINKS_STEPS);
      const got = await this.#readLinks(`Run this code: ${s.reportLinksCode}`, s.reportLinksPart);
      if ("stop" in got) return fail(got.stop.error, got.stop.detail);
      const read = got.read;
      if (got.held) this.#timings["linksHeld"] = 1;
      links = read ? linksFrom(d.site, read.items, read.count) : null;
      this.#timings["links"] = links?.items.length ?? -1;
    }
    return { ok: true, runState: "done", media, links, images: [], files: [], tools: null, text, rendered: null, label: null, error: "failed", detail: "", end: { ...base, outcome: "ok", gate: "passed", replyChars: text.length, replyFnv: fnv1a(text), steps: this.#reader!.summary.steps }, restore: null };
  }

  /**
   * Start-and-check (plan e57aee4; limit 1): after the send, the run is brought to running and nothing more. A plan with
   * the site's start control is started with one click, as offered; the model's own question (a finished reply with no
   * start control) is answered once in the box with our fixed line; a second question, or the site's own tool waiting
   * on the owner, ends the start (needs_input), nothing more answered. Running is the site's stop control standing
   * once the plan is started (or its report panel shown). Then the conversation's path, for the run's row only.
   */
  async #startLong(before: number, by: Record<string, unknown>, rawDiffers: boolean | null, found: string | null, failed: (error: SeatError, detail: string, extra?: Partial<SeatTurnEnd>, found?: string | null) => Promise<SessionOutcome>, base: SeatTurnEnd): Promise<SessionOutcome> {
    const s = this.#snippets;
    const d = this.#driver;
    const rule = d.long!;
    const look = s.long(this.gateLen);
    this.#allowed.add(look);
    let clicked = false;
    // After the press every ending says that the research may be under way: its record stands, so no other start presses again.
    const fail: typeof failed = (error, detail, extra, was) => failed(error, clicked ? `${detail}; its research may have started, so trying again starts no second one for now` : detail, extra, was);
    let asked = false;
    let replies = before;
    this.#timings["polls"] = 0;
    for (;;) {
      if (this.#timings["polls"]! >= LONG_START_POLLS) return fail("timeout", `the run had not shown as started after ${LONG_START_POLLS} polls`, { by, gate: "passed", rawDiffers }, found);
      if (this.#left() <= 0) return fail("timeout", "the run had not shown as started by the deadline", { by, gate: "passed", rawDiffers }, found);
      this.#timings["polls"]!++;
      this.#reader!.grant(POLL_STEPS + 1);
      const poll = await this.#say([`Wait ten seconds (the computer tool's wait action). Then run this code: ${s.done}`, `Then run this code: ${look}`, ONLY_GIVEN, "Click nothing. Answer DONE."].join("\n"), this.#left());
      const stopped = this.#stopped(poll);
      if (stopped) return fail(stopped.error, stopped.detail, { by, gate: "passed", rawDiffers }, found);
      const done = poll.results.filter((r): r is Extract<SnippetResult, { seat: "done" }> => r.seat === "done").at(-1);
      const state = poll.results.filter((r): r is Extract<SnippetResult, { seat: "long" }> => r.seat === "long").at(-1);
      if (!done || !state) continue;
      if (done && !this.#trace.some((t) => t.status === "generating")) this.#status("generating", done);
      // Running: the stop control stands once the plan is started, or the report's panel shows while it does.
      if (done.stop && (clicked || state.report >= 0)) {
        this.#status("running", done);
        break;
      }
      if (done.stop || done.streaming === true) continue;
      if (state.start > 0 && !clicked) {
        // Written down first, then pressed: a press nobody knows of would be made again by the next start, here or on another node.
        const path = state.path !== undefined && rule.path.test(state.path) ? state.path : null;
        if (!(await this.startRecord?.write(path, by))) {
          this.startRecord?.drop();
          return fail("failed", `${d.site}'s research was not started: the run could not be written down before its press, so nothing was pressed`, { by, gate: "passed", rawDiffers }, found);
        }
        // The plan, started as offered: one real click on its own start control.
        this.#reader!.grant(DOWNLOAD_STEPS);
        // What would keep the click from being asked for at all, looked at after the writes: then nothing is pressed, and the record goes.
        const ended = this.#violation ? "violation" : this.#exited ? "exit" : this.#cancelled?.() ? "cancelled" : this.#left() <= 0 ? "timeout" : this.#reader!.stepsLeft < CLOSE_RESERVE ? "steps" : null;
        if (ended) {
          this.startRecord?.drop();
          const off = this.#stopped({ results: [], said: "", ended })!;
          return fail(off.error, off.detail, { by, gate: "passed", rawDiffers }, found);
        }
        clicked = true;
        const click = await this.#say([`Click the start control of the plan in the last reply once, with one real click: the button labelled like "${rule.start.source.replace(/^\^|\$$/g, "")}". Find it with find, then click it by its ref with computer left_click. Nothing else; never answer a prompt or dialog that appears.`, ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
        const no = this.#stopped(click);
        if (no) return fail(no.error, no.detail, { by, gate: "passed", rawDiffers }, found);
        this.#trace.push({ status: "asked", at: new Date(this.#now()).toISOString(), asked: "plan", answered: "start" });
        this.#timings["planStarted"] = 1;
        continue;
      }
      // A finished reply with no start control: the model's own question (limit 1), answered once with our fixed line.
      if (done.replies > replies && state.start === 0 && !clicked) {
        if (asked) return fail("site_error", `${d.site}'s research asked a second question after our one answer; it stopped to ask the owner, and nothing more was answered`, { by, gate: "passed", rawDiffers }, found);
        this.#reader!.grant(LONG_LINE_STEPS);
        // Card au-b (8, audit finding 26): the line typed, the box read by our code against it, and only then sent.
        const typedLine = await this.#say([`Click into the prompt box once and type exactly this line with computer type, pressing no key after it: ${LONG_LINE}`, `Then run this code: ${s.box}`, ONLY_GIVEN, "Never press Enter or a send control. Answer DONE."].join("\n"), this.#left());
        const notTyped = this.#stopped(typedLine);
        if (notTyped) return fail(notTyped.error, notTyped.detail, { by, gate: "passed", rawDiffers }, found);
        const lineBox = [...typedLine.results].reverse().find((r): r is Extract<SnippetResult, { seat: "box" }> => r.seat === "box");
        if (!lineBox || lineBox.len !== gateLength(LONG_LINE) || lineBox.fnv !== fnv1a(gateForm(LONG_LINE))) return fail("input_mismatch", `the box did not hold our one line for the research's question (${lineBox?.len ?? 0} of ${gateLength(LONG_LINE)} characters); nothing was sent`, { by, gate: "passed", rawDiffers }, found);
        const answer = await this.#say(["Now send it: press Enter in the prompt box, or click its send control.", ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
        const no = this.#stopped(answer);
        if (no) return fail(no.error, no.detail, { by, gate: "passed", rawDiffers }, found);
        this.#trace.push({ status: "asked", at: new Date(this.#now()).toISOString(), asked: "question", answered: "line" });
        asked = true;
        replies = done.replies + 1;
        this.#timings["questionAnswered"] = 1;
      }
    }
    // The run's conversation, by its path; kept in the run's row only, never in the record or the answer.
    this.#allowed.add(LONG_WHERE);
    this.#reader!.grant(2);
    const where = await this.#say([`Run this code: ${LONG_WHERE}`, ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
    const no = this.#stopped(where);
    if (no) return fail(no.error, no.detail, { by, gate: "passed", rawDiffers }, found);
    const path = where.results.filter((r): r is Extract<SnippetResult, { seat: "where" }> => r.seat === "where").at(-1)?.path ?? "";
    if (!rule.path.test(path)) return fail("failed", `the run's conversation could not be read by its address, so it cannot be checked; it runs on in the owner's history`, { by, gate: "passed", rawDiffers }, found);
    const restore = await this.#close(found);
    return { ok: true, long: { path }, media: null, links: null, images: [], files: [], tools: this.#tools, text: "", rendered: null, label: (by["label"] as string | null) ?? null, error: "failed", detail: "", end: { ...base, outcome: "ok", by, gate: "passed", rawDiffers, replyChars: 0, replyFnv: fnv1a(""), steps: this.#reader!.summary.steps, restored: restore && !restore.notRead ? restore.matched : null }, restore };
  }

  /**
   * Card g4b (plan b0faf97 and the manager's additions): the last reply's source chips, at most CHIPS_MAX, in order,
   * one message a chip: our code marks chip n, one real click on it by that mark, the popover read by code, Escape, the
   * popover read again. Every chip is read (none skipped by its name); duplicates go by address after. The reading ends, with what it has, at a
   * popover that does not open or holds anything but one source's anchor (`chipStop` 1), one that does not close (2),
   * or when the turn's time less its close leaves no room for another chip (3). It never fails the turn; only a
   * violation or a closed request stops it.
   */
  async #readChips(anchors: readonly (readonly [string, string])[]): Promise<{ shown: number; read: number; items: [string, string][] } | { stop: { error: SeatError; detail: string } }> {
    const s = this.#snippets;
    this.#allowed.add(s.chipsList);
    this.#allowed.add(s.popover);
    this.#reader!.grant(2);
    const listed = await this.#say([`Run this code: ${s.chipsList}`, ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
    const stopped = listed.ended === "violation" || listed.ended === "cancelled" ? this.#stopped(listed) : null;
    if (stopped) return { stop: stopped };
    const labels = listed.results.filter((r): r is Extract<SnippetResult, { seat: "chips_list" }> => r.seat === "chips_list").at(-1)?.labels ?? [];
    // Card g4b, amended (the manager after turn 189): no chip is skipped by its site's name, since one site's two chips
    // may cite two pages; every chip is read, and duplicates go by address after reading (linksFrom).
    void anchors;
    const items: [string, string][] = [];
    let read = 0;
    let stop = 0;
    for (let n = 1; n <= Math.min(labels.length, CHIPS_MAX); n++) {
      const label = labels[n - 1]!;
      if (this.#left() - CLOSING_MS < CHIP_MS) {
        stop = 3;
        break;
      }
      const mark = s.chipMark(n);
      // Card wk1c: the mark taken off by our code straight after its click.
      const unmark = s.unmark(`ob-chip-${n}`);
      this.#allowed.add(mark);
      this.#allowed.add(unmark);
      this.#reader!.grant(CHIP_STEPS);
      const chip = await this.#say(
        [
          `Run this code: ${mark}`,
          `If it answers ok true, find the control labelled "ob-chip-${n}" with find and click it by its ref with computer left_click, once, and at once run this code: ${unmark} Wait two seconds (the computer tool's wait action), then run this code: ${s.popover}`,
          `Then press the key Escape once, wait one second, and run this code again: ${s.popover}`,
          "If it answers ok false, click nothing and press nothing. Never click a link, a source's address or anything in what opened; never answer a prompt or dialog that appears.",
          ONLY_GIVEN,
          "Answer DONE.",
        ].join("\n"),
        this.#left(),
      );
      this.#unmarked(chip.results);
      const no = chip.ended === "violation" || chip.ended === "cancelled" ? this.#stopped(chip) : null;
      if (no) return { stop: no };
      const marked = chip.results.filter((r): r is Extract<SnippetResult, { seat: "chip" }> => r.seat === "chip").at(-1);
      const pops = chip.results.filter((r): r is Extract<SnippetResult, { seat: "popover" }> => r.seat === "popover");
      const opened = pops[0];
      if (!marked?.ok || !opened || !opened.open || opened.other || opened.anchors.length !== 1) {
        stop = 1;
        break;
      }
      if (!pops[1] || pops[1].open) {
        stop = 2;
        break;
      }
      items.push([opened.anchors[0]![0], label || opened.anchors[0]![1]]);
      read++;
    }
    this.#timings["chipsShown"] = labels.length;
    this.#timings["chipsRead"] = read;
    if (stop) this.#timings["chipStop"] = stop;
    return { shown: labels.length, read, items };
  }

  /** Card f2: a picture or file shown and not brought back, in the answer by its number and in the record as a count. */
  #miss(of: "image" | "file", n: number, reason: NotTaken): void {
    this.#notTaken.push({ of, n, reason });
    const key = `miss${reason[0]!.toUpperCase()}${reason.slice(1)}`;
    this.#timings[key] = (this.#timings[key] ?? 0) + 1;
  }

  /** The pasteboard's image after a copy-image click, looked for every half second up to its wait (card a1-2). */
  async #copiedImage(): Promise<TakenImage | null> {
    const deadline = Date.now() + (this.#deps.imageCopyWaitMs ?? IMAGE_COPY_WAIT_MS);
    for (;;) {
      const image = await this.#deps.pasteboard.readImage!().catch(() => null);
      if (image || Date.now() >= deadline) return image;
      await new Promise((done) => setTimeout(done, 500));
    }
  }

  /**
   * The tools menu read (card x7): opened, its items read by the runner's `menu` code (and a submenu's, where the site
   * keeps its toggles there), closed. Whole only when the menu code ran and, where the site names one, the label that
   * shows the toggles' list was open; a checked item's kind by the site's table.
   */
  async #readTools(): Promise<{ read: ToolsRead } | { stop: { error: SeatError; detail: string } }> {
    const t = toolsRuleOf(this.#driver, this.#selection.mode);
    const s = this.#snippets;
    this.#reader!.grant(TOOLS_STEPS);
    const read = await this.#say(
      [
        `Open ${t.open} and, with its menu open, run this code: ${s.menuCode}`,
        ...(t.sub ? [t.subEntry ? readsMore(t) : `Then open its ${t.sub} entry (a submenu) and, with it open, run the same code again.`] : []),
        // Card C2: where the toggles are one level deeper, the third run, with that submenu open.
        ...(t.sub && t.sub2 ? [`Then, in it, open its ${t.sub2} entry (a submenu) and, with that open, run the same code once more.`] : []),
        "Click no other entry and change nothing. Close every menu with Escape.",
        ...(t.sign === "chips" ? [`Then run this code: ${s.chipsCode}`] : []),
        ONLY_GIVEN,
        "Answer DONE.",
      ].join("\n"),
      this.#left(),
    );
    const stopped = this.#stopped(read);
    if (stopped) return { stop: stopped };
    const menus = read.results.filter((r): r is Extract<SnippetResult, { seat: "menu" }> => r.seat === "menu");
    const items = menus.flatMap((m) => (Array.isArray(m.items) ? m.items : []));
    // Card n1: whole only where every run found the menu steady (it fills after it opens) and, where the site names
    // one, its `complete` row was read.
    const steady = menus.length > 0 && menus.every((m) => m.steady === true);
    // Card n2: a run that saw no visible item read nothing of the menu the driver opened; `complete: null` means no
    // closing row is needed, never that nothing needs to be seen.
    const empty = menus.some((m) => !Array.isArray(m.items) || m.items.length === 0);
    const rowSeen = t.complete !== null && items.some((item) => typeof item[2] === "string" && t.complete!.test(item[2]));
    const counts = menus.map((m) => (Array.isArray(m.items) ? m.items.length : 0));
    // Card lb2 (the manager's (a)): each run's count in the record, and how many runs were not steady.
    counts.forEach((n, i) => (this.#timings[`toolsRun${i + 1}`] = n));
    // Card G3: the first run's rows by role, counts only (turn 371 read 9 of the 11 rows worker one saw): which role the code missed shows here.
    const firstRun = Array.isArray(menus[0]?.items) ? menus[0]!.items : [];
    const roleCount = (role: string) => firstRun.filter((item) => item[0] === role).length;
    this.#timings["toolsRoleItem"] = roleCount("menuitem");
    this.#timings["toolsRoleCheckbox"] = roleCount("menuitemcheckbox");
    this.#timings["toolsRoleRadio"] = roleCount("menuitemradio");
    // Card G3: whether the site's own search tool reads on, by what the page shows: 1 on, 0 off, -1 no such row (gemini's "Search Google" is off at rest).
    const searchRows = items.filter((item) => (item[0] === "menuitemcheckbox" || item[0] === "switch") && typeof item[2] === "string" && toolKindOf(this.#driver, item[2]) === "search");
    this.#timings["searchToolOn"] = searchRows.length === 0 ? -1 : searchRows.some((item) => toolOn(item)) ? 1 : 0;
    if (t.knownRows) {
      // Card G4: which of the site's known rows the first run saw, as a mask (bit n = row n), and how many there are: counts, never labels.
      this.#timings["toolsRowsKnown"] = t.knownRows.length;
      const maskOf = (rows: typeof items) => t.knownRows!.reduce((mask, row, n) => (rows.some((item) => typeof item[2] === "string" && row.test(item[2].trim())) ? mask | (1 << n) : mask), 0);
      this.#timings["toolsRowsSeen"] = maskOf(firstRun);
      // Card MT1: the same mask over every run, so a row found only in the submenu shows as a bit the first run lacks.
      this.#timings["toolsRowsAll"] = maskOf(items);
    }
    // Card MT1: which of the site's two menus this visit showed: -1 the flat one, 1 the one with the submenu, its list read, 0 its list not read.
    const more = t.subEntry ? moreOf(t, menus.map((m) => (Array.isArray(m.items) ? m.items : []))) : undefined;
    if (more) this.#timings["toolsMore"] = !more.shown ? -1 : more.read ? 1 : 0;
    this.#timings["toolsRoleOther"] = firstRun.length - roleCount("menuitem") - roleCount("menuitemcheckbox") - roleCount("menuitemradio");
    this.#timings["toolsUnsteady"] = menus.filter((m) => m.steady !== true).length;
    // Card C2: with a second submenu, the list is read when the last run saw more than the one before it (the menu code reads
    // every menu open at once, so each submenu opened adds its rows).
    const listRead = more ? more.read : t.sub !== null && (t.sub2 ? counts.length >= 3 && counts[counts.length - 1]! > counts[counts.length - 2]! : counts.length >= 2 && Math.max(...counts.slice(1)) > counts[0]!);
    const complete = steady && !empty && (t.complete === null || rowSeen) && !(more?.shown && !more.read);
    // The site's memory, where its menu shows it (card o1), is read apart and is never a tool.
    const memoryItem = t.memory ? items.find((item) => typeof item[2] === "string" && t.memory!.test(item[2])) : undefined;
    this.#memory = memoryItem ? (memoryItem[1] === "true" || memoryItem[1] === "checked" || memoryItem[1] === "on" ? "on" : "off") : null;
    const labels = [...new Set(items.filter((item) => toolOn(item) && !(t.memory && t.memory.test(String(item[2] ?? "")))).map((item) => String(item[2] ?? "").trim()))];
    const kinds = TOOL_KINDS.filter((k) => labels.some((l) => toolKindOf(this.#driver, l) === k));
    const chips = t.sign === "chips" ? chipsOf(read.results) : undefined;
    return { read: { complete: complete && (t.sign !== "chips" || chips !== null), kinds, labels, runs: menus.length, items: items.length, runCounts: counts, runSteady: menus.map((m) => m.steady === true), steady, empty, listRead, rowSeen, ...(more ? { more } : {}), ...(chips ? { chips } : {}) } };
  }

  /**
   * After a turn that turned a tool on (card t1): the new chat's tools read; a named tool shown on there is clicked off
   * once and read again. The kinds still on, which the runner raises as not restored; [] when none.
   */
  async #toolsBack(): Promise<string[]> {
    const t = this.#driver.tools;
    const s = this.#snippets;
    const onNow = (results: SnippetResult[], before: string[]) =>
      t.sign === "menu"
        ? this.#named.filter((n) => results.filter((r): r is Extract<SnippetResult, { seat: "menu" }> => r.seat === "menu").flatMap((m) => m.items).some((i) => toolOn(i) && String(i[2] ?? "").trim() === n.label))
        : this.#named.filter((n) => (chipsOf(results) ?? []).filter((c) => !before.includes(c)).some((c) => (t.chips?.[n.label] ?? new RegExp(n.label, "i")).test(c)));
    // Card MT1: a new chat is a new visit, so its menu may be the other one: read by its own rows, never by what the turn's chat showed.
    const read = t.sign === "menu" ? `Open ${t.open} and, with its menu open, run this code: ${s.menuCode} ${t.subEntry ? `${readsMore(t)} Then close every menu with Escape.` : "Then close it with Escape."}` : `Run this code: ${s.chipsCode}`;
    this.#reader!.resume(TOOLS_STEPS);
    this.#reader!.grant(TOOLS_STEPS + (t.subEntry ? MORE_STEPS : 0));
    const first = await this.#ask([read, "Click nothing else, type nothing, send nothing.", ONLY_GIVEN, "Answer DONE."].join("\n"), CLOSING_MS);
    const baseline = this.#tools?.chips ?? [];
    let still = onNow(first.results, baseline);
    if (still.length) {
      const more = t.subEntry ? moreOf(t, first.results.filter((r): r is Extract<SnippetResult, { seat: "menu" }> => r.seat === "menu").map((m) => m.items)) : undefined;
      const again = await this.#ask([...still.map((n) => `${clicksTool(t, n.label, more)}, to turn it off.`), read, "Click nothing else, type nothing, send nothing.", ONLY_GIVEN, "Answer DONE."].join("\n"), CLOSING_MS);
      still = onNow(again.results, baseline);
    }
    // The tab closed by this message's own rules (card t1-a, turn 50): a tabs-only message after an open menu left it.
    await this.#ask(["Close any open menu with Escape, then close every tab in your tab group with tabs_close_mcp. Click nothing else, type nothing, send nothing.", ONLY_GIVEN, "Answer DONE."].join("\n"), CLOSING_MS);
    return TOOL_KINDS.filter((k) => still.some((n) => n.does === k));
  }

  /**
   * The named tools not yet on, turned on (card t1): each entry clicked once in the tools menu, then read again, by a
   * checked menu item or by a chip beside the box new against the controls before. Which are still not on.
   */
  async #turnOn(missing: NamedTool[], before: string[]): Promise<{ notOn: NamedTool[] } | { stop: { error: SeatError; detail: string } }> {
    const t = this.#driver.tools;
    const s = this.#snippets;
    // Card MT1: a named tool the read did not see on the menu's top may sit in the submenu this visit showed; one that is on the top never needs it,
    // for its click or for the read after it.
    const more = this.#tools?.more;
    const inMore = more?.shown === true && missing.some((m) => !more.top.includes(m.label));
    this.#reader!.grant(TOOLS_STEPS + 3 * missing.length + (inMore ? MORE_STEPS : 0));
    const read = await this.#say(
      [
        ...missing.map((m) => `${clicksTool(t, m.label, more)}, choosing nothing else.`),
        t.sign === "menu" ? `Then open ${t.open} again and, with its menu open, run this code: ${s.menuCode}${inMore ? ` ${readsMore(t)}` : ""}` : `Then run this code: ${s.chipsCode}`,
        "Click nothing else and type nothing. Close every menu with Escape.",
        ONLY_GIVEN,
        "Answer DONE.",
      ].join("\n"),
      this.#left(),
    );
    const stopped = this.#stopped(read);
    if (stopped) return { stop: stopped };
    if (t.sign === "menu") {
      const checked = read.results.filter((r): r is Extract<SnippetResult, { seat: "menu" }> => r.seat === "menu").flatMap((m) => m.items).filter(toolOn).map((i) => String(i[2] ?? "").trim());
      return { notOn: missing.filter((m) => !checked.includes(m.label)) };
    }
    const now = chipsOf(read.results) ?? [];
    const fresh = now.filter((c) => !before.includes(c));
    return { notOn: missing.filter((m) => !fresh.some((c) => (t.chips?.[m.label] ?? new RegExp(m.label.replace(/[^\w ]/g, ""), "i")).test(c))) };
  }

  /**
   * Whether the page shows the selection: the button's text (`shows`), or, where the site's button does not show the
   * model, the open picker's checked item and effort (`picked`). Not shown: one more message to choose it again, then
   * the judgement stands. The label is the button's text, or the picker's checked item and the effort it read.
   */
  async #confirm(first: Extract<SnippetResult, { seat: "found" }>, clicks: string): Promise<{ ok: boolean; shown: Extract<SnippetResult, { seat: "found" }>; label: string | null } | { stop: { error: SeatError; detail: string } }> {
    const want = this.#selection.by;
    const s = this.#snippets;
    let shown = first;
    let label = shown.model;
    const lookInPicker = async (): Promise<{ stop: { error: SeatError; detail: string } } | null> => {
      const look = await this.#say(
        [
          `Open ${this.#driver.picker!.open}, choosing nothing.${this.#driver.picker!.effortSub ? ` Hover its ${this.#driver.picker!.effortSub} entry, without clicking, so that its list shows.` : ""} Wait two seconds. Run this code: ${s.picked}`,
          `Then close the menu with Escape, choosing nothing, and run this code: ${s.found}`,
          ONLY_GIVEN,
          "Answer DONE.",
        ].join("\n"),
        this.#left(),
      );
      const stopped = this.#stopped(look);
      if (stopped) return { stop: stopped };
      const picked = [...look.results].reverse().find((r): r is Extract<SnippetResult, { seat: "picked" }> => r.seat === "picked");
      const after = [...look.results].reverse().find((r): r is Extract<SnippetResult, { seat: "found" }> => r.seat === "found");
      if (after) shown = after;
      this.#pickedSeen = picked ?? null;
      // Card SE1: what the open picker said of its own slider, as numbers only, so that a stop refused for its count says why (turns 391 to 410: a 3-stop slider against the
      // mode's 5): the checked items, the menu items read, the stop count the slider has against the mode's, and the picker's own line (the effort it named as 1 the requested,
      // 0 another, -1 none; and its "N of M").
      // Card SE3 (turn 415: the checked item named no model of the catalog, and the sentence said it did): the same numbers with who they are judged for, and for the picker as found.
      const models = [{ label: this.#selection.by.modelLabel ?? "", names: this.#selection.by.names ?? null }, ...this.siblings].filter((m) => m.label);
      if (picked) {
        const who: PickerWho = { modelLabel: want.modelLabel ?? "", names: want.names, models, siblings: this.siblings };
        Object.assign(this.#timings, pickerNumbers(picked, want.effort, this.#effortValues, who), { pkSeen: ++this.#looks });
        if (this.#asPicked) Object.assign(this.#timings, asFoundNumbers(pickerNumbers(this.#asPicked, want.effort, this.#effortValues, who)));
        // Whether the open picker had its entry for the level at all (gemini's "Thinking level"): a level not read where the entry is missing is one the picker did not offer.
        const levelEntry = this.#driver.picker?.effortSub?.replace(/^"|"$/g, "");
        if (levelEntry) {
          const has = (p: { items: string[] }) => (p.items.some((item) => firstLine(item) === levelEntry) ? 1 : 0);
          this.#timings["pkLevelEntry"] = has(picked);
          if (this.#asPicked) this.#timings["asLevelEntry"] = has(this.#asPicked);
        }
      }
      if (picked) label = pickedLabel(picked, this.#effortValues, models) ?? label;
      const placed = !!picked && pickedShows(picked, (want.modelLabel ?? ""), want.names, want.effort, this.#effortValues, this.siblings);
      // Card st2: a ladder's stop confirmed by our code's reading of its own line and, the menu closed, of the model
      // button's words, and named by those words; either read otherwise refuses it. 1 as the stop, 0 otherwise, -1 not read.
      const own = this.#ownMode();
      if (placed && want.effort && own?.ladder) {
        const line = own.lines?.[want.effort];
        // Card SE1b: where the slider's stops are not the mode's values' count, the catalog's line ("Instant, 1 of 5.") cannot be the picker's ("Instant, 1 of 3."): `pickedShows`
        // has judged the picker's own line against its slider (2: so judged); the closed button's check below stands as it was.
        const differs = !!picked!.slider && !!this.#effortValues?.length && picked!.slider.max + 1 !== this.#effortValues.length;
        this.#timings["ladderLine"] = differs && !STOP_PLACE.test(want.effort) ? 2 : line && picked!.line ? (norm(picked!.line) === norm(line) ? 1 : 0) : -1;
        // Card st2i: the button's words by the reading's rule (`stopName`): a line after the effort is no part of it.
        // Card st2j: by the reading's own rule, the longest model prefix and one effort word (`ladderName`).
        const named = new Set(own.models.filter((x) => x.names !== null).map((x) => x.label));
        // Card st2k (worker one's measure, 17:49Z): the button's innerText lines (`found.btn`), by the reading's own
        // function (`buttonStop`); `vis` took the model alone there. A `found` without the lines falls back as before.
        const firstStop = !!own.values?.length && norm(own.values[0]!) === norm(want.effort);
        const shownStop = after?.btn?.length ? buttonStop(after.btn, named, firstStop) : after?.model ? (ladderName(after.model, named, firstStop) ?? stopName(after.model)) : null;
        this.#timings["ladderButton"] = shownStop ? (norm(shownStop) === norm(want.effort) ? 1 : 0) : after?.btn?.length || after?.model ? 0 : -1;
        // Card st2k: a refused stop says what the shut button read, bounded as the reading's lines are.
        this.#shutRead = this.#timings["ladderButton"] === 0 ? boundLines(after?.btn ?? (after?.model ? [after.model] : []), named).join("|") : null;
        if (this.#timings["ladderLine"] === 0 || this.#timings["ladderButton"] === 0) return { stop: { error: "selection_not_shown", detail: "" } };
        if (shownStop) label = shownStop;
      }
      // Card st2f (worker three's rv7d (4), on the 16:47Z reading's lines "Instant, 1 of 3." …): any other slider is
      // confirmed by its own line too, not by `values[slider.now]` alone, which a kept prior with shifted names would
      // pass: the words before ", N of M" must be the requested effort. 1 the effort, 0 another (refused), -1 not read
      // (passes as before).
      if (placed && want.effort && !own?.ladder && picked?.line) {
        const words = /^(.*?),\s*\d+\s+of\s+\d+\.?$/.exec(picked.line.trim())?.[1] ?? null;
        this.#timings["effortLine"] = words === null ? -1 : norm(words) === norm(want.effort) ? 1 : 0;
        if (this.#timings["effortLine"] === 0) return { stop: { error: "selection_not_shown", detail: "" } };
      }
      return placed ? null : { stop: { error: "selection_not_shown", detail: "" } };
    };
    const judge = async (): Promise<boolean | { stop: { error: SeatError; detail: string } }> => {
      // Card w3: a router ("Default") passes any button text, and an effort a button cannot show passes unseen; where
      // the site has a picker, either is confirmed there instead (chatgpt.com's Work at Default; gemini's effort).
      // Card au-a (finding 3): the effort is seen whole as one of the mode's values; a button that shows none of them
      // leaves it to the picker where the site has one, and refuses it where the site has none.
      const { shown, effortUnseen, router } = buttonReads(this.#driver.site, label, want, this.#effortValues, this.siblings);
      if (shown && !effortUnseen && !(s.picked && router)) return true;
      if (!s.picked) return false;
      // A confirm-only picker (gemini's) is looked in only for an effort its button cannot show, never for a model the
      // button names otherwise: that is refused as before.
      if (!shown && this.#driver.picker?.confirmOnly) return false;
      const looked = await lookInPicker();
      if (looked === null) return true;
      return looked.stop.error === "selection_not_shown" ? false : looked;
    };
    let ok = await judge();
    if (typeof ok === "object") return ok;
    if (!ok) {
      const again = await this.#say(
        [
          `The model button shows "${label ?? ""}", not the selection. Choose again, each in its menu or switch, in order: ${clicks}${want.effort ? `; then set the effort control to ${ladderPlace(want.effort, this.#ownMode()) ?? effortPlace(want.effort, this.#effortValues)}` : ""}. Close each menu after choosing, choosing nothing else. Wait two seconds. Then run this code: ${s.found}`,
          ONLY_GIVEN,
          "Answer DONE.",
        ].join("\n"),
        this.#left(),
      );
      const stopped = this.#stopped(again);
      if (stopped) return { stop: stopped };
      const after = [...again.results].reverse().find((r): r is Extract<SnippetResult, { seat: "found" }> => r.seat === "found");
      if (after) {
        shown = after;
        label = after.model;
      }
      ok = await judge();
      if (typeof ok === "object") return ok;
    }
    return { ok, shown, label };
  }

  /** A turn that stopped: a violation, the CLI gone, the time, or the page's own stop as the model said it. */
  #stopped(turn: TurnResult): { error: SeatError; detail: string } | null {
    // Card h2: the driver's own refusal first, so a spent allowance is never taken for a site's limit.
    const refused = this.cliError ? driverRefusal(this.cliError) : null;
    if (refused) return { error: "unavailable", detail: refused.why === "signed_out" ? "the driver is signed out of Claude, so no seat turn can run" : "the driver ran out of its Claude allowance, so no seat turn can run" };
    if (turn.ended === "violation") {
      const v = this.#violation!;
      if (v.kind === "send") return { error: "sent_before_gate", detail: `a send key before the gate: ${v.detail}` };
      if (v.kind === "device_absent") return { error: "unavailable", detail: "the owner's Chrome is not open, or not connected" };
      if (v.kind === "snippet") return { error: "failed", detail: `${v.kind}: ${v.detail}${this.#measureRefused()}` };
      return { error: "failed", detail: `${v.kind}: ${v.detail}` };
    }
    if (turn.ended === "exit") return { error: "failed", detail: "the CLI ended during the turn" };
    if (turn.ended === "cancelled") return { error: "cancelled", detail: "the request was cancelled or expired; the turn stopped there" };
    if (turn.ended === "steps") return { error: "failed", detail: "the turn used its steps; the reserve went to putting the page back" };
    // Plan ade03cc: where the no-reply look read the site's own alert, the detail says so (turns 322, 326 timed out here).
    if (turn.ended === "timeout") return { error: "timeout", detail: "no answer by the deadline" + (this.#noReplyAlert ? `; the page showed ${JSON.stringify(this.#noReplyAlert)}` : "") };
    // Card au-b (5, audit findings 27, 28): a STANDING line quotes the card's own words ("Sign in", "Upgrade"); it is the
    // poll's to read, never a stop by the driver's prose.
    if (/^\s*STANDING\b/.test(turn.said)) return null;
    // The model's one line: the runner maps it to its own words, never passing page text on.
    if (/owner's Chrome is not open/i.test(turn.said)) return { error: "unavailable", detail: "the owner's Chrome is not open, or not connected" };
    const claim = signClaimOf(turn.said);
    if (claim) {
      this.#signClaim = claim;
      this.#signSaw = undefined;
      return { error: "auth_required", detail: `${this.#driver.site} asked to sign in` };
    }
    if (CHECK_WORDS.test(turn.said) && !/^\s*DONE\b/.test(turn.said)) return { error: "challenge", detail: `${this.#driver.site} showed a verification check` };
    if (LIMIT_WORDS.test(turn.said) && !/^\s*DONE\b/.test(turn.said)) return { error: "rate_limited", detail: `${this.#driver.site} showed a usage limit` };
    if (DIALOG_WORDS.test(turn.said) && !/^\s*DONE\b/.test(turn.said)) {
      this.#dialogSeen = true;
      return { error: "failed", detail: `${this.#driver.site} showed a dialog the turn may not accept` };
    }
    return null;
  }

  /**
   * Card n2 (turn 198): where the driver's answer names a sign-in, our code reads the tab's host and whether the site's
   * prompt box is there. On the site's own host with its box present, the page showed no sign-in: `failed`, retried once
   * in a fresh session where nothing was sent. Otherwise `auth_required`, the host in the detail (a host, never page
   * text); where the code could not run, `auth_required` as before, saying the host was not read.
   */
  async #signChecked(): Promise<{ error: SeatError; detail: string }> {
    const claim = this.#signClaim!;
    const sign = this.#signSaw !== undefined ? this.#signSaw : await this.#readSign();
    this.#signClaim = null;
    this.#signSaw = undefined;
    const site = this.#driver.site;
    this.#noteSignClaim(claim, `the turn stopped; ${this.#signSeen(sign)}`);
    if (!sign) return { error: "auth_required", detail: `${site} asked to sign in (the tab's host could not be read)` };
    const host = sign.host.slice(0, 80);
    if (this.#onOwnPage(sign)) {
      const unsent = this.#phase < 3 && this.#sentAt === null;
      // Card GS1: gemini signed out keeps its prompt box, so a sign-in control beside the box is said, never "did not show".
      const shown = sign.ask ? `the driver named a sign-in, and ${site}'s page shows a sign-in control beside its prompt box (the tab was on ${host})` : `the driver named a sign-in that ${site}'s page did not show (the tab was on ${host}, its prompt box there)`;
      return { error: "failed", detail: `${shown}${unsent ? "; nothing was sent" : ""}` };
    }
    return { error: "auth_required", detail: `${site} asked to sign in (the tab was on ${host}${sign.box === true ? "" : ", with no prompt box"})` };
  }

  #onOwnPage(sign: SignRead): boolean {
    return sign.host === new URL(this.#driver.home).host && sign.box === true;
  }

  /** Card n2: the tab's host and what stands on its page, by our code; null where it could not run. */
  async #readSign(): Promise<SignRead | null> {
    if (this.#exited || this.#violation) return null;
    this.#reader?.grant(SIGN_STEPS);
    const before = this.#results.length;
    const said = await this.#say([`Run this code: ${this.#snippets.signCode}`, "Click nothing, type nothing.", ONLY_GIVEN, "Answer DONE."].join("\n"), Math.min(Math.max(this.#left(), 1_000), SIGN_MS)).catch(() => null);
    const sign = [...(said?.results ?? []), ...this.#results.slice(before)].find((r): r is SignRead => r.seat === "sign");
    return sign && typeof sign.host === "string" ? sign : null;
  }

  /**
   * Card GS1 (turns 418, 419, 423, 424: phase 1 ended on a sign-in the page did not show, twice a request): a phase 1 message that stopped on a named
   * sign-in goes on in the same session, once, where our code reads the site's own page, its prompt box there and no sign-in control, dialog or check on
   * it. Only while nothing is typed or sent, and never where the driver's line names another stop as well. Any other stop is as it was.
   */
  async #pastSignIn(turn: TurnResult, left: (results: readonly SnippetResult[]) => { kept: readonly SnippetResult[]; steps: string[] }): Promise<{ turn: TurnResult; stop: { error: SeatError; detail: string } | null }> {
    const stop = this.#stopped(turn);
    const claim = this.#signClaim;
    if (!stop || !claim || claim.others || this.#signWentOn || this.#phase !== 1 || this.#sentAt !== null) return { turn, stop };
    const sign = await this.#readSign();
    this.#signSaw = sign;
    // A reading without one of these is not a clear one.
    if (!sign || !this.#onOwnPage(sign) || sign.ask !== false || sign.dlg !== false || sign.chk !== false) return { turn, stop };
    this.#signWentOn = true;
    this.#signClaim = null;
    this.#signSaw = undefined;
    this.#timings["signWentOn"] = 1;
    this.#noteSignClaim(claim, `the turn went on; ${this.#signSeen(sign)}`);
    const { kept, steps } = left(turn.results);
    this.#reader!.grant(GO_ON_STEPS);
    const more = await this.#say(
      [
        `Our own code has just read this tab: it is on ${this.#driver.site}, its prompt box is there, and it shows no sign-in page. So go on in the same tab, with only these steps, which are the ones left. Never click a sign-in control.`,
        ...steps,
      ].join("\n"),
      this.#left(),
    );
    const whole = { ...more, results: [...kept, ...more.results] };
    return { turn: whole, stop: this.#stopped(whole) };
  }

  /** Card GS1: what our code read, in our words: the host only where it is the site's own. */
  #signSeen(sign: SignRead | null): string {
    if (!sign) return "our code could not read the tab";
    const yes = (v: boolean | undefined) => (v === undefined ? "not read" : v ? "yes" : "no");
    return `our code read ${sign.host === new URL(this.#driver.home).host ? "the site's own page" : "another site's page"}, prompt box ${yes(sign.box)}, sign-in control ${yes(sign.ask)}, dialog ${yes(sign.dlg)}, check ${yes(sign.chk)}`;
  }

  /** Card GS1: a line that named a sign-in, on the record: our own words and counts, never the line (it may hold a name or an address). */
  #noteSignClaim(claim: SignClaim, then: string): void {
    this.#timings["signClaims"] = (this.#timings["signClaims"] ?? 0) + 1;
    this.#timings["signChars"] = claim.chars;
    // 1 says it is signed in, 2 says none showed, 3 asks for one, 0 unclear.
    this.#timings["signReads"] = { unclear: 0, well: 1, none: 2, asks: 3 }[claim.reads];
    const reads = { well: "says the account is signed in", none: "says no sign-in page showed", asks: "reads as a sign-in wanted", unclear: "is unclear" }[claim.reads];
    this.#deps.record({ level: "info", type: "seat.sign_claim", msg: `${this.#driver.site}: in phase ${this.#phase} the driver's line of ${claim.chars} characters named "${claim.word}" and ${reads}${claim.others ? ", beside another stop" : ""}; ${then}` });
  }

  /** The refused code measured against the runner's snippets: its length, the nearest one and where they part. */
  #measureRefused(): string {
    const code = this.#reader!.rejectedCode;
    if (code === null) return "";
    const s = this.#snippets;
    const named = new Map<string, string>([[s.boot!, "boot"], [s.found, "found"], [s.focus, "focus"], [s.box, "box"], [s.done, "done"], [s.replySum, "replySum"], ...(s.picked ? [[s.picked, "picked"] as [string, string]] : [])]);
    return refusedWords(code, [...this.#allowed].map((c) => [named.get(c) ?? "reply", c] as const));
  }


  /**
   * The tabs still open after the close, closed by one message that may use only tabs_context_mcp and tabs_close_mcp,
   * with its own steps and time (card F2); a turn still open is interrupted and its end awaited first. How many are left.
   */
  async #closeTabs(): Promise<number> {
    const open = () => this.#reader!.tabsOpen.length;
    if (this.#exited || open() === 0) return open();
    if (this.#turnOpen) {
      const interrupt = JSON.stringify({ type: "control_request", request_id: "seat_interrupt", request: { subtype: "interrupt" } });
      await this.#ask(interrupt, INTERRUPT_MS, true);
    }
    if (this.#exited) return open();
    this.#reader!.closing(CLOSE_STEPS);
    this.#checking = true;
    const log = this.#reader!.closeLog;
    const first = await this.#ask(CLOSE_TABS, CLOSE_MS);
    // Card tb1: how the close went, counts and the product's own words; where tabs remain, why, and one retry that
    // names them by the ids our own stream saw.
    this.#timings["closeEnd"] = first.ended === "result" ? 1 : first.ended === "timeout" ? 0 : -1;
    if (open() > 0 && !this.#exited) {
      const ids = this.#reader!.tabsOpen;
      this.#reader!.closing(CLOSE_STEPS);
      const again = await this.#ask(`Close ${ids.length > 1 ? "the tabs" : "the tab"} ${ids.join(", ")} with tabs_close_mcp, giving each id. Do nothing else. Answer DONE.`, CLOSE_MS);
      this.#timings["closeRetry"] = open() === 0 ? 1 : 0;
      if (again.ended === "timeout") this.#timings["closeEnd"] = 0;
    }
    const closes = log.filter((c) => c.tool === "tabs_close_mcp");
    this.#timings["closeCalls"] = closes.length;
    this.#timings["closeRefused"] = closes.filter((c) => !c.ok).length;
    const left = open();
    if (left > 0) {
      const refused = closes.find((c) => !c.ok);
      this.#tabsWhy = closes.length === 0 ? (this.#timings["closeEnd"] === 0 ? "out of time" : "not called") : refused ? `refused, the group lost${refused.words ? ` ("${refused.words.slice(0, 120)}")` : ""}` : this.#timings["closeEnd"] === 0 ? "out of time" : "not called";
    }
    return left;
  }

  /**
   * Card G5 (turn 376: one tab left, the close's last call refused "not in Claude's tab group", the counts could not say which call
   * broke): the Chrome tools the session called over the whole turn, by name, answered and failed, as counts in the record; and the
   * tab ids its results named against those it closed. Names of our own tools and numbers, never a page's words.
   */
  #tabTrail(): void {
    const calls = this.#reader?.callCounts ?? {};
    for (const [tool, key] of [["tabs_create_mcp", "Create"], ["tabs_close_mcp", "Close"], ["tabs_context_mcp", "Context"], ["navigate", "Nav"]] as const) {
      const c = calls[tool];
      if (!c) continue;
      this.#timings[`calls${key}`] = c.ok;
      if (c.fail) this.#timings[`calls${key}Fail`] = c.fail;
    }
    const ids = this.#reader?.tabIdCounts;
    if (ids) {
      this.#timings["tabIdsSeen"] = ids.seen;
      this.#timings["tabIdsClosed"] = ids.closed;
    }
    // Card G7: the product's own words for each failed tab tool call (turn 381's three creates and one context call had none recorded).
    for (const f of this.#reader?.failedCalls ?? []) {
      this.#deps.record({ level: "warn", type: "seat.tab_call_failed", msg: `${this.#driver.site}: ${f.tool} failed ${f.n} time${f.n === 1 ? "" : "s"}${f.words ? `: "${f.words}"` : ""}` });
    }
  }

  /** Card tb1: why tabs remained after the close, in our words with the product's where it gave any; null when none. */
  #tabsWhy: string | null = null;

  /**
   * The closing turns. After a violation: an interrupt, and the interrupted turn's own end awaited (it ends
   * aborted_tools with a result of its own, which would otherwise be taken for the closing turn's); then a plain
   * closing turn, outside the rules, that puts the page back and leaves the tab open; then a check under the rules
   * again, which may run only `found` and close the tab (card x6-fix (b)). Otherwise one closing turn under the
   * rules. The restore is judged by the model button's text against the one found; null when nothing was found.
   */
  /** The close (#closePage), and then, whatever the outcome, the account switch the turn made put back (card k5). */
  async #close(found: string | null): Promise<RestoreRead | null> {
    const restore = await this.#closePage(found);
    if (this.#switched) await this.#switchBack(this.#driver.actingOffForAccount!);
    const product = await this.#productBack();
    // Card G1c: a product left otherwise than found keeps the restore row open beside the model's, which is judged as it was.
    if (!product) return restore;
    return restore ? { ...restore, product } : { matched: false, found: product.found, left: product.left, product, productOnly: true };
  }

  /**
   * Card G1c: the session's first read of the site's product, judged against the debt (`productHomeOf`): the product to leave the page on is
   * the one owed, or the one this read shows where it is not the wanted one (then owed from this moment, so a session that dies before its
   * put-back leaves the debt). The debt's events say what was done.
   */
  #noteProduct(read: string): void {
    this.#productSeen = true;
    const site = this.#driver.site;
    const out = productHomeOf(this.#deps.store, site, read);
    this.#productHome = out.home;
    // Card P1d: a product found changed is owed back; in the hold's document at once, well before the session clicks anything.
    if (out.did === "set") void carried(this.#deps, site);
    if (out.did === "cleared") this.#deps.record({ level: "info", type: "seat.put_back", msg: `${site}: the page was found on the owed product, so nothing is owed (no click)` });
  }

  /**
   * Card G1c: the site's product put back to the one it is owed on (this session's first read, or the debt a session of ours left), after the
   * close. Null where the site has none, nothing is owed, the debt read back (the row goes), or the session exited; else the words of what was
   * found and left, for `seat.not_restored`, the debt kept. One fresh tab, the switch's menu, one read, the tabs closed.
   */
  async #productBack(): Promise<ProductLeft | null> {
    const p = this.#driver.product;
    const site = this.#driver.site;
    const was = this.#productHome ?? this.#deps.store.seatProductOwed(site)?.product ?? null;
    if (!p || was === null || norm(was) === norm(p.wanted) || this.#exited) return null;
    this.#reader!.resume(TOOLS_STEPS * 2);
    this.#reader!.grant(TOOLS_STEPS * 2);
    const back = await this.#ask(
      [
        `${NEW_TAB_WORDS} Open ${this.#driver.home} in it with navigate. ${NEW_CHAT_READ} ${this.#snippets.found}`,
        `If its answer's "product" is not "${was}", click the button labelled "Switch mode, current mode:" and that product, choose "${was}" in the menu it opens, wait two seconds, and run this code again: ${this.#snippets.found}. Change nothing else.`,
        "Then close every tab in your tab group with tabs_close_mcp. Click nothing else, type nothing, send nothing.",
        ONLY_GIVEN,
        "Answer DONE.",
      ].join("\n"),
      CLOSING_MS,
    );
    const read = back.results.filter((r): r is Extract<SnippetResult, { seat: "found" }> => r.seat === "found" && typeof r.product === "string").at(-1);
    const ok = !!read && norm(read.product ?? null) === norm(was);
    this.#timings["productBack"] = ok ? 1 : read ? 0 : -1;
    if (ok) {
      this.#deps.store.clearSeatProduct(site);
      return null;
    }
    const left = read?.product ?? "(not read)";
    return { found: `${site}'s product ${was}`, left: `its product ${left}`, words: `the site's product switch was found on ${was} and reads ${left} after the turn; check ${site}'s Switch mode` };
  }

  /**
   * Card G1c: the daemon's own product put-back (no model owed): one message, the browser chosen as any session does, one tab: the site's home read,
   * the owed product chosen in the switch's menu where the page shows another, read again, the tab closed. Nothing else touched. The debt goes
   * where the last read shows the owed product.
   */
  async #driveProductOnly(): Promise<SessionOutcome> {
    // The first read here is the page as the last session left it: never a debt's source (the session's own handler stands aside).
    this.#productSeen = true;
    const s = this.#snippets;
    const d = this.#driver;
    const site = d.site;
    const was = d.product ? (this.#deps.store.seatProductOwed(site)?.product ?? null) : null;
    const base: SeatTurnEnd = { outcome: "failed", error: null, by: null, gate: null, rawDiffers: null, replyChars: null, replyFnv: null, timings: this.#timings, steps: null, tokens: this.#tokens, restored: null };
    if (was === null) return { ok: true, media: null, links: null, images: [], files: [], tools: null, text: "", rendered: null, label: null, error: "failed", detail: "", end: { ...base, outcome: "ok", restored: true }, restore: { matched: true, found: "", left: "" } };
    const one = await this.#say(
      [
        "You are putting a site's product switch back with Claude in Chrome, in one message. Follow these steps in order.",
        `1. Call list_connected_browsers. Of these deviceIds, in this order — ${this.#config.devices.join(", ")} — the browser to use is the first one listed. If none of them is listed, stop at once and answer only: the owner's Chrome is not open. Never use any other browser, even one already in use.`,
        "2. Unless that browser is already in use, call select_browser with its deviceId, alone, and wait for its result before calling any other tool. Never select or switch to any other browser.",
        TAB_GROUP_STEP,
        `4. Open pages only on ${d.site} and its subdomains.`,
        `5. Open ${d.home} with navigate. Then call javascript_tool with exactly this code, which sets up the page's code (the setup code): ${s.boot}`,
        `   ${NEW_CHAT_READ} ${s.found}. If its answer's "product" is not "${was}", click the button labelled "Switch mode, current mode:" and that product, choose "${was}" in the menu it opens, wait two seconds, and run this code again: ${s.found}. Change nothing else.`,
        "6. Close every tab in your tab group with tabs_close_mcp.",
        ONLY_GIVEN,
        "Type nothing into the prompt box and send nothing. Change no other setting, open no past conversation. If a sign-in page, a verification check, a terms or consent dialog, a payment or upgrade prompt, or a usage-limit message appears, stop there, accept nothing, and say which.",
        "Answer in one line: DONE, or what stopped you.",
      ].join("\n"),
      this.#left(),
    );
    const read = one.results.filter((r): r is Extract<SnippetResult, { seat: "found" }> => r.seat === "found" && typeof r.product === "string").at(-1);
    const matched = !!read && norm(read.product ?? null) === norm(was);
    this.#timings["productBack"] = matched ? 1 : read ? 0 : -1;
    if (matched) this.#deps.store.clearSeatProduct(site);
    const left = read?.product ?? "(not read)";
    const product: ProductLeft | null = matched ? null : { found: `${site}'s product ${was}`, left: `its product ${left}`, words: `the site's product switch was found on ${was} and reads ${left} after the turn; check ${site}'s Switch mode` };
    const restore: RestoreRead = { matched, found: product?.found ?? "", left: product?.left ?? "", ...(product ? { product, productOnly: true as const } : {}) };
    return { ok: matched, media: null, links: null, images: [], files: [], tools: null, text: "", rendered: null, label: null, error: "failed", detail: product ? product.words : "", end: { ...base, outcome: matched ? "ok" : "failed", steps: this.#reader!.summary.steps, restored: matched }, restore };
  }

  /**
   * Card k6 (plan 4b6abe1): the site's question of which browser to use, read by its page code; where it is that
   * question and one of its rows holds a device id of the daemon's own (the first configured that any row holds), one
   * click on that row and nothing else, then read again: chose when the question is gone. Any other question, or no
   * such row: nothing clicked.
   */
  async #chooseBrowser(rule: NonNullable<SiteDriver["browserQuestion"]>): Promise<{ chose: boolean } | { stop: { error: SeatError; detail: string } }> {
    const code = askCode(rule);
    this.#allowed.add(code);
    this.#reader!.grant(TOOLS_STEPS);
    const look = await this.#say([`Run this code: ${code}`, "Click nothing, type nothing.", ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
    const stopped = this.#stopped(look);
    if (stopped) return { stop: stopped };
    const seen = [...look.results].reverse().find((r): r is Extract<SnippetResult, { seat: "ask" }> => r.seat === "ask");
    const id = seen?.question ? this.#config.devices.find((device) => seen.rows.some((row) => row.includes(device))) : undefined;
    // Turn 143 (17 November): the record says what the turn met, counts only.
    this.#timings["browserAsked"] = seen?.question ? 1 : 0;
    this.#timings["browserRows"] = seen?.rows.length ?? 0;
    this.#timings["browserOurs"] = id ? 1 : 0;
    this.#timings["browserChosen"] = 0;
    if (!id) return { chose: false };
    const click = await this.#say(
      [`In that question about which browser to use, click once the option whose text contains "${id}": the option itself, nothing else. Never choose any other browser and never "Something else".`, `Then wait three seconds and run this code: ${code}`, "Type nothing.", ONLY_GIVEN, "Answer DONE."].join("\n"),
      this.#left(),
    );
    const again = this.#stopped(click);
    if (again) return { stop: again };
    const after = [...click.results].reverse().find((r): r is Extract<SnippetResult, { seat: "ask" }> => r.seat === "ask");
    // Turn 143: once answered the card collapses to the choice made, its words still standing; it is chosen when no
    // selectable row holds our device id any more.
    if (!after || (after.question && after.rows.some((row) => row.includes(id)))) return { chose: false };
    this.#timings["browserChosen"] = 1;
    this.#status("browser_chosen");
    return { chose: true };
  }

  /**
   * Card k5: the account's switch marked as found (on), then one click on its row (never the switch inside it), then
   * read by code with its submenu open: "off", "on" (nothing changed: the mark cleared), or null where it was not read.
   */
  async #switchOff(rule: NonNullable<SiteDriver["actingOffForAccount"]>): Promise<"on" | "off" | null | { stop: { error: SeatError; detail: string } }> {
    const d = this.#driver;
    this.#deps.store.markSeatSwitch(d.site, rule.name, new Date(this.#now()));
    // Card P1d: in the hold's document before the click, so a node that dies with the connector off leaves the next holder what to put back.
    await carried(this.#deps, d.site);
    this.#switched = rule.name;
    // Plan ec3eaa7: the record says whether the switch was made and put back, whatever the turn's outcome.
    this.#timings["switched"] = 0;
    this.#reader!.grant(TOOLS_STEPS + 3);
    const said = await this.#say([...switchClick(d, rule.name, this.#snippets.menuCode), "Type nothing.", ONLY_GIVEN, "Answer DONE."].join("\n"), this.#left());
    const stopped = this.#stopped(said);
    if (stopped) return { stop: stopped };
    const state = switchState(said.results, rule.row);
    if (state === "on") {
      this.#deps.store.clearSeatSwitch(d.site, rule.name);
      this.#switched = null;
    }
    if (state === "off") this.#timings["switched"] = 1;
    return state;
  }

  /**
   * Card k5: at the close, whatever the outcome: the switch read; if off, one click on its row and read again; read on,
   * the mark cleared and `switched_on` traced. Otherwise the mark stays and the runner says so (`seat.not_restored`).
   */
  async #switchBack(rule: NonNullable<SiteDriver["actingOffForAccount"]>): Promise<void> {
    const d = this.#driver;
    const t = d.tools;
    if (this.#exited) {
      this.#timings["switchedBack"] = 0;
      return;
    }
    this.#reader!.resume(TOOLS_STEPS * 2);
    this.#reader!.grant(TOOLS_STEPS * 2);
    const first = await this.#ask([`Open ${d.home} in a new tab. Open ${t.open} and ${opensSub(t)}; with it open, run this code: ${this.#snippets.menuCode}`, "Click nothing else, type nothing, send nothing. Close every menu with Escape.", ONLY_GIVEN, "Answer DONE."].join("\n"), CLOSING_MS);
    let state = switchState(first.results, rule.row);
    if (state === "off" && !this.#exited) {
      const again = await this.#ask([...switchClick(d, rule.name, this.#snippets.menuCode), "Type nothing, send nothing.", ONLY_GIVEN, "Answer DONE."].join("\n"), CLOSING_MS);
      state = switchState(again.results, rule.row);
    }
    await this.#ask(["Close any open menu with Escape, then close every tab in your tab group with tabs_close_mcp. Click nothing else, type nothing, send nothing.", ONLY_GIVEN, "Answer DONE."].join("\n"), CLOSING_MS);
    this.#timings["switchedBack"] = state === "on" ? 1 : 0;
    if (state === "on") {
      this.#deps.store.clearSeatSwitch(d.site, rule.name);
      this.#switched = null;
      this.#status("switched_on");
    }
  }

  async #closePage(found: string | null): Promise<RestoreRead | null> {
    if (this.#exited) return null;
    // Card ph2: nothing was selected, typed or sent, so there is nothing to put back; the tabs close as every turn's do.
    if (this.#nothingChanged && !this.#violation) return null;
    // Card n6: the as-found as phase 1 labelled it (the picker's where the button names no model).
    // Card au-b (4): on an `always` site the button never stands in for the as-found.
    const original = this.#asFoundLabel ?? (this.#driver.picker?.always ? null : (found ?? this.#firstFound?.model ?? null));
    // Card p1 (plan 906639c): while a put-back is owed on the site, every turn puts back to the owed value (the first
    // found), never to what it found (an earlier failure's leftover), so failures cannot chain.
    // Card GL1 (turn 414: "Neon" owed since 23 December with no thinking level, so no reading could match it, `levelBefore`
    // was -1 and the debt renewed itself on every turn): a debt whose level was never read is aimed at with the level this
    // turn itself found; its own is not known and never will be.
    const readsLevel = this.#driver.picker?.confirmOnly === true && this.#pickerReads() && (this.#effortValues?.length ?? 0) > 0;
    const debt = this.owed === null ? null : readsLevel ? debtAim(this.owed, original, this.#effortValues) : this.owed;
    if (this.owed !== null && readsLevel && levelMissing(this.owed, this.#effortValues)) this.#timings["debtNoLevel"] = 1;
    const asFound = debt ?? original;
    // Put back in the turn's own chat to what it showed before the selection (card d1), else to the page as found; the
    // owed value where the turn's chat showed what the new chat did.
    // Card lb2: the modes beside them: the debt's own where the owed value stands, else each reading's.
    const owedMode = this.modes.find((m) => m.id === this.owedMode) ?? null;
    // Card wk1c: the owed value goes in the turn's own chat only where that chat is in the debt's mode.
    const owedFits = !owedMode || !this.#chatMode || owedMode.id === this.#chatMode.id;
    const putBack = debt && owedFits && (!this.#chatFound || norm(this.#chatFound) === norm(original)) ? debt : (this.#chatFound ?? asFound);
    const asMode = this.owed ? owedMode : this.#asFoundMode;
    // Card wk1c (worker three's review of lb2): where the target's mode is not the mode a new chat opens in, the label is
    // set in its own mode and the switch put back to the new chat's, both judged.
    // Card wk1c, st2b (worker three's review): the target's mode is known (a debt's, or an as-found read off the page);
    // the new chat's own mode is read from its reading (`sw`), never assumed from the site's table.
    const modeKnown = !!asMode && (!!this.owed || this.#asFoundModeRead);
    const putMode = putBack === debt && debt ? owedMode : this.#chatFound ? this.#chatMode : asMode;
    const judge = (results: SnippetResult[], inChat?: { label: string | null }): RestoreRead | null => {
      // Card s7 (turn 320: a Task turn carried a debt "Neon Low", read no picker, and judged it by gemini's button, which
      // never shows the level): a levelled debt is not judged where the level is not read. It stays owed, nothing is
      // said of it here, and the daemon's own put-back, which reads the picker, pays it.
      if (this.owed && this.#driver.picker?.confirmOnly === true && !this.#pickerReads() && splitLabel(this.owed, owedEffortValues(this.modes, this.owed, this.owedMode) ?? this.#effortValues).effort !== null) {
        this.#timings["restoreUnjudged"] = 1;
        return null;
      }
      // Card n6: each read by its label, the button's or the open picker's.
      const after = this.#labelled(results).at(-1);
      // Card ph2: an as-found not read once a selection may have been made is said, with words of its own; never a
      // silent null. No target, so no debt: there is no value to pay back to.
      if (!asFound) {
        this.#timings["asFoundUnread"] = 1;
        return this.#selectionSent ? { matched: false, found: "(not read)", left: after ? (after.label ?? "(no model button yet)") : "(not read)", words: `the page as found was not read; check ${this.#driver.site}'s model` } : null;
      }
      // A reading without a model is the page not drawn yet, not a page left wrong; said apart from no reading at all.
      // Card lb2: where both the as-found's mode and the reading's are known, the same words in another mode are not it.
      const sameMode = !asMode || !after?.mode || after.mode.id === asMode.id;
      // Card wk1: a new chat not drawn, or not read at all, is not read: never a mismatch. Card wk1b (worker three's
      // review of 4f740e4): where the turn chose otherwise than the page was found, it changed the page, so the
      // as-found is still owed (a target, the debt with its mode); where it chose the same, nothing is owed.
      if (!after || after.label === null) {
        this.#timings["restoreUnread"] = 1;
        // Card G5 (turn 376: two rereads, none labelled): what the close's readings showed, by count: pages read, with no model button, with
        // no prompt box, and picker reads that named nothing. Counts only, never a page's words.
        const founds = results.filter((r): r is Extract<SnippetResult, { seat: "found" }> => r.seat === "found");
        this.#timings["restoreFounds"] = founds.length;
        this.#timings["restoreNoModel"] = founds.filter((f) => f.model === null).length;
        this.#timings["restoreNoBox"] = founds.filter((f) => !f.box).length;
        this.#timings["restorePickedNone"] = results.filter((r) => r.seat === "picked").length;
        const owe = differs ? { target: asFound, ...(asMode ? { mode: asMode.id } : {}) } : {};
        return { matched: false, notRead: true, found: asFound, left: "(not read)", words: `the new chat could not be read at the close (not drawn after ${NEW_CHAT_REREADS} more reads); check ${this.#driver.site}'s model${differs ? `; the turn chose otherwise, so "${asFound}" is owed` : ""}`, ...owe };
      }
      // Card GL1: where the page as found gave no level, the model alone says whether the choice reads as found.
      const modelOnly = this.#driver.picker?.confirmOnly === true && levelMissing(asFound, this.#effortValues);
      const modelRight = sameMode && norm(splitLabel(after.label, this.#effortValues).model) === norm(asFound);
      const lasting: RestoreRead = { matched: sameMode && (norm(after.label) === norm(asFound) || (this.owed !== null && modelOnly && modelRight)), found: asFound, left: after ? (after.label ?? "(no model button yet)") : "(not read)", target: asFound, ...(asMode ? { mode: asMode.id } : {}) };
      // Card w3d: and what a new chat shows besides the model, against the page as found: the temporary chat on every
      // site, the mode switch where the site's is judged. 1 as found, 0 otherwise, -1 not read; counts in the record.
      const was = this.#firstFound;
      const temp = was && after ? (after.found.temporary === was.temporary ? 1 : 0) : -1;
      const swRead = this.#driver.switchJudged && was && after && Array.isArray(was.sw) && Array.isArray(after.found.sw);
      const sw = swRead ? (JSON.stringify(was!.sw) === JSON.stringify(after!.found.sw) ? 1 : 0) : -1;
      this.#timings["restoreTemp"] = temp;
      if (this.#driver.switchJudged) this.#timings["restoreSwitch"] = sw;
      // Card w3d (turn 221: restored on gemini's button alone, the thinking level read neither as found nor at the
      // close): where the level is to be read, a reading without it on either side is not put back.
      const levelWanted = this.#driver.picker?.confirmOnly === true && this.#pickerReads() && (this.#effortValues?.length ?? 0) > 0 && !!after;
      const hasLevel = (label: string | null) => splitLabel(label ?? "", this.#effortValues).effort !== null;
      const level = levelWanted ? (hasLevel(asFound) && hasLevel(after!.label) ? 1 : 0) : -1;
      if (levelWanted) this.#timings["restoreLevel"] = level;
      const parts: ("switch" | "temporary" | "level")[] = [...(sw === 0 ? ["switch" as const] : []), ...(temp === 0 ? ["temporary" as const] : []), ...(level === 0 ? ["level" as const] : [])];
      if (parts.length) {
        lasting.matched = false;
        lasting.parts = parts;
        const unread = (label: string | null) => (level === 0 && !hasLevel(label) ? "; the thinking level not read" : "");
        lasting.found = `${asFound}${sw === 0 ? `; the mode switch on "${was!.sw!.join(", ")}"` : ""}${temp === 0 ? `; the temporary chat ${was!.temporary ? "on" : "off"}` : ""}${unread(asFound)}`;
        // Card GL1: only the level is wanting, and it is the page as found that never gave it: no target, so no debt that nothing can pay.
        if (modelOnly && modelRight && parts.length === 1 && level === 0) {
          lasting.levelUnread = true;
          delete lasting.target;
          delete lasting.mode;
        }
        lasting.left = `${lasting.left}${sw === 0 ? `; the mode switch on "${after!.found.sw!.join(", ")}"` : ""}${temp === 0 ? `; the temporary chat ${after!.found.temporary ? "on" : "off"}` : ""}${unread(after!.label)}`;
      }
      // And the turn's own chat against its own as-found (card d1, the manager's addition): a close that changes the
      // mode it worked in is not restored, whatever a new chat shows. Card n6: never an ordinary chat's conversation,
      // which is left on the model it used; only what a new chat shows is judged there.
      if (!this.#chatFound || !inChat || !lasting.matched || turnChatRestored(inChat.label, putBack ?? this.#chatFound, this.#selection.effort)) return lasting;
      return { matched: false, found: `${asFound}; in the turn's chat ${putBack ?? this.#chatFound}`, left: `${lasting.left}; in the turn's chat ${inChat.label ?? "(no model button yet)"}`, target: asFound, chatOnly: true as const };
    };
    // Card n6: an ordinary chat's conversation is left on the model it used (it stays in the owner's history, and
    // putting it back changes nothing a new chat shows); a mode switched away from the one it opened in still goes back.
    // Card SE3a (the Linux worker's probe, 12:16Z, 25 December; the manager's ruling): where the site's table says a temporary chat shows a picker of its own, a turn that chose nothing
    // (as found), in the temporary chat, has nothing in that chat to put back, and the ordinary catalogue's as-found says nothing of it: the chat is left as it is, and where no put-back
    // is owed from an earlier turn nothing is chosen in the new chat either (it is read and judged against the as-found). A mode the turn changed still goes back, and a debt is paid as ever.
    const leftAlone = !this.#ordinary && this.#selection.asFound === true && temporaryPickerDiffers(this.#driver.site as SeatSite, this.#selection.mode) && (!this.#asFoundMode || this.#asFoundMode.id === this.#selection.mode);
    const opened = this.#ordinary ? this.#driver.ordinaryOpensIn : null;
    // Card n7: where the site's new chat opens on the last model chosen (claude.ai), the temporary chat's selection
    // does not outlast the new chat's, so it is left as it is and only the new chat is set and judged.
    const keepChat = (this.#ordinary && !(opened && opened !== this.#selection.mode)) || (!this.#ordinary && this.#driver.newChatFollowsLast === true) || leftAlone;
    // Card n6: where the turn chose otherwise than the page was found, the new chat is set back to the as-found before
    // it is judged, so the first try can pass (claude.ai's new chat opens on the last model chosen, turns 207, 208).
    const sel = this.#selection.by;
    const differs = !!asFound && !(leftAlone && this.owed === null) && !this.#showsSelection(asFound);
    if (this.#violation?.kind === "steps") {
      // Too many steps is no foreign code: interrupted, then the close under the rules with its reserve (x6-fix4 (a)).
      const interrupt = JSON.stringify({ type: "control_request", request_id: "seat_interrupt", request: { subtype: "interrupt" } });
      if (this.#turnOpen) await this.#ask(interrupt, INTERRUPT_MS, true);
      else this.#child!.stdin?.write(interrupt + "\n");
      if (this.#exited) return null;
      this.#reader!.resume(CLOSE_RESERVE);
      this.#checking = true;
    } else if (this.#violation) {
      const interrupt = JSON.stringify({ type: "control_request", request_id: "seat_interrupt", request: { subtype: "interrupt" } });
      if (this.#turnOpen) await this.#ask(interrupt, INTERRUPT_MS, true);
      else this.#child!.stdin?.write(interrupt + "\n");
      await this.#ask(
        [
          `Stop that. Clear the prompt box if anything is in it (click in it, ${this.#cmd()}+a, Delete).`,
          putBack ? this.#putBackWords(putBack, putMode) : "Put the model, effort and mode switches back as you found them.",
          "Leave the tab open. Send nothing. Answer DONE.",
        ].join("\n"),
        CLOSING_MS,
      );
      if (this.#exited) return null;
      this.#reader!.resume(CHECK_STEPS);
      this.#checking = true;
      const check = await this.#ask(
        [`Open ${this.#driver.home} with navigate (a new chat). ${NEW_CHAT_READ} ${this.#snippets.found}`, "Then close every tab in your tab group with tabs_close_mcp. Click nothing else, type nothing, send nothing.", ONLY_GIVEN, "Answer DONE."].join("\n"),
        CLOSING_MS,
      );
      return judge(check.results);
    }
    this.#phase = 1;
    // Card w2: a message that ran out of time leaves its CLI turn open; its own late result would be taken for the
    // closing message's (turn 79: not restored, a tab left). Interrupted first, its end awaited, as after a violation.
    if (this.#turnOpen) {
      await this.#ask(JSON.stringify({ type: "control_request", request_id: "seat_interrupt", request: { subtype: "interrupt" } }), INTERRUPT_MS, true);
      if (this.#exited) return null;
    }
    // Card n6: the picker reads and the new chat's choice have their own steps.
    if (this.#pickerReads()) this.#reader!.grant(PICKER_READ_STEPS * 3);
    // Where the close's own message chooses in the new chat, it switches the product there first.
    const switchNew = differs && this.#productMoved();
    if (differs) this.#reader!.grant(PUT_BACK_STEPS + (switchNew ? TOOLS_STEPS : 0));
    // Plan d2354a3: where the input may still stand in the box (a failure before the send, a send that did not happen).
    const draftRisk = this.#notSent || this.#reaskUnsent || this.#dialogSeen || this.#sentAt === null;
    const closing = await this.#ask(
      [
        // Plan d2354a3 (turns 323, 324): a dialog standing over the page held the box out of reach and the draft outlived the
        // close. Escape once closes it (never a button that agrees or accepts); the box is read by our code after the clear,
        // and cleared once more where it still holds text. The reading is counted (`boxLeft`).
        this.#dialogSeen ? "A dialog stands over the page: press Escape once to close it. Never click a button in it (not Agree, Accept, Continue or Cancel)." : "",
        draftRisk
          ? `Now put the page back as you found it. Clear the prompt box if anything is in it (click in it, ${this.#cmd()}+a, Delete), then run this code: ${this.#snippets.box} If it shows any text (len above 0), clear the box again (click in it, ${this.#cmd()}+a, Delete) and run that code once more.`
          : `Now put the page back as you found it. Clear the prompt box if anything is in it (click in it, ${this.#cmd()}+a, Delete).`,
        keepChat ? "Leave this chat's model and effort as they are." : putBack ? `${this.#putBackWords(putBack, putMode)} Then ${this.#readWords()}` : "Put any model, effort or mode switch you changed back where it was.",
        // Judged in a new chat too (card x6-fix4): what lasts is what a new chat shows.
        `Then open ${this.#driver.home} with navigate (a new chat). ${NEW_CHAT_READ} ${this.#snippets.found}${switchNew ? this.#productWords() : ""}${this.#pickerWords()}`,
        differs && modeKnown && this.#driver.switchJudged ? `Then, in that new chat, if its mode switch shows "${asMode!.label}", ${this.#chooseWords(asFound!, asMode)}; if it already does, change nothing; if the switch shows another mode, change nothing there. Then ${this.#readWords()}` : differs ? `Then, in that new chat, ${this.#chooseWords(asFound!, asMode)}${this.#switchWords()}; if it already does, change nothing. Then ${this.#readWords()}` : "",
        // A tool turned on is looked for in the new chat first (card t1), so the tab stays open for that.
        this.#turnedOn ? "Leave the tab open. Send nothing." : "Then close every tab in your tab group with tabs_close_mcp. Send nothing.",
        ONLY_GIVEN,
        "Answer DONE.",
      ]
        .filter(Boolean)
        .join("\n"),
      // Card w2: the close's own limit, never the request's time left (turn 79 had 30 s at its deadline).
      CLOSING_MS,
    );
    // Plan d2354a3: the box as our code read it after the clear: 1 still holding text, 0 empty, -1 not read.
    if (draftRisk) {
      const left = closing.results.filter((r): r is Extract<SnippetResult, { seat: "box" }> => r.seat === "box").at(-1);
      this.#timings["boxLeft"] = left ? (left.len > 0 ? 1 : 0) : -1;
    }
    if (this.#turnedOn && !this.#exited) this.#toolsLeft = await this.#toolsBack();
    // The turn's chat's reading is the closing message's `found` that is not the new chat's: the temporary chat's sign on,
    // or another path than the last reading's (the new chat). None such: only the new chat is judged.
    const reads = this.#labelled(closing.results);
    const last = reads.at(-1);
    // Card lb1: the new chat's last reading, by which mode it was labelled (as phase 1's `labelledBy`).
    this.#timings["labelledByClose"] = last?.by === "picker" ? (last.way ?? -1) : -1;
    const inChat = last ? reads.find((r) => r !== last && (r.found.temporary || r.found.path !== last.found.path)) : undefined;
    // Card p1: the turn's own chat after the put-back, on every turn: 1 read right, 0 read wrong, -1 not read there (and
    // an ordinary chat's, card n6, which is not judged).
    this.#timings["restoreChat"] = inChat && putBack && !keepChat ? (turnChatRestored(inChat.label, putBack, this.#selection.effort) ? 1 : 0) : -1;
    // Card n6: the new chat's first read, before anything was chosen there: 1 the turn's own model (its effort aside),
    // 0 another, -1 not read. A count, no label.
    const firstNew = reads.find((r) => r !== inChat && !r.found.temporary && last && r.found.path === last.found.path && !(switchNew && this.#onOtherProduct(r.found)));
    // Card st2b (worker three's review): a router passes any text in `shows`, so under a ladder the stop is judged.
    const ladderSel = !!this.#ownMode()?.ladder && !!sel.effort && SITE_RULES[this.#driver.site].routers.includes(sel.modelLabel ?? "");
    this.#timings["restoreFirst"] = firstNew?.label ? ((ladderSel ? this.#showsSelection(firstNew.label) : shows(firstNew.label, sel.modelLabel ?? "", sel.names ?? null, null, this.siblings)) ? 1 : 0) : -1;
    // Card t1b (223): where a confirm-only picker's level is read, the new chat's level before the close's choice and
    // after it, against the as-found: 1 the same, 0 another, -1 not read. Counts, no label.
    if (this.#driver.picker?.confirmOnly && this.#pickerReads() && (this.#effortValues?.length ?? 0) > 0 && asFound) {
      const level = (label: string | null | undefined) => (label ? splitLabel(label, this.#effortValues).effort : null);
      const want = level(asFound);
      const at = (label: string | null | undefined) => (level(label) === null || want === null ? -1 : norm(level(label)) === norm(want) ? 1 : 0);
      this.#timings["levelBefore"] = at(firstNew?.label);
      this.#timings["levelAfter"] = at(last?.label);
    }
    // Card wk1: a new chat not drawn when the close read it is read again in a fresh one, bounded, before it is judged.
    let judged: SnippetResult[] = closing.results;
    if (asFound && !this.#exited && !last?.label) judged = [...closing.results, ...(await this.#rereadNewChat())];
    this.#countOtherProduct(judged);
    if (judged !== closing.results) {
      const now = this.#labelled(judged).at(-1);
      this.#timings["labelledByClose"] = now?.by === "picker" ? (now.way ?? -1) : -1;
    }
    // Card wk1c: where the new chat's own switch shows another mode than the target's, the label is set in its own mode
    // and the switch put back to the new chat's, in a fresh new chat, read; reread where not drawn; both judged.
    const shownNew = modeShown((firstNew ?? last)?.found.sw, this.modes);
    if (modeKnown && asFound && shownNew && shownNew.id !== asMode!.id && !this.#exited) return this.#closeAcross(asFound, asMode!, shownNew, differs || !!this.owed);
    const first = judge(judged, putBack && inChat && !keepChat ? { label: inChat.label } : undefined);
    if (!first || first.matched || first.chatOnly || first.notRead || first.levelUnread || this.#exited || !asFound) {
      if (first?.matched) this.#timings["restoreTry"] = 1;
      return first;
    }
    // Card p1, the inline second attempt: the new chat read wrong, so the owed value is chosen there, in an empty chat
    // with nothing typed, read, and judged in one more fresh chat; restored only if that last reading is right.
    const moved = this.#productMoved();
    this.#reader!.grant(PUT_BACK_STEPS + (this.#pickerReads() ? PICKER_READ_STEPS * 2 : 0) + (moved ? TOOLS_STEPS * 2 : 0));
    const again = await this.#ask(
      [
        `The new chat still reads otherwise. ${NEW_TAB_WORDS} Open ${this.#driver.home} there with navigate (a new, empty chat). Type nothing and send nothing.${moved ? ` ${NEW_CHAT_READ} ${this.#snippets.found}${this.#productWords()}` : ""}`,
        `In that empty chat ${this.#chooseWords(asFound, asMode)}${this.#switchWords()}.${first.parts?.includes("temporary") ? ` If its temporary chat shows ${this.#firstFound?.temporary ? "off, turn it on" : "on, turn it off"} with the control labelled "${this.#driver.temporary.label}".` : ""} Then ${this.#readWords()}`,
        `Then open ${this.#driver.home} with navigate once more (another new chat). ${NEW_CHAT_READ} ${this.#snippets.found}${moved ? this.#productWords() : ""}${this.#pickerWords()}`,
        "Then close every tab in your tab group with tabs_close_mcp. Send nothing.",
        ONLY_GIVEN,
        "Answer DONE.",
      ].join("\n"),
      CLOSING_MS,
    );
    // A second attempt that read nothing at all says nothing new: the first's words stand.
    // Card wk1 (turn 258: its second attempt read nothing, `restoreTry` 0, and the first's mismatch stood for a page
    // never read after the choice): a second attempt whose new chat was not read is read again, bounded; still unread,
    // it is not read, never the first's mismatch, since the choice may have put it back.
    const tried = this.#labelled(again.results).at(-1)?.label ? again.results : [...again.results, ...(this.#exited ? [] : await this.#rereadNewChat())];
    this.#countOtherProduct(tried);
    const second = judge(tried)!;
    this.#timings["restoreTry"] = second.matched ? 2 : 0;
    return { ...second, tried: 2 };
  }

  /**
   * Whether a label shows the selection, as `shows` judges it. Card st2: a router passes any text there (card w3), so a
   * ladder's stop under it is judged by the stop: the label's effort (or the label whole, the closed button's words) the
   * selection's stop, never any stop passing for any other.
   */
  #showsSelection(label: string): boolean {
    const sel = this.#selection.by;
    const own = this.#ownMode();
    if (own?.ladder && sel.effort && SITE_RULES[this.#driver.site].routers.includes(sel.modelLabel ?? "")) {
      return norm(label) === norm(sel.effort) || norm(splitLabel(label, own.values).effort) === norm(sel.effort);
    }
    return shows(label, sel.modelLabel ?? "", sel.names ?? null, sel.effort, this.siblings, this.#effortValues);
  }

  /** Card st2: the selection's own catalog mode, as the session holds the site's modes. */
  #ownMode(): ModeKey | null {
    return this.modes.find((m) => m.id === this.#selection.mode) ?? null;
  }

  /** Card wk1c: a label set in its own mode, read there, and the switch put back to the mode the new chat showed, read. */
  #setAcross(label: string, mode: ModeKey, back: string): string {
    return `${this.#chooseWords(label, mode)}, moving the mode switch to "${mode.label}" for it. Then ${this.#readWords()} Then move the mode switch back to ${back}, as the new chat showed it, and run this code: ${this.#snippets.found}`;
  }

  /**
   * Card wk1c: the close's own setting across modes, after its new chat read another mode than the target's: a fresh new
   * chat, read, the label set in its own mode and the switch put back; where the switch's reading after it is not
   * drawn, the new chat read again (wk1's reread); judged by both.
   */
  async #closeAcross(target: string, mode: ModeKey, back: ModeKey, owe: boolean): Promise<RestoreRead> {
    const moved = this.#productMoved();
    this.#reader!.grant(PUT_BACK_STEPS + (this.#pickerReads() ? PICKER_READ_STEPS * 2 : 0) + (moved ? TOOLS_STEPS : 0));
    const set = await this.#ask(
      [
        `${NEW_TAB_WORDS} Open ${this.#driver.home} there with navigate (a new, empty chat). Type nothing and send nothing. ${NEW_CHAT_READ} ${this.#snippets.found}${moved ? this.#productWords() : ""}${this.#pickerWords()}`,
        `Then ${this.#setAcross(target, mode, `"${back.label}"`)}`,
        "Then close every tab in your tab group with tabs_close_mcp. Send nothing.",
        ONLY_GIVEN,
        "Answer DONE.",
      ].join("\n"),
      CLOSING_MS,
    );
    const last = set.results.filter((r) => r.seat === "found").at(-1) as Extract<SnippetResult, { seat: "found" }> | undefined;
    const results = !this.#exited && (!last || last.model === null) ? [...set.results, ...(await this.#rereadNewChat())] : set.results;
    this.#countOtherProduct(results);
    const read = this.#judgeAcross(results, target, mode, back, owe);
    this.#timings["restoreTry"] = read.matched ? 1 : 0;
    return read;
  }

  /**
   * Card wk1c: the judge of a label set in another mode than the new chat's: its reading in its own mode, and the last
   * reading's switch on the mode the new chat showed. Neither read is not read (owed where `owe`).
   */
  #judgeAcross(results: readonly SnippetResult[], target: string, mode: ModeKey, back: ModeKey, owe: boolean): RestoreRead {
    const reads = this.#labelled(results);
    const chosen = [...reads].reverse().find((r) => r.label && r.mode?.id === mode.id);
    // The switch's last reading (a page not drawn there was read again by wk1's reread before this judge).
    const last = reads.at(-1);
    const shown = last ? modeShown(last.found.sw, this.modes) : null;
    this.#timings["crossMode"] = 1;
    this.#timings["crossBack"] = shown ? (shown.id === back.id ? 1 : 0) : -1;
    if (!chosen && !last) {
      this.#timings["restoreUnread"] = 1;
      return { matched: false, notRead: true, found: target, left: "(not read)", words: `the new chat could not be read at the close; check ${this.#driver.site}'s model`, ...(owe ? { target, mode: mode.id } : {}) };
    }
    const matched = !!chosen && norm(chosen.label) === norm(target) && shown?.id === back.id;
    return { matched, found: `${target} in ${mode.label}, the switch back on "${back.label}"`, left: `${chosen?.label ?? "(not read)"} in ${mode.label}, the switch on "${last?.found.sw?.join(", ") ?? "(not read)"}"`, target, mode: mode.id };
  }

  /**
   * Card wk1: one read-only look at a fresh new chat, waited for, at most NEW_CHAT_REREADS times until it is drawn (the
   * picker read too where the site reads one); nothing chosen. `restoreReread` counts the looks.
   */
  async #rereadNewChat(): Promise<SnippetResult[]> {
    const out: SnippetResult[] = [];
    // A new chat may open in the site's other product, where there is no model button: switched as at the turn's start, only where the page is to be
    // left on that other one (`#productMoved`). A page found on the wanted product with nothing owed is never switched here.
    const moved = this.#productMoved();
    for (let i = 0; i < NEW_CHAT_REREADS && !this.#exited; i++) {
      this.#reader!.grant(CHECK_STEPS + (this.#pickerReads() ? PICKER_READ_STEPS : 0) + (moved ? TOOLS_STEPS : 0));
      const look = await this.#ask(
        [
          `${NEW_TAB_WORDS} Open ${this.#driver.home} there with navigate (a new, empty chat). Wait five seconds (the computer tool's wait action). ${NEW_CHAT_READ} ${this.#snippets.found}${moved ? this.#productWords() : ""}${this.#pickerWords()}`,
          `Then close every tab in your tab group with tabs_close_mcp. Choose nothing${moved ? " else" : ""}, click nothing else, type nothing, send nothing.`,
          ONLY_GIVEN,
          "Answer DONE.",
        ].join("\n"),
        CLOSING_MS,
      );
      this.#timings["restoreReread"] = (this.#timings["restoreReread"] ?? 0) + 1;
      out.push(...look.results);
      if (this.#labelled(look.results).at(-1)?.label) break;
    }
    return out;
  }

  /**
   * Card p1: the daemon's own put-back of an owed value, when a turn's two attempts both read wrong or it died before
   * its put-back: no message sent, no input placed, one tab: the site's home (a new, empty chat), read, the owed value
   * chosen, read again, then one more fresh chat read. Matched only when both readings show the owed value.
   */
  async #drivePutBack(owed: string): Promise<SessionOutcome> {
    const s = this.#snippets;
    // Card wk1c: a debt in another mode than a new chat opens in is set there and the switch put back, both judged.
    const owedKey = this.modes.find((m) => m.id === this.owedMode) ?? null;
    const d = this.#driver;
    const base: SeatTurnEnd = { outcome: "failed", error: null, by: null, gate: null, rawDiffers: null, replyChars: null, replyFnv: null, timings: this.#timings, steps: null, tokens: this.#tokens, restored: null };
    if (this.#pickerReads()) this.#reader!.grant(PICKER_READ_STEPS * 3);
    const one = await this.#say(
      [
        "You are putting a site's model choice back with Claude in Chrome, in one message. Follow these steps in order.",
        `1. Call list_connected_browsers. Of these deviceIds, in this order — ${this.#config.devices.join(", ")} — the browser to use is the first one listed. If none of them is listed, stop at once and answer only: the owner's Chrome is not open. Never use any other browser, even one already in use.`,
        "2. Unless that browser is already in use, call select_browser with its deviceId, alone, and wait for its result before calling any other tool. Never select or switch to any other browser.",
        TAB_GROUP_STEP,
        `4. Open pages only on ${d.site} and its subdomains.`,
        `5. Open ${d.home} with navigate (a new, empty chat). Then call javascript_tool with exactly this code, which sets up the page's code (the setup code): ${s.boot}`,
        `   ${NEW_CHAT_READ} ${s.found}${this.#productWords()}${this.#pickerWords()}`,
        owedKey && this.#driver.switchJudged
          ? `6. If the mode switch shows "${owedKey.label}": ${this.#chooseWords(owed, owedKey)}, and close the menu, then ${this.#readWords()} If it shows another mode: ${this.#setAcross(owed, owedKey, "the mode it showed")}`
          : `6. ${this.#chooseWords(owed, owedKey).replace(/^c/, "C")}, and close the menu. Then ${this.#readWords()}`,
        `7. Open ${d.home} with navigate once more (another new chat). ${NEW_CHAT_READ} ${s.found}${this.#pickerWords()}`,
        "8. Close every tab in your tab group with tabs_close_mcp.",
        ONLY_GIVEN,
        "Type nothing into the prompt box and send nothing. Change no other setting, open no past conversation. If a sign-in page, a verification check, a terms or consent dialog, a payment or upgrade prompt, or a usage-limit message appears, stop there, accept nothing, and say which.",
        "Answer in one line: DONE, or what stopped you.",
      ].join("\n"),
      this.#left(),
    );
    // Card n6: each read by its label, the open picker's where the button names no model.
    const all = this.#labelled(one.results);
    // Card GL1 (the put-backs of 23 and 24 December read the owed "Neon" and did not count it): NEW_CHAT_READ has a page not
    // yet drawn read once more, and that blank reading then stood where the choice's own was looked for. A blank with a
    // drawn reading after it is dropped, as phase 1 does (card ph2); one that stands last still says the page was not read.
    const founds = all.filter((r, i) => r.found.model !== null || r.label !== null || i === all.length - 1);
    const stop = this.#stopped(one);
    const chosen = founds.at(-2);
    const lasting = founds.at(-1);
    // Card lb2: a debt that keeps its mode is paid only by readings in that mode (the page's own switch); one stored
    // without a mode is judged by its words alone, as before.
    const inMode = (r: (typeof founds)[number] | undefined) => this.owedMode === null || r?.mode?.id === this.owedMode;
    // Card wk1c: across modes, the owed value read in its own mode, and both the switch put back and the next new chat
    // on the mode a new chat opens in.
    // Card wk1c, st2b: the new chat's mode from its own first reading (step 5's `sw`).
    const shown = modeShown(founds[0]?.found.sw, this.modes);
    const across = owedKey && shown && shown.id !== owedKey.id ? shown : null;
    const crossed = across && owedKey ? founds.filter((r) => r.label && r.mode?.id === owedKey.id).at(-1) : undefined;
    const backOn = (r: (typeof founds)[number] | undefined) => !!r && modeShown(r.found.sw, this.modes)?.id === across?.id;
    if (across) {
      this.#timings["crossMode"] = 1;
      this.#timings["crossBack"] = backOn(founds.at(-2)) && backOn(lasting) ? 1 : 0;
    }
    // Card G1: the site's product put back to the one the page opened in, after the readings (it may have been switched to read the model).
    const product = await this.#productBack();
    // Card G1c: the model's judgment is its own; the product's is beside it (`restore.product`), the row open while either is owed.
    // Card GL1: a debt whose level was never read is paid by its model, with or without a level word on the button.
    const paid = (label: string | null | undefined) => norm(label ?? null) === norm(owed) || (d.picker?.confirmOnly === true && levelMissing(owed, this.#effortValues) && norm(splitLabel(label ?? "", this.#effortValues).model) === norm(owed));
    const matched = across
      ? !stop && !!crossed && paid(crossed.label) && backOn(founds.at(-2)) && backOn(lasting)
      : !stop &&
        // Card GL1: where the new chat already read as owed, a driver that changes nothing may leave out the reading after the choice: two readings, every one of them right, are enough.
        (founds.length >= 3 ? paid(chosen?.label) && paid(lasting?.label) && inMode(chosen) && inMode(lasting) : founds.length === 2 && founds.every((r) => paid(r.label) && inMode(r)));
    // Card GL1: why it does not count, for the event: until 24 December the reason was worked out and dropped.
    const why = matched
      ? ""
      : [stop ? `stopped: ${stop.detail}` : "", `${founds.length} readings${all.length > founds.length ? ` and ${all.length - founds.length} blank` : ""}`, `the one before the last "${chosen?.label ?? "(not read)"}"`, !across && !(inMode(chosen) && inMode(lasting)) ? "in another mode than the owed one" : "", across && !(backOn(founds.at(-2)) && backOn(lasting)) ? "the mode switch not read back" : ""].filter(Boolean).join(", ");
    const restore: RestoreRead = { matched, found: owed, left: lasting ? (lasting.label ?? "(no model button yet)") : "(not read)", target: owed, ...(this.owedMode ? { mode: this.owedMode } : {}), ...(product ? { product } : {}) };
    return { ok: matched, media: null, links: null, images: [], files: [], tools: null, text: "", rendered: null, label: null, error: stop?.error ?? "failed", detail: matched ? (product ? product.words : "") : why, end: { ...base, outcome: matched ? "ok" : "failed", steps: this.#reader!.summary.steps, restored: matched }, restore };
  }
}

const norm = (text: string | null) => (text ?? "").replace(/\s+/g, " ").trim().toLowerCase();
/**
 * Card w3e (00:33Z, 24 November): the picked code gives a checked item's whole text, cut to 40, and gemini's level items
 * carry their description on a second line ("Low\nFast and efficient"), so an effort is matched by the first line.
 */
// Card G2: an icon's name standing first in a row (an older snippet's result, or a page the filter did not meet) is not the row's label.
const firstLine = (item: string) => withoutIconLines(item.split(/\n+/).map((x) => x.trim()).filter(Boolean))[0] ?? "";

/**
 * Whether the turn's own chat reads as put back (cards d1, g1): as found, or as found with only the effort word the turn
 * itself set after it. gemini shows an effort word on its button only in a chat where one was set, and a new chat does
 * not carry it (12 November, 17:10Z: "Argon" in new chats where bloomwinnow's 16:46Z turn left "Argon Medium").
 */
export function turnChatRestored(left: string | null, found: string, effort: string | null): boolean {
  return norm(left) === norm(found) || (!!effort && norm(left) === norm(`${found} ${effort}`));
}

/**
 * Card w3c (turn 219: asked for "Extra High", the driver put the slider on its last stop, "Max"): an effort named with its
 * place among the mode's stops where the catalog holds them, so neighbouring stops are not taken one for the other.
 */
export function effortPlace(effort: string, values: readonly string[] | null): string {
  // Card au-f (the review rv1, finding 3): an effort read by its place only (STOP_PLACE: the mode's values do not count
  // the slider's stops) is named by that place, never as a value the driver would look for by name.
  const place = /^stop (\d+) of (\d+)$/i.exec(effort.trim());
  if (place) return `the slider's stop ${place[1]} of ${place[2]}, counted from the left (its name was not read: the mode's ${(values ?? []).length} effort names do not count its ${place[2]} stops)`;
  const i = (values ?? []).findIndex((v) => norm(v) === norm(effort));
  return i < 0 ? `"${effort}"` : `"${effort}" (stop ${i + 1} of ${values!.length}, counted from the left: ${values!.map((v) => `"${v}"`).join(", ")})`;
}

/**
 * Card n7: a label as its model and its effort: the longest of the mode's effort values it ends with, else its trailing
 * effort words (low, medium, high, extra, max, instant, light, standard, extended, ultra); no effort where none ends it.
 */
export function splitLabel(label: string, values: readonly string[] | null): { model: string; effort: string | null } {
  const text = label.replace(/\s+/g, " ").trim();
  // Card au-f (the review rv1, finding 3): an effort named by its place ("GPT-6 stop 3 of 5", card au-a's finding 19).
  const place = /^(.+?) (stop \d+ of \d+)$/i.exec(text);
  if (place) return { model: place[1]!, effort: place[2]! };
  for (const v of [...(values ?? [])].sort((a, b) => b.length - a.length)) {
    const tail = ` ${v.trim()}`;
    if (text.length > tail.length && text.toLowerCase().endsWith(tail.toLowerCase())) return { model: text.slice(0, -tail.length).trim(), effort: text.slice(-tail.length).trim() };
  }
  const words = text.split(" ");
  let k = words.length;
  while (k > 1 && /^(low|medium|high|extra|max|instant|light|standard|extended|ultra)$/i.test(words[k - 1]!)) k--;
  return k < words.length ? { model: words.slice(0, k).join(" "), effort: words.slice(k).join(" ") } : { model: text, effort: null };
}

/** Card GL1: whether a label lacks the effort its mode has (the level was not read when the page was found); never where the mode has none. */
export function levelMissing(label: string, values: readonly string[] | null): boolean {
  return (values?.length ?? 0) > 0 && splitLabel(label, values).effort === null;
}

/**
 * Card GL1: what a turn puts back while a value is owed: the owed value; where its level was never read, its model with the
 * level the turn itself found (none read there either: the owed value as it is).
 */
export function debtAim(owed: string, found: string | null, values: readonly string[] | null): string {
  if (!levelMissing(owed, values)) return owed;
  const level = splitLabel(found ?? "", values).effort;
  return level === null ? owed : `${owed} ${level}`;
}

/**
 * Whether the model button's text shows the selection, by whole words: the catalog's label ("Haiku 5.5" in "Model:
 * Haiku 5.5 Low"), the model it names or that name's last word (gemini's "All-around help" names "3.8 Flash", and its
 * button shows "Flash", never matching "Flash-Lite"), or the label's version where the button leaves its family word
 * out (chatgpt.com's "GPT-5.6 Sol" shows as "5.6 High", x3). A router ("Default") shows a model of its choosing, so any
 * text does. An effort, when one is set, must be seen whole as one of the mode's own values (`values`, the catalog's).
 *
 * Card n5 (turn 204, 18:26Z, 23 November): a version or a name's last word confirms only where no other model of the
 * mode (`siblings`) shares it: a request for claude.ai's "Haiku 5.5" passed on a button reading "Sonnet 5.5 High",
 * whose "5.5" Haiku, Sonnet and Opus share. And the effort words the button shows must be the effort whole: "High"
 * is not shown by "Extra High".
 *
 * Card au-a (the audit au1, findings 2 and 3, 24 November): a model is confirmed only where the text names that model
 * and no other of the mode: a sibling the text names too (its label or its name, as a run of whole words that is not
 * inside the request's own) confirms nothing ("GPT-6" is not shown by "GPT-6 Luna High"). An effort is seen only as
 * one of the mode's values, the one the text shows whole (`effortOn`); a text that shows none of them does not show it.
 */
export interface Sibling {
  label: string;
  names: string | null;
}

/**
 * Card lb1 (24 November, turn 253: every chatgpt.com Chat turn's as-found unread, since a new chat opens in Work and its
 * picker was read against Chat's models): a catalog mode as a picker reading is labelled against it.
 */
export interface ModeKey {
  id: string;
  label: string;
  via: readonly string[];
  models: readonly Sibling[];
  values: readonly string[] | null;
  /** Card st2: a ladder's stops (each a model and an effort) and each stop's own line as the page names it. */
  ladder?: boolean;
  lines?: Readonly<Record<string, string>>;
}

export function modeKeysOf(modes: readonly CatalogMode[] | null | undefined): ModeKey[] {
  return (modes ?? []).map((m) => ({ id: m.id, label: m.label, via: m.via ?? [], models: m.models.map((x) => ({ label: x.label, names: x.names ?? null })), values: m.effort?.values ?? null, ...(m.effort?.kind === "ladder" ? { ladder: true, lines: { ...(m.effort.notes ?? {}) } } : {}) }));
}

/**
 * Card s7: the effort values of the mode an owed label belongs to: the debt's own mode where it keeps one, else the one
 * mode whose models hold the label's model, else the one mode that has values; none where that is not one mode.
 */
export function owedEffortValues(modes: readonly ModeKey[], label: string, modeId: string | null): readonly string[] | null {
  const own = modeId ? modes.find((m) => m.id === modeId) : undefined;
  if (own) return own.values;
  const holding = modes.filter((m) => {
    const { model } = splitLabel(label, m.values);
    return m.models.some((x, i) => shows(model, x.label, x.names, null, m.models.filter((_, j) => j !== i)));
  });
  if (holding.length === 1) return holding[0]!.values;
  const withValues = modes.filter((m) => (m.values?.length ?? 0) > 0);
  return withValues.length === 1 ? withValues[0]!.values : null;
}

/**
 * Card s7: a confirm-only picker's own item for a model, from the catalog: the model's label and its second line, as
 * the picker lists it ("Deeper analysis" over "4 Neon"); only where exactly one model of the modes holds it.
 */
export function catalogItem(model: string, modes: readonly ModeKey[]): string | undefined {
  const hits = modes.flatMap((m) => m.models.filter((x, i) => shows(model, x.label, x.names, null, m.models.filter((_, j) => j !== i))));
  const items = [...new Set(hits.map((x) => (x.names ? `${x.label}\n${x.names}` : x.label)))];
  return items.length === 1 ? items[0] : undefined;
}

/**
 * Card st2 (st1's measure, 24 November: Work's slider names its stops "High", "Light", "Medium", "Light", "Medium", the
 * model on the button only; a turn's put-back of "Light (stop 1 of 5)" was set on the page's own "Light", stop 2): a
 * ladder's stop named by its place and the page's own line for it, and the model button's words once it is set; never a
 * name from another scale. Any other effort by `effortPlace`.
 */
export function ladderPlace(effort: string, mode: ModeKey | null | undefined): string | null {
  if (!mode?.ladder || !mode.values) return null;
  const i = mode.values.findIndex((v) => norm(v) === norm(effort));
  if (i < 0) return null;
  const line = mode.lines?.[mode.values[i]!];
  return `the slider's stop ${i + 1} of ${mode.values.length}, counted from the left${line ? `, the one whose own line reads "${line}"` : ""} (with the menu closed, the model button then reads "${mode.values[i]}")`;
}

/** Card lb1: the one catalog mode a page's own switch names (`found`'s `sw`, w3d) by its label or its last step; else none. */
export function modeShown(sw: readonly string[] | undefined, modes: readonly ModeKey[]): ModeKey | null {
  if (!sw?.length) return null;
  const on = sw.map(norm);
  const hit = modes.filter((m) => on.includes(norm(m.label)) || (m.via.length > 0 && on.includes(norm(m.via.at(-1)!))));
  return hit.length === 1 ? hit[0]! : null;
}
/** The words of a text as `shows` compares them. */
export const wordsOf = (text: string | null) => norm(text).split(/[\s:,()]+/).filter(Boolean);
/** Whether `want`'s words stand as a run of whole words in `words`. */
const runIn = (words: readonly string[], want: readonly string[]) => want.length > 0 && words.some((_, i) => want.every((w, j) => words[i + j] === w));

/**
 * Card au-a (finding 3): the effort a text shows, by the mode's own values: "yes" where it shows `effort` whole (any
 * other value it shows lies inside the effort's own words, as "High" in "Extra High"), "no" where it shows another,
 * "none" where it shows none of them. An effort that is not one of the values is never seen.
 */
export function effortOn(text: string | null, effort: string, values: readonly string[] | null): "yes" | "no" | "none" {
  const words = wordsOf(text);
  const shown = (values ?? []).filter((v) => runIn(words, wordsOf(v)));
  if (shown.length === 0) return "none";
  const want = wordsOf(effort);
  // The shown are the mode's values, so an effort among them is one of the values.
  if (!shown.some((v) => norm(v) === norm(effort))) return "no";
  return shown.every((v) => runIn(want, wordsOf(v))) ? "yes" : "no";
}

export function shows(button: string | null, modelLabel: string, names: string | null, effort: string | null, siblings: readonly Sibling[] = [], values: readonly string[] | null = null): boolean {
  const words = wordsOf(button);
  if (words.length === 0) return false;
  if (/^default$/i.test(modelLabel)) return true;
  const has = (phrase: string) => runIn(words, wordsOf(phrase));
  const nameWords = norm(names).split(/\s+/).filter(Boolean);
  const versionOf = (label: string) => /(\d+(?:\.\d+)*)/.exec(label)?.[1];
  const version = versionOf(modelLabel);
  const theirs = new Set(siblings.flatMap((o) => [...wordsOf(o.label), ...wordsOf(o.names)]));
  const theirVersions = new Set(siblings.map((o) => versionOf(o.label)).filter(Boolean));
  const last = nameWords.at(-1);
  const lastOnly = !!last && !theirs.has(last) && has(last);
  const versionOnly = !!version && !theirVersions.has(version) && words.includes(version);
  // Card au-a (finding 2): a sibling the text names too, unless its words lie inside the request's own ("GPT-6" inside
  // "GPT-6 Luna"), leaves the model unconfirmed.
  const own = [wordsOf(modelLabel), wordsOf(names)];
  const other = siblings.some((o) => [o.label, o.names].some((p) => p !== null && has(p) && !own.some((mine) => runIn(mine, wordsOf(p)))));
  // Card au-e: a text equal to the model's own label or name (case and spacing aside) names that model, whatever its
  // words run inside; only otherwise the word-run rule with its siblings guard.
  const exact = norm(button) === norm(modelLabel) || (names !== null && norm(button) === norm(names));
  const model = exact || (!other && (has(modelLabel) || (names !== null && has(names)) || lastOnly || versionOnly));
  return model && (effort === null || effortOn(button, effort, values) === "yes");
}

/**
 * What the model button's text says of a selection, for both drivers: whether it shows the model and no other effort; whether the effort asked for can't be seen
 * on it; and whether the model is a router, which passes any text and so is never shown for certain by a button.
 */
export function buttonReads(site: SeatSite, button: string | null, want: { modelLabel: string | null; names: string | null; effort: string | null }, values: readonly string[] | null, siblings: readonly Sibling[]): { shown: boolean; effortUnseen: boolean; router: boolean } {
  const effort = want.effort ? effortOn(button, want.effort, values) : "yes";
  return { shown: shows(button, want.modelLabel ?? "", want.names, null, siblings) && effort !== "no", effortUnseen: effort === "none", router: SITE_RULES[site].routers.includes(want.modelLabel ?? "") };
}

/**
 * Whether the open picker shows the selection: a checked item names the model (by its first line, never its
 * description: card au-a), and the effort is the slider's stop by the mode's values where their counts agree, else a
 * checked item reading the effort whole. Never an unchecked item (card au-a drops n7's fallback).
 */
export function pickedShows(picked: { checked: string[]; items: string[]; slider: { now: number; max: number } | null; line?: string | null }, modelLabel: string, names: string | null, effort: string | null, values: readonly string[] | null, siblings: readonly Sibling[] = []): boolean {
  if (!pickedNames(picked, modelLabel, names, siblings)) return false;
  if (effort === null) return true;
  const stop = pickedEffort(picked, values);
  // Card w3: gemini's effort is a checked item of its own in the picker's further list, read whole.
  if (stop === null) return picked.checked.some((item) => norm(firstLine(item)) === norm(effort) && (values ?? []).some((v) => norm(v) === norm(effort)));
  if (norm(stop) === norm(effort)) return true;
  // Card SE1b (the manager's ruling, 23 December; turns 391 to 410: a 3-stop slider against the mode's 5 values, named only by its place): where the counts differ
  // the page itself has to say the stop: its own line, "<effort>, N of M.", names the requested effort whole, its N is the slider's place and its M the slider's stops.
  // Nothing else loosens: the model is still the checked item's first line above, and a line that is missing, cut, or names another effort or place refuses.
  return STOP_PLACE.test(stop) && !STOP_PLACE.test(effort) && (values ?? []).some((v) => norm(v) === norm(effort)) && lineSays(picked.line, picked.slider!, effort);
}

/**
 * Card SE3 (turn 415: "the open picker's checked item named the model" was said of a router by `shows`, which lets a router pass on any text): whether one checked item names the
 * requested model. A router ("Default") is named only by its own first line; another model by `shows` on the first line (card au-e: a first line equal to the label first).
 * `pickedShows` and the refusal's words both ask this, so the sentence says what the judgement did.
 */
export function itemNames(item: string, modelLabel: string, names: string | null, siblings: readonly Sibling[] = []): boolean {
  // Card w3: a router is shown only by its own checked item ("Default"), never by `shows`' any-text rule.
  const router = /^default$/i.test(modelLabel);
  // Card au-e: shows() takes a first line equal to the label as naming it before any word-run rule.
  return router ? norm(firstLine(item)) === norm(modelLabel) : shows(firstLine(item), modelLabel, names, null, siblings);
}

/** Card SE3: whether any checked item of the open picker names the requested model (`itemNames`). */
export function pickedNames(picked: { checked: string[] }, modelLabel: string, names: string | null, siblings: readonly Sibling[] = []): boolean {
  return picked.checked.some((item) => itemNames(item, modelLabel, names, siblings));
}

/** Card SE1b: the picker's own line "<effort>, N of M." says the slider's stop (its place N of M) and the requested effort, whole. */
export function lineSays(line: string | null | undefined, slider: { now: number; max: number }, effort: string): boolean {
  const parts = /^(\S.*?),\s*(\d+) of (\d+)\.?$/.exec((line ?? "").trim());
  return !!parts && norm(parts[1]!) === norm(effort) && Number(parts[2]) === slider.now + 1 && Number(parts[3]) === slider.max + 1;
}

/**
 * Card SE1: the open picker's facts as numbers, for a selection not shown: `pkChecked` and `pkItems` (how many checked and menu items were read), `pkStops` the
 * slider's stop count (-1 none) against `pkValues` the mode's, `pkLine` 1 where the picker's own line "<effort>, N of M." names the requested effort, 0 another, -1 no line,
 * with its `pkLineN` and `pkLineM`. Never a word of the page.
 */
export function pickerNumbers(picked: { checked: string[]; items: string[]; slider: { now: number; max: number } | null; line?: string | null }, effort: string | null, values: readonly string[] | null, who?: PickerWho): Record<string, number> {
  const out: Record<string, number> = { pkChecked: picked.checked.length, pkItems: picked.items.length, pkStops: picked.slider && Number.isInteger(picked.slider.max) ? picked.slider.max + 1 : -1, pkValues: values?.length ?? -1 };
  const parts = /^(.*?),\s*(\d+)\s+of\s+(\d+)\.?$/.exec((picked.line ?? "").trim());
  out["pkLine"] = !parts ? -1 : effort !== null && norm(parts[1]!) === norm(effort) ? 1 : 0;
  if (parts) {
    out["pkLineN"] = Number(parts[2]);
    out["pkLineM"] = Number(parts[3]);
  }
  if (who) {
    // Card SE3 (turn 415): what the checked item is, by number: how many name the requested model, which of the catalog's models the first one that names any is (its place in
    // `who.models`, -1 none: the rule of `pickedLabel`), whether one is an effort value of the mode, and the first one's lines and characters. Never a word of the page.
    const lines = picked.checked.map(firstLine);
    const naming = (line: string) => who.models.findIndex((m, i) => (/^default$/i.test(m.label) ? norm(line) === norm(m.label) : shows(line, m.label, m.names, null, who.models.filter((_, j) => j !== i))));
    const equalTo = (line: string) => who.models.findIndex((m) => norm(line) === norm(m.label));
    const first = lines.find((line) => equalTo(line) >= 0) ?? lines.find((line) => naming(line) >= 0);
    out["pkNamed"] = picked.checked.filter((item) => itemNames(item, who.modelLabel, who.names, who.siblings)).length;
    out["pkModel"] = first === undefined ? -1 : equalTo(first) >= 0 ? equalTo(first) : naming(first);
    out["pkAsEffort"] = lines.some((line) => (values ?? []).some((v) => norm(v) === norm(line))) ? 1 : 0;
    const head = picked.checked[0];
    out["pkLines"] = head === undefined ? -1 : head.split(/\n+/).filter((x) => x.trim()).length;
    out["pkChars"] = head === undefined ? -1 : head.length;
  }
  return out;
}

/** Card SE3: who the picker is judged for: the requested model's label and names, the catalog's models in the order `pickedLabel` is given them, and the siblings `shows` guards by. */
export interface PickerWho {
  modelLabel: string;
  names: string | null;
  models: readonly Sibling[];
  siblings: readonly Sibling[];
}

/** Card SE3: the numbers of the picker as found (before any click) under their own names: `pkChecked` is `asPkChecked`. */
export function asFoundNumbers(numbers: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(numbers).map(([key, value]) => [`as${key[0]!.toUpperCase()}${key.slice(1)}`, value]));
}

/** Card SE1: how our own `reply` slice answer opens (src/seats/snippets.ts), the first characters of the JSON it is cut from. */
const OUR_SLICE_OPENING = '{"seat":"reply"';

/** Card au-a (finding 19): the place a slider's stop names where the mode's values do not count its stops. */
export const STOP_PLACE = /^stop \d+ of \d+$/;

/**
 * The effort the picker's slider stands at, by name, where the mode's values count its stops; by its place ("stop 3 of
 * 5", counted from the left) where they do not, so a moved slider never reads the same (card au-a, finding 19); null
 * where there is no slider.
 */
function pickedEffort(picked: { slider: { now: number; max: number } | null }, values: readonly string[] | null): string | null {
  const slider = picked.slider;
  if (!slider || !Number.isInteger(slider.now) || !Number.isInteger(slider.max)) return null;
  if (values && slider.max + 1 === values.length) return values[slider.now] ?? null;
  return `stop ${slider.now + 1} of ${slider.max + 1}`;
}

/**
 * The picker's reading as `by.label`: its checked model and the effort the slider stands at. Card au-a (finding 20): the
 * model is the checked item whose first line names one of the mode's `models` (by `shows`' siblings rule; a router by
 * its own first line), never merely the first checked item on the page; where no models are given (the daemon's own
 * put-back), the first checked item that is not one of the effort values.
 */
export function pickedLabel(picked: { checked: string[]; items: string[]; slider: { now: number; max: number } | null }, values: readonly string[] | null, models: readonly Sibling[] = []): string | null {
  const isEffort = (line: string) => (values ?? []).some((v) => norm(v) === norm(line));
  const names = (line: string) =>
    models.some((m, i) => (/^default$/i.test(m.label) ? norm(line) === norm(m.label) : shows(line, m.label, m.names, null, models.filter((_, j) => j !== i))));
  const lines = picked.checked.map(firstLine);
  // Card au-e: a first line equal to one of the models' labels (case and spacing aside) is that model, before any
  // word-run rule.
  const equal = (line: string) => models.some((m) => norm(line) === norm(m.label));
  // Card w3e: the model by its checked item's first line (chatgpt.com's Work: "Default\nRecommended set of models", turn 220).
  const model = (models.length ? (lines.find(equal) ?? lines.find(names)) : lines.find((line) => line && !isEffort(line))) ?? null;
  if (!model) return null;
  // Card w3: the slider's stop, else a checked item of the effort's own list (gemini's "Thinking level").
  const effort = pickedEffort(picked, values) ?? lines.find((line) => line !== model && isEffort(line)) ?? null;
  return effort ? `${model} ${effort}` : model;
}
