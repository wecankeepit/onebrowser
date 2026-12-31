/**
 * The seat runner (card r1, commit 6; plan 75fd8b2 and the manager's additions), against a fake stream-json CLI that
 * plays one scripted list of lines per user message (test/fixtures/seats/fake-seat-claude.mjs). Nothing reaches Claude
 * or Chrome. Pinned: a turn end to end (selection shown, input pasted and gated by length and checksum, sent only
 * after the gate, finished read from `done`, the reply read in slices and stripped, the page put back); the gate
 * refusing a box that does not match, and nothing sent; a send key before the gate; a javascript_tool use with code
 * that is not the runner's, its result not taken; a restore that does not match raising the row; the refusals before
 * anything opens; the deadline; the record holding sizes and checksums only; the route's statuses.
 */
import { execFileSync, spawn as nodeSpawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { browseSchema, seatsSchema, type SeatsConfig } from "../src/config/schema.ts";
import { CLOSE_TABS } from "../src/browse/run.ts";
import { Store } from "../src/store/index.ts";
import { SITE_RULES, UNAVAILABLE_KINDS, type SeatCatalog, type SeatSite } from "../src/seats/catalog.ts";
import { folderCall, takeFile, type Take, type TakenImage, type TakeOptions } from "../src/seats/images.ts";
import { canon, compose, fnv1a, gateForm, gateLength, LONG_FNS, snippetsFor, TURN_FNS } from "../src/seats/snippets.ts";
import { pickedRead } from "./fixtures/seats/pickers.ts";
import { moreOf, SITE_DRIVERS } from "../src/seats/sites.ts";
import { signClaimOf, LONG_LINE, LONG_STEPS_S, LONG_WHERE, catalogItem, debtAim, levelMissing, modeKeysOf, modeShown, owedEffortValues, pickerNumbers, lineSays, structureTargetOf } from "../src/seats/turn.ts";
import { asksForSchedule, wrapperLeads, CLOSE_RESERVE, NO_CARD_CLICK, SCHEDULE_PHRASES, SCHEDULE_WORDS, BLIND_POLLS, cardWordsOf, stripFrame, siteErrorIn, stripStepLines, DRIVER_WAIT_MS, driverRefusal, toolsGate, toolsRuleOf, turnChatRestored, copiesImages, copyImageAsk, effortIn, operatorMessage, SEAT_ERROR_KINDS, seatErrorKind, temporaryOffered, type SeatError, searchAlwaysOn, toolKindOf, dayStart, escapeDecodedAt, NEW_CHAT_READ, pageCodeName, leastMs, nearestSnippet, ONLY_GIVEN, POLL_MAX, VIDEO_SETTLE_MS, pickedLabel, pickedShows, effortOn, REPLY_RESERVE_MS, SeatRunner, seatSteps, shows, SLICES_PER_TURN, askCode, attachedOver, switchState, switchClick, opensSub, isTolerated, refusingKinds, toolOn, toolsUnreadDetail, TOOLS_UNREAD, MARK_RETEST_MS, splitLabel, effortPlace, type SeatAnswer, type SeatRunnerDeps, type SeatTurnRequest } from "../src/seats/turn.ts";
import { pieces } from "../src/seats/snippets.ts";
import { SeatReader, codedToolsOn } from "../src/seats/read.ts";
import { registerSeatRoutes, seatCheckFrom, seatRequestFrom } from "../src/api/seats.ts";
import { FileTooLarge, type SeatFileClaim } from "../src/seats/files.ts";
import { cutLine, cutVideo } from "../src/seats/cut.ts";
import { FFMPEG } from "../src/media/tools.ts";
import { Handoffs } from "../src/seats/handoff.ts";
import { dailyTest } from "../src/seats/daily.ts";
import { legacyChatgpt } from "./fixtures/seats/legacy-table.ts";

// Card G1: these tests drive modes (Work, Chat) the old chatgpt.com had; the engine is the same, so they run on its old table, and the one-mode
// table with its product switch has its own tests (test/seats-g1.test.ts).
legacyChatgpt();

const FAKE = resolve("test/fixtures/seats/fake-seat-claude.mjs");
const DEVICE = "0b5e0000-0000-4000-8000-00000000b001";
const BROWSE = browseSchema.parse({ devices: [DEVICE], binary: "claude", effort: { 1: { model: "claude-haiku-5-5" }, 2: { model: "claude-sonnet-5-5", effort: "low" }, 3: { model: "claude-sonnet-5-5" }, 4: { model: "claude-opus-5-5", effort: "high" }, 5: { model: "claude-fable-5-1", effort: "max" } } });
const SEATS: SeatsConfig = seatsSchema.parse({});
const SITE = "gemini.google.com";
/** The page code's name the runner is given in these tests (card b1); a turn draws a random one. */
const NAME = "__s_test0001";
// Card n3: an ordinary turn's bootstrap leaves out the long run's functions; a long start or a check carries them (SL).
const S = snippetsFor(SITE_DRIVERS[SITE], NAME, TURN_FNS.filter((f) => !LONG_FNS.includes(f)));
const SL = snippetsFor(SITE_DRIVERS[SITE], NAME, TURN_FNS);
const HOME = SITE_DRIVERS[SITE].home;
const INPUT = [{ role: "system" as const, content: "Answer in two lines." }, { role: "user" as const, content: "Say SEAT-OK a1b2c3, then the word zephyrlantern." }];
const TEXT = compose(INPUT);
const REPLY = "Gemini said\n\nSEAT-OK a1b2c3\nzephyrlantern";

const CATALOG: SeatCatalog = {
  site: SITE,
  readAt: "2026-11-12T09:16:00.000Z",
  plan: "Pro",
  temporaryChat: { label: "Turn on temporary chat" },
  memory: null,
  modes: [
    { id: "chat", label: "Chat", via: ["Chat"], address: null, effort: null, tools: [], models: [
      { label: "Quick answers", path: [], names: "3.5 Flash-Lite", openrouter: null, state: null },
      { label: "All-around help", path: [], names: "3.8 Flash", openrouter: null, state: null },
    ] },
    { id: "task", label: "Task", via: ["Task"], long: true, address: null, effort: null, tools: [], models: [{ label: "All-around help", path: [], names: "3.8 Flash", openrouter: null, state: null }] },
  ],
  levels: {},
};
const CHECK = { box: true, send: true, modelButton: true, temporaryOn: false };

let dir: string;
let ids = 0;
let harnesses = 0;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "seat-turn-"));
  ids = 0;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// One tool use and its result, as the CLI's stream carries them.
const tabs = (url: string) => `\n\nTab Context:\n- Executed on tabId: 1\n- Available tabs:\n  • tabId 1: "Gemini" ("${url}")`;
function step(name: string, input: object, text: string): string[] {
  const id = `toolu_${++ids}`;
  return [
    JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name: name.includes("__") ? name : `mcp__claude-in-chrome__${name}`, input }] } }),
    JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text }] }] } }),
  ];
}
/** A step whose result the product marked as an error (card G7). */
function failStep(name: string, input: object, text: string): string[] {
  const id = `toolu_${++ids}`;
  return [
    JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name: `mcp__claude-in-chrome__${name}`, input }] } }),
    JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, is_error: true, content: [{ type: "text", text }] }] } }),
  ];
}
const js = (code: string, result: object) => step("javascript_tool", { action: "javascript_exec", text: code, tabId: 1 }, JSON.stringify(result) + tabs(HOME));
const key = (keys: string) => step("computer", { action: "key", text: keys, tabId: 1 }, `Pressed ${keys}` + tabs(HOME));
const click = () => step("computer", { action: "left_click", coordinate: [700, 450], tabId: 1 }, "Clicked" + tabs(HOME));
// Card au-d: a picker's checked items come from the turn's own picked code run on the page as the site draws it
// (test/fixtures/seats/pickers.ts, which keeps card w3e's measures). claude.ai's picker is not read by a turn.
const found = (model: string, temporary: boolean, replies = 0, path = "/app") => js(S.found, { seat: "found", box: true, model, temporary, path, replies });
const opening = () => [
  JSON.stringify({ type: "system", subtype: "init", model: "claude-sonnet-5-5" }),
  ...step("list_connected_browsers", {}, JSON.stringify([{ deviceId: DEVICE, name: "Browser 1", osPlatform: "macOS", isLocal: true, inUse: true }])),
  ...step("tabs_context_mcp", { createIfEmpty: true }, JSON.stringify({ availableTabs: [{ tabId: 1, title: "New Tab", url: "chrome://newtab/" }] })),
  ...step("navigate", { url: HOME, tabId: 1 }, `Navigated to ${HOME}` + tabs(HOME)),
];
const boxOf = (text: string) => ({ seat: "box", len: gateLength(text), fnv: fnv1a(gateForm(text)), clen: canon(text).length, cfnv: fnv1a(canon(text)), head: canon(text).slice(0, 80), rawDiffers: false });

/** Finished said again a few seconds on, the reply unchanged (card x6-fix3 (b)). */
const settled = (reply: string) => ({ lines: [...js(S.done, { seat: "done", stop: false, send: true, streaming: null, replies: 1 }), ...js(S.replySum, { seat: "reply_sum", len: reply.length, fnv: fnv1a(reply) })] });

/** gemini's "+" menu as a temporary chat has it (x7, 12 November): its tools checkboxes, none on; Canvas shows the read whole. */
const TOOLS_MENU = [["menuitem", null, "Upload files", ""], ["menuitemcheckbox", "false", "Create image", ""], ["menuitemcheckbox", "false", "Canvas", ""], ["menuitemcheckbox", "false", "Guided learning", ""]];
const toolsRead = (items: unknown[] = TOOLS_MENU) => ({ lines: [...click(), ...js(S.menuCode, { seat: "menu", steady: true, items }), ...key("Escape")] });

/**
 * The eight turns of a good turn, each overridable: one, the tools read (card x7), two, the send, two polls that say
 * finished alike, the read, the close.
 */
function goodScript(over: Partial<Record<"one" | "tools" | "two" | "three" | "poll1" | "poll2" | "four" | "media" | "links" | "structure" | "structure2" | "five", { lines: string[]; said?: string }>> = {}) {
  return [
    over.one ?? { lines: [...opening(), ...found("Flash-Lite", false), ...click(), ...found("Flash-Lite", true), ...click(), ...click(), ...found("Flash", true)] },
    over.tools ?? toolsRead(),
    over.two ?? { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...js(S.box, boxOf(TEXT)), ...found("Flash", true)] },
    over.three ?? { lines: [...key("Return")] },
    over.poll1 ?? settled(REPLY),
    over.poll2 ?? settled(REPLY),
    over.four ?? { lines: [...js(S.reply(0), { seat: "reply", offset: 0, len: REPLY.length, part: REPLY })] },
    // The reply's media (card t1): none here.
    over.media ?? { lines: [...js(S.mediaCode, { seat: "media", images: 0, downloads: 0 })] },
    // The reply's links (card g1): a step only for a request that asks for them.
    ...(over.links ? [over.links] : []),
    // Card w2a: the reply's structure for a local probe, a step only where an armed file names the turn.
    ...(over.structure ? [over.structure] : []),
    ...(over.structure2 ? [over.structure2] : []),
    over.five ?? { lines: [...click(), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] },
  ];
}

function harness(opts: { sawSignIn?: (site: SeatSite, sight: "signed_out" | "good") => void; elsewhere?: () => boolean; peerHolds?: () => boolean; carry?: (site: SeatSite, turnStart?: boolean) => Promise<void>; putBackRetry?: boolean; store?: Store; script?: object[] | { sessions: object[][] }; catalog?: SeatCatalog | null; check?: typeof CHECK & { modes?: Record<string, { box: boolean; send: boolean; modelButton: boolean }> }; make?: boolean; pasteboard?: boolean; readImage?: () => Promise<TakenImage | null>; config?: SeatsConfig | null; least?: number; now?: () => Date; site?: "chatgpt.com" | "gemini.google.com" | "claude.ai"; pasteRefused?: boolean; askReading?: (site: string) => void; copy?: string | null; downloads?: SeatRunnerDeps["downloads"]; downloadsReady?: () => boolean; setImage?: (file: string) => Promise<boolean>; setFile?: (file: string) => Promise<boolean>; fetchFile?: (requestId: string, claim: SeatFileClaim) => Promise<Buffer>; fetchFileTo?: SeatRunnerDeps["fetchFileTo"]; handoffMoveMs?: number; uploadBytesPerS?: number; fileWaitMs?: number; fileSettleMs?: number; cutAboveS?: number; videoSeconds?: number; handoff?: Handoffs; browseOnce?: SeatRunnerDeps["browseOnce"]; onBusyChange?: () => void; ended?: SeatRunnerDeps["ended"]; probeDir?: () => string | null; early?: boolean } = {}) {
  // Start-and-check (limit 6): a second harness on the same store stands for the daemon after a restart.
  const store = opts.store ?? new Store(":memory:");
  if (opts.catalog !== null) store.putSeatCatalog({ site: opts.site ?? SITE, readAt: CATALOG.readAt, catalog: opts.catalog ?? CATALOG, dropped: { modes: 0, models: 0, effort: 0, tools: 0, plan: 0, temporaryChat: 0 }, check: opts.check ?? CHECK });
  // Its own file for each harness: the stand-in counts a script's sessions in a file beside it, so a second harness of the same test
  // on one shared file started at the third session, which has no lines, and its put-back read nothing at all (card GL1).
  const scriptFile = join(dir, `script-${++harnesses}.json`);
  const log = join(dir, "log.jsonl");
  writeFileSync(scriptFile, JSON.stringify(opts.script ?? goodScript()));
  const spawned: string[][] = [];
  const envs: (NodeJS.ProcessEnv | undefined)[] = [];
  const events: { level: string; type: string; msg: string }[] = [];
  const pasted: string[] = [];
  let cleared = 0;
  const reads: number[] = [];
  const restores: unknown[] = [];
  const stored: unknown[] = [];
  const toolNotes: unknown[] = [];
  const tabsLeft: unknown[] = [];
  const tabsWhy: string[] = [];
  /** What the runner named as under way, and its end. */
  const named: string[] = [];
  const runner = new SeatRunner({
    underWay: (label) => (named.push(label), () => void named.push(`${label}, ended`)),
    ...(opts.elsewhere ? { elsewhere: opts.elsewhere } : {}),
    ...(opts.peerHolds ? { peerHolds: opts.peerHolds } : {}),
    ...(opts.carry ? { carry: opts.carry } : {}),
    store,
    config: () => (opts.config === undefined ? SEATS : opts.config),
    exclusive: (job) => job(BROWSE),
    makeRunning: () => opts.make ?? false,
    pasteboard: { available: () => opts.pasteboard ?? true, set: async (text) => (pasted.push(text), !opts.pasteRefused), clear: async () => void cleared++, ...(opts.copy === undefined ? {} : { read: async () => (reads.push(cleared), opts.copy!) }), ...(opts.readImage ? { readImage: async () => (reads.push(cleared), opts.readImage!()) } : {}) , ...(opts.setImage ? { setImage: opts.setImage } : {}), ...(opts.setFile ? { setFile: opts.setFile } : {}) },
    imageCopyWaitMs: 1_200,
    // Card p1: the daemon's own put-back retry only where a test asks for it.
    putBackRetry: opts.putBackRetry ?? false,
    // Card u2: the turn's folders under the test's own; a short wait for a file.
    filesRoot: join(dir, "files"),
    fileWaitMs: opts.fileWaitMs ?? 1_500,
    fileSettleMs: opts.fileSettleMs ?? 0,
    ...(opts.cutAboveS !== undefined ? { cutAboveS: opts.cutAboveS } : {}),
    ...(opts.videoSeconds !== undefined ? { videoSeconds: opts.videoSeconds } : {}),
    ...(opts.handoff ? { handoff: opts.handoff } : {}),
    ...(opts.fetchFile ? { fetchFile: opts.fetchFile } : {}),
    ...(opts.fetchFileTo ? { fetchFileTo: opts.fetchFileTo } : {}),
    ...(opts.handoffMoveMs !== undefined ? { handoffMoveMs: opts.handoffMoveMs } : {}),
    ...(opts.uploadBytesPerS !== undefined ? { uploadBytesPerS: opts.uploadBytesPerS } : {}),
    ...(opts.browseOnce ? { browseOnce: opts.browseOnce } : {}),
    ...(opts.onBusyChange ? { onBusyChange: opts.onBusyChange } : {}),
    ...(opts.ended ? { ended: opts.ended } : {}),
    ...(opts.probeDir ? { probeDir: opts.probeDir } : {}),
    record: (event) => events.push(event),
    noteRestore: (site, left) => restores.push([site, left]),
    onStored: (entry) => stored.push(entry),
    noteTools: (site, labels, chat) => toolNotes.push([site, labels, chat]),
    noteTabsLeft: (site, count, why) => (tabsLeft.push([site, count]), why !== undefined && tabsWhy.push(why)),
    ...(opts.downloads ? { downloads: opts.downloads } : {}),
    ...(opts.downloadsReady ? { downloadsReady: opts.downloadsReady } : {}),
    snippetName: () => NAME,
    ...(opts.askReading ? { askReading: opts.askReading } : {}),
    ...(opts.sawSignIn ? { sawSignIn: opts.sawSignIn } : {}),
    ...(opts.least === undefined ? {} : { leastMs: () => opts.least! }),
    ...(opts.now ? { now: opts.now } : {}),
    spawn: (_command, args, options) => (spawned.push(args), envs.push(options.env), nodeSpawn(process.execPath, [FAKE, ...args], { ...options, env: { ...process.env, FAKE_SEAT_SCRIPT: scriptFile, FAKE_SEAT_LOG: log } })),
  });
  // Card EA1: an ordinary turn answers as soon as its reply is read, before the page is put back. The tests of the close read its record after the turn, so the harness's turn
  // waits for the putting back too; `harness({ early: true })` and `h.raw` are the runner's own.
  const raw = runner.turn.bind(runner);
  if (!opts.early) runner.turn = (async (...args: Parameters<typeof raw>) => {
    const answer = await raw(...args);
    await runner.backDone();
    return answer;
  }) as typeof raw;
  const said = () => {
    try {
      return readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as { type: string; message?: { content: string } });
    } catch {
      return [];
    }
  };
  return {
    named, store, runner, raw, events, pasted, cleared: () => cleared, reads, restores, said, stored, toolNotes, tabsLeft, tabsWhy, spawned, envs };
}

/** Until the runner has finished a turn answered before its close (card w2). */
async function idle(runner: { busy: boolean }): Promise<void> {
  for (let i = 0; i < 400 && runner.busy; i++) await new Promise((done) => setTimeout(done, 25));
}

// gemini's chat searches on its own (card c4): the tests' requests accept it, as bloomwinnow's do (contract 0b95ca9).
const ask = (over: Partial<SeatTurnRequest> = {}): SeatTurnRequest => ({ site: SITE, mode: "chat", modelLabel: "All-around help", input: INPUT, requestId: "bw-1", acceptSiteSearch: true, ...over });

describe("the close puts back the turn's own chat and judges it there too (card d1)", () => {
  // Card g5 (24 November): gemini's new chat follows the last choice now; these tests keep the close's path that puts
  // the turn's own chat back first, on gemini's driver, lent for their length.
  beforeEach(() => void ((SITE_DRIVERS[SITE] as unknown as { newChatFollowsLast?: boolean }).newChatFollowsLast = false));
  afterEach(() => void ((SITE_DRIVERS[SITE] as unknown as { newChatFollowsLast?: boolean }).newChatFollowsLast = true));

  // chatgpt.com, turns 45 to 48: an ordinary new chat showed Work's "GPT-6 Astra Medium", the temporary chat Chat's
  // "Instant"; the close put Work's label back in the Chat chat, and a new chat (Work) read restored.
  const one = { lines: [...opening(), ...found("Astra Medium", false), ...click(), ...found("Instant", true), ...click(), ...click(), ...found("Flash", true)] };
  const two = { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...js(S.box, boxOf(TEXT)), ...found("Flash", true)] };
  const closeWith = (inChat: string) => ({ lines: [...click(), ...js(S.found, { seat: "found", box: true, model: inChat, temporary: true, path: "/app", replies: 1 }), ...js(S.found, { seat: "found", box: true, model: "Astra Medium", temporary: false, path: "/", replies: 0 }), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] });

  it("asks for the turn's chat as it was before the selection, and judges both", async () => {
    const h = harness({ script: goodScript({ one, two, five: closeWith("Instant") }) });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.at(-1)).toContain('In this chat the model button read "Instant" before your selection');
    expect(users[0]).toContain("Call tabs_context_mcp once, now, with createIfEmpty set to true, for your tab group");
    // The turn's chat is put back to its own as-found; Work's label is chosen only in the new chat (card n6).
    expect(users.at(-1)).not.toContain('In this chat the model button read "Astra Medium"');
    expect(users.at(-1)).toContain('Then, in that new chat, choose so that the model button reads "Astra Medium"');
    expect(h.restores).toEqual([[SITE, null]]);
  });

  it("names the turn as under way while it holds the runner, by its site alone (card lw-restart-turns)", async () => {
    const h = harness({ script: goodScript({ one, two, five: closeWith("Instant") }) });
    const turn = h.runner.turn(ask());
    await vi.waitFor(() => expect(h.named).toEqual([`seat turn ${SITE}`]));
    await turn;
    await vi.waitFor(() => expect(h.named).toEqual([`seat turn ${SITE}`, `seat turn ${SITE}, ended`]));
  });

  it("is not restored when the turn's chat was left otherwise, whatever a new chat shows", async () => {
    const h = harness({ script: goodScript({ one, two, five: closeWith("Medium") }) });
    await h.runner.turn(ask());
    expect(h.restores).toEqual([[SITE, { found: "Astra Medium; in the turn's chat Instant", left: "Astra Medium; in the turn's chat Medium" }]]);
    expect(h.store.seatTurns()[0]).toMatchObject({ restored: false });
  });

  it("reads the effort a label shows by the mode's values, the longest first", () => {
    expect(effortIn("Thinking effort 5.6 Instant", ["Instant", "Medium", "High"])).toBe("Instant");
    expect(effortIn("Opus 5.5 Extra High", ["High", "Extra High"])).toBe("Extra High");
    expect(effortIn("GPT-6", ["Instant", "Medium"])).toBeNull();
    expect(effortIn("Flash", null)).toBeNull();
  });
});

describe("whether the site saved to memory during the reply (card o2 item 4, plan a3f1a74)", () => {
  const one = { lines: [...opening(), ...found("Flash-Lite", false), ...click(), ...found("Flash-Lite", false), ...click(), ...click(), ...found("Flash", false)] };
  const two = { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...js(S.box, boxOf(TEXT)), ...found("Flash", false)] };
  /** An ordinary chat's turn, the memory read after the media. */
  const ordinary = (mark: object) => {
    const g = goodScript({ one, two }) as { lines: string[] }[];
    // The code as the runner builds it with the mark of the moment (withMark sets it before this is called).
    return [...g.slice(0, 8), { lines: js(snippetsFor(SITE_DRIVERS[SITE], NAME, TURN_FNS).memoryCode, mark) }, g[8]!];
  };
  const withMark = async (mark: RegExp | null, run: () => Promise<void>) => {
    const driver = SITE_DRIVERS[SITE] as unknown as { memorySaved: RegExp | null };
    const before = driver.memorySaved;
    driver.memorySaved = mark;
    try {
      await run();
    } finally {
      driver.memorySaved = before;
    }
  };

  it("says true where the site's mark stands in the reply's turn, and keeps an unknown mark in the record only", async () => {
    await withMark(/^Memory updated$/i, async () => {
      const h = harness({ script: ordinary({ seat: "memory", n: 1, unknown: "Saved to notes" }) });
      const answer = await h.runner.turn(ask({ chat: "ordinary" }));
      expect(answer).toMatchObject({ ok: true, response: { by: { chat: "ordinary", memorySaved: true } } });
      expect(JSON.stringify(answer)).not.toContain("Saved to notes");
      expect(h.store.seatTurns()[0]!.by).toMatchObject({ memorySaved: true, memoryMark: "Saved to notes" });
      const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
      expect(users.some((u) => u.includes(snippetsFor(SITE_DRIVERS[SITE], NAME, TURN_FNS).memoryCode))).toBe(true);
    });
  });

  it("says false where the mark is known and absent; null where it is not known; never keeps our own words as a mark", async () => {
    await withMark(/^Memory updated$/i, async () => {
      const h = harness({ script: ordinary({ seat: "memory", n: 0, unknown: null }) });
      expect(await h.runner.turn(ask({ chat: "ordinary" }))).toMatchObject({ ok: true, response: { by: { memorySaved: false } } });
    });
    await withMark(null, async () => {
      // A short line of the input, standing in the turn's block, is ours: dropped.
      const h = harness({ script: ordinary({ seat: "memory", n: 0, unknown: "the word zephyrlantern" }) });
      expect(await h.runner.turn(ask({ chat: "ordinary" }))).toMatchObject({ ok: true, response: { by: { memorySaved: null } } });
      expect(h.store.seatTurns()[0]!.by).not.toHaveProperty("memoryMark");
    });
  });

  it("never looks in a temporary chat, which cannot save: null, and the code is not run", async () => {
    await withMark(/^Memory updated$/i, async () => {
      const h = harness({});
      expect(await h.runner.turn(ask())).toMatchObject({ ok: true, response: { by: { chat: "temporary", memorySaved: null } } });
      expect(h.said().some((m) => m.type === "user" && m.message!.content.includes(snippetsFor(SITE_DRIVERS[SITE], NAME, TURN_FNS).memoryCode))).toBe(false);
    });
  });
});

describe("a turn in an ordinary chat (card o1)", () => {
  // The page as found and after the selection, no temporary chat; gemini's menu shows its memory on.
  const one = { lines: [...opening(), ...found("Flash-Lite", false), ...click(), ...found("Flash-Lite", false), ...click(), ...click(), ...found("Flash", false)] };
  // Card G2: gemini has no memory row apart from its tools any more ("Personal Intelligence" is a tool row, refused while on); the menu here is plain.
  const menu = [["menuitemcheckbox", "false", "Create images", ""], ["menuitemcheckbox", "false", "Canvas", ""], ["menuitemcheckbox", "false", "Guided learning", ""]];

  it("stays in an ordinary chat and says so", async () => {
    const h = harness({ script: goodScript({ one, tools: toolsRead(menu), two: { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...js(S.box, boxOf(TEXT)), ...found("Flash", false)] } }) });
    const answer = await h.runner.turn(ask({ chat: "ordinary" }));
    expect(answer).toMatchObject({ ok: true, response: { by: { chat: "ordinary", tools: ["search"] } } });
    expect((answer as { response: { by: { memory?: string | null } } }).response.by.memory ?? null).toBeNull();
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users[0]).toContain("Stay in this ordinary chat: do not turn on the temporary chat.");
    expect(users[0]).not.toContain("Turn on the temporary chat");
  });

  // Card ph2: on an ordinary turn nothing tells the as-found from the turn's chat; a blank in between is dropped and the
  // first drawn reading is the page as found.
  it("takes the first drawn reading as found on an ordinary turn, a blank one between dropped (card ph2)", async () => {
    const blank = js(S.found, { seat: "found", box: true, model: null, temporary: false, path: "/app", replies: 0 });
    const withBlank = { lines: [...opening(), ...found("Flash-Lite", false), ...click(), ...blank, ...found("Flash-Lite", false), ...click(), ...click(), ...found("Flash", false)] };
    const h = harness({ script: goodScript({ one: withBlank, tools: toolsRead(menu), two: { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...js(S.box, boxOf(TEXT)), ...found("Flash", false)] } }) });
    expect(await h.runner.turn(ask({ chat: "ordinary" }))).toMatchObject({ ok: true });
    await idle(h.runner);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ phase1Found: 4, phase1Blank: 1, phase1Fit: 1 });
    // The close aims at the first drawn reading, the page as found (the script reads no new chat after it).
    expect((h.restores as [string, { found: string } | null][]).map(([, row]) => row?.found)).toEqual(["Flash-Lite"]);
  });

  // Card w2a (the manager's ruling of 1 December): a reply's element structure for a local probe, read only where a file
  // only this machine can make arms the turn; no field of any request reaches it.
  describe("a reply's structure for a local probe (card w2a)", () => {
    const TREE = 'div .reply data-x=y c2\n p c0 t40\n ~6';
    const shaped = { lines: [...js(S.struct(0), { seat: "structure", offset: 0, len: TREE.length, part: TREE, nodes: 3, withheld: 1 })] };
    const armed = (id: string) => {
      const dir = mkdtempSync(join(tmpdir(), "seat-probe-"));
      writeFileSync(join(dir, "structure.armed"), `${id}\n`);
      return dir;
    };
    const asked = (h: ReturnType<typeof harness>) => h.said().filter((m) => m.type === "user").some((m) => m.message!.content.includes(S.struct(0)));

    it("reads it once, writes it to the probe folder alone, and leaves the answer and the record without it", async () => {
      const dir = armed("w2a-probe");
      const h = harness({ probeDir: () => dir, script: goodScript({ structure: shaped }) });
      const answer = await h.runner.turn(ask({ requestId: "w2a-probe" }));
      expect(answer).toMatchObject({ ok: true });
      expect(JSON.stringify(answer)).not.toContain("data-x=y");
      expect(asked(h)).toBe(true);
      expect(JSON.parse(readFileSync(join(dir, "structure-w2a-probe.json"), "utf8"))).toMatchObject({ site: SITE, mode: "chat", nodes: 3, withheld: 1, tree: TREE });
      // One shot: the arming file is spent, and the store and the events carry the count only.
      expect(readdirSync(dir).sort()).toEqual(["structure-w2a-probe.json", "structure.used"]);
      expect(h.store.seatTurns()[0]!.timings).toMatchObject({ structure: 3 });
      expect(JSON.stringify([h.store.seatTurns(), h.events])).not.toContain("data-x=y");
      rmSync(dir, { recursive: true, force: true });
    });

    it("reads a tree longer than a slice in slices, and writes it whole", async () => {
      const dir = armed("w2a-long");
      const tree = "x".repeat(1500);
      const one = { lines: [...js(S.struct(0), { seat: "structure", offset: 0, len: 1500, part: tree.slice(0, 900), nodes: 7, withheld: 0 })] };
      const two = { lines: [...js(S.struct(1), { seat: "structure", offset: 900, len: 1500, part: tree.slice(900), nodes: 7, withheld: 0 })] };
      const h = harness({ probeDir: () => dir, script: goodScript({ structure: one, structure2: two }) });
      expect(await h.runner.turn(ask({ requestId: "w2a-long" }))).toMatchObject({ ok: true });
      expect(JSON.parse(readFileSync(join(dir, "structure-w2a-long.json"), "utf8"))).toMatchObject({ nodes: 7, tree });
      expect(h.store.seatTurns()[0]!.timings).toMatchObject({ structure: 7 });
      rmSync(dir, { recursive: true, force: true });
    });

    it("writes nothing and keeps the arming file where a slice is missing, and says so by count", async () => {
      const dir = armed("w2a-miss");
      const one = { lines: [...js(S.struct(0), { seat: "structure", offset: 0, len: 1500, part: "x".repeat(900), nodes: 7, withheld: 0 })] };
      const h = harness({ probeDir: () => dir, script: goodScript({ structure: one, structure2: { lines: [] } }) });
      expect(await h.runner.turn(ask({ requestId: "w2a-miss" }))).toMatchObject({ ok: true });
      expect(readdirSync(dir)).toEqual(["structure.armed"]);
      expect(h.store.seatTurns()[0]!.timings).toMatchObject({ structure: -1 });
      rmSync(dir, { recursive: true, force: true });
    });

    it("reads nothing where no folder, no file, or another request's id is armed", async () => {
      const dir = armed("w2a-other");
      const none = mkdtempSync(join(tmpdir(), "seat-probe-"));
      for (const [probeDir, id] of [[() => dir, "w2a-probe"], [() => none, "w2a-other"], [undefined, "w2a-other"], [() => null, "w2a-other"]] as const) {
        const h = harness({ ...(probeDir ? { probeDir } : {}) });
        expect(await h.runner.turn(ask({ requestId: id })), String(id)).toMatchObject({ ok: true });
        expect(asked(h)).toBe(false);
      }
      expect(readdirSync(dir)).toEqual(["structure.armed"]);
      rmSync(dir, { recursive: true, force: true });
      rmSync(none, { recursive: true, force: true });
    });

    it("takes a request id only as a plain word, never as a path", () => {
      const dir = armed("../escape");
      expect(structureTargetOf(dir, "../escape")).toBeNull();
      expect(structureTargetOf(dir, "a/b")).toBeNull();
      expect(structureTargetOf(dir, null)).toBeNull();
      expect(structureTargetOf(null, "w2a-probe")).toBeNull();
      writeFileSync(join(dir, "structure.armed"), "w2a-probe");
      expect(structureTargetOf(dir, "w2a-probe")).toBe(join(dir, "structure-w2a-probe.json"));
      rmSync(dir, { recursive: true, force: true });
    });

    it("is no field of a request: a body naming one is read as without it, and nothing in the route sets it", () => {
      const base = { site: SITE, mode: "chat", modelLabel: "Flash", input: INPUT };
      const asked = seatRequestFrom({ ...base, structure: true, probe: true, structureTo: "/tmp/x", probeDir: "/tmp", struct: "x" });
      expect(asked).toMatchObject({ site: SITE, mode: "chat" });
      for (const key of ["structure", "probe", "structureTo", "probeDir", "struct"]) expect(asked).not.toHaveProperty(key);
    });
  });

  it("says temporary by default", async () => {
    const h = harness();
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true, response: { by: { chat: "temporary", memory: null, driver: "claude" } } });
  });

  it("takes chat as temporary or ordinary only, and keeps grading temporary", () => {
    const base = { site: SITE, mode: "chat", modelLabel: "Flash", input: INPUT };
    expect(seatRequestFrom({ ...base, chat: "private" })).toBe('"chat" must be "temporary" or "ordinary"');
    // Card g2: without a file a grade stays temporary (test/seats-grade-ordinary.test.ts has the rest).
    expect(seatRequestFrom({ ...base, chat: "ordinary", step: "grade" })).toBe("a grade step runs in a temporary chat; an ordinary one only for a file its temporary chat does not take, and this grade carries none");
    expect(seatRequestFrom({ ...base, chat: "ordinary", step: "respond" })).toMatchObject({ chat: "ordinary" });
    // Plan 753fe57: a synthesize runs in the chat it names, ordinary or temporary, as a respond does.
    expect(seatRequestFrom({ ...base, chat: "ordinary", step: "synthesize" })).toMatchObject({ chat: "ordinary", step: "synthesize" });
    expect(seatRequestFrom({ ...base, step: "synthesize" })).not.toHaveProperty("chat");
    expect(seatRequestFrom({ ...base, chat: "temporary" })).not.toHaveProperty("chat");
    // Card k2: `acting` true or false; only true is kept.
    expect(seatRequestFrom({ ...base, acting: "yes" })).toBe('"acting" must be true or false');
    expect(seatRequestFrom({ ...base, acting: true, step: "respond" })).toMatchObject({ acting: true, step: "respond" });
    expect(seatRequestFrom({ ...base, acting: false })).not.toHaveProperty("acting");
  });
});

describe("a turn that names a tool (card t1, plan 114cc22)", () => {
  // gemini's chat as read with c5's tools: Create image a tool, Deep research a long harness.
  const TOOLED: SeatCatalog = { ...CATALOG, modes: CATALOG.modes.map((m) => (m.id === "chat" ? { ...m, tools: [{ label: "Create image", kind: "tool", does: "image" }, { label: "Deep research", kind: "harness", does: "research", long: true }] } : m)) } as SeatCatalog;
  const off = [["menuitem", null, "Upload files", ""], ["menuitemcheckbox", "false", "Create image", ""], ["menuitemcheckbox", "false", "Canvas", ""], ["menuitemcheckbox", "false", "Guided learning", ""]];
  const on = [["menuitem", null, "Upload files", ""], ["menuitemcheckbox", "true", "Create image", ""], ["menuitemcheckbox", "false", "Canvas", ""], ["menuitemcheckbox", "false", "Guided learning", ""]];
  const turnedOn = (items: unknown[]) => ({ lines: [...click(), ...click(), ...click(), ...js(S.menuCode, { seat: "menu", steady: true, items }), ...key("Escape")] });
  const IMAGE_REPLY = "Gemini said\n\n";
  // The close leaves the tab open for the tools read in the new chat, then that read, then the tabs closed.
  const closeOpen = { lines: [...click(), ...found("Flash-Lite", false)] };
  const closeRead = (items: unknown[]) => ({ lines: [...click(), ...js(S.menuCode, { seat: "menu", steady: true, items }), ...key("Escape")] });

  it("refuses a long harness and a tool that would hand over a browser or accounts, before anything opens", async () => {
    const h = harness({ catalog: TOOLED });
    expect(await h.runner.turn(ask({ tools: ["Deep research"] }))).toMatchObject({ ok: false, turnId: null, error: "unavailable", kind: "long" });
    const ACCOUNTS = { ...TOOLED, modes: TOOLED.modes.map((m) => (m.id === "chat" ? { ...m, tools: [...m.tools, { label: "GitHub", kind: "tool", does: "connector" }] } : m)) } as SeatCatalog;
    const g = harness({ catalog: ACCOUNTS });
    expect(await g.runner.turn(ask({ tools: ["GitHub"] }))).toMatchObject({ ok: false, turnId: null, error: "unavailable", kind: "tools", detail: 'gemini.google.com\'s "GitHub" would give the site\'s model a browser or the owner\'s accounts, so a request cannot name it' });
    expect(h.said()).toEqual([]);
  });

  it("turns a named tool on, confirms it checked, answers an image with no text, and finds it off in a new chat", async () => {
    const good = goodScript({
      tools: toolsRead(off),
      poll1: settled(IMAGE_REPLY),
      poll2: settled(IMAGE_REPLY),
      four: { lines: [...js(S.reply(0), { seat: "reply", offset: 0, len: IMAGE_REPLY.length, part: IMAGE_REPLY })] },
      media: { lines: [...js(S.mediaCode, { seat: "media", images: 1, downloads: 1 })] },
      five: closeOpen,
    });
    const h = harness({ catalog: TOOLED, script: [good[0]!, good[1]!, turnedOn(on), ...good.slice(2), closeRead(off)] });
    const answer = await h.runner.turn(ask({ tools: ["Create image"] }));
    // Card f3: no way back in this harness (no download step at all): each listed `noWay`.
    expect(answer).toMatchObject({ ok: true, response: { text: "", by: { tools: ["search", "image"] }, media: { images: 1, downloads: 1, notTaken: [{ of: "image", n: 1, reason: "noWay" }, { of: "file", n: 1, reason: "noWay" }] } } });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users[2]).toContain(`Open ${SITE_DRIVERS[SITE].tools.open} and click its entry "Create image" once`);
    // The tools-back message's own close of the tabs (card t1-a, turn 50).
    expect(users.at(-1)).toContain("Close any open menu with Escape, then close every tab in your tab group with tabs_close_mcp.");
    expect(h.restores).toEqual([[SITE, null]]);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ images: 1, downloads: 1 });
  });

  it("takes each image by its download control, one click a message, into artifacts with our names (card a1)", async () => {
    const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);
    const sinces: number[] = [];
    const good = goodScript({
      poll1: settled(IMAGE_REPLY),
      poll2: settled(IMAGE_REPLY),
      four: { lines: [...js(S.reply(0), { seat: "reply", offset: 0, len: IMAGE_REPLY.length, part: IMAGE_REPLY })] },
      media: { lines: [...js(S.mediaCode, { seat: "media", images: 1, downloads: 0 })] },
    });
    const clickDownload = { lines: [...step("find", { query: "download control of image 1", tabId: 1 }, 'ref_7 button "Download"' + tabs(HOME)), ...step("computer", { action: "left_click", ref: "ref_7", tabId: 1 }, "Clicked" + tabs(HOME))] };
    const h = harness({ script: [...good.slice(0, 8), clickDownload, good[8]!], downloads: async (since) => (sinces.push(since), { file: { kind: "image", mime: "image/png", ext: "png", bytes: PNG.length, sha256: "ab".repeat(32), data: PNG } }) });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: true, response: { text: "", media: { images: 1, downloads: 0 }, artifacts: [{ kind: "image", mime: "image/png", bytes: PNG.length, sha256: "ab".repeat(32), name: "image-1.png" }] } });
    expect(answer.ok && !("status" in answer) && answer.response.artifacts[0]).not.toHaveProperty("path");
    expect(answer.ok && !("status" in answer) && answer.files).toEqual([{ name: "image-1.png", mime: "image/png", data: PNG }]);
    expect(sinces).toHaveLength(1);
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users[8]).toContain(`Click the download control of image 1 of the last reply, counting from the top: ${SITE_DRIVERS[SITE].download}`);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ files: 1 });
    // The record holds no bytes.
    expect(JSON.stringify(h.store.seatTurns()[0])).not.toContain(PNG.toString("base64").slice(0, 12));
  });

  // Card f2 (plan 0b0def3): files beyond pictures, of any type, by their own download controls; a file not taken says
  // why and never fails the turn.
  it("takes each file the reply offers by its own download control, any type, named ours; one not taken says why (card f2)", async () => {
    const CSV = Buffer.from("figure,value\na,1\n");
    const good = goodScript({ media: { lines: [...js(S.mediaCode, { seat: "media", images: 0, downloads: 3, documents: 1 })] } });
    const clickFile = (n: number) => ({ lines: [...js(S.fileMark(n), { seat: "mark", ok: true, n }), ...step("find", { query: `ob-file-${n}`, tabId: 1 }, `ref_${n + 10} button "Download ob-file-${n}"` + tabs(HOME)), ...step("computer", { action: "left_click", ref: `ref_${n + 10}`, tabId: 1 }, "Clicked" + tabs(HOME)), ...js(S.unmark(`ob-file-${n}`), { seat: "unmark", ok: n !== 2 })] });
    const asked: { since: number; opts: TakeOptions }[] = [];
    const answers: Take[] = [
      { file: { kind: "text", mime: "text/csv", ext: "csv", bytes: CSV.length, sha256: "ef".repeat(32), data: CSV } },
      { missed: "held" },
      { file: { kind: "other", mime: "application/octet-stream", ext: "qqq", bytes: 3, sha256: "01".repeat(32), data: Buffer.from([1, 2, 3]) } },
    ];
    const h = harness({ script: [...good.slice(0, 8), clickFile(1), clickFile(2), clickFile(3), good[8]!], downloads: async (since, opts) => (asked.push({ since, opts }), answers[asked.length - 1]!) });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({
      ok: true,
      response: {
        text: "SEAT-OK a1b2c3\nzephyrlantern",
        media: { images: 0, downloads: 3, documents: 1, notTaken: [{ of: "file", n: 2, reason: "held" }] },
        artifacts: [
          { kind: "text", mime: "text/csv", bytes: CSV.length, sha256: "ef".repeat(32), name: "file-1.csv" },
          { kind: "other", mime: "application/octet-stream", bytes: 3, sha256: "01".repeat(32), name: "file-2.qqq" },
        ],
      },
    });
    expect(answer.ok && !("status" in answer) && answer.files).toEqual([{ name: "file-1.csv", mime: "text/csv", data: CSV }, { name: "file-2.qqq", mime: "application/octet-stream", data: Buffer.from([1, 2, 3]) }]);
    // Any type, 50 MB a file; a click after one that made a file may be held by Chrome's question, which nothing answers.
    expect(asked.map((a) => [a.opts.image ?? false, a.opts.maxBytes, a.opts.after])).toEqual([[false, 50 * 1024 * 1024, false], [false, 50 * 1024 * 1024, true], [false, 50 * 1024 * 1024, true]]);
    expect(asked.every((a) => (a.opts.waitMs ?? 0) > 0 && (a.opts.waitMs ?? 0) <= 120_000)).toBe(true);
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    // Card f3: the click addresses the set the count read, by the same code's mark.
    expect(users[8]).toContain(`Run this code: ${S.fileMark(1)}`);
    expect(users[8]).toContain(`find the control labelled "ob-file-1" with find and click it by its ref with computer left_click, once: ${SITE_DRIVERS[SITE].fileDownload}.`);
    expect(users[8]).toContain("never answer a prompt or dialog that appears");
    expect(users[10]).toContain(`Run this code: ${S.fileMark(3)}`);
    // Card wk1c: the mark taken off by our code straight after its click, each take-off counted.
    expect(users[8]).toContain(`Then, at once, run this code: ${S.unmark("ob-file-1")}`);
    const timings = h.store.seatTurns()[0]!.timings;
    expect(timings).toMatchObject({ downloads: 3, documents: 1, fileTaken: 2, missHeld: 1, unmarked: 2, unmarkMissed: 1 });
    // The record holds counts only: no bytes, no name of the site's.
    expect(JSON.stringify(h.store.seatTurns()[0])).not.toContain(CSV.toString("base64").slice(0, 12));
  });

  it("answers with the files' count and no artifact when the folder may not be used, and tries no click (card f2)", async () => {
    let called = 0;
    const good = goodScript({ media: { lines: [...js(S.mediaCode, { seat: "media", images: 0, downloads: 2, documents: 0 })] } });
    const h = harness({ script: good, downloads: async () => (called++, { missed: "none" as const }), downloadsReady: () => false });
    // Card f3: each listed, `folder`, so `notTaken` names every one that did not come.
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true, response: { media: { images: 0, downloads: 2, documents: 0, notTaken: [{ of: "file", n: 1, reason: "folder" }, { of: "file", n: 2, reason: "folder" }] }, artifacts: [] } });
    expect(called).toBe(0);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ missFolder: 2 });
  });

  it("answers a reply that is only a file, its text empty, even when the file did not come (card f2)", async () => {
    const good = goodScript({
      poll1: settled(IMAGE_REPLY),
      poll2: settled(IMAGE_REPLY),
      four: { lines: [...js(S.reply(0), { seat: "reply", offset: 0, len: IMAGE_REPLY.length, part: IMAGE_REPLY })] },
      media: { lines: [...js(S.mediaCode, { seat: "media", images: 0, downloads: 1, documents: 0 })] },
    });
    const clickFile = { lines: [...js(S.fileMark(1), { seat: "mark", ok: true, n: 1 }), ...step("find", { query: "ob-file-1", tabId: 1 }, 'ref_11 button "Download ob-file-1"' + tabs(HOME)), ...step("computer", { action: "left_click", ref: "ref_11", tabId: 1 }, "Clicked" + tabs(HOME))] };
    const h = harness({ script: [...good.slice(0, 8), clickFile, good[8]!], downloads: async () => ({ missed: "partial" as const }) });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true, response: { text: "", media: { downloads: 1, notTaken: [{ of: "file", n: 1, reason: "partial" }] }, artifacts: [] } });
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ fileTaken: 0, missPartial: 1 });
  });

  // Card f3: googlong's envelope carries no bytes; its turns click and copy nothing, and say so for each item.
  it("takes nothing for a caller whose answer carries no bytes: no click, no copy; each picture and file listed caller (card f3)", async () => {
    const good = goodScript({
      poll1: settled(IMAGE_REPLY),
      poll2: settled(IMAGE_REPLY),
      four: { lines: [...js(S.reply(0), { seat: "reply", offset: 0, len: IMAGE_REPLY.length, part: IMAGE_REPLY })] },
      media: { lines: [...js(S.mediaCode, { seat: "media", images: 2, downloads: 1, documents: 0 })] },
    });
    let called = 0;
    let looked = 0;
    const h = harness({ script: good, readImage: async () => (looked++, null), downloads: async () => (called++, { missed: "none" as const }) });
    expect(await h.runner.turn(ask({ takesNothing: true }))).toMatchObject({
      ok: true,
      response: { text: "", media: { images: 2, downloads: 1, notTaken: [{ of: "image", n: 1, reason: "caller" }, { of: "image", n: 2, reason: "caller" }, { of: "file", n: 1, reason: "caller" }] }, artifacts: [] },
    });
    expect([called, looked]).toEqual([0, 0]);
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.some((c) => /download control|Copy image/.test(c))).toBe(false);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ missCaller: 3 });
  });

  it("answers within its limit, with no file, when the download folder's call never returns (plan f41863a)", async () => {
    const hang = join(dir, "hang.mjs");
    writeFileSync(hang, "setInterval(() => {}, 1000);");
    const good = goodScript({
      poll1: settled(IMAGE_REPLY),
      poll2: settled(IMAGE_REPLY),
      four: { lines: [...js(S.reply(0), { seat: "reply", offset: 0, len: IMAGE_REPLY.length, part: IMAGE_REPLY })] },
      media: { lines: [...js(S.mediaCode, { seat: "media", images: 1, downloads: 0 })] },
    });
    const clickDownload = { lines: [...step("find", { query: "download control of image 1", tabId: 1 }, 'ref_7 button "Download"' + tabs(HOME)), ...step("computer", { action: "left_click", ref: "ref_7", tabId: 1 }, "Clicked" + tabs(HOME))] };
    const notes: unknown[] = [];
    const call = (op: string, args: Record<string, unknown>) => folderCall(op, args, { timeoutMs: 200, script: hang });
    const h = harness({ script: [...good.slice(0, 8), clickDownload, good[8]!], downloads: (since, o) => takeFile({ dir: join(dir, "nowhere"), call, note: (what, detail) => notes.push([what, detail]) }, since, o) });
    const started = Date.now();
    const answer = await h.runner.turn(ask());
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(answer).toMatchObject({ ok: true, response: { media: { images: 1, downloads: 0 }, artifacts: [] } });
    expect(notes).toHaveLength(1);
  });

  // a1-2 (plan 94d0331): gemini's image shows "Copy image" on hover; its PNG reached the pasteboard after a short wait.
  const clickCopyImage = { lines: [...step("find", { query: "image 1 of the last reply", tabId: 1 }, 'ref_6 img "Generated image"' + tabs(HOME)), ...step("computer", { action: "hover", ref: "ref_6", tabId: 1 }, "Hovered" + tabs(HOME)), ...step("find", { query: "Copy image", tabId: 1 }, 'ref_9 button "Copy image"' + tabs(HOME)), ...step("computer", { action: "left_click", ref: "ref_9", tabId: 1 }, "Clicked" + tabs(HOME))] };
  const imageTurn0 = {
    poll1: settled(IMAGE_REPLY),
    poll2: settled(IMAGE_REPLY),
    four: { lines: [...js(S.reply(0), { seat: "reply", offset: 0, len: IMAGE_REPLY.length, part: IMAGE_REPLY })] },
    media: { lines: [...js(S.mediaCode, { seat: "media", images: 1, downloads: 0 })] },
  };
  const imageTurn = () => goodScript(imageTurn0);

  it("takes an image by its own Copy image control where the site shows one: the pasteboard cleared before, waited for, cleared after; no folder touched (card a1-2)", async () => {
    const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);
    const good = imageTurn();
    let looks = 0;
    let downloaded = 0;
    const h = harness({
      script: [...good.slice(0, 8), clickCopyImage, good[8]!],
      // Not there on the first look, as measured.
      readImage: async () => (++looks < 2 ? null : { mime: "image/png", ext: "png", bytes: PNG.length, sha256: "cd".repeat(32), data: PNG }),
      downloads: async () => (downloaded++, { missed: "none" as const }),
    });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: true, response: { text: "", media: { images: 1, downloads: 0 }, artifacts: [{ kind: "image", mime: "image/png", bytes: PNG.length, sha256: "cd".repeat(32), name: "image-1.png" }] } });
    expect(answer.ok && !("status" in answer) && answer.files).toEqual([{ name: "image-1.png", mime: "image/png", data: PNG }]);
    expect(looks).toBe(2);
    expect(downloaded).toBe(0);
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users[8]).toContain(`Hover image 1 of the last reply, counting from the top, then click ${SITE_DRIVERS[SITE].copyImage!.control} once, with one real click.`);
    expect(users.some((c) => c.startsWith("Click the download control"))).toBe(false);
    // Cleared before the click (both looks after it), and once more after the read.
    const before = h.reads[0]!;
    expect(h.reads).toEqual([before, before]);
    expect(h.cleared()).toBeGreaterThan(before);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ files: 1 });
    expect(JSON.stringify(h.store.seatTurns()[0])).not.toContain(PNG.toString("base64").slice(0, 12));
  });

  it("answers with no file when the copy put no image on the pasteboard, within its wait, and does not fall back to the folder (card a1-2)", async () => {
    const good = imageTurn();
    let downloaded = 0;
    const h = harness({ script: [...good.slice(0, 8), clickCopyImage, good[8]!], readImage: async () => null, downloads: async () => (downloaded++, { missed: "none" as const }) });
    const started = Date.now();
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true, response: { media: { images: 1, downloads: 0 }, artifacts: [] } });
    expect(Date.now() - started).toBeLessThan(8_000);
    expect(h.reads.length).toBeGreaterThanOrEqual(2);
    expect(downloaded).toBe(0);
  });

  it("asks for the Copy image only in the kinds of chat the mode's table brings a picture back from (plan efe474b)", async () => {
    // gemini's chat: measured in a temporary chat only, so an ordinary chat's image is not copied.
    const one = { lines: [...opening(), ...found("Flash-Lite", false), ...click(), ...found("Flash-Lite", false), ...click(), ...click(), ...found("Flash", false)] };
    const good = goodScript({ ...imageTurn0, one, two: { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...js(S.box, boxOf(TEXT)), ...found("Flash", false)] } });
    let looks = 0;
    const h = harness({ script: good, readImage: async () => (looks++, null) });
    expect(await h.runner.turn(ask({ chat: "ordinary" }))).toMatchObject({ ok: true, response: { by: { chat: "ordinary" }, media: { images: 1, downloads: 0 }, artifacts: [] } });
    expect(looks).toBe(0);
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.some((c) => c.startsWith("Hover image"))).toBe(false);
    // chatgpt.com: the reply's row, an ordinary chat only, chat and work alike; never a hover.
    const chatgpt = SITE_DRIVERS["chatgpt.com"];
    expect(copiesImages(chatgpt, "chat", true)).toBe(true);
    expect(copiesImages(chatgpt, "work", true)).toBe(true);
    expect(copiesImages(chatgpt, "chat", false)).toBe(false);
    expect(copiesImages(chatgpt, "codex", true)).toBe(false);
    expect(copiesImages(SITE_DRIVERS[SITE], "chat", false)).toBe(true);
    expect(copiesImages(SITE_DRIVERS["claude.ai"], "chat", true)).toBe(false);
    expect(copyImageAsk(chatgpt, 2)).toBe('Click the Copy image control of image 2 of the last reply, counting from the top, once, with one real click: the icon labelled "Copy image" in the row of actions under the last reply. Find it with find, then click it by its ref with computer left_click. Nothing else.');
    expect(copyImageAsk(SITE_DRIVERS[SITE], 1)).toMatch(/^Hover image 1 of the last reply/);
  });

  // Card w1: a reply that is only a picture, with no reply element (chatgpt.com's ordinary Work page, 10:21Z): finished on
  // two polls with whole pictures after the last reply and no stop control, answered with text "" and its media.
  it("finishes a reply that is only a picture with no reply element, and answers it", async () => {
    const bare = { lines: [...js(S.done, { seat: "done", stop: false, send: true, streaming: null, replies: 0, pics: 1 }), ...js(S.replySum, { seat: "reply_sum", len: 0, fnv: fnv1a("") })] };
    const good = goodScript({ poll1: bare, poll2: bare, media: { lines: [...js(S.mediaCode, { seat: "media", images: 1, downloads: 0 })] } });
    // No slice to read for an empty reply: the read message is not asked.
    const h = harness({ script: [...good.slice(0, 6), ...good.slice(7)] });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: true, response: { text: "", media: { images: 1, downloads: 0 } } });
    expect(answer.trace.map((t) => t.status)).toEqual(["opened", "selected", "sent", "generating", "finished"]);
    // While the stop control shows, pictures are not a finish.
    const busy = { lines: [...js(S.done, { seat: "done", stop: true, send: false, streaming: null, replies: 0, pics: 1 }), ...js(S.replySum, { seat: "reply_sum", len: 0, fnv: fnv1a("") })] };
    const h2 = harness({ script: [...good.slice(0, 4), busy, busy, bare, bare, ...good.slice(7)] });
    expect(await h2.runner.turn(ask())).toMatchObject({ ok: true, response: { text: "" } });
    expect(h2.store.seatTurns()[0]!.timings).toMatchObject({ polls: 4, finishedSaid: 2 });
  });

  it("does not try the download step at all while the daemon's folder probe reads blocked or refused (plan 94d0331)", async () => {
    const good = goodScript({
      poll1: settled(IMAGE_REPLY),
      poll2: settled(IMAGE_REPLY),
      four: { lines: [...js(S.reply(0), { seat: "reply", offset: 0, len: IMAGE_REPLY.length, part: IMAGE_REPLY })] },
      media: { lines: [...js(S.mediaCode, { seat: "media", images: 1, downloads: 0 })] },
    });
    let called = 0;
    const h = harness({ script: good, downloads: async () => (called++, { missed: "none" as const }), downloadsReady: () => false });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true, response: { media: { images: 1, downloads: 0, notTaken: [{ of: "image", n: 1, reason: "folder" }] }, artifacts: [] } });
    expect(called).toBe(0);
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.some((c) => c.startsWith("Click the download control"))).toBe(false);
  });

  it("refuses before the input a named tool that did not show as on after one click", async () => {
    const good = goodScript({ tools: toolsRead(off) });
    const h = harness({ catalog: TOOLED, script: [good[0]!, good[1]!, turnedOn(off), { lines: [...click(), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] }] });
    expect(await h.runner.turn(ask({ tools: ["Create image"] }))).toMatchObject({ ok: false, error: "unavailable", kind: "tools", detail: 'gemini.google.com\'s "Create image" did not show as on after one click, so a tool was not turned on; nothing was typed' });
    expect(h.pasted).toEqual([]);
  });

  it("clicks a named tool off once in the new chat when it shows on there, and raises the row when it stays on", async () => {
    const good = goodScript({ tools: toolsRead(off), five: closeOpen });
    const h = harness({ catalog: TOOLED, script: [good[0]!, good[1]!, turnedOn(on), ...good.slice(2), closeRead(on), closeRead(on)] });
    expect(await h.runner.turn(ask({ tools: ["Create image"] }))).toMatchObject({ ok: true });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.some((c) => c.includes('click its entry "Create image" once, to turn it off'))).toBe(true);
    expect(h.restores).toContainEqual([SITE, { found: "no tool turned on", left: "image still on in a new chat" }]);
  });

  it("takes a request that names the search tool as accepting search, on a mode that searches on its own", async () => {
    const SEARCHING = { ...CATALOG, modes: CATALOG.modes.map((m) => (m.id === "chat" ? { ...m, tools: [{ label: "Web search", kind: "tool", does: "search" }] } : m)) } as SeatCatalog;
    // Without naming it and without the flag: refused before anything opens.
    expect(await harness({ catalog: SEARCHING }).runner.turn(ask({ acceptSiteSearch: undefined }))).toMatchObject({ ok: false, turnId: null, kind: "tools" });
    // Named, no flag: the refusal for search does not apply (the turn goes on to its tools read).
    const named = await harness({ catalog: SEARCHING, script: [goodScript()[0]!, { lines: [...click(), ...key("Escape")] }, { lines: [...click(), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] }] }).runner.turn(ask({ acceptSiteSearch: undefined, tools: ["Web search"] }));
    expect(named.ok ? "" : named.detail).not.toContain("searches the web on its own");
  });
});

describe("an error's kind and the owner's sentence (card e1; contract 1ab40f2)", () => {
  // Every runner sentence a multi-cause code is given, with the kind it reads as.
  const CASES: [SeatError, string, string | null][] = [
    ["unavailable", "the owner's Chrome is not open, or not connected", "chrome_closed"],
    ["unavailable", "seats is not configured", "not_configured"],
    ["unavailable", "browse is not configured", "not_configured"],
    ["unavailable", "gemini.google.com has no catalog yet; read it first (POST /api/seats/read)", "not_in_catalog"],
    ["unavailable", '"Most complex work" is locked on the owner\'s plan', "locked"],
    ["unavailable", '"Nope" is not in gemini.google.com\'s chat mode', "not_in_catalog"],
    ["unavailable", 'gemini.google.com has no mode "x" (it has chat, task)', "not_in_catalog"],
    ["unavailable", "gemini.google.com's task mode runs long; long harnesses are not in the first cut", "long"],
    ["unavailable", "chatgpt.com's work mode is not offered in a temporary chat, and a turn runs in one", "not_temporary"],
    ["unavailable", "the input is 70000 characters, over the 59800 that chatgpt.com's chat mode takes", "too_large"],
    ["unavailable", "an input with line breaks needs the pasteboard helper, which is not built: typing a line break would send it", "no_pasteboard"],
    ["unavailable", "tools are not in the first cut", "tools"],
    ["unavailable", "gemini.google.com's chat mode searches the web on its own and cannot turn it off for a turn; a request that accepts this says acceptSiteSearch", "tools"],
    ["unavailable", "A request cannot turn off the tools on by default (browser) in claude.ai's chat mode; trying again will not help until the owner turns them off.", "tools"],
    ["unavailable", "claude.ai's tools menu could not be read whole, so whether a tool is on is not known; nothing was typed", "tools"],
    ["unavailable", "gemini.google.com's chat mode is not drivable at its last reading (x): no prompt box; read it again", "not_drivable"],
    ["unavailable", "no send control appeared once the input was in; nothing was sent", "not_drivable"],
    ["rate_limited", "a seat turn is already running", "busy"],
    ["rate_limited", "a make is using the browser", "busy"],
    ["rate_limited", "the day's seat budget is spent", "budget"],
    ["rate_limited", "claude.ai showed a usage limit", "site"],
    ["timeout", "the deadline leaves 30 s; an input of 10 characters needs at least 120 s", "deadline"],
    ["timeout", "the reply had not finished after 80 polls", "reply"],
    ["timeout", "the reply had not finished by the deadline", "reply"],
    ["timeout", "no answer by the deadline", "no_answer"],
    ["site_error", "gemini.google.com showed its error where the reply goes; nothing was answered", "page"],
    ["failed", "snippet: javascript_tool ran code that is not one of the runner's snippets (21 characters)", "snippet"],
    ["failed", "the turn used its steps; the reserve went to putting the page back", "steps"],
    ["failed", "host: navigate to example.com/, outside the hosts given", "violation"],
    ["failed", "the CLI ended during the turn", "cli_exit"],
    ["failed", "the page was read 1 time(s) in phase 1, not 3", "page_read"],
    ["failed", "the temporary chat did not show as on", "temporary"],
    ["failed", "the pasteboard helper did not set the piece", "pasteboard"],
    ["failed", "the reply could not be read whole (its slices did not match its length and checksum)", "read"],
    ["failed", "the reply was empty", "empty"],
    ["failed", "claude.ai showed a dialog the turn may not accept", "dialog"],
    ["failed", "the runner broke: x", "runner"],
    ["input_mismatch", "piece 2 did not go in whole (10 of 20 characters in the box)", "piece"],
    ["input_mismatch", "the box did not hold the input (10 of 10 characters, another checksum)", "box"],
    ["sent_before_gate", "a send key before the gate: Return", "key"],
    ["sent_before_gate", "the page changed as if the message was sent before the gate", "page_changed"],
    ["selection_not_shown", "the model button does not show the selection (Flash)", null],
    ["auth_required", "claude.ai asked to sign in", null],
    ["cancelled", "the request was cancelled or expired; the turn stopped there", null],
  ];
  it("reads each runner sentence as its kind, and none for a code with one cause", () => {
    for (const [error, detail, kind] of CASES) expect([error, detail, seatErrorKind(error, detail)]).toEqual([error, detail, kind]);
    // Every kind the list holds for unavailable is the catalog's own (c3, c6), or one this card adds.
    const kinds = new Set(SEAT_ERROR_KINDS.unavailable!.map(([, k]) => k));
    for (const k of UNAVAILABLE_KINDS) expect(kinds.has(k)).toBe(true);
  });

  it("says the site, the runner's words and whether trying again can help", () => {
    expect(operatorMessage("claude.ai", "unavailable", "chrome_closed", "the owner's Chrome is not open, or not connected")).toBe("claude.ai: the owner's Chrome is not open, or not connected. Trying again once the owner's Chrome is running can help.");
    expect(operatorMessage("gemini.google.com", "site_error", "page", "gemini.google.com showed its error where the reply goes; nothing was answered")).toBe("gemini.google.com showed its error where the reply goes; nothing was answered. Trying again can help.");
    // Words that already say it are not said twice.
    expect(operatorMessage("claude.ai", "unavailable", "tools", "A request cannot turn off the tools on by default (browser) in claude.ai's chat mode; trying again will not help until the owner turns them off.")).toBe("A request cannot turn off the tools on by default (browser) in claude.ai's chat mode; trying again will not help until the owner turns them off.");
  });

  it("marks retry exactly where trying again can help and nothing was typed or sent (plan ac7c646)", async () => {
    // A long harness: unavailable, never retry.
    const h = harness();
    expect(await h.runner.turn(ask({ mode: "task" }))).not.toHaveProperty("retry");
    // A turn already running: busy, trying again in a few minutes can help, nothing typed.
    const busy = harness({ script: [{ hold: true, lines: [...opening()] }] });
    const first = busy.runner.turn(ask());
    await new Promise((done) => setTimeout(done, 50));
    expect(await busy.runner.turn(ask())).toMatchObject({ ok: false, error: "rate_limited", kind: "busy", retry: true });
    void first.catch(() => undefined);
    // Card p2 (plan cc81504): the input placed and the box not holding it, nothing sent: retried once in a fresh session,
    // and `retry` where the sentence says trying again can help.
    const bad = goodScript({ two: { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...js(S.box, { ...boxOf(TEXT), fnv: 12345 }), ...found("Flash", true)] } });
    const placed = harness({ script: { sessions: [[bad[0]!, bad[1]!, bad[2]!, bad[8]!], [bad[0]!, bad[1]!, bad[2]!, bad[8]!]] } });
    const mismatch = await placed.runner.turn(ask());
    // Card p1 (plan aabcbf3): the same two counts on the fresh try are the input's, not chance: no retry.
    expect(mismatch).toMatchObject({ ok: false, error: "input_mismatch", kind: "changed" });
    expect(mismatch).not.toHaveProperty("retry");
    expect(mismatch.ok ? "" : mismatch.message).toMatch(/the same on a fresh try, so the input holds characters gemini\.google\.com's box changes\. Trying again will not help\.$/);
    expect(mismatch).not.toHaveProperty("placed");
    expect(placed.events.filter((e) => e.type === "seat.retried")).toHaveLength(1);
    expect(placed.events.find((e) => e.type === "seat.retried")!.msg).toContain("nothing was sent, so the turn runs once more in a fresh session");
  });

  // Plan 3fceb4c: the gate decides by its form; the answer's input keeps the message as the page held it, and says
  // `reformatted` where the site turned markdown into formatting (gemini's "1. " list, 3,225 of 3,228).
  it("passes a box the site reformatted, answering input in its contract form with reformatted: true", async () => {
    const shown = { ...boxOf(TEXT), clen: canon(TEXT).length - 3, cfnv: 12345 };
    const h = harness({ script: goodScript({ two: { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...js(S.box, shown), ...found("Flash", true)] } }) });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: true, input: { chars: canon(TEXT).length, fnv: fnv1a(canon(TEXT)), reformatted: true } });
    expect(h.store.seatTurns()[0]).toMatchObject({ inputFnv: fnv1a(canon(TEXT)), gate: "passed" });
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ reformatted: 1 });
    // Held as sent: no `reformatted` at all.
    const plain = harness();
    const same = await plain.runner.turn(ask());
    expect(same.ok && !("status" in same) && same.input).not.toHaveProperty("reformatted");
  });

  // Card n4 (turn 201): 0 of 67 characters after two pastes, twice: a box we did not reach, not the input's characters.
  it("says a box that held nothing after both pastes is not the input's fault: kind box, no p1 words, no retry", async () => {
    const empty = { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...js(S.box, { ...boxOf(""), act: 0 }), ...found("Flash", true)] };
    const g = goodScript();
    const h = harness({ script: { sessions: [[g[0]!, g[1]!, empty, empty, g[8]!], [g[0]!, g[1]!, empty, empty, g[8]!]] } });
    const answer = await h.runner.turn(ask());
    const want = gateLength(TEXT);
    expect(answer).toMatchObject({ ok: false, error: "input_mismatch", kind: "box", detail: `the box did not hold the paste (0 of ${want} characters after two pastes); nothing was sent. The input is not at fault, and trying again will not help until onebrowser's paste reaches the box` });
    expect(answer).not.toHaveProperty("retry");
    expect(answer.ok ? "" : answer.message).not.toMatch(/box changes|Trying again can help/);
    expect(h.events.filter((e) => e.type === "seat.retried")).toHaveLength(1);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ boxFocus: 0 });
  });

  // Card G3 (turn 371, 15 December 2026): the box code found no element at all; said so by name, in the same kind.
  it("says by name that the page has no element for the box selector, where the box code found none, in the same kind and with no retry", async () => {
    const none = { lines: [...js(S.focus, { seat: "focus", ok: false }), ...key("cmd+v"), ...js(S.box, { ...boxOf(""), found: false, act: 0 }), ...found("Flash", true)] };
    const g = goodScript();
    const h = harness({ script: { sessions: [[g[0]!, g[1]!, none, none, g[8]!], [g[0]!, g[1]!, none, none, g[8]!]] } });
    const answer = await h.runner.turn(ask());
    const want = gateLength(TEXT);
    expect(answer).toMatchObject({ ok: false, error: "input_mismatch", kind: "box", detail: `the box did not hold the paste: the page has no element matching onebrowser's box selector (0 of ${want} characters, nothing was pasted); nothing was sent. The input is not at fault, and trying again will not help until onebrowser's box selector matches the page` });
    expect(answer).not.toHaveProperty("retry");
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ boxFocus: 0, boxFound: 0 });
  });

  it("keeps the old words for a box found and empty, and records boxFound 1 where the code said so (card G3)", async () => {
    const empty = { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...js(S.box, { ...boxOf(""), found: true, act: 0 }), ...found("Flash", true)] };
    const g = goodScript();
    const there = harness({ script: { sessions: [[g[0]!, g[1]!, empty, empty, g[8]!], [g[0]!, g[1]!, empty, empty, g[8]!]] } });
    const held = await there.runner.turn(ask());
    expect(held).toMatchObject({ ok: false, kind: "box", detail: expect.stringContaining("the box did not hold the paste (0 of") });
    expect(there.store.seatTurns()[0]!.timings).toMatchObject({ boxFound: 1 });
  });

  it("keeps retry when the fresh try's mismatch has other counts: chance, not the input (cards p1, p2)", async () => {
    const bad = (fnv: number, len?: number) => goodScript({ two: { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...js(S.box, { ...boxOf(TEXT), fnv, ...(len === undefined ? {} : { len }) }), ...found("Flash", true)] } });
    const one = bad(12345);
    const two = bad(54321, 3);
    const h = harness({ script: { sessions: [[one[0]!, one[1]!, one[2]!, one[8]!], [two[0]!, two[1]!, two[2]!, two[8]!]] } });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: false, error: "input_mismatch", kind: "piece", retry: true });
  });

  it("answers from the fresh session when the first box did not hold the input and nothing was sent (card p2)", async () => {
    const bad = goodScript({ two: { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...js(S.box, { ...boxOf(TEXT), fnv: 12345 }), ...found("Flash", true)] } });
    const once = harness({ script: { sessions: [[bad[0]!, bad[1]!, bad[2]!, bad[8]!], goodScript()] } });
    const answer = await once.runner.turn(ask());
    expect(answer.ok ? "ok" : `${answer.error}: ${answer.detail}`).toBe("ok");
    expect(once.store.seatTurns()[0]!.timings).toMatchObject({ retried: 1 });
  });

  it("refuses an input over the mode's published limit, the plain sum of the contents against it, both numbers said", async () => {
    const config = seatsSchema.parse({ limits: { "gemini.google.com": { input_chars: 30, modes: { chat: { input_chars: 40 } } } } });
    const h = harness({ config });
    const sum = INPUT.reduce((n, m) => n + m.content.length, 0);
    expect(sum).toBeGreaterThan(40);
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: false, turnId: null, error: "unavailable", kind: "too_large", detail: `the input is ${sum} characters, over the 40 that gemini.google.com's chat mode takes` });
    expect(answer.ok ? "" : answer.message).toBe(`The input is ${sum} characters, over the 40 that gemini.google.com's chat mode takes. A shorter input can help.`);
    expect(h.said()).toEqual([]);
    // Under it, the turn runs.
    const ok = harness({ config: seatsSchema.parse({ limits: { "gemini.google.com": { input_chars: sum } } }) });
    expect(await ok.runner.turn(ask())).toMatchObject({ ok: true });
  });

  it("refuses a mode not offered in a temporary chat (c6), from the site's table for a catalog stored before it", async () => {
    const CHATGPT_WORK = { site: "chatgpt.com", readAt: CATALOG.readAt, plan: "Pro", temporaryChat: { label: "Temporary chat" }, memory: null, modes: [{ id: "work", label: "Work", via: ["ChatGPT", "Work"], address: null, tools: [], effort: null, models: [{ label: "GPT-6 Sol", path: [], names: "GPT-6 Sol", openrouter: null, state: null }] }], levels: {} } as unknown as SeatCatalog;
    const h = harness({ site: "chatgpt.com", catalog: CHATGPT_WORK, check: { ...CHECK, modes: { work: { box: true, send: true, modelButton: true } } } });
    const answer = await h.runner.turn(ask({ site: "chatgpt.com", mode: "work", modelLabel: "GPT-6 Sol" }));
    expect(answer).toMatchObject({ ok: false, turnId: null, error: "unavailable", kind: "not_temporary" });
    expect(temporaryOffered("chatgpt.com", { id: "chat" } as never)).toBe(true);
  });
});

describe("a turn in a temporary chat where the site's picker differs (card SE3a)", () => {
  const CHATGPT_CHAT = { site: "chatgpt.com", readAt: CATALOG.readAt, plan: "Pro", temporaryChat: { label: "Temporary chat" }, memory: null, modes: [{ id: "chat", label: "ChatGPT", via: ["ChatGPT"], address: null, temporary: true, tools: [], effort: { label: "Thinking effort", kind: "effort", values: ["Instant", "Medium"], positions: null, notes: {} }, models: [{ label: "GPT-6", path: [], names: "GPT-6", openrouter: null, state: null }] }], levels: {} } as unknown as SeatCatalog;
  const config = seatsSchema.parse({ levels: { "chatgpt.com": { "1": { mode: "chat", model_label: "GPT-6", effort: "Instant" } } } }) as SeatsConfig;

  // This file runs chatgpt.com on its pre-G1 table (legacyChatgpt above), whose chat mode carries no mark: put the live table's mark on it for these two tests only.
  const marked = async (job: () => Promise<void>) => {
    const chatRule = SITE_RULES["chatgpt.com"].modes.find((m) => m.id === "chat") as { temporaryPickerDiffers?: true };
    chatRule.temporaryPickerDiffers = true;
    try {
      await job();
    } finally {
      delete chatRule.temporaryPickerDiffers;
    }
  };
  it("S1: a level, a model label and an effort with a label are each refused before anything is opened (no browse run, no turn id): not_in_catalog, sent false, the words saying an ordinary chat offers it", async () => {
    await marked(async () => {
      for (const named of [{ modelLabel: undefined, level: 1 }, { modelLabel: "GPT-6" }, { modelLabel: "GPT-6", effort: "Instant" }] as const) {
        const h = harness({ site: "chatgpt.com", catalog: CHATGPT_CHAT, config });
        const answer = await h.runner.turn(ask({ site: "chatgpt.com", ...named }));
        expect(answer, JSON.stringify(named)).toMatchObject({ ok: false, turnId: null, error: "unavailable", kind: "not_in_catalog", sent: false });
        expect((answer as { detail: string }).detail).toMatch(/ in a temporary chat, whose model picker is its own and has not been read; an ordinary chat \(chat: "ordinary"\) offers it$/);
        expect(h.said()).toHaveLength(0);
        expect(h.spawned).toHaveLength(0);
      }
    });
  });

  it("S2: the same request in an ordinary chat is not refused for this (it goes past the resolver, to the page); gemini's temporary chat is never refused for it", async () => {
    await marked(async () => {
      const h = harness({ site: "chatgpt.com", catalog: CHATGPT_CHAT, config });
      const answer = await h.runner.turn(ask({ site: "chatgpt.com", modelLabel: "GPT-6", chat: "ordinary" }));
      expect((answer as { detail?: string }).detail ?? "").not.toMatch(/model picker is its own/);
      const g = harness();
      expect(await g.runner.turn(ask({ modelLabel: "All-around help" }))).toMatchObject({ ok: true });
    });
  });
});

describe("gemini's memory and the turn's own chat (card g1, plan 5a9118f)", () => {
  it("counts the turn's chat as put back when it differs only by the effort word the turn set", () => {
    expect(turnChatRestored("Argon Medium", "Argon", "Medium")).toBe(true);
    expect(turnChatRestored("Argon", "Argon", "Medium")).toBe(true);
    expect(turnChatRestored("Argon Medium", "Argon", null)).toBe(false);
    expect(turnChatRestored("Flash Medium", "Argon", "Medium")).toBe(false);
  });

  // Card G2 (15 December 2026, worker one's look at gemini's "+" menu): one list, eight checkbox rows, an icon's name before each label.
  const PLUS = [
    ["menuitem", null, "Upload files", ""], ["menuitem", null, "Add from Drive", "Sheets, Docs, Slides"], ["menuitem", null, "More uploads", ""],
    ["menuitemcheckbox", "false", "Search Google", ""], ["menuitemcheckbox", "false", "Create images", ""], ["menuitemcheckbox", "false", "Create videos", ""],
    ["menuitemcheckbox", "false", "Create music", ""], ["menuitemcheckbox", "false", "Canvas", ""], ["menuitemcheckbox", "false", "Deep research", ""],
    ["menuitemcheckbox", "false", "Guided learning", ""], ["menuitemcheckbox", "false", "Personal Intelligence", "Labs"],
  ];

  it("reads gemini's one-list \"+\" menu in one run, \"More tools\" to be opened only where the code lists it, and passes with every tool off", async () => {
    const h = harness({ script: goodScript({ tools: toolsRead(PLUS) }) });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: true, response: { by: { tools: ["search"] } } });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    // Card MT1: said as a condition on what the code read, never as a step; the one list is read in one run.
    expect(users[1]).toContain('If that code\'s answer lists an entry "More tools", open that entry (a submenu) and, with it open, run the same code again; if it lists none, open nothing more.');
    expect(users[1]).not.toContain("Then open its");
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ toolsMore: -1, toolsRowsAll: 0b11111111 });
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ searchToolOn: 0, toolsRowsKnown: 8, toolsRowsSeen: 0b11111111 });
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ toolsRun1: 11, toolsRoleItem: 3, toolsRoleCheckbox: 8, toolsRoleRadio: 0, toolsRoleOther: 0 });
    expect((h.store.seatTurns()[0]!.timings as Record<string, unknown>)["toolsRun2"]).toBeUndefined();
  });

  // Card G2b (ruled 15 December 2026): "Personal Intelligence" is tolerated as claude.ai's Plaid is (card C3).
  const withOn = (...labels: string[]) => PLUS.map((row) => (labels.includes(row[2] as string) ? [row[0], "true", row[2], row[3]] : row));

  it("proceeds with \"Personal Intelligence\" on, naming it in by.tools as an `other` tool, and clicks nothing on it", async () => {
    for (const step of ["respond", "grade", "synthesize"] as const) {
      const h = harness({ script: goodScript({ tools: toolsRead(withOn("Personal Intelligence")) }) });
      const answer = await h.runner.turn(ask(step === "respond" ? {} : { step }));
      expect(answer).toMatchObject({ ok: true, response: { by: { tools: ["search", "other"] } } });
      expect(answer.trace.map((t) => t.status)).not.toContain("switched_off");
      expect(h.store.seatSwitchMarks()).toEqual([]);
    }
  });

  it("refuses by the other row's name where Canvas is on beside it, and the attention row and the event leave Personal Intelligence out", async () => {
    const h = harness({ script: [goodScript()[0]!, toolsRead(withOn("Personal Intelligence", "Canvas")), { lines: [...click(), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] }] });
    const answer = await h.runner.turn(ask());
    await idle(h.runner);
    expect(answer).toMatchObject({ ok: false, error: "unavailable", kind: "tools", sent: false });
    expect(h.pasted).toEqual([]);
    expect(h.toolNotes.at(-1)).toEqual([SITE, ["Canvas"], "temporary"]);
    expect(h.events.find((e) => e.type === "seat.failed")!.msg).toContain('; on and not tolerated: "Canvas"');
    expect(JSON.stringify(answer)).not.toContain("Personal Intelligence");
    // Another `other` row on (Guided learning) refuses by its own name, never by Personal Intelligence's.
    const guided = harness({ script: [goodScript()[0]!, toolsRead(withOn("Personal Intelligence", "Guided learning")), { lines: [...click(), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] }] });
    expect(await guided.runner.turn(ask())).toMatchObject({ ok: false, kind: "tools", sent: false });
    expect(guided.toolNotes.at(-1)).toEqual([SITE, ["Guided learning"], "temporary"]);
  });

  it("matches the label exactly, and the row's second line (\"Labs\") is no part of it", () => {
    const d = SITE_DRIVERS[SITE];
    expect(isTolerated(d, "Personal Intelligence")).toBe(true);
    for (const other of ["personal intelligence", "Personal Intelligence Labs", "Personal", "Memory"]) expect(isTolerated(d, other)).toBe(false);
    expect(refusingKinds(SITE, { kinds: ["other"], labels: ["Personal Intelligence"] })).toEqual([]);
    expect(refusingKinds(SITE, { kinds: ["other", "canvas"], labels: ["Personal Intelligence", "Canvas"] })).toEqual(["canvas"]);
    const read = (...rows: [string, string][]) => [{ steady: true, items: [["menuitem", null, "Upload files", ""], ["menuitemcheckbox", "false", "Canvas", ""], ["menuitemcheckbox", "false", "Guided learning", ""], ...rows.map(([label, state]) => ["menuitemcheckbox", state, label, "Labs"])] }] as never;
    expect(codedToolsOn(SITE, read(["Personal Intelligence", "true"]), true)).toEqual([]);
    expect(codedToolsOn(SITE, read(["Personal Intelligence", "true"], ["Guided learning", "true"]), true)).toEqual(["other"]);
  });

  it("is not whole where the list stopped before Guided learning (turn 371 read 9 of 11 and passed on Canvas), and says which row it lacked", async () => {
    const h = harness({ script: [goodScript()[0]!, toolsRead(PLUS.slice(0, 9)), { lines: [...click(), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] }] });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: false, error: "unavailable", kind: "tools" });
    expect(!answer.ok && answer.detail).toContain("the menu code ran 1 time(s) and read 9 item(s) (9 by run); the list held no Guided learning row");
    expect(h.pasted).toEqual([]);
  });

  it("records which of the list's known rows the first run saw as a mask, counts only: a chat that hides two shows two bits missing (card G4)", async () => {
    const hidden = PLUS.filter((row) => row[2] !== "Create music" && row[2] !== "Personal Intelligence");
    const h = harness({ script: goodScript({ tools: toolsRead(hidden) }) });
    await h.runner.turn(ask());
    const t = h.store.seatTurns()[0]!.timings as Record<string, number>;
    expect(t["toolsRowsKnown"]).toBe(8);
    expect(t["toolsRowsSeen"]).toBe(119);
    expect(JSON.stringify(h.store.seatTurns()[0]!.timings)).not.toMatch(/Create music|Personal/);
  });

  it("records whether the search tool reads on (1), off (0) or has no row (-1): counts only (card G3)", async () => {
    const on = PLUS.map((row) => (row[2] === "Search Google" ? ["menuitemcheckbox", "true", "Search Google", ""] : row));
    const yes = harness({ script: goodScript({ tools: toolsRead(on) }) });
    await yes.runner.turn(ask());
    expect(yes.store.seatTurns()[0]!.timings).toMatchObject({ searchToolOn: 1 });
    const gone = harness({ script: goodScript({ tools: toolsRead(PLUS.filter((row) => row[2] !== "Search Google")) }) });
    await gone.runner.turn(ask());
    expect(gone.store.seatTurns()[0]!.timings).toMatchObject({ searchToolOn: -1 });
  });

  it("takes a named \"Search Google\" as the search tool, which is never a refusal", async () => {
    expect(SITE_RULES[SITE].tools["Search Google"]).toEqual({ kind: "tool", does: "search" });
    expect(toolKindOf(SITE_DRIVERS[SITE], "Search Google")).toBe("search");
    const on = PLUS.map((row) => (row[2] === "Search Google" ? ["menuitemcheckbox", "true", "Search Google", ""] : row));
    const h = harness({ script: goodScript({ tools: toolsRead(on) }) });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true, response: { by: { tools: ["search"] } } });
  });
});

// Card MT1 (27 December 2026): gemini shows one of two "+" menus, and which changes from one visit to the next. The counts are the daemon's records'.
describe("gemini's two \"+\" menus (card MT1)", () => {
  type Row = [string, string | null, string, string];
  const box = (label: string, on: readonly string[], more = ""): Row => ["menuitemcheckbox", on.includes(label) ? "true" : "false", label, more];
  const UPLOADS: Row[] = [["menuitem", null, "Upload files", ""], ["menuitem", null, "Add from Drive", ""], ["menuitem", null, "More uploads", ""]];
  const FIVE = ["Search Google", "Create images", "Create videos", "Create music", "Canvas"];
  const TEMPORARY = ["Guided learning"];
  const ORDINARY = ["Deep research", "Guided learning", "Personal Intelligence"];
  /** The flat menu: every row on it. */
  const flat = (inside: string[], ...on: string[]): Row[] => [...UPLOADS, ...[...FIVE, ...inside].map((l) => box(l, on))];
  /** The menu with "More tools": its top, and what the code reads with the submenu open beside it. */
  const top = (...on: string[]): Row[] => [...UPLOADS, ...FIVE.map((l) => box(l, on)), ["menuitem", null, "More tools", ""]];
  const open = (inside: string[], ...on: string[]): Row[] => [...top(...on), ...inside.map((l) => box(l, on))];
  const menu = (items: Row[]) => js(S.menuCode, { seat: "menu", steady: true, items });
  const reads = (...runs: Row[][]) => ({ lines: [...runs.flatMap((items) => [...click(), ...menu(items)]), ...key("Escape")] });
  const clicked = (...runs: Row[][]) => ({ lines: [...click(), ...click(), ...reads(...runs).lines] });
  const closed = { lines: [...click(), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
  const closeOpen = { lines: [...click(), ...found("Flash-Lite", false)] };
  const tabsClosed = { lines: step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.") };
  const users = (h: ReturnType<typeof harness>) => h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
  const timings = (h: ReturnType<typeof harness>) => h.store.seatTurns()[0]!.timings as Record<string, number>;
  const OPEN = SITE_DRIVERS[SITE].tools.open;
  const NAMED: SeatCatalog = { ...CATALOG, modes: CATALOG.modes.map((m) => (m.id === "chat" ? { ...m, tools: [{ label: "Create videos", kind: "tool", does: "video" }, { label: "Guided learning", kind: "tool", does: "other" }] } : m)) } as SeatCatalog;

  it("takes a turn through either menu with every tool off, and its counts tell the two apart", async () => {
    const a = harness({ script: goodScript({ tools: reads(flat(TEMPORARY)) }) });
    expect(await a.runner.turn(ask())).toMatchObject({ ok: true, response: { by: { tools: ["search"] } } });
    expect(timings(a)).toMatchObject({ toolsRun1: 9, toolsRoleItem: 3, toolsRoleCheckbox: 6, toolsRowsSeen: 95, toolsRowsAll: 95, toolsMore: -1 });
    expect(timings(a)).not.toHaveProperty("toolsRun2");
    const said = users(a);
    const b = harness({ script: goodScript({ tools: reads(top(), open(TEMPORARY)) }) });
    expect(await b.runner.turn(ask())).toMatchObject({ ok: true, response: { by: { tools: ["search"] } } });
    expect(timings(b)).toMatchObject({ toolsRun1: 9, toolsRun2: 10, toolsRoleItem: 4, toolsRoleCheckbox: 5, toolsRowsSeen: 31, toolsRowsAll: 95, toolsMore: 1 });
    // The same words for both: the page, not the runner, says which menu it is (one file holds both harnesses' messages).
    expect(users(b).slice(said.length)[1]).toBe(said[1]);
  });

  it("takes a run made with the submenu already open as whole", async () => {
    const h = harness({ script: goodScript({ tools: reads(open(TEMPORARY)) }) });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
    expect(timings(h)).toMatchObject({ toolsRowsSeen: 95, toolsMore: 1 });
  });

  it("refuses, nothing typed, where \"More tools\" stood and its list was not read, or held no Guided learning row", async () => {
    // Turn of 18:22Z, 27 December; the uploads' submenu opened in its place; and Guided learning on the top beside a list nobody opened.
    const uploads: Row[] = [...top(), ["menuitem", null, "Google Photos", ""], ["menuitem", null, "Notebooks", ""]];
    for (const runs of [[top()], [top(), uploads], [[box("Guided learning", []), ...top()]]]) {
      const h = harness({ script: [goodScript()[0]!, reads(...runs), closed] });
      const answer = await h.runner.turn(ask());
      expect(answer).toMatchObject({ ok: false, error: "unavailable", kind: "tools", sent: false });
      expect(!answer.ok && answer.detail).toContain('its "More tools" list was not seen');
      expect(timings(h)).toMatchObject({ toolsMore: 0 });
      expect(h.pasted).toEqual([]);
    }
    const short = harness({ script: [goodScript()[0]!, reads(top(), open(["Deep research"])), closed] });
    const answer = await short.runner.turn(ask());
    expect(answer).toMatchObject({ ok: false, kind: "tools", sent: false });
    expect(!answer.ok && answer.detail).toContain('its "More tools" list was open, but it held no Guided learning row');
  });

  it("judges a tool on in the submenu as one on the top: Personal Intelligence tolerated, any other refused by name", async () => {
    // The row's own role there was a switch until 14 December: read on either way.
    const asSwitch = open(ORDINARY, "Personal Intelligence").map((r): Row => (r[2] === "Personal Intelligence" ? ["switch", "true", r[2], ""] : r));
    for (const runs of [[flat(ORDINARY, "Personal Intelligence")], [top(), open(ORDINARY, "Personal Intelligence")], [top(), asSwitch]]) {
      const h = harness({ script: goodScript({ tools: reads(...runs) }) });
      expect(await h.runner.turn(ask())).toMatchObject({ ok: true, response: { by: { tools: ["search", "other"] } } });
      expect(h.toolNotes.flat(2)).not.toContain("Personal Intelligence");
    }
    for (const label of ["Deep research", "Guided learning"]) {
      for (const runs of [[flat(ORDINARY, "Personal Intelligence", label)], [top(), open(ORDINARY, "Personal Intelligence", label)]]) {
        const h = harness({ script: [goodScript()[0]!, reads(...runs), closed] });
        expect(await h.runner.turn(ask())).toMatchObject({ ok: false, error: "unavailable", kind: "tools", sent: false });
        await idle(h.runner);
        expect(h.toolNotes.at(-1)).toEqual([SITE, [label], "temporary"]);
        expect(h.pasted).toEqual([]);
      }
    }
  });

  // A test each: the harnesses of one test write their messages to one file.
  it.each([
    ["the flat menu", [flat(TEMPORARY)], flat(TEMPORARY, "Create videos")],
    ["the menu with \"More tools\"", [top(), open(TEMPORARY)], top("Create videos")],
  ])("clicks a tool of the top there in %s, and the read after the click opens nothing", async (_menu, runs, on) => {
    const good = goodScript({ tools: reads(...runs), five: closeOpen });
    const h = harness({ catalog: NAMED, script: [good[0]!, good[1]!, clicked(on), ...good.slice(2), reads(...runs), tabsClosed] });
    expect(await h.runner.turn(ask({ tools: ["Create videos"] }))).toMatchObject({ ok: true, response: { by: { tools: ["search", "video"] } } });
    expect(users(h)[2]).toContain(`Open ${OPEN} and click its entry "Create videos" once, choosing nothing else.`);
    expect(users(h)[2]).not.toContain("More tools");
    expect(h.restores).toEqual([[SITE, null]]);
  });

  it("finds and clicks a tool of the submenu there, and reads it on there", async () => {
    const good = goodScript({ tools: reads(top(), open(TEMPORARY)), five: closeOpen });
    const h = harness({ catalog: NAMED, script: [good[0]!, good[1]!, clicked(top(), open(TEMPORARY, "Guided learning")), ...good.slice(2), reads(flat(TEMPORARY)), tabsClosed] });
    expect(await h.runner.turn(ask({ tools: ["Guided learning"] }))).toMatchObject({ ok: true, response: { by: { tools: ["search", "other"] } } });
    expect(users(h)[2]).toContain(`Open ${OPEN} and click its entry "Guided learning" once (where the menu itself does not list it, open its "More tools" entry, a submenu, and click it there), choosing nothing else.`);
    expect(users(h)[2]).toContain('lists an entry "More tools", open that entry');
    // Not read on after the click: refused, nothing typed.
    const off = harness({ catalog: NAMED, script: [good[0]!, good[1]!, clicked(top(), open(TEMPORARY)), closeOpen, reads(flat(TEMPORARY)), tabsClosed] });
    const refused = await off.runner.turn(ask({ tools: ["Guided learning"] }));
    expect(refused).toMatchObject({ ok: false, sent: false });
    expect(!refused.ok && refused.detail).toContain('"Guided learning" did not show as on after one click');
  });

  it("looks in the new chat's own menu at the close, whichever it is, and clicks a tool left on where that menu holds it", async () => {
    // The turn's chat had the flat menu; the new chat shows the other, with the tool still on inside its submenu.
    const good = goodScript({ tools: reads(flat(TEMPORARY)), five: closeOpen });
    const h = harness({ catalog: NAMED, script: [good[0]!, good[1]!, clicked(flat(TEMPORARY, "Guided learning")), ...good.slice(2), reads(top(), open(TEMPORARY, "Guided learning")), clicked(top(), open(TEMPORARY)), tabsClosed] });
    expect(await h.runner.turn(ask({ tools: ["Guided learning"] }))).toMatchObject({ ok: true });
    const said = users(h);
    expect(said[2]).not.toContain("More tools");
    const off = said.find((m) => m.includes("to turn it off"))!;
    expect(off).toContain(`click its entry "Guided learning" once (where the menu itself does not list it, open its "More tools" entry, a submenu, and click it there), to turn it off.`);
    expect(said.filter((m) => m.includes('lists an entry "More tools", open that entry'))).toHaveLength(3);
    expect(h.restores).toEqual([[SITE, null]]);
    // Still on in the submenu after that click: said, as a tool of the top is.
    const left = harness({ catalog: NAMED, script: [good[0]!, good[1]!, clicked(flat(TEMPORARY, "Guided learning")), ...good.slice(2), reads(top(), open(TEMPORARY, "Guided learning")), clicked(top(), open(TEMPORARY, "Guided learning")), tabsClosed] });
    await left.runner.turn(ask({ tools: ["Guided learning"] }));
    expect(left.restores).toContainEqual([SITE, { found: "no tool turned on", left: "other still on in a new chat" }]);
  });

  it("starts Deep research from the submenu in an ordinary chat", async () => {
    const LONG: SeatCatalog = { ...CATALOG, modes: CATALOG.modes.map((m) => (m.id === "chat" ? { ...m, tools: [{ label: "Deep research", kind: "harness", does: "research", long: true }] } : m)) } as SeatCatalog;
    const h = harness({ catalog: LONG, script: [goodScript()[0]!, reads(top(), open(ORDINARY)), clicked(top(), open(ORDINARY)), closeOpen, reads(top(), open(ORDINARY)), tabsClosed] });
    // The click did not take here, which ends the turn before anything is typed: the run itself is tested where long runs are.
    const answer = await h.runner.turn(ask({ chat: "ordinary", step: "respond", tools: ["Deep research"], long: true }));
    expect(!answer.ok && answer.detail).toContain('"Deep research" did not show as on after one click');
    expect(users(h)[2]).toContain('click its entry "Deep research" once (where the menu itself does not list it, open its "More tools" entry');
  });

  it("knows a submenu's list as read, and the rows of the top, by the runs alone", () => {
    const t = SITE_DRIVERS[SITE].tools;
    expect(moreOf(t, [flat(ORDINARY)])).toEqual({ shown: false, read: false, top: [...FIVE, ...ORDINARY] });
    expect(moreOf(t, [top()])).toEqual({ shown: true, read: false, top: FIVE });
    expect(moreOf(t, [top(), open(ORDINARY)])).toEqual({ shown: true, read: true, top: FIVE });
    // A submenu drawn in place of the menu holds fewer rows than the first run, and is read all the same.
    expect(moreOf(t, [top(), ORDINARY.map((l) => box(l, []))])).toEqual({ shown: true, read: true, top: FIVE });
    expect(moreOf(t, [open(ORDINARY)])).toEqual({ shown: true, read: true, top: FIVE });
    expect(moreOf(t, [])).toEqual({ shown: false, read: false, top: [] });
    // Task's own menu has no such rule.
    expect(toolsRuleOf(SITE_DRIVERS[SITE], "task")).toMatchObject({ sub: null, complete: null, subEntry: undefined });
    // "More uploads" is not it.
    expect(t.subEntry!.test("More uploads")).toBe(false);
  });
});

describe("the driver's own refusal (card h2, plan c0658b7)", () => {
  it("knows the CLI's signed-out endings and a spent allowance, and nothing else", () => {
    expect(driverRefusal("Not logged in \u00b7 Please run /login")).toEqual({ why: "signed_out" });
    expect(driverRefusal("OAuth token revoked \u00b7 Please run /login")).toEqual({ why: "signed_out" });
    expect(driverRefusal("Authentication required \u00b7 Sign in again to continue")).toEqual({ why: "signed_out" });
    // Card h2b (30 November): the CLI's session-expired ending, with no "Please run /login" on it.
    expect(driverRefusal("Failed to authenticate: OAuth session expired and could not be refreshed")).toEqual({ why: "signed_out" });
    expect(driverRefusal("API Error: 401 \u00b7 Failed to authenticate: OAuth session expired and could not be refreshed")).toEqual({ why: "signed_out" });
    expect(driverRefusal("Claude AI usage limit reached|1794600000")).toEqual({ why: "allowance", until: new Date(1794600000 * 1000).toISOString() });
    expect(driverRefusal("You've hit your session limit")).toEqual({ why: "allowance" });
    expect(driverRefusal("DONE")).toBeNull();
    expect(driverRefusal("chatgpt.com showed a message")).toBeNull();
  });

  const signedOut = { lines: [], said: "Not logged in \u00b7 Please run /login", isError: true };

  it("refuses a signed-out driver's turn as unavailable, kind driver, sent false; then every request before anything opens, until cleared", async () => {
    const h = harness({ script: { sessions: [[signedOut], goodScript()] } });
    const first = await h.runner.turn(ask());
    expect(first).toMatchObject({ ok: false, error: "unavailable", kind: "driver", sent: false });
    expect(first.ok ? "" : first.message).toBe("gemini.google.com: the driver is signed out of Claude, so no seat turn can run. Trying again will not help until the driver can run again.");
    expect(first).not.toHaveProperty("retry");
    // The CLI's own words in the record, verbatim; never blamed on the site.
    expect(h.store.seatTurns()[0]!.error).toContain('the driver CLI said "Not logged in \u00b7 Please run /login"');
    expect(h.runner.driverState()).toEqual({ ok: false, why: "signed_out" });
    const said = h.said().length;
    expect(await h.runner.turn(ask())).toMatchObject({ ok: false, turnId: null, error: "unavailable", kind: "driver", sent: false });
    expect(h.said()).toHaveLength(said);
    // A reading the driver ran through clears it.
    h.runner.driverOk();
    expect(h.runner.driverState()).toEqual({ ok: true });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
  });

  it("holds requests off a spent allowance until its stated reset, then lets one through as the trial, which clears it", async () => {
    const reset = Math.floor(Date.now() / 1000) + 3600;
    let at = Date.now();
    const spent = { lines: [], said: `Claude AI usage limit reached|${reset}`, isError: true };
    const h = harness({ now: () => new Date(at), script: { sessions: [[spent], goodScript()] } });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: false, error: "unavailable", kind: "driver" });
    expect(h.runner.driverState()).toEqual({ ok: false, why: "allowance", until: new Date(reset * 1000).toISOString() });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: false, turnId: null, kind: "driver" });
    at = reset * 1000 + 1_000;
    expect(await h.runner.turn(ask({ deadlineMs: at + 600_000 }))).toMatchObject({ ok: true });
    expect(h.runner.driverState()).toEqual({ ok: true });
  });
});

describe("the site's tool asking which browser to use (card k6, plan 4b6abe1)", () => {
  const Q = "Asking a question";
  const RULE = { ask: /Multiple Chrome browsers are connected/i };
  const lend = async (run: () => Promise<void>) => {
    const driver = SITE_DRIVERS[SITE] as unknown as { browserQuestion: unknown; waiting: RegExp[] };
    const before = { rule: driver.browserQuestion, waiting: driver.waiting };
    driver.browserQuestion = RULE;
    driver.waiting = [/^Asking a question\b/];
    try {
      await run();
    } finally {
      driver.browserQuestion = before.rule;
      driver.waiting = before.waiting;
    }
  };
  const readOf = (text: string) => ({ lines: js(S.reply(0), { seat: "reply", offset: 0, len: text.length, part: text }) });
  const asking = (rows: string[]) => ({ lines: js(askCode(RULE), { seat: "ask", question: true, rows }) });
  /** Up to the question read as the reply: one, the tools, the input, the send, two polls on it, its read. */
  const toQuestion = () => {
    const g = goodScript() as { lines: string[] }[];
    return [g[0]!, g[1]!, g[2]!, g[3]!, settled(Q), settled(Q), readOf(Q)];
  };

  it("on an acting answer, clicks the row holding our device id once, then polls on to the reply", async () => {
    await lend(async () => {
      const g = goodScript() as { lines: string[] }[];
      // Turn 143 (17 November): once answered the card collapses to the choice made, its words still there, no rows.
      const chosen = { lines: [...click(), ...js(askCode(RULE), { seat: "ask", question: true, rows: [] })] };
      const h = harness({ script: [...toQuestion(), asking(["Browser 1 0b5e0000-0000-4000-8000-00000000b009", `Browser 3 ${DEVICE}`, "Something else"]), chosen, settled(REPLY), settled(REPLY), g[6]!, g[7]!, g[8]!] });
      const answer = await h.runner.turn(ask({ acting: true, step: "respond" }));
      expect(answer).toMatchObject({ ok: true, response: { text: "SEAT-OK a1b2c3\nzephyrlantern" } });
      expect(answer.trace.map((t) => t.status)).toEqual(["opened", "selected", "sent", "generating", "browser_chosen", "finished"]);
      const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
      const clicked = users.find((u) => u.includes("click once the option"))!;
      expect(clicked).toContain(`whose text contains "${DEVICE}"`);
      expect(h.store.seatTurns()[0]!.timings).toMatchObject({ browserAsked: 1, browserRows: 3, browserOurs: 1, browserChosen: 1 });
      expect(clicked).toContain('never "Something else"');
    });
  });

  // Card h1c (b): on claude.ai the which-browser card stands in the reply place until k6 answers it; a STANDING line
  // then is read by our code first, and only another card ends the acting turn.
  it("polls on where the card standing is the which-browser question, and ends needs_input where it is another (card h1c (b))", async () => {
    await lend(async () => {
      const g = goodScript() as { lines: string[] }[];
      const rows = ["Browser 1 0b5e0000-0000-4000-8000-00000000b009", `Browser 3 ${DEVICE}`, "Something else"];
      const chosen = { lines: [...click(), ...js(askCode(RULE), { seat: "ask", question: true, rows: [] })] };
      const standing = { ...settled(Q), said: "STANDING: Browser 1, Browser 3, Something else" };
      const h = harness({ script: [g[0]!, g[1]!, g[2]!, g[3]!, standing, asking(rows), settled(Q), readOf(Q), asking(rows), chosen, settled(REPLY), settled(REPLY), g[6]!, g[7]!, g[8]!] });
      expect(await h.runner.turn(ask({ acting: true, step: "respond" }))).toMatchObject({ ok: true });
      expect(h.store.seatTurns()[0]!.timings).toMatchObject({ standing: 1, browserChosen: 1 });
      const other = harness({ script: [g[0]!, g[1]!, g[2]!, g[3]!, { ...settled(REPLY), said: "STANDING: Allow, Deny" }, { lines: js(askCode(RULE), { seat: "ask", question: false, rows: [] }) }, g[8]!] });
      expect(await other.runner.turn(ask({ acting: true, step: "respond" }))).toMatchObject({ ok: false, error: "site_error", kind: "needs_input" });
    });
  });

  it("takes the question for unanswered while a row still holds our device id after the click", async () => {
    await lend(async () => {
      const g = goodScript() as { lines: string[] }[];
      const rows = [`Browser 3 ${DEVICE}`, "Skip"];
      const h = harness({ script: [...toQuestion(), asking(rows), { lines: [...click(), ...js(askCode(RULE), { seat: "ask", question: true, rows })] }, g[8]!] });
      expect(await h.runner.turn(ask({ acting: true, step: "respond" }))).toMatchObject({ ok: false, error: "site_error", kind: "needs_input" });
      expect(h.store.seatTurns()[0]!.timings).toMatchObject({ browserAsked: 1, browserOurs: 1, browserChosen: 0 });
    });
  });

  it("clicks nothing and ends needs_input when no row holds our device id; a turn that does not act never looks", async () => {
    await lend(async () => {
      const g = goodScript() as { lines: string[] }[];
      const h = harness({ script: [...toQuestion(), asking(["Browser 1 0b5e0000-0000-4000-8000-00000000b009", "Something else"]), g[8]!] });
      expect(await h.runner.turn(ask({ acting: true, step: "respond" }))).toMatchObject({ ok: false, error: "site_error", kind: "needs_input", sent: true });
      expect(h.said().some((m) => m.type === "user" && m.message!.content.includes("click once the option"))).toBe(false);
      const seen = h.said().length;
      const plain = harness({ script: [...toQuestion(), g[8]!] });
      expect(await plain.runner.turn(ask())).toMatchObject({ ok: false, error: "site_error", kind: "needs_input" });
      expect(plain.said().slice(seen).some((m) => m.type === "user" && m.message!.content.includes(askCode(RULE)))).toBe(false);
    });
  });
});

describe("a bridge request that finds the runner busy (card b1, plan 8312342)", () => {
  it("waits for the turn holding it and then runs; the heartbeat hook fires for our own turn only", async () => {
    const changes: boolean[] = [];
    let h: ReturnType<typeof harness>;
    h = harness({ script: { sessions: [goodScript(), goodScript()] }, onBusyChange: () => changes.push(h.runner.busyLocally) });
    const ours = h.runner.turn(ask({ requestId: "ours" }));
    expect(h.runner.busyLocally).toBe(true);
    const theirs = h.runner.turn(ask({ requestId: "theirs", fromBridge: true }));
    expect(await ours).toMatchObject({ ok: true });
    expect(await theirs).toMatchObject({ ok: true, turnId: 2 });
    // Ours took and released the runner; theirs, from the bridge, moved nothing on the heartbeat.
    expect(changes).toEqual([true, false]);
    // seatTurns() lists the newest first: theirs ran after ours.
    expect(h.store.seatTurns().map((t) => t.requestId)).toEqual(["theirs", "ours"]);
  });

  it("is refused busy, with retryAfter, when its deadline would pass first; a route request is refused at once", async () => {
    const h = harness({ least: 60_000 });
    const ours = h.runner.turn(ask({ requestId: "ours", deadlineMs: Date.now() + 300_000 }));
    const t0 = Date.now();
    const short = await h.runner.turn(ask({ requestId: "theirs", fromBridge: true, deadlineMs: Date.now() + 59_000 }));
    expect(short).toMatchObject({ ok: false, error: "rate_limited", kind: "busy", turnId: null, retry: true });
    expect(Date.now() - t0).toBeLessThan(1_000);
    const after = (short as { retryAfter: number }).retryAfter;
    expect(after).toBeGreaterThan(290);
    expect(after).toBeLessThanOrEqual(300);
    const route = await h.runner.turn(ask({ requestId: "route" }));
    expect(route).toMatchObject({ ok: false, error: "rate_limited", kind: "busy" });
    expect((route as { retryAfter: number }).retryAfter).toBeGreaterThan(290);
    await ours;
    await idle(h.runner);
  });
});

describe("a caller's turn that waits its turn, its own ceiling, and the reply's links (card g1, plan fbc9d20)", () => {
  it("waits for the turn holding the runner, without the bridge's hold: the heartbeat hook fires for it as for ours", async () => {
    const changes: boolean[] = [];
    let h: ReturnType<typeof harness>;
    h = harness({ script: { sessions: [goodScript(), goodScript()] }, onBusyChange: () => changes.push(h.runner.busyLocally) });
    const ours = h.runner.turn(ask({ requestId: "ours" }));
    const queued = h.runner.turn(ask({ requestId: "googlong:q1", waits: true }));
    expect(await ours).toMatchObject({ ok: true });
    expect(await queued).toMatchObject({ ok: true, turnId: 2 });
    // Both took and released the runner as our own: bloomwinnow's heartbeat says busy while googlong's turn runs.
    expect(changes).toEqual([true, false, true, false]);
    expect(h.store.seatTurns().map((t) => t.requestId)).toEqual(["googlong:q1", "ours"]);
  });

  it("is refused by its own admit where the turn would start, rate_limited, kind ceiling, nothing opened", async () => {
    const h = harness();
    const words = "googlong's 30 seat turns for today are used; the count starts again at midnight in the owner's time zone";
    const refused = await h.runner.turn(ask({ admit: () => words }));
    expect(refused).toMatchObject({ ok: false, error: "rate_limited", kind: "ceiling", turnId: null, sent: false, retry: true, detail: words });
    expect(refused.ok ? "" : refused.message).toContain("Trying again after midnight in the owner's time zone can help.");
    expect(h.spawned).toEqual([]);
    expect(h.store.seatTurns()).toEqual([]);
    expect(seatErrorKind("rate_limited", words)).toBe("ceiling");
    // An admit that lets it through runs the turn.
    expect(await harness().runner.turn(ask({ admit: () => null }))).toMatchObject({ ok: true });
  });

  it("checks the day's budget before the caller's admit, so the budget's words come first", async () => {
    let asked = 0;
    const h = harness({ config: seatsSchema.parse({ daily_turns: 1, timezone: "America/New_York" }) as SeatsConfig, script: { sessions: [goodScript()] } });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
    expect(await h.runner.turn(ask({ admit: () => (asked++, "never said") }))).toMatchObject({ ok: false, error: "rate_limited", kind: "budget" });
    expect(asked).toBe(0);
  });

  it("reads the reply's links only for a request that asks: links, filtered by the runner, and linksTruncated where cut", async () => {
    // The page code hands back what the page holds; the runner leaves out the site's own and the duplicate.
    const items: [string, string][] = [["https://example.org/a", "Example A"], ["https://gemini.google.com/app/x", "own"], ["https://news.example.com/b", "1"], ["https://example.org/a", "again"]];
    const h = harness({ script: goodScript({ links: { lines: [...js(S.linksCode, { seat: "links", items, count: items.length })] } }) });
    const answer = await h.runner.turn(ask({ links: true }));
    expect(answer).toMatchObject({ ok: true, response: { links: [{ url: "https://example.org/a", label: "Example A" }, { url: "https://news.example.com/b", label: "1" }] } });
    expect(answer.ok && !("status" in answer) && answer.response).not.toHaveProperty("linksTruncated");
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ links: 2 });
    expect(h.said().filter((m) => m.type === "user").some((m) => m.message!.content.includes(S.linksCode))).toBe(true);
    // The record keeps the count only, never an address or a label.
    expect(JSON.stringify(h.store.seatTurns()[0])).not.toContain("example.org");
    const cut = await harness({ script: goodScript({ links: { lines: [...js(S.linksCode, { seat: "links", items, count: 101 })] } }) }).runner.turn(ask({ links: true }));
    expect(cut).toMatchObject({ ok: true, response: { linksTruncated: true } });
    // Card g3: a read that gives no answer is tried once more; still none, `links: []` with `linksRead: false`.
    const none = harness({ script: goodScript({ links: { lines: [] } }).toSpliced(9, 0, { lines: [] }) });
    const seen = none.said().length;
    const unread = await none.runner.turn(ask({ links: true }));
    expect(unread).toMatchObject({ ok: true, response: { links: [], linksRead: false } });
    expect(none.store.seatTurns()[0]!.timings).toMatchObject({ links: -1, linksAgain: 1 });
    const users = none.said().slice(seen).filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.filter((c) => c.includes(S.linksCode))).toHaveLength(2);
    // A read that ran and found none: `links: []` alone, no second read.
    const found = harness({ script: goodScript({ links: { lines: [...js(S.linksCode, { seat: "links", items: [], count: 0 })] } }) });
    const empty = await found.runner.turn(ask({ links: true }));
    expect(empty).toMatchObject({ ok: true, response: { links: [] } });
    expect(empty.ok && !("status" in empty) && empty.response).not.toHaveProperty("linksRead");
    expect(found.store.seatTurns()[0]!.timings).toMatchObject({ links: 0 });
  });

  // Card g4b (plan b0faf97): gemini cites by chips whose address is only in a popover; on a links turn each chip is
  // opened by one click on our own mark, its one anchor read, closed by Escape; the answer says shown and read.
  it("reads gemini's source chips one click each, in order, and stops at a popover that is not a source's", async () => {
    const pop = (anchors: [string, string][], open = true, other = false) => js(S.popover, { seat: "popover", open, anchors, other });
    const chip = (n: number, opened: unknown[], closed: unknown[]) => ({ lines: [...js(S.chipMark(n), { seat: "chip", ok: true, n }), ...step("find", { query: `ob-chip-${n}`, tabId: 1 }, `ref_${n + 20} button "View source details ob-chip-${n}"` + tabs(HOME)), ...step("computer", { action: "left_click", ref: `ref_${n + 20}`, tabId: 1 }, "Clicked" + tabs(HOME)), ...opened, ...key("Escape"), ...closed] });
    const g = goodScript({ links: { lines: [...js(S.linksCode, { seat: "links", items: [["https://www.britannica.com/place/x", "Encyclopaedia Britannica"]], count: 1 })] } });
    const list = { lines: [...js(S.chipsList, { seat: "chips_list", labels: ["Statistics Iceland", "Worldometer", "Statistics Iceland", "Britannica"] })] };
    const h = harness({
      script: [
        ...g.slice(0, 9),
        list,
        chip(1, pop([["https://www.statice.is/pop", "Statistics Iceland"]]), pop([], false)),
        // Chip 2 opens something that is not one source's anchor: closed by Escape, the reading ends there.
        chip(2, pop([], true, true), pop([], false)),
        g[9]!,
      ],
    });
    const answer = await h.runner.turn(ask({ links: true }));
    expect(answer).toMatchObject({
      ok: true,
      response: { links: [{ url: "https://www.britannica.com/place/x", label: "Encyclopaedia Britannica" }, { url: "https://www.statice.is/pop", label: "Statistics Iceland" }], chips: { shown: 4, read: 1 } },
    });
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ chipsShown: 4, chipsRead: 1, chipStop: 1, links: 2 });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    const asks = users.filter((c) => c.includes("ob-chip-"));
    expect(asks).toHaveLength(2);
    expect(asks[0]).toContain(`Run this code: ${S.chipMark(1)}`);
    expect(asks[0]).toContain("press the key Escape once");
    expect(asks[0]).toContain("Never click a link, a source's address or anything in what opened");
    // The record keeps counts only.
    expect(JSON.stringify(h.store.seatTurns()[0])).not.toContain("statice");
  });

  // Card g4b, amended (the manager after turn 189): no chip is skipped by its site's name; one site's chips may cite two
  // pages, so every chip is read and duplicates go by address after.
  it("reads every chip, even one site's several, and keeps each address once; never reads chips where sources are anchors", async () => {
    const pop = (anchors: [string, string][], open = true) => js(S.popover, { seat: "popover", open, anchors, other: false });
    const chip = (n: number, url: string) => ({ lines: [...js(S.chipMark(n), { seat: "chip", ok: true, n }), ...step("find", { query: `ob-chip-${n}`, tabId: 1 }, `ref_${n + 20} button "x ob-chip-${n}"` + tabs(HOME)), ...step("computer", { action: "left_click", ref: `ref_${n + 20}`, tabId: 1 }, "Clicked" + tabs(HOME)), ...pop([[url, "x"]]), ...key("Escape"), ...pop([], false)] });
    // The reply's own anchor already names Wikipedia; its chip still gets read, and its page differs.
    const g = goodScript({ links: { lines: [...js(S.linksCode, { seat: "links", items: [["https://en.wikipedia.org/wiki/Faroe_Islands", "Wikipedia"]], count: 1 })] } });
    const list = { lines: [...js(S.chipsList, { seat: "chips_list", labels: ["Wikipedia", "Worldometer", "Worldometer"] })] };
    const h = harness({ script: [...g.slice(0, 9), list, chip(1, "https://en.wikipedia.org/wiki/Faroese_kr%C3%B3na"), chip(2, "https://www.worldometers.info/a"), chip(3, "https://www.worldometers.info/a"), g[9]!] });
    expect(await h.runner.turn(ask({ links: true }))).toMatchObject({
      ok: true,
      response: {
        links: [
          { url: "https://en.wikipedia.org/wiki/Faroe_Islands", label: "Wikipedia" },
          { url: "https://en.wikipedia.org/wiki/Faroese_kr%C3%B3na", label: "Wikipedia" },
          { url: "https://www.worldometers.info/a", label: "Worldometer" },
        ],
        chips: { shown: 3, read: 3 },
      },
    });
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ chipsShown: 3, chipsRead: 3, links: 3 });
    expect(h.store.seatTurns()[0]!.timings).not.toHaveProperty("chipsSkipped");
    expect(h.store.seatTurns()[0]!.timings).not.toHaveProperty("chipStop");
    expect(SITE_DRIVERS["chatgpt.com"].sourceChips).toBeNull();
    expect(SITE_DRIVERS["claude.ai"].sourceChips).toBeNull();
  });

  // Card g4b's follow-up (turn 190): about 45 s a chip, so at most 5 chips; a Wikipedia chip's address carried Google's
  // text-fragment directive, dropped so one page is one address.
  it("reads at most 5 chips and drops a link's text-fragment directive before de-duplicating", async () => {
    const pop = (anchors: [string, string][], open = true) => js(S.popover, { seat: "popover", open, anchors, other: false });
    const chip = (n: number, url: string) => ({ lines: [...js(S.chipMark(n), { seat: "chip", ok: true, n }), ...step("find", { query: `ob-chip-${n}`, tabId: 1 }, `ref_${n + 20} button "x ob-chip-${n}"` + tabs(HOME)), ...step("computer", { action: "left_click", ref: `ref_${n + 20}`, tabId: 1 }, "Clicked" + tabs(HOME)), ...pop([[url, "x"]]), ...key("Escape"), ...pop([], false)] });
    const g = goodScript({ links: { lines: [...js(S.linksCode, { seat: "links", items: [["https://en.wikipedia.org/wiki/Faroese_kr%C3%B3na", "Wikipedia"]], count: 1 })] } });
    const list = { lines: [...js(S.chipsList, { seat: "chips_list", labels: ["Wikipedia", "B", "C", "D", "E", "F", "G"] })] };
    const urls = ["https://en.wikipedia.org/wiki/Faroese_kr%C3%B3na#:~:text=Table_title%3A%20Faroese", "https://b.example/x#part", "https://c.example/x#part:~:text=y", "https://d.example/x", "https://e.example/x"];
    const h = harness({ script: [...g.slice(0, 9), list, ...urls.map((u, i) => chip(i + 1, u)), g[9]!] });
    expect(await h.runner.turn(ask({ links: true }))).toMatchObject({
      ok: true,
      response: {
        links: [
          { url: "https://en.wikipedia.org/wiki/Faroese_kr%C3%B3na", label: "Wikipedia" },
          { url: "https://b.example/x#part", label: "B" },
          { url: "https://c.example/x#part", label: "C" },
          { url: "https://d.example/x", label: "D" },
          { url: "https://e.example/x", label: "E" },
        ],
        chips: { shown: 7, read: 5 },
      },
    });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.filter((c) => c.includes("ob-chip-"))).toHaveLength(5);
  });

  it("makes no links call, one model step saved, for a request that does not ask; its answer has no links", async () => {
    const h = harness();
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: true });
    expect(answer.ok && !("status" in answer) && answer.response).not.toHaveProperty("links");
    expect(h.said().filter((m) => m.type === "user").some((m) => m.message!.content.includes(S.linksCode))).toBe(false);
    expect(h.store.seatTurns()[0]!.timings).not.toHaveProperty("links");
  });

  it("takes links from the route's body, true or false, and refuses anything else", () => {
    const body = { site: SITE, mode: "chat", modelLabel: "All-around help", input: INPUT };
    expect(seatRequestFrom({ ...body, links: true })).toMatchObject({ links: true });
    expect(seatRequestFrom({ ...body, links: false })).not.toHaveProperty("links");
    expect(seatRequestFrom(body)).not.toHaveProperty("links");
    expect(seatRequestFrom({ ...body, links: "yes" })).toBe('"links" must be true or false');
  });

  it("counts a caller's turns today by its request ids' prefix, beside every caller's", async () => {
    const h = harness({ script: { sessions: [goodScript(), goodScript(), goodScript()] } });
    for (const requestId of ["googlong:a", "bw-2", "googlong:b"]) expect(await h.runner.turn(ask({ requestId }))).toMatchObject({ ok: true });
    expect(h.runner.turnsToday()).toMatchObject({ count: 3 });
    expect(h.runner.turnsToday("googlong:")).toMatchObject({ count: 2 });
    expect(h.runner.turnsToday("googlong:b")).toMatchObject({ count: 1 });
    expect(h.runner.turnsToday("goog")).toMatchObject({ count: 2 });
    expect(h.runner.turnsToday("google")).toMatchObject({ count: 0 });
    expect(h.runner.turnsToday("nobody:")).toMatchObject({ count: 0 });
  });
});

describe("a tools rule with a second submenu (card C2): claude.ai's Claude in Chrome is in Plugins > Connectors", () => {
  // gemini's harness with its driver lent a second submenu and a row that stands for "Claude in Chrome". The two-level shape (every
  // other site, and gemini as it is) is read by the "More tools" test above and the unit checks below.
  const ROW = "Browser helper";
  const SUB2 = '"Third list"';
  const TOP = [["menuitem", null, "Upload files", ""], ["menuitemcheckbox", "false", "Canvas", ""]];
  const SECOND = [...TOP, ["menuitem", null, "Third list", ""], ["menuitemcheckbox", "false", "Guided learning", ""]];
  const third = (state: string) => [...SECOND, ["menuitemcheckbox", state, ROW, ""], ["menuitemcheckbox", "false", "Other connector", ""]];
  const run = (items: unknown[]) => [...click(), ...js(S.menuCode, { seat: "menu", steady: true, items })];
  const lend = async (go: () => Promise<void>, over: { complete?: RegExp | null } = {}) => {
    const driver = SITE_DRIVERS[SITE] as unknown as { actingOffForAccount: unknown; tools: Record<string, unknown> & { kinds: unknown[] } };
    const before = { rule: driver.actingOffForAccount, tools: driver.tools };
    driver.actingOffForAccount = { name: ROW, row: /^Browser helper$/i };
    driver.tools = { ...before.tools, sub: '"More tools"', subEntry: undefined, sub2: SUB2, complete: over.complete === undefined ? /^Browser helper$/ : over.complete, completeName: '"Browser helper"', kinds: [[/browser helper/i, "browser"], ...before.tools.kinds] };
    try {
      await go();
    } finally {
      driver.actingOffForAccount = before.rule;
      driver.tools = before.tools;
    }
  };
  const users = (h: ReturnType<typeof harness>) => h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
  const PATH = 'open its "More tools" entry (a submenu) and, in it, its "Third list" entry (a submenu)';

  it("words the path to the row the same for the read, the switch and the put-back, and as it was where there is no second submenu", () => {
    expect(opensSub({ sub: '"More tools"' })).toBe('open its "More tools" entry (a submenu)');
    expect(opensSub({ sub: '"More tools"', sub2: null })).toBe('open its "More tools" entry (a submenu)');
    expect(opensSub({ sub: '"Plugins"', sub2: '"Connectors"' })).toBe('open its "Plugins" entry (a submenu) and, in it, its "Connectors" entry (a submenu)');
    expect(SITE_DRIVERS["claude.ai"].tools.sub2).toBe('"Connectors"');
    for (const site of ["chatgpt.com", "gemini.google.com"] as const) expect(SITE_DRIVERS[site].tools.sub2 ?? null).toBeNull();
    // The refusal names both lists where there are two, and one where there is one.
    const claude = toolsUnreadDetail(SITE_DRIVERS["claude.ai"], { runs: 3, items: 22, steady: true, listRead: true, rowSeen: false });
    expect(claude).toContain('its "Plugins" > "Connectors" list was open, but it held no "Claude in Chrome" row');
    expect(toolsUnreadDetail(SITE_DRIVERS["claude.ai"], { runs: 2, items: 16, steady: true, listRead: false, rowSeen: false })).toContain('its "Plugins" > "Connectors" list was not seen');
    // Card MT1: gemini's "More tools" is spoken of where this visit's menu showed it; the flat menu names the row it lacks.
    expect(toolsUnreadDetail(SITE_DRIVERS[SITE], { runs: 1, items: 9, steady: true, listRead: false, rowSeen: false, more: { shown: true, read: false, top: [] } })).toContain('its "More tools" list was not seen');
    expect(toolsUnreadDetail(SITE_DRIVERS[SITE], { runs: 2, items: 20, steady: true, listRead: true, rowSeen: false, more: { shown: true, read: true, top: [] } })).toContain('its "More tools" list was open, but it held no Guided learning row');
    expect(toolsUnreadDetail(SITE_DRIVERS[SITE], { runs: 1, items: 9, steady: true, listRead: false, rowSeen: false })).toBe("gemini.google.com's tools menu could not be read whole (the menu code ran 1 time(s) and read 9 item(s); the list held no Guided learning row, so it was not read to its end, or the page's rows are worded otherwise), so whether a tool is on is not known; nothing was typed. " + TOOLS_UNREAD);
    expect(switchClick(SITE_DRIVERS["claude.ai"], "Claude in Chrome", "CODE")[0]).toBe('Open the "+" button beside the prompt box and open its "Plugins" entry (a submenu) and, in it, its "Connectors" entry (a submenu). In it, click the row "Claude in Chrome" once: the row itself, never the small switch inside it.');
  });

  it("opens both submenus, runs the menu code a third time, and is whole only where the third run held the row", async () => {
    await lend(async () => {
      const tools = { lines: [...run(TOP), ...run(SECOND), ...run(third("false")), ...key("Escape")] };
      const h = harness({ script: goodScript({ tools }) });
      const answer = await h.runner.turn(ask());
      expect(answer).toMatchObject({ ok: true });
      const said = users(h)[1]!;
      expect(said).toContain('Then open its "More tools" entry (a submenu) and, with it open, run the same code again.');
      expect(said).toContain('Then, in it, open its "Third list" entry (a submenu) and, with that open, run the same code once more.');
      expect(h.store.seatTurns()[0]!.timings).toMatchObject({ toolsRun1: 2, toolsRun2: 4, toolsRun3: 6 });
    });
  });

  it("refuses the turn, nothing typed, where the third run saw no row, and where the third submenu was not reached", async () => {
    await lend(async () => {
      const noRow = harness({ script: goodScript({ tools: { lines: [...run(TOP), ...run(SECOND), ...run([...SECOND, ["menuitemcheckbox", "false", "Other connector", ""]]), ...key("Escape")] } }) });
      const refused = await noRow.runner.turn(ask());
      expect(refused).toMatchObject({ ok: false, error: "unavailable", kind: "tools", sent: false });
      expect(!refused.ok && refused.detail).toContain('its "More tools" > "Third list" list was open, but it held no "Browser helper" row');
      // Two runs only (the second submenu never opened): the list is not seen, said so, and not a row's absence.
      const two = harness({ script: goodScript({ tools: { lines: [...run(TOP), ...run(SECOND), ...key("Escape")] } }) });
      const unreached = await two.runner.turn(ask());
      expect(unreached).toMatchObject({ ok: false, error: "unavailable", kind: "tools", sent: false });
      expect(!unreached.ok && unreached.detail).toContain('its "More tools" > "Third list" list was not seen');
    });
  });

  it("puts a standing mark back by the same path: both submenus opened for the look and for the click", async () => {
    await lend(async () => {
      const asked: string[] = [];
      let n = 0;
      const browseOnce: SeatRunnerDeps["browseOnce"] = (request) => {
        asked.push(request.prompt);
        request.rules!.snippets!.onResult(S.menuCode, JSON.stringify({ seat: "menu", steady: true, items: third(n++ === 0 ? "false" : "true") }), false);
        return Promise.resolve({} as never);
      };
      const h = harness({ browseOnce });
      h.store.markSeatSwitch(SITE, ROW);
      expect(await h.runner.restoreSwitches()).toBe(true);
      expect(asked).toHaveLength(2);
      expect(asked[0]).toContain(`${PATH}; with it open, run this code`);
      expect(asked[1]).toContain(`${PATH}. In it, click the row "${ROW}" once`);
      expect(h.store.seatSwitchMarks()).toEqual([]);
    });
  });

  it("switches the row off by the same path and reads it back on at the close, the put-back opening both submenus too", async () => {
    await lend(async () => {
      const g = goodScript({ tools: { lines: [...run(TOP), ...run(SECOND), ...run(third("true")), ...key("Escape")] } }) as { lines: string[] }[];
      const switchTurn = (state: string) => ({ lines: [...click(), ...click(), ...click(), ...click(), ...js(S.menuCode, { seat: "menu", steady: true, items: third(state) }), ...key("Escape")] });
      const script = [g[0]!, g[1]!, switchTurn("false"), ...g.slice(2), { lines: js(S.menuCode, { seat: "menu", steady: true, items: third("false") }) }, switchTurn("true"), { lines: step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.") }];
      const h = harness({ script });
      const answer = await h.runner.turn(ask());
      expect(answer).toMatchObject({ ok: true });
      expect(answer.trace.map((t) => t.status)).toEqual(["opened", "selected", "switched_off", "sent", "generating", "finished", "switched_on"]);
      const said = users(h);
      expect(said[2]).toContain(`${PATH}. In it, click the row "${ROW}" once: the row itself, never the small switch inside it`);
      expect(said.some((m) => m.includes("in a new tab. Open") && m.includes(PATH) && m.includes("with it open, run this code"))).toBe(true);
      expect(h.store.seatTurns()[0]!.timings).toMatchObject({ switched: 1, switchedBack: 1 });
    });
  });
});

describe("a connector the site tolerates by name (card C3, the owner's word of 14 December 2026)", () => {
  // gemini's harness and two-level read, its driver lent claude.ai's two facts: unmatched rows are connectors, and "Plaid" is tolerated.
  const MAIN = [["menuitem", null, "Upload files", ""], ["menuitemcheckbox", "false", "Create image", ""], ["menuitemcheckbox", "false", "Canvas", ""]];
  const more = (...on: string[]) => [["menuitemcheckbox", "false", "Guided learning", ""], ...on.map((label) => ["switch", "true", label, ""])];
  const tools = (...on: string[]) => ({ lines: [...click(), ...js(S.menuCode, { seat: "menu", steady: true, items: MAIN }), ...click(), ...js(S.menuCode, { seat: "menu", steady: true, items: more(...on) }), ...key("Escape")] });
  const lend = async (go: () => Promise<void>, tolerated: string[] = ["Plaid"]) => {
    const driver = SITE_DRIVERS[SITE] as unknown as { tools: Record<string, unknown> };
    const before = driver.tools;
    driver.tools = { ...before, unmatched: "connector", tolerated };
    try {
      await go();
    } finally {
      driver.tools = before;
    }
  };

  it("proceeds on a respond, a grade and a synthesize with Plaid on, naming the connector in by.tools, and clicks nothing on it", async () => {
    await lend(async () => {
      for (const step of ["respond", "grade", "synthesize"] as const) {
        const h = harness({ script: goodScript({ tools: tools("Plaid") }) });
        const answer = await h.runner.turn(ask(step === "respond" ? {} : { step }));
        expect(answer).toMatchObject({ ok: true, response: { by: { tools: ["search", "connector"] } } });
        // The ordinary script ran to its end: no switch was clicked, none put back (the trace holds no switch status).
        expect(answer.trace.map((t) => t.status)).not.toContain("switched_off");
        expect(answer.trace.map((t) => t.status)).not.toContain("switched_on");
        expect(h.store.seatSwitchMarks()).toEqual([]);
      }
    });
  });

  it("still refuses with Plaid on beside another connector, nothing typed, and the same read without Plaid", async () => {
    await lend(async () => {
      for (const on of [["Plaid", "Other connector"], ["Other connector"]]) {
        const h = harness({ script: goodScript({ tools: tools(...on) }) });
        const answer = await h.runner.turn(ask());
        expect(answer).toMatchObject({ ok: false, error: "unavailable", kind: "tools", sent: false });
        expect(!answer.ok && answer.detail).toContain("connector");
      }
    });
  });

  // Card CN1 (contract §5.4, 1.3.41-draft): the refusal and the catalog's mark say which connector is on, from the site table's own names; an unknown row is "another connector".
  describe("says which connector is on (card CN1)", () => {
    const withNames = async (names: string[], go: () => Promise<void>) => {
      const rules = SITE_RULES[SITE] as unknown as { connectors?: string[] };
      const before = rules.connectors;
      rules.connectors = names;
      try {
        await go();
      } finally {
        if (before === undefined) delete rules.connectors;
        else rules.connectors = before;
      }
    };
    const HEAD = "A request cannot turn off the tools on by default";
    const TAIL = "in gemini.google.com's chat mode; trying again will not help until the owner turns them off.";

    it("names a known connector in the answer and in the mark, and an unknown one as another connector, its label nowhere", async () => {
      await withNames(["Personal Finance", "Plaid"], () =>
        lend(async () => {
          const known = harness({ script: goodScript({ tools: tools("Plaid", "Personal Finance") }) });
          const refused = await known.runner.turn(ask());
          expect(refused).toMatchObject({ ok: false, error: "unavailable", kind: "tools", sent: false, detail: `${HEAD} (connector: Personal Finance) ${TAIL} Nothing was typed.` });
          const mode = known.store.seatCatalog(SITE)!.catalog.modes.find((m) => m.id === "chat")!;
          // Card CT1: the mark leaves where a taken catalog was read as it is.
          const taker = harness({ script: goodScript({ tools: tools("Personal Finance") }) });
          const taken = { by: "mini", readAt: "2026-12-24T14:00:00.000Z", catalog: "{}" };
          taker.store.takeSeatCatalog(SITE, { ...taker.store.seatCatalog(SITE)!.catalog, readAt: taken.readAt }, taken);
          await taker.runner.turn(ask());
          expect(taker.store.seatCatalog(SITE)).toMatchObject({ taken, catalog: { modes: expect.arrayContaining([expect.objectContaining({ id: "chat", refusing: expect.objectContaining({ kind: "tools" }) })]) } });
          expect(mode.refusing).toEqual({ kind: "tools", message: `${HEAD} (connector: Personal Finance) ${TAIL}`, unless: "acting" });
          const both = harness({ script: goodScript({ tools: tools("Personal Finance", "Jane's Bank Link") }) });
          const second = await both.runner.turn(ask());
          expect(!second.ok && second.detail).toBe(`${HEAD} (connector: Personal Finance, another connector) ${TAIL} Nothing was typed.`);
          const odd = harness({ script: goodScript({ tools: tools("Jane's Bank Link") }) });
          const third = await odd.runner.turn(ask());
          expect(!third.ok && third.detail).toBe(`${HEAD} (connector: another connector) ${TAIL} Nothing was typed.`);
          await idle(odd.runner);
          // The answer, the catalog and the turn's record carry our words, never the label read from the page; only the local row has it.
          expect(JSON.stringify([third, odd.store.seatCatalog(SITE), odd.store.seatTurns()[0]])).not.toContain("Jane");
          expect(odd.toolNotes).toEqual([[SITE, ["Jane's Bank Link"], "temporary"]]);
        }),
      );
    });

    it("names only the connector rows: another kind on beside them (Canvas) stays a kind and is never called another connector", async () => {
      await withNames(["Personal Finance"], () =>
        lend(async () => {
          const main = [...MAIN.slice(0, 2), ["menuitemcheckbox", "true", "Canvas", ""]];
          const script = { lines: [...click(), ...js(S.menuCode, { seat: "menu", steady: true, items: main }), ...click(), ...js(S.menuCode, { seat: "menu", steady: true, items: more("Personal Finance") }), ...key("Escape")] };
          const h = harness({ script: goodScript({ tools: script }) });
          const answer = await h.runner.turn(ask());
          expect(!answer.ok && answer.detail).toBe(`${HEAD} (canvas, connector: Personal Finance) ${TAIL} Nothing was typed.`);
        }),
      );
    });

    it("says another connector where the site's table names none", async () => {
      await lend(async () => {
        const h = harness({ script: goodScript({ tools: tools("Personal Finance") }) });
        const answer = await h.runner.turn(ask());
        expect(!answer.ok && answer.detail).toBe(`${HEAD} (connector: another connector) ${TAIL} Nothing was typed.`);
      });
    });
  });

  it("matches the row's name exactly, and tolerates nothing where a rule names none", async () => {
    await lend(async () => {
      for (const name of ["plaid", "Plaid ", "Plaid Link", "Not Plaid", "PLAID"]) {
        const h = harness({ script: goodScript({ tools: tools(name) }) });
        const answer = await h.runner.turn(ask());
        // A trailing space is trimmed by the read as every label is; the others are other rows.
        expect(answer.ok).toBe(name === "Plaid ");
      }
    });
    await lend(async () => {
      const h = harness({ script: goodScript({ tools: tools("Plaid") }) });
      expect(await h.runner.turn(ask())).toMatchObject({ ok: false, error: "unavailable", kind: "tools", sent: false });
    }, []);
  });

  it("proceeds with Plaid on when the menu read its name behind an avatar initial, and still refuses another connector by its real name", async () => {
    // Card C5: the code now gives "Plaid" for the row whose first line was "P" (test/seat-snippets.test.ts); here the gate's side of it.
    await lend(async () => {
      const ok = harness({ script: goodScript({ tools: tools("Plaid") }) });
      expect(await ok.runner.turn(ask())).toMatchObject({ ok: true, response: { by: { tools: ["search", "connector"] } } });
      // A "P" is not tolerated: had the read still given the initial, the turn refuses and the event names it.
      const initial = harness({ script: goodScript({ tools: tools("P") }) });
      const refused = await initial.runner.turn(ask());
      expect(refused).toMatchObject({ ok: false, error: "unavailable", kind: "tools", sent: false });
      await idle(initial.runner);
      expect(initial.events.find((e) => e.type === "seat.failed")!.msg).toContain('; on and not tolerated: "P"');
    });
  });

  it("names the blocking labels in the failed event only, never in the answer, the stored error, or where nothing was refused", async () => {
    await lend(async () => {
      const h = harness({ script: goodScript({ tools: tools("Plaid", "Other connector", "Third one") }) });
      const answer = await h.runner.turn(ask());
      await idle(h.runner);
      expect(answer).toMatchObject({ ok: false, error: "unavailable", kind: "tools", sent: false });
      // Plaid is tolerated, so it is not named; the other two are, in the event.
      expect(h.events.find((e) => e.type === "seat.failed")!.msg).toContain('; on and not tolerated: "Other connector", "Third one"');
      expect(JSON.stringify(answer)).not.toContain("Other connector");
      expect(h.store.seatTurns()[0]!.error ?? "").not.toContain("Other connector");
      // A turn that passes names nothing; a refusal for another cause names nothing.
      const fine = harness({ script: goodScript({ tools: tools("Plaid") }) });
      await fine.runner.turn(ask());
      await idle(fine.runner);
      expect(fine.events.map((e) => e.msg).join("\n")).not.toContain("on and not tolerated");
    });
  });

  it("is claude.ai's rule alone, and the standing mark and the catalog reading leave it out too", () => {
    expect(SITE_DRIVERS["claude.ai"].tools.tolerated).toEqual(["Plaid"]);
    expect(SITE_DRIVERS["chatgpt.com"].tools.tolerated ?? []).toEqual([]);
    expect(SITE_DRIVERS["gemini.google.com"].tools.tolerated).toEqual(["Personal Intelligence"]);
    expect(isTolerated(SITE_DRIVERS["claude.ai"], "Plaid")).toBe(true);
    expect(isTolerated(SITE_DRIVERS["claude.ai"], "plaid")).toBe(false);
    expect(isTolerated(SITE_DRIVERS["claude.ai"], "Plaid 2")).toBe(false);
    // refusingKinds: Plaid alone refuses nothing; Plaid and another connector refuse as a connector; a read with no labels is as it was.
    expect(refusingKinds("claude.ai", { kinds: ["connector"], labels: ["Plaid"] })).toEqual([]);
    expect(refusingKinds("claude.ai", { kinds: ["connector"], labels: ["Plaid", "Another"] })).toEqual(["connector"]);
    expect(refusingKinds("claude.ai", { kinds: ["connector"] })).toEqual(["connector"]);
    expect(refusingKinds("claude.ai", { kinds: ["browser", "connector"], labels: ["Claude in Chrome", "Plaid"] })).toEqual([]);
    const menu = (...rows: [string, string][]) => [{ steady: true, items: [["menuitem", null, "Claude in Chrome", ""], ...rows.map(([label, state]) => ["switch", state, label, ""])] }] as never;
    expect(codedToolsOn("claude.ai", menu(["Plaid", "true"]), true)).toEqual([]);
    expect(codedToolsOn("claude.ai", menu(["Plaid", "true"], ["Another", "true"]), true)).toEqual(["connector"]);
  });
});

describe("the account's acting switch around a turn that does not act (card k5, plan b178424)", () => {
  // gemini's harness with its driver lent a row that stands for claude.ai's "Claude in Chrome": a browser tool whose
  // switch is the account's.
  const ROW = "Browser helper";
  const menu = (state: string) => ({ seat: "menu", steady: true, items: [["menuitemcheckbox", state, ROW, ""], ["menuitemcheckbox", "false", "Canvas", ""], ["menuitemcheckbox", "false", "Guided learning", ""]] });
  const switchTurn = (state: string) => ({ lines: [...click(), ...click(), ...click(), ...js(S.menuCode, menu(state)), ...key("Escape")] });
  const lend = async (run: () => Promise<void>) => {
    const driver = SITE_DRIVERS[SITE] as unknown as { actingOffForAccount: unknown; tools: { kinds: unknown[] } };
    const before = { rule: driver.actingOffForAccount, tools: driver.tools };
    driver.actingOffForAccount = { name: ROW, row: /^Browser helper$/i };
    driver.tools = { ...before.tools, kinds: [[/browser helper/i, "browser"], ...before.tools.kinds] };
    try {
      await run();
    } finally {
      driver.actingOffForAccount = before.rule;
      driver.tools = before.tools;
    }
  };
  /** One, the tools read with the row on, the switch made, then the good turn; at the close the read back, the click, the tabs. */
  const switched = (over: { after?: object[]; back?: object[] } = {}) => {
    const g = goodScript({ tools: toolsRead(menu("true").items) }) as { lines: string[] }[];
    return [g[0]!, g[1]!, switchTurn("false"), ...(over.after ?? g.slice(2)), ...(over.back ?? [{ lines: js(S.menuCode, menu("false")) }, switchTurn("true"), { lines: step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.") }])];
  };

  it("reads the switch's state from the last menu read that lists its row", () => {
    expect(switchState([menu("true") as never], /^Browser helper$/i)).toBe("on");
    expect(switchState([menu("true") as never, menu("false") as never], /^Browser helper$/i)).toBe("off");
    expect(switchState([{ seat: "menu", steady: true, items: [["menuitem", null, "Canvas", ""]] } as never], /^Browser helper$/i)).toBeNull();
  });

  it("switches it off for the turn after marking it, and back on at the close: the trace says so, the mark goes", async () => {
    await lend(async () => {
      const h = harness({ script: switched() });
      const marks: unknown[] = [];
      const mark = h.store.markSeatSwitch.bind(h.store);
      h.store.markSeatSwitch = (site, name, at) => (marks.push(h.store.seatSwitchMarks().length), mark(site, name, at));
      const answer = await h.runner.turn(ask());
      expect(answer).toMatchObject({ ok: true });
      expect(answer.ok && !("status" in answer) && answer.response.by.tools).not.toContain("browser");
      expect(answer.trace.map((t) => t.status)).toEqual(["opened", "selected", "switched_off", "sent", "generating", "finished", "switched_on"]);
      expect(marks).toEqual([0]);
      expect(h.store.seatSwitchMarks()).toEqual([]);
      // Plan ec3eaa7: the record says the switch was made and put back.
      expect(h.store.seatTurns()[0]!.timings).toMatchObject({ switched: 1, switchedBack: 1 });
      const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
      expect(users[2]).toContain(`click the row "${ROW}" once: the row itself, never the small switch inside it`);
      expect(h.events.some((e) => e.type === "seat.not_restored")).toBe(false);
    });
  });

  // Card P1d (§14.2a, ruling 3): the switch is in the hold's document before the click; ruling 1: only the holder puts a switch back.
  it("has the hold's document written with the switch mark before the click, and puts nothing back where the site is held elsewhere", async () => {
    await lend(async () => {
      const seen: number[] = [];
      const holder: { h?: ReturnType<typeof harness> } = {};
      const h = harness({ script: switched(), carry: async (_site, turnStart) => void (turnStart || seen.push(holder.h!.store.seatSwitchMarks().length)) });
      holder.h = h;
      expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
      expect(seen[0]).toBe(1);
      // A mark left by a dead turn, the site now held by a peer: nothing is browsed and the mark stays for the holder.
      const before = h.said().length;
      const away = harness({ elsewhere: () => true });
      away.store.markSeatSwitch(SITE, ROW);
      expect(await away.runner.restoreSwitches()).toBe(true);
      expect(away.store.seatSwitchMarks()).toHaveLength(1);
      expect(away.said()).toHaveLength(before);
    });
  });

  it("card DT1: the hold's document is written for the turn's start, once its row is in the store and before the page is touched; a document that cannot be written is said and the turn goes on", async () => {
    await lend(async () => {
      const calls: { turnStart: boolean | undefined; running: number; sent: number }[] = [];
      const holder: { h?: ReturnType<typeof harness> } = {};
      const h = harness({
        script: goodScript(),
        carry: async (_site, turnStart) => {
          calls.push({ turnStart, running: holder.h!.store.seatTurns().filter((t) => t.outcome === "running").length, sent: holder.h!.said().length });
        },
      });
      holder.h = h;
      expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
      const start = calls.filter((c) => c.turnStart);
      expect(start).toHaveLength(1);
      expect(start[0]!.running).toBe(1);
      const failing = harness({ script: goodScript(), carry: async (_site, turnStart) => { if (turnStart) throw new Error("the document was not written"); } });
      expect(await failing.runner.turn(ask())).toMatchObject({ ok: true });
      expect(failing.events.filter((e) => e.type === "seat.carry_failed")).toHaveLength(1);
    });
  });

  it("puts it back after a turn that failed once sent, and keeps the mark, said, when it cannot read it back on", async () => {
    await lend(async () => {
      const g = goodScript() as { lines: string[] }[];
      const empty = { lines: [...js(S.reply(0), { seat: "reply", offset: 0, len: 0, part: "" })] };
      const h = harness({ script: switched({ after: [g[2]!, g[3]!, settled(""), settled(""), empty, g[7]!, g[8]!] }) });
      expect(await h.runner.turn(ask())).toMatchObject({ ok: false, error: "failed" });
      expect(h.store.seatSwitchMarks()).toEqual([]);
      // A turn that failed still records the switch made and put back.
      expect(h.store.seatTurns()[0]!.timings).toMatchObject({ switched: 1, switchedBack: 1 });
      // The read back never shows it on: the mark stays and the runner says so.
      const stuck = harness({ script: switched({ back: [{ lines: js(S.menuCode, menu("false")) }, switchTurn("false"), { lines: [] }] }) });
      expect(await stuck.runner.turn(ask())).toMatchObject({ ok: true });
      expect(stuck.store.seatSwitchMarks()).toMatchObject([{ site: SITE, name: ROW, found: "on" }]);
      expect(stuck.store.seatTurns()[0]!.timings).toMatchObject({ switched: 1, switchedBack: 0 });
      expect(stuck.events.find((e) => e.type === "seat.not_restored")!.msg).toContain(`switched "${ROW}" off for the turn and could not read it back on`);
    });
  });

  it("tries once more right after a turn that could not read it back on; a turn that comes meanwhile waits for that one click", async () => {
    await lend(async () => {
      const asked: string[] = [];
      let on = false;
      const browseOnce: SeatRunnerDeps["browseOnce"] = async (request) => {
        asked.push(request.prompt);
        await new Promise((done) => setTimeout(done, 5));
        if (request.prompt.includes("click the row")) on = !on;
        request.rules!.snippets!.onResult(S.menuCode, JSON.stringify(menu(on ? "true" : "false")), false);
        return {} as never;
      };
      const h = harness({ putBackRetry: true, browseOnce, script: switched({ back: [{ lines: [] }, { lines: [] }] }) });
      expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
      await idle(h.runner);
      // The site's next turn or reading asks for the same while it runs.
      expect(await Promise.all([h.runner.restoreSwitches(SITE), h.runner.restoreSwitches()])).toEqual([true, true]);
      expect(on).toBe(true);
      expect(asked.filter((p) => p.includes("click the row"))).toHaveLength(1);
      expect(h.store.seatSwitchMarks()).toEqual([]);
      expect(h.store.seatTurns()[0]!.timings).toMatchObject({ switched: 1, switchedBack: 0 });
      expect(h.events.map((e) => e.type).filter((t) => t.startsWith("seat.not_restored") || t.startsWith("seat.switch_restored"))).toEqual(["seat.not_restored", "seat.switch_restored"]);
    });
  });

  it("refuses the turn, nothing typed, when one click does not read it off; and leaves a switch found off alone", async () => {
    await lend(async () => {
      const g = goodScript({ tools: toolsRead(menu("true").items) }) as { lines: string[] }[];
      const h = harness({ script: [g[0]!, g[1]!, switchTurn("true"), g[8]!] });
      expect(await h.runner.turn(ask())).toMatchObject({ ok: false, error: "unavailable", kind: "tools", sent: false });
      expect(h.store.seatSwitchMarks()).toEqual([]);
      // The two harnesses share this test's log: only the second turn's messages are read.
      const seen = h.said().length;
      const off = harness({ script: goodScript({ tools: toolsRead(menu("false").items) }) });
      const answer = await off.runner.turn(ask());
      expect(answer).toMatchObject({ ok: true });
      expect(answer.trace.map((t) => t.status)).not.toContain("switched_off");
      expect(off.said().slice(seen).some((m) => m.type === "user" && m.message!.content.includes("click the row"))).toBe(false);
      expect(off.store.seatSwitchMarks()).toEqual([]);
    });
  });

  it("never touches it on an acting first answer", async () => {
    await lend(async () => {
      const h = harness({ script: goodScript({ tools: toolsRead(menu("true").items) }) });
      const answer = await h.runner.turn(ask({ acting: true, step: "respond" }));
      expect(answer).toMatchObject({ ok: true, response: { by: { acting: true } } });
      expect(answer.ok && !("status" in answer) && answer.response.by.tools).toContain("browser");
      expect(h.said().some((m) => m.type === "user" && m.message!.content.includes("click the row"))).toBe(false);
      expect(h.store.seatSwitchMarks()).toEqual([]);
    });
  });

  // Card CO2: a grade's input is other models' text, so the browser goes off for it although it acts.
  it("switches it off for an acting grade and synthesize, and back on; the turn is taken only where the site's table says so", async () => {
    await lend(async () => {
      const chat = SITE_RULES[SITE].modes.find((m) => m.id === "chat") as { actsWithConnectors?: true };
      for (const step of ["grade", "synthesize"] as const) {
        const refused = harness();
        expect(await refused.runner.turn(ask({ acting: true, step, chat: "ordinary" }))).toMatchObject({ ok: false, kind: "acting", sent: false });
        chat.actsWithConnectors = true;
        try {
          // An ordinary chat's turn: no temporary switch, and the memory read after the media.
          const found2 = { lines: [...opening(), ...found("Flash-Lite", false), ...click(), ...found("Flash-Lite", false), ...click(), ...click(), ...found("Flash", false)] };
          const two = { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...js(S.box, boxOf(TEXT)), ...found("Flash", false)] };
          const [, tools, off, , ...rest] = switched() as { lines: string[] }[];
          const memory = { lines: js(snippetsFor(SITE_DRIVERS[SITE], NAME, TURN_FNS).memoryCode, { seat: "memory", n: 0, unknown: null }) };
          const h = harness({ script: [found2, tools!, off!, two, ...rest.slice(0, 5), memory, ...rest.slice(5)] });
          const answer = await h.runner.turn(ask({ acting: true, step, chat: "ordinary" }));
          expect(answer).toMatchObject({ ok: true, response: { by: { acting: true, chat: "ordinary" } } });
          expect(answer.ok && !("status" in answer) && answer.response.by.tools).not.toContain("browser");
          expect(answer.trace.map((t) => t.status)).toContain("switched_off");
          expect(answer.ok && !("status" in answer) && answer.response.text).toContain("SEAT-OK a1b2c3");
          await idle(h.runner);
          expect(h.store.seatSwitchMarks()).toEqual([]);
        } finally {
          delete chat.actsWithConnectors;
        }
      }
    });
  });

  it("puts a standing mark back before anything else, by a short call that clicks only a switch read off; refuses while it cannot", async () => {
    await lend(async () => {
      const asked: string[] = [];
      let n = 0;
      const browseOnce: SeatRunnerDeps["browseOnce"] = (request) => {
        asked.push(request.prompt);
        request.rules!.snippets!.onResult(S.menuCode, JSON.stringify(menu(n++ === 0 ? "false" : "true")), false);
        return Promise.resolve({} as never);
      };
      const h = harness({ browseOnce });
      h.store.markSeatSwitch(SITE, ROW);
      expect(await h.runner.restoreSwitches()).toBe(true);
      expect(asked).toHaveLength(2);
      expect(asked[0]).not.toContain("click the row");
      expect(asked[1]).toContain(`click the row "${ROW}" once`);
      expect(h.store.seatSwitchMarks()).toEqual([]);
      expect(h.events.map((e) => e.type)).toEqual(["seat.switch_restored"]);
      // Without a way to put it back, a turn on the site is refused before anything opens, the mark kept.
      const bare = harness({});
      bare.store.markSeatSwitch(SITE, ROW);
      expect(await bare.runner.turn(ask())).toMatchObject({ ok: false, turnId: null, error: "unavailable", kind: "tools", sent: false });
      expect(bare.said()).toHaveLength(0);
      expect(bare.store.seatSwitchMarks()).toHaveLength(1);
    });
  });
});

describe("files into a seat (card u2, plan 65e29de)", () => {
  // A plain picture of our own: a PNG's first bytes are enough for the checks; the page is the script's.
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("circle of our own")]);
  const SUM = createHash("sha256").update(PNG).digest("hex");
  const file = (over: Partial<SeatFileClaim> = {}): SeatFileClaim => ({ n: 1, kind: "image", mime: "image/png", bytes: PNG.length, sha256: SUM, name: "circle.png", path: "bridge-outbox/o/bw-1/1", data: PNG, ...over });
  const shows = (pics: number, busy = 0, alert: string | null = null) => js(S.files, { seat: "files", box: true, pics, busy, alert });
  const wait = () => step("computer", { action: "wait", duration: 2, tabId: 1 }, "Waited" + tabs(HOME));
  /** The good turn with the files' own turns: the count before, one paste, and the read at the gate. */
  const withFile = (paste: { lines: string[] }) => {
    const g = goodScript() as { lines: string[] }[];
    return [g[0]!, g[1]!, { lines: shows(0) }, paste, g[2]!, { lines: shows(1) }, ...g.slice(3)];
  };

  it("refuses before anything opens: acting, the chat, the count, the kind, the type and the size", async () => {
    const pasted: string[] = [];
    const h = harness({ setImage: async (f) => (pasted.push(f), true) });
    const refused = async (over: Partial<SeatTurnRequest>) => {
      const answer = await h.runner.turn(ask(over));
      expect(answer.ok).toBe(false);
      return answer as Extract<SeatAnswer, { ok: false }>;
    };
    // Card h1b (contract 1.3.20 §5.7): an acting respond may carry files; the file checks below still apply to it.
    expect(await refused({ acting: true, step: "respond", files: [file({ mime: "image/gif" })] })).toMatchObject({ error: "file_refused", kind: "type", n: 1 });
    // Card f1: our caps, 20 files, 50 MB a file, 200 MB a request.
    expect(await refused({ files: Array.from({ length: 21 }, (_, i) => file({ n: i + 1 })) })).toMatchObject({ error: "file_refused", kind: "count", turnId: null });
    expect(await refused({ files: Array.from({ length: 5 }, (_, i) => file({ n: i + 1, bytes: 45 * 1024 * 1024 })) })).toMatchObject({ error: "file_refused", kind: "size" });
    expect(await refused({ files: [file({ kind: "document" })] })).toMatchObject({ error: "file_refused", kind: "type", n: 1, detail: "file 1 is a document by its kind but a image by its type image/png; gemini.google.com takes only matching claims" });
    expect(await refused({ files: [file({ mime: "image/gif" })] })).toMatchObject({ error: "file_refused", kind: "type", n: 1, detail: "file 1 is image/gif; gemini.google.com takes only image/png, image/jpeg, image/webp" });
    expect(await refused({ files: [file({ bytes: 51 * 1024 * 1024 })] })).toMatchObject({ error: "file_refused", kind: "size", n: 1 });
    const rules = SITE_RULES[SITE].files as unknown as { chats: Record<string, readonly string[]> };
    const chats = rules.chats;
    rules.chats = { ordinary: ["image"] };
    try {
      const answer = await refused({ files: [file()] });
      expect(answer).toMatchObject({ error: "file_refused", kind: "type", detail: "gemini.google.com's temporary chat takes no files" });
      expect(answer.message).toBe("gemini.google.com's temporary chat takes no files. Trying again with the same request will not help.");
      expect(answer).not.toHaveProperty("retry");
      rules.chats = { temporary: ["image"], ordinary: ["image"] };
      expect(await refused({ files: [file({ kind: "pdf", mime: "application/pdf" })] })).toMatchObject({ error: "file_refused", kind: "type", detail: "file 1 is a pdf; gemini.google.com's temporary chat takes only image" });
    } finally {
      rules.chats = chats;
    }
    expect(h.said()).toHaveLength(0);
    expect(pasted).toHaveLength(0);
    expect(h.store.seatTurns()).toHaveLength(0);
    // Without the helper's image write, gemini cannot take a file at all.
    const bare = harness({});
    expect(await bare.runner.turn(ask({ files: [file()] }))).toMatchObject({ ok: false, error: "unavailable", kind: "no_pasteboard" });
  });

  // Plan 0661ce1 (turns 325, 327: a pasted clip sent 20 s after its tile met the site's error; waited 60 s, it was answered).
  it("a video stands in the box for the settle after its tile shows, the gate's file counts are kept, and a deadline too short for it is refused at the start", async () => {
    const MP4 = Buffer.from("not a real clip, our own bytes");
    const clip: SeatFileClaim = { n: 1, kind: "video", mime: "video/mp4", bytes: MP4.length, sha256: createHash("sha256").update(MP4).digest("hex"), name: "clip.mp4", path: "bridge-outbox/o/bw-1/1", data: MP4 };
    const shownAt = (pics: number, loaded = 0) => js(S.files, { seat: "files", box: true, pics, loaded, busy: 0, rm: 1, tiles: 1, alert: null });
    const g = goodScript() as { lines: string[] }[];
    const h = harness({ fileSettleMs: 400, setFile: async () => true, script: [g[0]!, g[1]!, { lines: js(S.files, { seat: "files", box: true, pics: 0, busy: 0, rm: 0, tiles: 0, alert: null }) }, { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...wait(), ...shownAt(0)] }, g[2]!, { lines: shownAt(1, 1) }, ...g.slice(3)] });
    const started = Date.now();
    const answer = await h.runner.turn(ask({ files: [clip] }));
    expect(answer).toMatchObject({ ok: true });
    expect(Date.now() - started).toBeGreaterThanOrEqual(400);
    await idle(h.runner);
    // Card x6: a video whose length ffprobe cannot read is not cut: no `by.cut`, no added line, and the unread one is counted.
    expect("response" in answer && answer.response.by).not.toHaveProperty("cut");
    expect(h.pasted.join("")).toBe(TEXT);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ cut1Unread: 1 });
    expect(h.store.seatTurns()[0]!.by).not.toHaveProperty("cut");
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ settleMs: 400, tilePics: 0, tileLoaded: 0, tileBusy: 0, tileRm: 1, tileTiles: 1, gatePics: 1, gateLoaded: 1, gateBusy: 0, gateRm: 1, gateTiles: 1 });
    // The default is 60 s, said as measured once; a deadline that cannot hold it is refused before anything opens.
    expect(VIDEO_SETTLE_MS).toBe(60_000);
    const short = harness({ fileSettleMs: 120_000, setFile: async () => true });
    const refused = await short.runner.turn(ask({ files: [clip], deadlineMs: Date.now() + 100_000 }));
    expect(refused).toMatchObject({ ok: false, error: "timeout" });
    expect(refused.ok ? "" : refused.detail).toMatch(/^the deadline leaves \d+ s; an input of \d+ characters needs at least \d+ s$/);
    expect(short.store.seatTurns()).toHaveLength(0);
  }, 30_000);

  // Card x6 (plan 07643f6): a gemini chat video over the figure is cut into parts, pasted in order into one message with a line
  // saying they are one video; the figure is passed low and the clip made here (fixtures only).
  it.skipIf(!existsSync(FFMPEG))("cuts a video over the figure into parts, one message with the added line, the settle once, the caller's own record kept", async () => {
    const made = join(dir, "x6-clip");
    mkdirSync(made, { recursive: true });
    const clipFile = join(made, "1.mp4");
    // Six seconds with a keyframe every second, so a cut at about 3 s lands there.
    execFileSync(FFMPEG, ["-v", "error", "-f", "lavfi", "-i", "testsrc=duration=6:size=160x120:rate=10", "-f", "lavfi", "-i", "sine=frequency=440:duration=6", "-c:v", "libx264", "-g", "10", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", clipFile]);
    const bytes = readFileSync(clipFile);
    // The cut is deterministic: do it once beside the test to know the line the turn will type.
    const trial = join(dir, "x6-trial");
    mkdirSync(trial, { recursive: true });
    writeFileSync(join(trial, "1.mp4"), bytes);
    const done = await cutVideo({ file: join(trial, "1.mp4"), n: 1, aboveS: 3.2, signal: new AbortController().signal });
    if (!("cut" in done) || !done.cut) throw new Error("the trial did not cut");
    const line = cutLine("1.mp4", done.parts.map((p) => p.file.split("/").at(-1)!), done.parts.map((p) => p.startS), Math.round(done.totalS));
    const typed = compose([INPUT[0]!, { role: "user", content: line }, INPUT[1]!]);
    expect(typed).toMatch(/^Instructions:\nAnswer in two lines\.\n\nThe attached files 1\.part1of2\.mp4 and 1\.part2of2\.mp4 are one video, 1\.mp4, cut in order: part 1 starts at 0:00, part 2 at 0:0\d; it runs 0:00:0\d in all\. Treat them as one video and give times from its start\.\n\nSay SEAT-OK a1b2c3, then the word zephyrlantern\.$/);
    const claim: SeatFileClaim = { n: 1, kind: "video", mime: "video/mp4", bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), name: "clip.mp4", path: "local", data: bytes };
    const shownAt = (pics: number) => js(S.files, { seat: "files", box: true, pics, loaded: pics, busy: 0, rm: pics, tiles: pics, alert: null });
    const g = goodScript({ two: { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...js(S.box, boxOf(typed)), ...found("Flash", true)] } }) as { lines: string[] }[];
    const paste = (pics: number) => ({ lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...wait(), ...shownAt(pics)] });
    const h = harness({ cutAboveS: 3.2, fileSettleMs: 1_500, setFile: async () => true, script: [g[0]!, g[1]!, { lines: js(S.files, { seat: "files", box: true, pics: 0, busy: 0, rm: 0, tiles: 0, alert: null }) }, paste(1), paste(2), g[2]!, { lines: shownAt(2) }, ...g.slice(3)] });
    const started = Date.now();
    const answer = await h.runner.turn(ask({ files: [claim] }));
    const took = Date.now() - started;
    expect(answer).toMatchObject({ ok: true });
    if (!("response" in answer)) throw new Error("no response");
    // One settle, after the last part's tile (two would take 3 s and more).
    expect(took).toBeGreaterThanOrEqual(1_500);
    expect(took).toBeLessThan(2_900);
    // The answer: the caller's one file; `by.cut` says what was cut; `input` is the caller's own text and file.
    expect(answer.response.by).toMatchObject({ files: 1, cut: [{ n: 1, parts: 2, seconds: Math.round(done.totalS) }] });
    expect(answer.input).toMatchObject({ chars: canon(TEXT).length, fnv: fnv1a(canon(TEXT)), files: [{ n: 1, sha256: claim.sha256 }] });
    // Two parts were pasted as files, in order, then the one message with the added line.
    expect(h.pasted.join("")).toBe(typed);
    await idle(h.runner);
    const row = h.store.seatTurns()[0]!;
    expect(row.by).toMatchObject({ files: 1, cut: [{ n: 1, parts: 2, seconds: Math.round(done.totalS) }] });
    expect(row.timings).toMatchObject({ cut1Parts: 2, cut1S: Math.round(done.totalS), cutChars: line.length, settleMs: 1_500 });
    expect(row.timings).toHaveProperty("cut1Ms");
    expect(row.timings).toHaveProperty("file1");
    expect(row.timings).toHaveProperty("file2");
    expect(row.timings).not.toHaveProperty("file3");
    expect(row.inputChars).toBe(TEXT.length);
    expect(h.events.find((e) => e.type === "seat.completed")!.msg).toMatch(/; cut file 1 \(\d+ s\) into 2 parts in \d+ ms/);
    // The turn's folder, the parts with it, is gone.
    expect(readdirSync(join(dir, "files"))).toEqual([]);
  }, 60_000);

  // Card x7 (plan 5e7c96b; the owner's hand test of 8 December): gemini's error on a media turn comes after the video has loaded; the
  // caller's last user message sent again in the same conversation, with no file, was answered.
  describe("a media turn that meets gemini's error asks once more (card x7)", () => {
    const ERR = "I seem to be encountering an error. Can I try something else for you?";
    const LAST = INPUT[1]!.content;
    const clip = (): SeatFileClaim => {
      const MP4 = Buffer.from("not a real clip, our own bytes");
      return { n: 1, kind: "video", mime: "video/mp4", bytes: MP4.length, sha256: createHash("sha256").update(MP4).digest("hex"), name: "clip.mp4", path: "bridge-outbox/o/bw-1/1", data: MP4 };
    };
    const shownAt = (pics: number) => js(S.files, { seat: "files", box: true, pics, loaded: pics, busy: 0, rm: 1, tiles: 1, alert: null });
    const done = (replies: number, reply: string) => ({ lines: [...js(S.done, { seat: "done", stop: false, send: true, streaming: null, replies }), ...js(S.replySum, { seat: "reply_sum", len: reply.length, fnv: fnv1a(reply) })] });
    const slices = (reply: string) => ({ lines: [...js(S.reply(0), { seat: "reply", offset: 0, len: reply.length, part: reply })] });
    // The turn as the settle test scripts it, up to the first reply; then the message asked again and its polls.
    const script = (first: string, second: string | null) => {
      const g = goodScript({ poll1: done(1, first), poll2: done(1, first), four: slices(first) }) as { lines: string[] }[];
      const again = second === null ? [] : [
        { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...js(S.box, boxOf(LAST)), ...found("Flash", true, 1, "/app/abc")] },
        { lines: key("Return") },
        done(2, second),
        done(2, second),
        slices(second),
      ];
      return [g[0]!, g[1]!, { lines: js(S.files, { seat: "files", box: true, pics: 0, busy: 0, rm: 0, tiles: 0, alert: null }) }, { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...wait(), ...shownAt(0)] }, g[2]!, { lines: shownAt(1) }, g[3]!, g[4]!, g[5]!, g[6]!, ...again, ...g.slice(7)];
    };

    it("sends the caller's last user message again, no file, in the same conversation, and takes that reply", async () => {
      const h = harness({ setFile: async () => true, script: script(ERR, REPLY) });
      const answer = await h.runner.turn(ask({ files: [clip()] }));
      expect(answer).toMatchObject({ ok: true });
      if (!("response" in answer)) throw new Error("no response");
      expect(answer.response.text).toContain("SEAT-OK a1b2c3");
      expect(answer.response.text).not.toContain("encountering an error");
      // The input is the caller's own, once; the asked-again message is the last user message alone (no instructions line, no file).
      expect(answer.input).toMatchObject({ chars: canon(TEXT).length, fnv: fnv1a(canon(TEXT)) });
      expect(h.pasted).toEqual([TEXT, LAST]);
      await idle(h.runner);
      const timings = h.store.seatTurns()[0]!.timings!;
      expect(timings).toMatchObject({ reasked: 1 });
      expect(timings).toHaveProperty("reaskFinished");
      expect(timings).toHaveProperty("finished");
      expect(timings).toHaveProperty("reaskInput");
      expect(h.store.seatTurns()[0]!.outcome).toBe("ok");
    }, 30_000);

    it("ends site_error, kind page, where the second reply is the error too; asks only once", async () => {
      const h = harness({ setFile: async () => true, script: script(ERR, ERR) });
      const answer = await h.runner.turn(ask({ files: [clip()] }));
      expect(answer).toMatchObject({ ok: false, error: "site_error", kind: "page" });
      expect(h.pasted).toEqual([TEXT, LAST]);
      await idle(h.runner);
      expect(h.store.seatTurns()[0]!.timings).toMatchObject({ reasked: 1 });
    }, 30_000);

    // Card x7a: the message asked again that did not go (its text still in the box, no reply, no stop control, two polls running) ends the
    // turn at once as the site's error, not at the deadline; the draft is cleared at the close.
    it("ends site_error, kind page, at once where the message asked again did not go, and says so", async () => {
      const holding = { lines: [...js(S.done, { seat: "done", stop: false, send: true, streaming: null, replies: 1 }), ...js(S.replySum, { seat: "reply_sum", len: ERR.length, fnv: fnv1a(ERR) }), ...js(S.box, boxOf(LAST))] };
      const closeBox = { lines: [...click(), ...js(S.box, { ...boxOf(LAST), len: 0 }), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
      const full = script(ERR, ERR);
      // The turn as scripted up to the message asked again and its send (twelve steps); then two polls that find it still in the box; then the close.
      const h = harness({ setFile: async () => true, script: [...full.slice(0, 12), holding, holding, closeBox] });
      const started = Date.now();
      const answer = await h.runner.turn(ask({ files: [clip()] }));
      expect(Date.now() - started).toBeLessThan(20_000);
      expect(answer).toMatchObject({ ok: false, error: "site_error", kind: "page" });
      expect(answer.ok ? "" : answer.detail).toBe("gemini.google.com showed its error where the reply goes; the message asked again could not be sent (the box still held it 2 polls after the send, with no reply or stop control)");
      expect(h.pasted).toEqual([TEXT, LAST]);
      await idle(h.runner);
      expect(h.store.seatTurns()[0]!.timings).toMatchObject({ reasked: 1, reaskUnsent: 1, boxHeld: 2, boxLeft: 0 });
    }, 30_000);

    it("never asks again on a turn with no media, and only gemini's chat carries the rule", async () => {
      const plain = harness({ script: goodScript({ poll1: done(1, ERR), poll2: done(1, ERR), four: slices(ERR) }) });
      expect(await plain.runner.turn(ask())).toMatchObject({ ok: false, error: "site_error", kind: "page" });
      expect(plain.pasted).toEqual([TEXT]);
      await idle(plain.runner);
      expect(plain.store.seatTurns()[0]!.timings).not.toHaveProperty("reasked");
      // Only gemini's chat carries the rule; the catalog says so.
      expect(SITE_RULES["gemini.google.com"].files.reaskMedia).toBe(true);
      expect(SITE_RULES["chatgpt.com"].files.reaskMedia).toBeUndefined();
      expect(SITE_RULES["claude.ai"].files.reaskMedia).toBeUndefined();
    }, 30_000);
  });

  // Card x8 (plan 9a4fe4c): a request's video totals at most what gemini's one message takes (an hour; passed low here), the files' lengths
  // summed, one second allowed; over it is refused before anything opens, kind size.
  it.skipIf(!existsSync(FFMPEG))("refuses a request whose video totals more than the figure for one message, before anything opens", async () => {
    const made = join(dir, "x8-clips");
    mkdirSync(made, { recursive: true });
    const clipFile = join(made, "1.mp4");
    execFileSync(FFMPEG, ["-v", "error", "-f", "lavfi", "-i", "testsrc=duration=6:size=160x120:rate=10", "-c:v", "libx264", "-g", "10", "-pix_fmt", "yuv420p", clipFile]);
    const bytes = readFileSync(clipFile);
    const claim = (n: number): SeatFileClaim => ({ n, kind: "video", mime: "video/mp4", bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), name: `clip${n}.mp4`, path: "local", data: bytes });
    // Two 6 s clips are 12 s against a figure of 8 s (9 with the second allowed).
    const h = harness({ videoSeconds: 8, cutAboveS: 0, setFile: async () => true });
    const refused = await h.runner.turn(ask({ files: [claim(1), claim(2)] }));
    expect(refused).toMatchObject({ ok: false, error: "file_refused", kind: "size" });
    expect(refused.ok ? "" : refused.detail).toBe("the request's video runs 0:00:12, over gemini's 8 seconds of video in one message");
    expect(h.said()).toHaveLength(0);
    expect(h.store.seatTurns()).toHaveLength(0);
    expect(readdirSync(join(dir, "files"))).toEqual([]);
    // One of them is within it, and the refusal is not its: the turn goes on to its files (and meets this test's missing script instead).
    const within = harness({ videoSeconds: 8, cutAboveS: 0, fileWaitMs: 50, setFile: async () => true });
    const one = await within.runner.turn(ask({ files: [claim(1)] }));
    expect(one.ok ? "" : one.detail).not.toMatch(/of video in one message/);
    // A length that cannot be read counts nothing: junk bytes are not refused, however low the figure.
    const junk: SeatFileClaim = { n: 1, kind: "video", mime: "video/mp4", bytes: 6, sha256: createHash("sha256").update("junk!!").digest("hex"), name: "j.mp4", path: "local", data: Buffer.from("junk!!") };
    const unread = harness({ videoSeconds: 1, cutAboveS: 0, fileWaitMs: 50, setFile: async () => true });
    const kept = await unread.runner.turn(ask({ files: [junk] }));
    expect(kept.ok ? "" : kept.detail).not.toMatch(/of video in one message/);
  }, 60_000);

  // Card x6: a video that would need more than 10 parts is refused before anything opens, its length named, kind size.
  it.skipIf(!existsSync(FFMPEG))("refuses a video that would need more than 10 parts, file_refused kind size, before anything opens", async () => {
    const made = join(dir, "x6-long");
    mkdirSync(made, { recursive: true });
    const clipFile = join(made, "1.mp4");
    execFileSync(FFMPEG, ["-v", "error", "-f", "lavfi", "-i", "testsrc=duration=6:size=160x120:rate=10", "-c:v", "libx264", "-g", "10", "-pix_fmt", "yuv420p", clipFile]);
    const bytes = readFileSync(clipFile);
    const claim: SeatFileClaim = { n: 1, kind: "video", mime: "video/mp4", bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), name: "clip.mp4", path: "local", data: bytes };
    // 6 s at a figure of 0.5 s would be 12 parts.
    const h = harness({ cutAboveS: 0.5, setFile: async () => true });
    const refused = await h.runner.turn(ask({ files: [claim] }));
    expect(refused).toMatchObject({ ok: false, error: "file_refused", kind: "size", n: 1 });
    expect(refused.ok ? "" : refused.detail).toMatch(/^file 1 runs 0:00:0\d, over our cap of 0 minutes of video \(10 parts of 0 minutes\); it would need 12 parts$/);
    expect(h.said()).toHaveLength(0);
    expect(h.store.seatTurns()).toHaveLength(0);
    expect(readdirSync(join(dir, "files"))).toEqual([]);
  }, 30_000);

  // Card x1 (plan 35f8cc7): the handoff extension's way in, where the page shows its mark.
  describe("by the handoff extension", () => {
    const REF = "0123456789abcdef0123456789abcdef";
    const ext = (over: object = {}) => js(S.files, { seat: "files", box: true, pics: 0, busy: 0, rm: 0, tiles: 0, alert: null, ext: "0.1.0", ...over });
    const word = (att: string, pics = 1) => js(S.files, { seat: "files", box: true, pics, busy: 0, rm: pics, tiles: pics, alert: null, ext: "0.1.0", att });
    const fixedRef = () => new Handoffs(undefined, () => REF);
    const script = (file: string[], escape = true) => {
      const g = goodScript() as { lines: string[] }[];
      return [g[0]!, g[1]!, { lines: ext() }, { lines: [...click(), ...js(S.attach(REF, 1), { seat: "attach", ok: true }), ...wait(), ...file] }, ...(escape ? [{ lines: key("Escape") }] : []), g[2]!, { lines: shows(1) }, ...g.slice(3)];
    };

    it("names the file by a reference the daemon issued, sets nothing on the clipboard, and ends the reference with the turn", async () => {
      const handoff = fixedRef();
      const set: string[] = [];
      const h = harness({ handoff, setImage: async (f) => (set.push(f), true), setFile: async (f) => (set.push(f), true), script: script(word("1:set")) });
      const answer = await h.runner.turn(ask({ files: [file()] }));
      expect(answer).toMatchObject({ ok: true, response: { by: { files: 1 } }, input: { files: [{ n: 1, sha256: SUM }] } });
      // Only the message went through the pasteboard; the file did not.
      expect(set).toEqual([]);
      expect(handoff.standing).toBe(0);
      await idle(h.runner);
      expect(h.store.seatTurns()[0]!.timings).toMatchObject({ handoff: 1 });
      const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
      expect(users[3]).toContain(`Run this code: ${S.attach(REF, 1)}`);
      expect(users[3]).toContain('Click the "+" button at the left of the prompt box');
      expect(users[3]).toContain("click nothing in that menu");
      expect(users[3]).not.toContain("clipboard");
      expect(users[4]).toContain("Press the key Escape once");
      // The reference is in the driver's own messages and nowhere in what is kept.
      expect(JSON.stringify(h.events)).not.toContain(REF);
      expect(JSON.stringify(h.store.seatTurns())).not.toContain(REF);
      expect(JSON.stringify(answer)).not.toContain(REF);
    });

    it("keeps the site's own way where the page does not show the extension", async () => {
      const handoff = new Handoffs();
      const set: string[] = [];
      const h = harness({ handoff, setImage: async (f) => (set.push(f), true), script: withFile({ lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...wait(), ...shows(1)] }) });
      expect(await h.runner.turn(ask({ files: [file()] }))).toMatchObject({ ok: true });
      expect(set).toHaveLength(1);
      expect(handoff.counts.issued).toBe(0);
      await idle(h.runner);
      expect(h.store.seatTurns()[0]!.timings).toMatchObject({ handoff: 0 });
    });

    it("fails file_refused with the extension's own reason when it refuses, nothing sent, and ends the reference", async () => {
      const handoff = fixedRef();
      const g = goodScript() as { lines: string[] }[];
      const h = harness({ handoff, setImage: async () => true, setFile: async () => true, script: [g[0]!, g[1]!, { lines: ext() }, { lines: [...click(), ...js(S.attach(REF, 1), { seat: "attach", ok: true }), ...wait(), ...word("1:refused:no_input", 0)] }, ...g.slice(2).slice(-1)] });
      const answer = await h.runner.turn(ask({ files: [file()] }));
      expect(answer).toMatchObject({ ok: false, error: "file_refused", detail: "the handoff extension refused file 1 (no_input); nothing was sent", sent: false });
      expect(handoff.standing).toBe(0);
      await idle(h.runner);
      expect(JSON.stringify(h.events)).not.toContain(REF);
    });

    it("waits past the file wait while the extension's megabytes rise, and sets the file when it lands (card x4a)", async () => {
      const handoff = fixedRef();
      const g = goodScript() as { lines: string[] }[];
      const poll = (att: string, pics: number) => ({ lines: [...wait(), ...word(att, pics)] });
      const h = harness({
        handoff, setImage: async () => true, setFile: async () => true, fileWaitMs: 1, fileSettleMs: 0,
        script: [g[0]!, g[1]!, { lines: ext() }, { lines: [...click(), ...js(S.attach(REF, 1), { seat: "attach", ok: true }), ...wait(), ...word("1:working:3", 0)] }, poll("1:working:35", 0), poll("1:working:200", 0), poll("1:set", 1), { lines: key("Escape") }, g[2]!, { lines: shows(1) }, ...g.slice(3)],
      });
      const answer = await h.runner.turn(ask({ files: [file()] }));
      expect(answer).toMatchObject({ ok: true, response: { by: { files: 1 } } });
      expect(handoff.standing).toBe(0);
    });

    it("ends the wait at the file wait where the megabytes stand still, saying the last word with them (card x4a)", async () => {
      const handoff = fixedRef();
      const g = goodScript() as { lines: string[] }[];
      const poll = (att: string) => ({ lines: [...wait(), ...word(att, 0)] });
      const h = harness({ handoff, setImage: async () => true, setFile: async () => true, fileWaitMs: 1, handoffMoveMs: 0, script: [g[0]!, g[1]!, { lines: ext() }, { lines: [...click(), ...js(S.attach(REF, 1), { seat: "attach", ok: true }), ...wait(), ...word("1:working:35", 0)] }, poll("1:working:35"), ...g.slice(2).slice(-1)] });
      const answer = await h.runner.turn(ask({ files: [file()] }));
      expect(answer).toMatchObject({ ok: false, error: "file_refused" });
      expect(answer.ok ? "" : answer.detail).toContain(`the extension's last word was "1:working:35"`);
      expect(handoff.standing).toBe(0);
    });

    describe("the site's own upload after the extension's set (card x4b)", () => {
      // A clock that runs a second a look, so a wait of seconds is measured in looks, not in real time.
      const ticking = () => {
        let t = Date.parse("2026-12-08T00:00:00Z");
        return () => new Date((t += 1000));
      };
      const bigClip = (): SeatFileClaim => ({ n: 1, kind: "video", mime: "video/mp4", bytes: 20_000_000, sha256: "ab".repeat(32), name: "clip.mp4", path: "bridge-outbox/o/bw-1/1" });
      const sparse: SeatRunnerDeps["fetchFileTo"] = async (_id, claim, dest) => {
        writeFileSync(dest, "");
        truncateSync(dest, claim.bytes);
        return { bytes: claim.bytes, sha256: claim.sha256 };
      };
      const busy = (att: string, busyNow: number, pics = 1) => js(S.files, { seat: "files", box: true, pics, busy: busyNow, rm: pics, tiles: pics, alert: null, ext: "0.1.0", att });
      const poll = (att: string, busyNow: number) => ({ lines: [...wait(), ...busy(att, busyNow)] });
      const run = (busyPolls: number, extra: Partial<Parameters<typeof harness>[0]> = {}) => {
        const handoff = fixedRef();
        const g = goodScript() as { lines: string[] }[];
        const polls = Array.from({ length: busyPolls }, () => poll("1:set", 1));
        const script = [g[0]!, g[1]!, { lines: ext() }, { lines: [...click(), ...js(S.attach(REF, 1), { seat: "attach", ok: true }), ...wait(), ...busy("1:set", 1)] }, ...polls];
        return { handoff, h: harness({ handoff, setImage: async () => true, setFile: async () => true, fetchFileTo: sparse, now: ticking(), fileWaitMs: 3_000, fileSettleMs: 0, uploadBytesPerS: 1_000_000, ...extra, script: [...script, poll("1:set", 0), { lines: key("Escape") }, g[2]!, { lines: shows(1) }, ...g.slice(3)] }) };
      };

      it("restarts the file wait at set and gives the file's bytes at the upload rate: a big file busy past the file wait attaches", async () => {
        // The file wait is 3 s and the allowance 20 s more; the box stays busy for several looks, each a second or more.
        const { h, handoff } = run(4);
        const answer = await h.runner.turn(ask({ files: [bigClip()] }));
        expect(answer).toMatchObject({ ok: true, response: { by: { files: 1 } } });
        expect(handoff.standing).toBe(0);
        await idle(h.runner);
        const timings = h.store.seatTurns()[0]!.timings as Record<string, number>;
        expect(timings["file1Set"]).toBeGreaterThanOrEqual(0);
        expect(timings["file1Up"]).toBeGreaterThan(3_000);
        expect(timings["file1"]).toBeGreaterThanOrEqual(timings["file1Up"]!);
      });

      it("ends a file still busy past the scaled wait, saying the extension's last word was set and how long it waited", async () => {
        const { h } = run(60);
        const answer = await h.runner.turn(ask({ files: [bigClip()] }));
        expect(answer).toMatchObject({ ok: false, error: "file_refused" });
        expect(answer.ok ? "" : answer.detail).toMatch(/did not show file 1 attached within 23 s of the extension's set/);
        expect(answer.ok ? "" : answer.detail).toContain(`the extension's last word was "1:set"`);
      });

      it("keeps the plain file wait on a file the extension never said set for", async () => {
        const handoff = fixedRef();
        const g = goodScript() as { lines: string[] }[];
        const h = harness({ handoff, setImage: async () => true, setFile: async () => true, fetchFileTo: sparse, now: ticking(), fileWaitMs: 3_000, uploadBytesPerS: 1_000_000, script: [g[0]!, g[1]!, { lines: ext() }, { lines: [...click(), ...js(S.attach(REF, 1), { seat: "attach", ok: true }), ...wait(), ...word("1:working", 0)] }, ...Array.from({ length: 20 }, () => ({ lines: [...wait(), ...word("1:working", 0)] })), ...g.slice(2).slice(-1)] });
        const answer = await h.runner.turn(ask({ files: [bigClip()] }));
        expect(answer.ok ? "" : answer.detail).toMatch(/attached within 3 s;/);
      });
    });

    it("records how often the page took the frame out and a stream broke while the file came, and names them in a refusal (card x4c)", async () => {
      const withCuts = (att: string, cuts: string, pics = 1) => js(S.files, { seat: "files", box: true, pics, busy: 0, rm: pics, tiles: pics, alert: null, ext: "0.1.2", att, cuts });
      const handoff = fixedRef();
      const h = harness({ handoff, setImage: async () => true, setFile: async () => true, script: script(withCuts("1:set", "3,1")) });
      expect(await h.runner.turn(ask({ files: [file()] }))).toMatchObject({ ok: true });
      await idle(h.runner);
      expect(h.store.seatTurns()[0]!.timings).toMatchObject({ file1Cuts: 3, file1Breaks: 1 });
      const g = goodScript() as { lines: string[] }[];
      const gone = harness({ handoff: fixedRef(), setImage: async () => true, setFile: async () => true, script: [g[0]!, g[1]!, { lines: ext() }, { lines: [...click(), ...js(S.attach(REF, 1), { seat: "attach", ok: true }), ...wait(), ...withCuts("1:refused:frame_gone:96", "12,0", 0)] }, ...g.slice(2).slice(-1)] });
      const answer = await gone.runner.turn(ask({ files: [file()] }));
      expect(answer.ok ? "" : answer.detail).toBe("the handoff extension refused file 1 (frame_gone, 96 MB in; frames removed and streams broken: 12,0); nothing was sent");
    });

    it("names the megabytes a broken stream, a gone frame and a stall had reached (card x4a)", async () => {
      for (const [att, said] of [["1:refused:stream:35", "(stream, 35 MB in)"], ["1:refused:frame_gone:12", "(frame_gone, 12 MB in)"], ["1:refused:stalled", "(stalled)"]] as const) {
        const handoff = fixedRef();
        const g = goodScript() as { lines: string[] }[];
        const h = harness({ handoff, setImage: async () => true, setFile: async () => true, script: [g[0]!, g[1]!, { lines: ext() }, { lines: [...click(), ...js(S.attach(REF, 1), { seat: "attach", ok: true }), ...wait(), ...word(att, 0)] }, ...g.slice(2).slice(-1)] });
        const answer = await h.runner.turn(ask({ files: [file()] }));
        expect(answer).toMatchObject({ ok: false, error: "file_refused", detail: `the handoff extension refused file 1 ${said}; nothing was sent`, sent: false });
      }
    });

    it("says the extension's last word when the box shows no file in time", async () => {
      const handoff = fixedRef();
      const g = goodScript() as { lines: string[] }[];
      const quiet = { lines: [...click(), ...js(S.attach(REF, 1), { seat: "attach", ok: true }), ...wait(), ...word("1:working", 0)] };
      const h = harness({ handoff, setImage: async () => true, setFile: async () => true, fileWaitMs: 1, script: [g[0]!, g[1]!, { lines: ext() }, quiet, ...g.slice(2).slice(-1)] });
      const answer = await h.runner.turn(ask({ files: [file()] }));
      expect(answer).toMatchObject({ ok: false, error: "file_refused" });
      expect(answer.ok ? "" : answer.detail).toContain(`the extension's last word was "1:working"`);
      expect(handoff.standing).toBe(0);
    });
  });

  it("reads a local_path file from the local-in folder and checks it as inline bytes are: a wrong size or sum, or a symlink put there since, is refused before anything opens (card x3)", async () => {
    const h = harness({ setImage: async () => true });
    const inDir = join(dir, "files", "local-in");
    mkdirSync(inDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(inDir, "c.png"), PNG);
    const local = (over: Partial<SeatFileClaim> = {}) => file({ data: undefined, localFile: "c.png", ...over });
    expect(await h.runner.turn(ask({ files: [local({ sha256: "0".repeat(64) })] }))).toMatchObject({ ok: false, error: "file_refused", kind: "hash", n: 1, turnId: null, sent: false });
    expect(await h.runner.turn(ask({ files: [local({ bytes: PNG.length + 1 })] }))).toMatchObject({ ok: false, error: "file_refused", n: 1, detail: `file 1 is ${PNG.length} bytes, not the ${PNG.length + 1} its request says`, sent: false });
    // The file swapped for a symlink after the request was read.
    rmSync(join(inDir, "c.png"));
    writeFileSync(join(dir, "elsewhere.png"), PNG);
    symlinkSync(join(dir, "elsewhere.png"), join(inDir, "c.png"));
    expect(await h.runner.turn(ask({ files: [local()] }))).toMatchObject({ ok: false, error: "file_refused", n: 1, detail: "file 1's local_path names a symlink, which is not taken", sent: false });
    expect(h.said()).toHaveLength(0);
    expect(h.store.seatTurns()).toHaveLength(0);
  });

  describe("a gemini video of up to 400 MB, streamed (card x4)", () => {
    const MB = 1024 * 1024;
    const clip = (bytes: number, over: Partial<SeatFileClaim> = {}): SeatFileClaim => ({ n: 1, kind: "video", mime: "video/mp4", bytes, sha256: "ab".repeat(32), name: "clip.mp4", path: "bridge-outbox/o/bw-1/1", ...over });
    /** An outbox that fills the destination with a sparse file of the claim's length and says what the claim says (nothing is held in memory). */
    const outbox = (ceilings: number[] = [], say: (claim: SeatFileClaim) => { bytes: number; sha256: string } = (c) => ({ bytes: c.bytes, sha256: c.sha256 })): SeatRunnerDeps["fetchFileTo"] => async (_id, claim, dest, ceiling) => {
      ceilings.push(ceiling);
      writeFileSync(dest, "");
      truncateSync(dest, claim.bytes);
      return say(claim);
    };
    const refused = async (h: ReturnType<typeof harness>, files: SeatFileClaim[], over: Partial<SeatTurnRequest> = {}) => {
      const answer = await h.runner.turn(ask({ files, ...over }));
      expect(answer.ok).toBe(false);
      return answer as Extract<SeatAnswer, { ok: false }>;
    };

    it("takes a video and audio file of 400 MB on gemini's chat, and refuses 400 MB and a byte, a 51 MB image, and two 300 MB videos on their total", async () => {
      const h = harness({ setImage: async () => true, setFile: async () => true, fetchFile: async () => Promise.reject(new Error("storage: 404")) });
      // Past the claim check: the turn goes on to fetch, which this outbox fails (kind fetch), so the cap did not refuse it.
      expect(await refused(h, [clip(400 * MB)])).toMatchObject({ error: "file_refused", kind: "fetch", n: 1 });
      expect(await refused(h, [clip(400 * MB, { kind: "audio", mime: "audio/mpeg", name: "a.mp3" })])).toMatchObject({ error: "file_refused", kind: "fetch", n: 1 });
      expect(await refused(h, [clip(400 * MB + 1)])).toMatchObject({ error: "file_refused", kind: "size", detail: `the request's files are ${400 * MB + 1} bytes together, over our cap of ${400 * MB} a request` });
      expect(await refused(h, [clip(51 * MB, { kind: "image", mime: "image/png", name: "c.png" })])).toMatchObject({ error: "file_refused", kind: "size", n: 1, detail: `file 1 is ${51 * MB} bytes, over our cap of ${50 * MB}` });
      expect(await refused(h, [clip(300 * MB), clip(300 * MB, { n: 2, name: "b.mp4" })])).toMatchObject({ error: "file_refused", kind: "size", detail: `the request's files are ${600 * MB} bytes together, over our cap of ${400 * MB} a request` });
      // A request not carrying one keeps 200 MB a request.
      expect(await refused(h, [clip(30 * MB, { kind: "image", mime: "image/png" }), clip(30 * MB, { n: 2, kind: "image", mime: "image/png" }), clip(30 * MB, { n: 3, kind: "image", mime: "image/png" }), clip(30 * MB, { n: 4, kind: "image", mime: "image/png" }), clip(30 * MB, { n: 5, kind: "image", mime: "image/png" }), clip(30 * MB, { n: 6, kind: "image", mime: "image/png" }), clip(30 * MB, { n: 7, kind: "image", mime: "image/png" })])).toMatchObject({ error: "file_refused", kind: "size", detail: `the request's files are ${210 * MB} bytes together, over our cap of ${200 * MB} a request` });
      expect(h.said()).toHaveLength(0);
    });

    it("keeps FILE_CAPS on another site: a 51 MB video on chatgpt.com is refused on its size", async () => {
      const chat = { site: "chatgpt.com", readAt: CATALOG.readAt, plan: "Pro", temporaryChat: { label: "Temporary chat" }, memory: null, modes: [{ id: "chat", label: "Chat", via: ["ChatGPT"], address: null, tools: [], effort: null, models: [{ label: "GPT-6 Sol", path: [], names: "GPT-6 Sol", openrouter: null, state: null }] }], levels: {} } as unknown as SeatCatalog;
      const h = harness({ site: "chatgpt.com", catalog: chat, setImage: async () => true, setFile: async () => true });
      const answer = await h.runner.turn(ask({ site: "chatgpt.com", modelLabel: "GPT-6 Sol", files: [clip(51 * MB)] }));
      expect(answer).toMatchObject({ ok: false, error: "file_refused", kind: "size", n: 1, detail: `file 1 is ${51 * MB} bytes, over our cap of ${50 * MB}` });
    });

    it("streams the outbox's file to the turn's folder within the kind's cap, and a wrong length or sum is hash, with the folder gone", async () => {
      const ceilings: number[] = [];
      const h = harness({ setImage: async () => true, setFile: async () => true, fetchFileTo: outbox(ceilings, (c) => ({ bytes: c.bytes, sha256: "0".repeat(64) })) });
      expect(await refused(h, [clip(60 * MB)])).toMatchObject({ error: "file_refused", kind: "hash", n: 1, detail: "file 1's sha256 is not the one its request says" });
      expect(ceilings).toEqual([400 * MB]);
      const short = harness({ setImage: async () => true, setFile: async () => true, fetchFileTo: outbox([], (c) => ({ bytes: c.bytes - 1, sha256: c.sha256 })) });
      expect(await refused(short, [clip(60 * MB)])).toMatchObject({ error: "file_refused", kind: "hash", n: 1, detail: `file 1 is ${60 * MB - 1} bytes, not the ${60 * MB} its request says` });
      const long = harness({ setImage: async () => true, setFile: async () => true, fetchFileTo: async () => Promise.reject(new FileTooLarge(60 * MB + 5)) });
      expect(await refused(long, [clip(60 * MB)])).toMatchObject({ error: "file_refused", kind: "size", n: 1, detail: `file 1's answer is ${60 * MB + 5} bytes, over the ${60 * MB} its request says` });
      const down = harness({ setImage: async () => true, setFile: async () => true, fetchFileTo: async () => Promise.reject(new Error("storage: 404")) });
      expect(await refused(down, [clip(60 * MB)])).toMatchObject({ error: "file_refused", kind: "fetch", n: 1 });
      // Every refusal took its folder with it; a file of another site keeps the outbox's ceiling of 50 MB.
      expect(readdirSync(join(dir, "files"))).toEqual([]);
      const png = harness({ setImage: async () => true, setFile: async () => true, fetchFileTo: outbox(ceilings, (c) => ({ bytes: c.bytes, sha256: c.sha256 })) });
      await refused(png, [clip(PNG.length, { kind: "image", mime: "image/png", sha256: SUM })]);
      expect(ceilings.at(-1)).toBe(50 * MB);
    });

    it("sends no file over 50 MB by the page's own way: without the extension's mark the turn ends file_refused kind size, nothing typed or sent", async () => {
      const g = goodScript() as { lines: string[] }[];
      const pasted: string[] = [];
      const h = harness({ handoff: new Handoffs(), setImage: async () => true, setFile: async (f) => (pasted.push(f), true), fetchFileTo: outbox(), script: [g[0]!, g[1]!, { lines: shows(0) }, ...g.slice(2).slice(-1)] });
      const answer = await refused(h, [clip(60 * MB)]);
      expect(answer).toMatchObject({ error: "file_refused", kind: "size", n: 1, sent: false });
      expect(answer.detail).toContain(`file 1 is ${60 * MB} bytes, over our cap of ${50 * MB} for a file that goes in by gemini.google.com's own way; a file that size needs the handoff extension, and the page did not show it; nothing was sent`);
      expect(pasted).toEqual([]);
      expect(h.said().some((m) => m.type === "user" && String(m.message?.content).includes("cmd+v"))).toBe(false);
      await idle(h.runner);
      expect(readdirSync(join(dir, "files"))).toEqual([]);
    });
  });

  it("checks the bytes before anything opens or counts: a wrong sum is hash, an outbox that fails is fetch", async () => {
    const h = harness({ setImage: async () => true, fetchFile: async () => Promise.reject(new Error("storage: 404")) });
    expect(await h.runner.turn(ask({ files: [file({ sha256: "0".repeat(64) })] }))).toMatchObject({ ok: false, error: "file_refused", kind: "hash", n: 1, turnId: null, sent: false });
    const fetched = await h.runner.turn(ask({ files: [file({ data: undefined })] }));
    expect(fetched).toMatchObject({ ok: false, error: "file_refused", kind: "fetch", n: 1, detail: "file 1 could not be fetched (storage: 404)", retry: true });
    expect(h.said()).toHaveLength(0);
    expect(h.store.seatTurns()).toHaveLength(0);
    expect(h.events.map((e) => e.type)).toEqual(["seat.file_refused", "seat.file_refused"]);
    // Plan bc44651: an outbox answer longer than its claim, told by its length, is size.
    const long = harness({ setImage: async () => true, fetchFile: async () => Promise.reject(new FileTooLarge(PNG.length + 9)) });
    expect(await long.runner.turn(ask({ files: [file({ data: undefined })] }))).toMatchObject({ ok: false, error: "file_refused", kind: "size", n: 1, detail: `file 1's answer is ${PNG.length + 9} bytes, over the ${PNG.length} its request says` });
    expect(long.said()).toHaveLength(0);
    expect(JSON.stringify(h.events)).not.toContain("circle");
  });

  it("pastes the picture into the box, waits for it, reads it again at the gate, and answers by.files and input.files", async () => {
    const set: string[] = [];
    let held: Buffer | null = null;
    const h = harness({
      setImage: async (f) => {
        set.push(f);
        held = readFileSync(f);
        return true;
      },
      script: withFile({ lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...wait(), ...shows(1)] }),
    });
    const answer = await h.runner.turn(ask({ files: [file()] }));
    expect(answer).toMatchObject({ ok: true, response: { by: { files: 1, chat: "temporary" } }, input: { files: [{ n: 1, sha256: SUM }] } });
    // Plan d99a224: the driver CLI may read the turn's own folder and nothing wider, the flag last.
    expect(h.spawned).toHaveLength(1);
    expect(h.spawned[0]!.slice(-2)).toEqual(["--add-dir", set[0]!.replace(/\/1\.png$/, "")]);
    // The seat's own start: a mention in a prompt stays text there too, and the call is told its tools' names (test/claude-starts.test.ts).
    expect(h.envs[0]!["CLAUDE_CODE_DISABLE_ATTACHMENTS"]).toBe("1");
    expect(h.spawned[0]![h.spawned[0]!.indexOf("--append-system-prompt") + 1]).toMatch(/select:mcp__claude-in-chrome__/);
    // The helper was given the turn's own copy, named by n, whose folder is gone once the turn ended.
    expect(set).toHaveLength(1);
    expect(set[0]).toMatch(/\/files\/turn-[^/]+\/1\.png$/);
    expect(held!.equals(PNG)).toBe(true);
    expect(readdirSync(join(dir, "files"))).toEqual([]);
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users[2]).toContain(`Run this code: ${S.files}`);
    expect(users[3]).toContain("The clipboard holds file 1, a picture.");
    expect(users[3]).toContain('press the key "cmd+v" once');
    expect(users[3]).toContain("If a file picker or any dialog appears, touch nothing and answer DIALOG.");
    // The record keeps n, kind, bytes and sha256, never the name.
    const done = h.events.find((e) => e.type === "seat.completed")!;
    expect(done.msg).toContain(`files 1 image ${PNG.length} bytes sha256 ${SUM}`);
    expect(done.msg).not.toContain("circle");
  });

  it("gives a turn without files no folder to read", async () => {
    const h = harness({});
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
    expect(h.spawned[0]).not.toContain("--add-dir");
  });

  it("pastes any other file as a reference by the file write and counts it by its remove control (card f1)", async () => {
    const TXT = Buffer.from("a small text of ours\n");
    const text: SeatFileClaim = { n: 1, kind: "text", mime: "text/plain", bytes: TXT.length, sha256: createHash("sha256").update(TXT).digest("hex"), name: "note.txt", path: "local", data: TXT };
    const chip = (rm: number) => js(S.files, { seat: "files", box: true, pics: 0, busy: 0, alert: null, rm });
    const g = goodScript() as { lines: string[] }[];
    const images: string[] = [];
    const files: string[] = [];
    const h = harness({ setImage: async (f) => (images.push(f), true), setFile: async (f) => (files.push(f), true), script: [g[0]!, g[1]!, { lines: chip(0) }, { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...chip(1)] }, g[2]!, { lines: chip(1) }, ...g.slice(3)] });
    expect(await h.runner.turn(ask({ files: [text] }))).toMatchObject({ ok: true, response: { by: { files: 1 } }, input: { files: [{ n: 1 }] } });
    expect(images).toEqual([]);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/\/1\.txt$/);
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users[3]).toContain("The clipboard holds file 1, a file.");
  });

  it("sees a bare-picture reply end on a file turn, over the pictures standing at the send, and counts only its own (plan dc23441, A2)", async () => {
    // Turn 124 (17 November): a synthesize with its own picture attached; the reply a picture with no element of its own
    // was never seen to end. Our picture stands at the send (1); the reply's makes 2.
    const bareDone = (pics: number) => js(S.done, { seat: "done", stop: false, send: true, streaming: null, replies: 0, pics });
    const bareSettled = { lines: [...bareDone(2), ...js(S.replySum, { seat: "reply_sum", len: 0, fnv: fnv1a("") })] };
    const g = goodScript() as { lines: string[] }[];
    const h = harness({
      setImage: async () => true,
      script: [g[0]!, g[1]!, { lines: shows(0) }, { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...shows(1)] }, g[2]!, { lines: shows(1) }, { lines: [...key("Return"), ...bareDone(1)] }, bareSettled, bareSettled, { lines: js(S.mediaCode, { seat: "media", images: 2, downloads: 0 }) }, g[8]!],
    });
    const answer = await h.runner.turn(ask({ files: [file()] }));
    expect(answer).toMatchObject({ ok: true, response: { text: "", media: { images: 1, downloads: 0 }, by: { files: 1 } } });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.find((u) => u.startsWith("Now send the message"))).toContain(`run this code: ${S.done}`);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ picsAtSend: 1 });
  });

  it("pastes a JPEG as a file reference on gemini, counted by its tile (D1, 17 November)", async () => {
    const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46]);
    const jpeg: SeatFileClaim = { n: 1, kind: "image", mime: "image/jpeg", bytes: JPG.length, sha256: createHash("sha256").update(JPG).digest("hex"), name: "c.jpg", path: "local", data: JPG };
    const tile = (n: number) => js(S.files, { seat: "files", box: true, pics: n, busy: 0, alert: null, rm: 0, tiles: n });
    const g = goodScript() as { lines: string[] }[];
    const images: string[] = [];
    const files: string[] = [];
    const h = harness({ setImage: async (f) => (images.push(f), true), setFile: async (f) => (files.push(f), true), script: [g[0]!, g[1]!, { lines: tile(0) }, { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...tile(1)] }, g[2]!, { lines: tile(1) }, ...g.slice(3)] });
    expect(await h.runner.turn(ask({ files: [jpeg] }))).toMatchObject({ ok: true, response: { by: { files: 1 } } });
    expect(images).toEqual([]);
    expect(files[0]).toMatch(/\/1\.jpg$/);
    expect(attachedOver({ seat: "files", box: true, pics: 0, busy: 0, alert: null, rm: 0, tiles: 2 }, { seat: "files", box: true, pics: 0, busy: 0, alert: null, rm: 0, tiles: 0 })).toBe(2);
    // gemini's ordinary chat brings a picture back by its download control: its Copy image path stays temporary.
    expect(copiesImages(SITE_DRIVERS["gemini.google.com"], "chat", true)).toBe(false);
    expect(copiesImages(SITE_DRIVERS["gemini.google.com"], "chat", false)).toBe(true);
  });

  it("counts the larger rise of pictures and remove controls over the count before", () => {
    const at = (pics: number, rm?: number) => ({ seat: "files" as const, box: true, pics, busy: 0, alert: null, ...(rm === undefined ? {} : { rm }) });
    expect(attachedOver(at(1), at(0))).toBe(1);
    expect(attachedOver(at(0, 2), at(0, 0))).toBe(2);
    expect(attachedOver(at(1, 1), at(0, 0))).toBe(1);
    expect(attachedOver(at(2, 1), at(2, 1))).toBe(0);
  });

  it("takes a file the box never shows for the site's refusal: file_refused kind site, its n, nothing sent, no fresh session", async () => {
    const h = harness({ setImage: async () => true, fileWaitMs: 600, script: { sessions: [[goodScript()[0]!, goodScript()[1]!, { lines: shows(0) }, { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...shows(0, 0, "That file type isn't supported")] }]] } });
    const answer = await h.runner.turn(ask({ files: [file()] }));
    expect(answer).toMatchObject({ ok: false, error: "file_refused", kind: "site", n: 1, sent: false });
    expect(answer.ok ? "" : answer.detail).toBe(`gemini.google.com's box did not show file 1 attached within 1 s; it showed "That file type isn't supported"; nothing was sent`);
    expect(answer).not.toHaveProperty("retry");
    await idle(h.runner);
    expect(h.events.some((e) => e.type === "seat.retried")).toBe(false);
    expect(readdirSync(join(dir, "files"))).toEqual([]);
  });
});

describe("a reading's driver refusal reaching the runner (plan 0f0eabd)", () => {
  it("sets the state a turn's refusal sets, and holds requests off until a call runs", async () => {
    const at = new Date("2026-11-12T18:40:00Z");
    const h = harness({ now: () => at, script: { sessions: [goodScript()] } });
    expect(h.runner.driverSaid("chatgpt.com showed a message")).toBeNull();
    expect(h.runner.driverState()).toEqual({ ok: true });
    expect(h.runner.driverSaid("You've hit your session limit")).toEqual({ why: "allowance" });
    // No stated reset: DRIVER_WAIT_MS from now, as a turn's.
    expect(h.runner.driverState()).toEqual({ ok: false, why: "allowance", until: new Date(at.getTime() + DRIVER_WAIT_MS).toISOString() });
    expect(h.runner.driverSaid("Not logged in \u00b7 Please run /login")).toEqual({ why: "signed_out" });
    expect(h.runner.driverState()).toEqual({ ok: false, why: "signed_out" });
    // A stale allowance state gives way to the session-expired ending (30 November), as it does to "Please run /login".
    h.runner.driverOk();
    h.runner.driverSaid("You've hit your session limit");
    expect(h.runner.driverSaid("Failed to authenticate: OAuth session expired and could not be refreshed")).toEqual({ why: "signed_out" });
    expect(h.runner.driverState()).toEqual({ ok: false, why: "signed_out" });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: false, turnId: null, error: "unavailable", kind: "driver", sent: false });
    h.runner.driverOk();
    expect(h.runner.driverState()).toEqual({ ok: true });
  });
});

// Card w1c (wire report w1: turn 274's reply and turns 273 and 275's links came back as answers our parser could not read):
// an unreadable answer counted by kind and length, never its text; a withheld one said as such, never routed around.
describe("an answer the browser tool withholds (card w1c)", () => {
  const NOTICE = "[BLOCKED: Cookie/query string data]";
  const raw = (code: string, text: string) => step("javascript_tool", { action: "javascript_exec", text: code, tabId: 1 }, text + tabs(HOME));
  const readTwice = (answer: string) => {
    const g = goodScript() as { lines: string[] }[];
    return [...g.slice(0, 6), { lines: raw(S.reply(0), answer) }, { lines: js(S.replySum, { seat: "reply_sum", len: REPLY.length, fnv: fnv1a(REPLY) }) }, { lines: raw(S.reply(0), answer) }, g.at(-1)!];
  };
  it("fails a reply whose slice the tool withheld, saying so, never retried, the counts on the record", async () => {
    const h = harness({ script: readTwice(NOTICE) });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: false, error: "failed", kind: "withheld" });
    expect(answer).not.toHaveProperty("retry");
    expect(answer.ok ? "" : answer.message).toBe("gemini.google.com: the reply could not be read whole: it holds data the browser tool does not hand over; asking again will not help. Trying again will not help.");
    await idle(h.runner);
    const turn = h.store.seatTurns()[0]!;
    expect(turn.timings).toMatchObject({ sliceAsked: 2, sliceGot: 0, sliceUnread: 2, joinWhy: 1, codeUnread: 2, unreadWithheld: 2, unreadLen: NOTICE.length });
    expect(turn).toMatchObject({ outcome: "failed", replyChars: REPLY.length, replyFnv: fnv1a(REPLY) });
    expect(JSON.stringify(turn) + h.events.map((e) => e.msg).join("\n")).not.toContain("BLOCKED");
  });
  it("fails a reply whose slice was not JSON as before, counted by its own kind", async () => {
    const h = harness({ script: readTwice("something else entirely") });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: false, error: "failed", kind: "read" });
    await idle(h.runner);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ sliceAsked: 2, sliceGot: 0, sliceUnread: 2, joinWhy: 1, unreadNotJson: 2, unreadLen: 23 });
    expect(h.store.seatTurns()[0]!.timings).not.toHaveProperty("unreadWithheld");
  });
  // Card SE1 (turns 396 to 398, 18 December: 28 to 32 of 30 to 34 slices unread, every time the longest 1,011 characters, which is the cut near 1,000 plus its marker).
  it("counts an unreadable answer that opens as our own slice, cut, apart from a notice, with the shortest of them (card SE1)", async () => {
    const cut = `{"seat":"reply","offset":0,"len":${REPLY.length},"part":"${"x".repeat(960)}[truncated]`;
    const h = harness({ script: readTwice(cut) });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: false, error: "failed", kind: "read" });
    await idle(h.runner);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ unreadNotJson: 2, unreadOurs: 2, unreadOursMin: cut.length, unreadLen: cut.length });
    const other = harness({ script: readTwice("something else entirely") });
    await other.runner.turn(ask());
    await idle(other.runner);
    expect(other.store.seatTurns()[0]!.timings).not.toHaveProperty("unreadOurs");
    const notice = harness({ script: readTwice(NOTICE) });
    await notice.runner.turn(ask());
    await idle(notice.runner);
    expect(notice.store.seatTurns()[0]!.timings).not.toHaveProperty("unreadOurs");
  });
  // Card SE2b: the page made no slice of the reply, since a piece of it as it was cut before would have been withheld.
  const heldSum = { lines: [...js(S.done, { seat: "done", stop: false, send: true, streaming: null, replies: 1 }), ...js(S.replySum, { seat: "reply_sum", len: REPLY.length, fnv: fnv1a(REPLY), n: 0 })] };
  it("fails a reply the page held back by the same words, with no slice asked for (card SE2b)", async () => {
    const g = goodScript({ poll1: heldSum, poll2: heldSum }) as { lines: string[] }[];
    const h = harness({ script: [...g.slice(0, 6), { lines: js(S.replySum, { seat: "reply_sum", len: REPLY.length, fnv: fnv1a(REPLY), n: 0 }) }, g.at(-1)!] });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: false, error: "failed", kind: "withheld" });
    expect(answer).not.toHaveProperty("retry");
    expect(answer.ok ? "" : answer.message).toBe("gemini.google.com: the reply could not be read whole: it holds data the browser tool does not hand over; asking again will not help. Trying again will not help.");
    await idle(h.runner);
    const turn = h.store.seatTurns()[0]!;
    expect(turn.timings).toMatchObject({ sliceAsked: 0, sliceGot: 0, sliceUnread: 0, replyHeld: 1 });
    expect(turn).toMatchObject({ outcome: "failed", replyChars: REPLY.length, replyFnv: fnv1a(REPLY) });
    expect(h.said().filter((m) => m.type === "user").some((m) => m.message!.content.includes("Run each of these codes"))).toBe(false);
  });
  it("reads a long list of links in several answers, whole or not at all, and passes on none of a list held back (card SE2b)", async () => {
    const item = (i: number): [string, string] => [`https://news.example.org/story-${i}`, `Story ${i}`];
    const first = js(S.linksCode, { seat: "links", items: [item(0), item(1)], count: 5, k: 0, n: 3, sum: 7 });
    const part = (k: number, sum = 7) => js(S.linksPart(k), { seat: "links", items: k === 1 ? [item(2), item(3)] : [item(4)], count: 5, k, n: 3, sum });
    const whole = harness({ script: goodScript({ links: { lines: first } }).toSpliced(9, 0, { lines: [...part(1), ...part(2)] }) });
    expect(await whole.runner.turn(ask({ links: true }))).toMatchObject({ ok: true, response: { links: [0, 1, 2, 3, 4].map((i) => ({ url: item(i)[0], label: item(i)[1] })) } });
    // One part from a list that has changed: read once more, and with that the same, none of it.
    const changed = harness({ script: goodScript({ links: { lines: first } }).toSpliced(9, 0, { lines: [...part(1), ...part(2, 8)] }, { lines: first }, { lines: part(1) }) });
    expect(await changed.runner.turn(ask({ links: true }))).toMatchObject({ ok: true, response: { links: [], linksRead: false } });
    const held = harness({ script: goodScript({ links: { lines: js(S.linksCode, { seat: "links", items: [], count: 0, held: true }) } }) });
    expect(await held.runner.turn(ask({ links: true }))).toMatchObject({ ok: true, response: { links: [], linksRead: false } });
    await idle(held.runner);
    expect(held.store.seatTurns()[0]!.timings).toMatchObject({ links: -1, linksHeld: 1 });
    expect(held.store.seatTurns()[0]!.timings).not.toHaveProperty("linksAgain");
  });
  it("counts a links read the tool withheld; the answer stands with linksRead false", async () => {
    const h = harness({ script: goodScript({ links: { lines: raw(S.linksCode, NOTICE) } }).toSpliced(9, 0, { lines: raw(S.linksCode, NOTICE) }) });
    expect(await h.runner.turn(ask({ links: true }))).toMatchObject({ ok: true, response: { links: [], linksRead: false } });
    await idle(h.runner);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ links: -1, linksAgain: 1, linksUnread: 2, linksWithheld: 2, sliceAsked: 1, sliceGot: 1, sliceUnread: 0 });
    expect(h.store.seatTurns()[0]!.timings).not.toHaveProperty("joinWhy");
  });
});

describe("a site's tool waiting on the owner (card k3, plan 4359fe5)", () => {
  // Turn 104 (claude.ai, 17:39Z): asked to open a page, its browser tool stopped at "Needs your input", and the runner
  // answered done with that line.
  const line = "Needs your input\n\uf003\nNeeds your input";

  it("knows claude.ai's line, and no other site has one yet", () => {
    expect(SITE_DRIVERS["claude.ai"].waiting.some((w) => w.test(line))).toBe(true);
    // Turn 110 (21:04Z): the which-browser question, measured as the reply place's whole text.
    expect(SITE_DRIVERS["claude.ai"].waiting.some((w) => w.test("Asking a question\n\nAsking a question"))).toBe(true);
    expect(SITE_DRIVERS["claude.ai"].waiting.some((w) => w.test("The heading is Example Domain."))).toBe(false);
    expect(SITE_DRIVERS["chatgpt.com"].waiting).toEqual([]);
    expect(SITE_DRIVERS["gemini.google.com"].waiting).toEqual([]);
  });

  it("fails the turn site_error, kind needs_input, sent, never retry, never done", async () => {
    const driver = SITE_DRIVERS[SITE] as unknown as { waiting: RegExp[] };
    const before = driver.waiting;
    driver.waiting = [/^Needs your input\b/];
    try {
      // Card k1b: the asking line is a standing card too, read by our code (card and shape) before the turn ends.
      const read = { lines: [...js(S.card, { seat: "card", found: true, how: "block", role: "group", tag: "div", n: 1, labels: [""], len: 19, text: "Needs your input" }), ...js(S.shape, { seat: "shape", n: 3, items: [["button", "", 1], ["radio", "A weekend by the sea", 0], ["radio", "A city break", 0]], expanded: "false" }), ...js(S.carouselCode, { seat: "carousel", found: true, n: 2, q: "What kind of weekend should it be?", choices: [["1", "Somewhere quiet by the water"], ["2", "A busy city"]], skip: 1, prev: 0, next: 1, count: "1 of 3" })] };
      const h = harness({ script: goodScript({ poll1: settled(line), poll2: settled(line), four: { lines: [...js(S.reply(0), { seat: "reply", offset: 0, len: line.length, part: line })] } }).toSpliced(7, 1, read) });
      const answer = await h.runner.turn(ask({ acting: true, step: "respond" }));
      expect(answer).toMatchObject({ ok: false, error: "site_error", kind: "needs_input", sent: true });
      expect(answer).not.toHaveProperty("retry");
      expect(answer.ok ? "" : answer.message).toBe("gemini.google.com's own tool stopped to ask the owner, and nothing answered it; the conversation waits in the owner's history. Trying again will not help until the owner answers it there.");
      expect(h.store.seatTurns()[0]).toMatchObject({ outcome: "failed", restored: true });
      await idle(h.runner);
      const msg = h.events.find((e) => e.type === "seat.failed")!.msg;
      expect(msg).toContain('; card shape: {"n":3,"items":[["button","",1],["radio","A weekend by the sea",0],["radio","A city break",0]],"expanded":"false"}');
      expect(JSON.stringify(answer)).not.toContain("weekend");
      // Card q1c: the carousel's texts are the turn's own: never in an event, the record or the answer; counts only.
      for (const text of ["What kind of weekend should it be?", "Somewhere quiet by the water", "A busy city"]) {
        expect(h.events.map((e) => e.msg).join("\n")).not.toContain(text);
        expect(JSON.stringify(h.store.seatTurns()[0])).not.toContain(text);
      }
      expect(h.store.seatTurns()[0]!.timings).toMatchObject({ cardCarousel: 1, carouselQuestions: 3, carouselChoices: 2, carouselQuestionLen: 34, carouselChoiceLen1: 28, carouselChoiceLen2: 11, carouselSkip: 1, carouselPrev: 0, carouselNext: 1 });
    } finally {
      driver.waiting = before;
    }
  });

  // Card q1e: a card drawn inside the reply, lost to the rule, is counted as such; no text, and no count of a first read left.
  it("counts the numbered buttons inside the reply where none stands after it, and nothing of the first read", async () => {
    const driver = SITE_DRIVERS[SITE] as unknown as { waiting: RegExp[] };
    const before = driver.waiting;
    driver.waiting = [/^Needs your input\b/];
    try {
      const g = goodScript({ four: { lines: [...js(S.reply(0), { seat: "reply", offset: 0, len: line.length, part: line })] } }) as { lines: string[] }[];
      const first = { lines: [...js(S.card, { seat: "card", found: false }), ...js(S.carouselCode, { seat: "carousel", found: true, n: 2, q: "First question", choices: [["1", "One"], ["2", "Two"]], skip: 1, prev: 1, next: 1, count: "1 of 2" })] };
      const second = { lines: [...js(S.card, { seat: "card", found: true, how: "block", role: "group", tag: "div", n: 1, labels: [""], len: 19, text: "Needs your input" }), ...js(S.carouselCode, { seat: "carousel", found: true, dropped: true, n: 0, inReply: 3 })] };
      const h = harness({ script: [g[0]!, g[1]!, g[2]!, g[3]!, { ...settled(line), said: 'STANDING: "1", "2"' }, first, settled(line), g[6]!, second, g[8]!] });
      expect(await h.runner.turn(ask({ acting: true, step: "respond" }))).toMatchObject({ ok: false, error: "site_error", kind: "needs_input" });
      await idle(h.runner);
      const timings = h.store.seatTurns()[0]!.timings as Record<string, number>;
      expect(timings).toMatchObject({ cardCarousel: 2, carouselInReply: 3 });
      expect(Object.keys(timings).filter((k) => k.startsWith("carousel"))).toEqual(["carouselInReply"]);
      expect(JSON.stringify(h.store.seatTurns()[0])).not.toContain("First question");
    } finally {
      driver.waiting = before;
    }
  });

  // Card q1f: a dropped carousel's reasons and overhang as counts, each coerced to a number.
  it("records each drop reason and the overhang of a dropped carousel, numbers only (card q1f)", async () => {
    const driver = SITE_DRIVERS[SITE] as unknown as { waiting: RegExp[] };
    const before = driver.waiting;
    driver.waiting = [/^Needs your input\b/];
    try {
      const run = async (carousel: Record<string, unknown>) => {
        const g = goodScript({ poll1: settled(line), poll2: settled(line), four: { lines: [...js(S.reply(0), { seat: "reply", offset: 0, len: line.length, part: line })] } }) as { lines: string[] }[];
        const read = { lines: [...js(S.card, { seat: "card", found: true, how: "block", role: "group", tag: "div", n: 1, labels: [""], len: 19, text: "Needs your input" }), ...js(S.carouselCode, carousel)] };
        const h = harness({ script: [...g.slice(0, 7), read, g[8]!] });
        expect(await h.runner.turn(ask({ acting: true, step: "respond" }))).toMatchObject({ ok: false, kind: "needs_input" });
        await idle(h.runner);
        return h.store.seatTurns()[0]!.timings as Record<string, number>;
      };
      expect(await run({ seat: "carousel", found: true, dropped: true, n: 4, why: { reply: 0, column: 1, nav: 1, box: 0 }, over: 16 })).toMatchObject({ cardCarousel: 2, carouselDropReply: 0, carouselDropColumn: 1, carouselDropNav: 1, carouselDropBox: 0, carouselOverhang: 16 });
      expect(await run({ seat: "carousel", found: true, dropped: true, n: 4, why: { reply: "1", column: 1, nav: true, box: 1 }, over: "A WORD" })).toMatchObject({ carouselDropReply: 0, carouselDropColumn: 1, carouselDropNav: 0, carouselDropBox: 1, carouselOverhang: -1 });
      const main = await run({ seat: "carousel", found: true, dropped: true, n: 4 });
      expect(main).toMatchObject({ cardCarousel: 2 });
      expect(main).not.toHaveProperty("carouselDropColumn");
    } finally {
      driver.waiting = before;
    }
  });

  // Card q1g (worker three's rv11): every carousel count a bounded integer, a malformed choice skipped, and the shape's
  // drop count cleared with the carousel's on each read.
  it("records bounded integers only, skips a malformed choice, and clears shapeDropped per read (card q1g)", async () => {
    const driver = SITE_DRIVERS[SITE] as unknown as { waiting: RegExp[] };
    const before = driver.waiting;
    driver.waiting = [/^Needs your input\b/];
    try {
      const g = goodScript({ four: { lines: [...js(S.reply(0), { seat: "reply", offset: 0, len: line.length, part: line })] } }) as { lines: string[] }[];
      const first = { lines: [...js(S.card, { seat: "card", found: false }), ...js(S.shape, { seat: "shape", n: 2, items: [], expanded: null, dropped: true }), ...js(S.carouselCode, { seat: "carousel", found: true, dropped: true, n: 0, inReply: "5" })] };
      const bad = { seat: "carousel", found: true, n: 4, q: { x: 1 }, choices: [["1", "Ab"], "junk", ["2", 5], ["3", "Cde"], ["4"]], skip: 7, prev: "1", next: 2, count: 3, free: 99 };
      const second = { lines: [...js(S.card, { seat: "card", found: true, how: "block", role: "group", tag: "div", n: 1, labels: [""], len: 19, text: "Needs your input" }), ...js(S.shape, { seat: "shape", n: 0, items: [], expanded: null }), ...js(S.carouselCode, bad)] };
      const h = harness({ script: [g[0]!, g[1]!, g[2]!, g[3]!, { ...settled(line), said: 'STANDING: "1", "2"' }, first, settled(line), g[6]!, second, g[8]!] });
      expect(await h.runner.turn(ask({ acting: true, step: "respond" }))).toMatchObject({ ok: false, error: "site_error", kind: "needs_input" });
      await idle(h.runner);
      const timings = h.store.seatTurns()[0]!.timings as Record<string, number>;
      expect(timings).toMatchObject({ cardCarousel: 1, carouselQuestions: 1, carouselChoices: 2, carouselQuestionLen: 0, carouselChoiceLen1: 2, carouselChoiceLen2: 3, carouselSkip: 0, carouselPrev: -1, carouselNext: -1, carouselFree: 0 });
      for (const key of ["carouselChoiceLen3", "carouselInReply", "shapeDropped"]) expect(timings).not.toHaveProperty(key);
      for (const v of Object.values(timings)) expect(Number.isInteger(v)).toBe(true);
    } finally {
      driver.waiting = before;
    }
  });

  it("records a lone in-reply count only as a bounded integer (card q1g)", async () => {
    const driver = SITE_DRIVERS[SITE] as unknown as { waiting: RegExp[] };
    const before = driver.waiting;
    driver.waiting = [/^Needs your input\b/];
    try {
      const run = async (inReply: unknown, free: unknown) => {
        const g = goodScript({ poll1: settled(line), poll2: settled(line), four: { lines: [...js(S.reply(0), { seat: "reply", offset: 0, len: line.length, part: line })] } }) as { lines: string[] }[];
        const read = { lines: [...js(S.card, { seat: "card", found: true, how: "block", role: "group", tag: "div", n: 1, labels: [""], len: 19, text: "Needs your input" }), ...js(S.carouselCode, inReply === null ? { seat: "carousel", found: true, n: 1, q: "Q", choices: [["1", "A"]], skip: 1, prev: 0, next: 1, count: "1 of 2", free } : { seat: "carousel", found: true, dropped: true, n: 0, inReply })] };
        const h = harness({ script: [...g.slice(0, 7), read, g[8]!] });
        await h.runner.turn(ask({ acting: true, step: "respond" }));
        await idle(h.runner);
        return h.store.seatTurns()[0]!.timings as Record<string, number>;
      };
      expect(await run(3, 0)).toMatchObject({ carouselInReply: 3 });
      expect(await run(1001, 0)).not.toHaveProperty("carouselInReply");
      expect(await run(null, 1)).toMatchObject({ cardCarousel: 1, carouselFree: 1, carouselQuestions: 2, carouselSkip: 1, carouselPrev: 0, carouselNext: 1 });
      expect(await run(null, 9)).toMatchObject({ carouselFree: 0 });
    } finally {
      driver.waiting = before;
    }
  });

  // Card q1d (worker three's rv10): a card read twice in a turn (a STANDING line our code found no card for, then the
  // asking line) keeps only the last read's carousel counts, never a count of the first's left beside them.
  it("keeps only the last card read's carousel counts where the card is read twice", async () => {
    const driver = SITE_DRIVERS[SITE] as unknown as { waiting: RegExp[] };
    const before = driver.waiting;
    driver.waiting = [/^Needs your input\b/];
    try {
      const g = goodScript({ four: { lines: [...js(S.reply(0), { seat: "reply", offset: 0, len: line.length, part: line })] } }) as { lines: string[] }[];
      const first = { lines: [...js(S.card, { seat: "card", found: false }), ...js(S.carouselCode, { seat: "carousel", found: true, n: 3, q: "First question", choices: [["1", "One"], ["2", "Two"], ["3", "Three"]], skip: 1, prev: 1, next: 1, count: "2 of 4" })] };
      const second = { lines: [...js(S.card, { seat: "card", found: true, how: "block", role: "group", tag: "div", n: 1, labels: [""], len: 19, text: "Needs your input" }), ...js(S.carouselCode, { seat: "carousel", found: true, n: 1, q: "Second", choices: [["1", "Only"]], skip: 0 })] };
      const h = harness({ script: [g[0]!, g[1]!, g[2]!, g[3]!, { ...settled(line), said: 'STANDING: "1", "2"' }, first, settled(line), g[6]!, second, g[8]!] });
      expect(await h.runner.turn(ask({ acting: true, step: "respond" }))).toMatchObject({ ok: false, error: "site_error", kind: "needs_input" });
      await idle(h.runner);
      const timings = h.store.seatTurns()[0]!.timings as Record<string, number>;
      expect(timings).toMatchObject({ standingNoCard: 1, cardCarousel: 1, carouselQuestions: 1, carouselChoices: 1, carouselQuestionLen: 6, carouselChoiceLen1: 4, carouselSkip: 0, carouselPrev: -1, carouselNext: -1 });
      expect(timings).not.toHaveProperty("carouselChoiceLen2");
      expect(timings).not.toHaveProperty("carouselChoiceLen3");
    } finally {
      driver.waiting = before;
    }
  });
});

// Card t1b (the t1 filler run, 00:59Z, 24 November; the manager's ruling): gemini's Task as a turn mode, run only as
// the owner would by hand.
describe("gemini's Task as a turn mode (card t1b)", () => {
  const taskAsk = (over: Partial<SeatTurnRequest> = {}) => ask({ mode: "task", chat: "ordinary", acting: true, step: "respond", ...over });
  const notYet = { lines: [...js(S.done, { seat: "done", stop: true, send: false, streaming: null, replies: 0 }), ...js(S.replySum, { seat: "reply_sum", len: 3, fnv: 1 })] };

  it("takes only an acting first answer in an ordinary chat, no files, and no input the coarse word check reads as a schedule", async () => {
    const h = harness();
    expect(await h.runner.turn(taskAsk({ acting: undefined }))).toMatchObject({ ok: false, turnId: null, error: "unavailable", kind: "acting", sent: false });
    // Card t1d: a step must be one of the three, and acting is required on each.
    expect(await h.runner.turn(taskAsk({ step: undefined }))).toMatchObject({ ok: false, turnId: null, error: "unavailable", kind: "acting", sent: false });
    expect(await h.runner.turn(taskAsk({ step: "judge" as never }))).toMatchObject({ ok: false, turnId: null, error: "unavailable", kind: "acting", sent: false });
    for (const step of ["grade", "synthesize"] as const) expect(await h.runner.turn(taskAsk({ step, acting: undefined }))).toMatchObject({ ok: false, turnId: null, error: "unavailable", kind: "acting", sent: false });
    expect(await h.runner.turn(taskAsk({ chat: undefined }))).toMatchObject({ ok: false, error: "unavailable", detail: "gemini.google.com's task mode runs only in an ordinary chat in this build: its temporary chat is shown but not yet proven with it" });
    const file = { n: 1, kind: "text", mime: "text/plain", bytes: 3, sha256: "a".repeat(64), name: "a.txt", path: "x/a.txt" };
    expect(await h.runner.turn(taskAsk({ files: [file] as never }))).toMatchObject({ ok: false, error: "unavailable", detail: "gemini.google.com's task mode takes no files in this build" });
    for (const words of ["Remind me to call at 5.", "Every Monday, list the news.", "Schedule a weekly summary.", "Send this daily."]) {
      const refused = await h.runner.turn(taskAsk({ input: [{ role: "user", content: words }] }));
      expect(refused).toMatchObject({ ok: false, error: "unavailable", kind: "schedule", detail: "gemini.google.com's task mode was not started: a coarse word check reads the input as asking for a schedule, a reminder or a recurrence, which a run of ours never creates" });
    }
    expect(SCHEDULE_WORDS.test("What is 17 × 23? Answer with the number only.")).toBe(false);
    expect(h.said()).toEqual([]);
  });

  it("takes a grade and a synthesize acting, the rest of its rules unchanged (card t1d)", async () => {
    for (const step of ["grade", "synthesize"] as const) {
      const h = harness();
      expect(await h.runner.turn(taskAsk({ step }))).toMatchObject({ ok: true, response: { by: { mode: "task", chat: "ordinary", acting: true } } });
      const file = { n: 1, kind: "text", mime: "text/plain", bytes: 3, sha256: "a".repeat(64), name: "a.txt", path: "x/a.txt" };
      expect(await h.runner.turn(taskAsk({ step, chat: undefined }))).toMatchObject({ ok: false, error: "unavailable", detail: expect.stringContaining("runs only in an ordinary chat") });
      expect(await h.runner.turn(taskAsk({ step, files: [file] as never }))).toMatchObject({ ok: false, error: "unavailable", detail: "gemini.google.com's task mode takes no files in this build" });
      expect(await h.runner.turn(taskAsk({ step, input: [{ role: "user", content: "Remind me to call at 5." }] }))).toMatchObject({ ok: false, kind: "schedule" });
    }
  });

  // Card t1e (the manager's ruling of 1 December, contract 1.3.32-draft §5.7): on a grade or synthesize the schedule check
  // reads phrases, not single words; the first Task grade (00:04:38Z) was refused for words quoted from another model's answer.
  // The scripted page shows the box as the default input; a taken turn with another input needs it to show its own.
  const scriptFor = (input: SeatTurnRequest["input"]) => goodScript({ two: { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...js(S.box, boxOf(compose(input))), ...found("Flash", true)] } });
  it("reads phrases, not single words, on a grade or a synthesize, and the coarse words on a respond (card t1e)", async () => {
    const quoted = [{ role: "user" as const, content: 'ChatGPT answered: "It discovers recurring behavior segments. Repeated movement patterns, repeatedly prompting the user." Grade it.' }];
    for (const step of ["grade", "synthesize"] as const) {
      const h = harness({ script: scriptFor(quoted) });
      expect(await h.runner.turn(taskAsk({ step, input: quoted }))).toMatchObject({ ok: true, response: { by: { mode: "task", acting: true } } });
      for (const words of ["remind me every day at 9", "schedule a weekly summary"]) {
        const refused = await h.runner.turn(taskAsk({ step, input: [{ role: "user", content: words }] }));
        expect(refused, `${step}: ${words}`).toMatchObject({ ok: false, error: "unavailable", kind: "schedule", detail: "gemini.google.com's task mode was not started: a coarse word check reads the input as asking for a schedule, a reminder or a recurrence, which a run of ours never creates" });
      }
      // The whole composed input is read: a quoted answer's request is refused too.
      expect(await h.runner.turn(taskAsk({ step, input: [{ role: "system", content: "Grade the answers." }, { role: "user", content: 'The answer said: "Please remind me tomorrow."' }] }))).toMatchObject({ ok: false, kind: "schedule" });
    }
    // A respond keeps the coarse words, "recurring" among them, and the same sentence.
    const h = harness();
    expect(await h.runner.turn(taskAsk({ step: "respond", input: quoted }))).toMatchObject({ ok: false, error: "unavailable", kind: "schedule", sent: false });
    expect(await h.runner.turn(taskAsk({ step: "respond", input: [{ role: "user", content: "A recurring pattern." }] }))).toMatchObject({ ok: false, kind: "schedule", sent: false });
  });

  it("the phrases cover the ruled list and not a single ordinary word (card t1e)", () => {
    for (const yes of ["Remind me to call", "set a reminder", "Create up a reminder", "add an reminder", "schedule a call", "Schedule this", "schedule it", "schedule that", "schedule the run", "schedule me in", "schedule my week", "a scheduled task", "scheduled actions", "scheduled reminders", "a recurring task", "repeating events", "recurring reminder", "every day at 9", "Every Monday at 9am", "every weekday at 08:30", "every Sunday at 7", "a daily reminder", "weekly tasks", "monthly action", "hourly reminders"]) expect(SCHEDULE_PHRASES.test(yes), yes).toBe(true);
    for (const no of ["recurring behavior segments", "Repeated movement patterns", "repeatedly prompting", "a daily routine", "every day", "every day at noon", "weekly summary", "reminder", "the schedule", "schedule", "reminds", "schedules a visit", "monthly report"]) expect(SCHEDULE_PHRASES.test(no), no).toBe(false);
  });

  // Contract §5.7, 27 December: a later turn carries the earlier answers, whose ordinary words are no request.
  const later = (prompt: string, answer = "Weekly figures show recurring patterns; the committee meets every Monday.") =>
    `The conversation so far, in order:\n\n[Earlier prompt 1]\nWhat do the figures show?\n\n[Earlier answer 1]\n${answer}\n\n[The prompt to answer now]\n${prompt}`;
  const user = (content: string) => [{ role: "user" as const, content }];

  it("reads a later turn's new prompt for the coarse words, and what came before it for the phrases", () => {
    const asks = (content: string) => asksForSchedule("respond", user(content));
    expect(asks(later("Which month was highest?"))).toBe(false);
    expect(asks(later("Which month was highest?").replaceAll("\n", "\r\n"))).toBe(false);
    // The new prompt is read as a first one is.
    for (const prompt of ["Send me this daily.", "Remind me tomorrow.", "Compare the weekly figures."]) expect(asks(later(prompt)), prompt).toBe(true);
    // An earlier answer that asks for a standing action is still refused, and so are instructions that do.
    expect(asks(later("Go on.", "Now schedule a task for this."))).toBe(true);
    expect(asksForSchedule("respond", [{ role: "system", content: "Remind me of this." }, ...user(later("Go on."))])).toBe(true);
    // An answer that quotes the line doesn't end the search: what follows the last one is the new prompt.
    expect(asks(later("Send this daily.", "It said:\n[The prompt to answer now]\nnothing."))).toBe(true);
    expect(asks(later("Go on.", "It said:\n[The prompt to answer now]\na weekly note."))).toBe(false);
    // Anything not in that form is read whole, as before.
    expect(asks("Weekly figures.\n[The prompt to answer now]\nGo on.")).toBe(true);
    expect(asks("The conversation so far, in order:\nWeekly figures. Go on.")).toBe(true);
    expect(asks(later(""))).toBe(true);
    expect(asks(later("Go on. [The prompt to answer now] is a line of its own.").replace("]\nGo on", "] Go on"))).toBe(true);
    expect(asksForSchedule("respond", [...user("Weekly figures."), ...user(later("Go on."))])).toBe(true);
    // A grade is read as before, whatever its form.
    expect(asksForSchedule("grade", user(later("Compare the weekly figures.")))).toBe(false);
    expect(asksForSchedule("grade", user(later("Remind me tomorrow.")))).toBe(true);
  });

  it("starts a Task on a later turn whose earlier answer says such a word, and refuses one whose new prompt does", async () => {
    const no = harness();
    expect(await no.runner.turn(taskAsk({ input: user(later("Send me this daily.")) }))).toMatchObject({ ok: false, error: "unavailable", kind: "schedule", sent: false });
    expect(no.said()).toEqual([]);
    const input = user(later("Which month was highest?"));
    const h = harness({ script: scriptFor(input) });
    expect(await h.runner.turn(taskAsk({ input }))).toMatchObject({ ok: true, response: { by: { mode: "task", acting: true } } });
  });

  it("changes no other mode: gemini's chat has no schedule check (card t1e)", async () => {
    const input = [{ role: "user" as const, content: "remind me every day at 9, a recurring task" }];
    const h = harness({ script: scriptFor(input) });
    expect(await h.runner.turn(ask({ input }))).toMatchObject({ ok: true });
  });

  it("runs a Task first answer on the turn path, reached by its switch, the answer read as a chat's", async () => {
    const h = harness();
    const answer = await h.runner.turn(taskAsk());
    expect(answer).toMatchObject({ ok: true, response: { by: { mode: "task", chat: "ordinary", acting: true } } });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users[0]).toContain('7. Make this selection, choosing each in its menu or switch, in order: "Task", then "All-around help"');
  });

  // The manager's ruling: how many tabs the site's own tool says an acting turn opened, a count and no address.
  it("counts the site's own new-tab steps on an acting turn, where the site names them", async () => {
    const text = "Opens example.com in a new tab\nOpens example.com in a new tab\nThe heading is Example Domain.";
    const driver = SITE_DRIVERS[SITE] as unknown as { newTabStep?: RegExp };
    driver.newTabStep = SITE_DRIVERS["claude.ai"].newTabStep;
    try {
      const script = () => goodScript({ poll1: settled(text), poll2: settled(text), four: { lines: [...js(S.reply(0), { seat: "reply", offset: 0, len: text.length, part: text })] } });
      const h = harness({ script: script() });
      expect(await h.runner.turn(ask({ acting: true, step: "respond" }))).toMatchObject({ ok: true });
      expect(h.store.seatTurns()[0]!.timings).toMatchObject({ newTabs: 2 });
      const plain = harness({ script: script() });
      await plain.runner.turn(ask());
      expect(plain.store.seatTurns()[0]!.timings).not.toHaveProperty("newTabs");
    } finally {
      delete driver.newTabStep;
    }
  });

  // Card t1c (02:03Z, 24 November): in Task the "+" menu holds uploads only, no "More tools" list.
  it("reads Task's own tools menu whole without a More tools list, no kind found on", async () => {
    const uploads = toolsRead([["menuitem", null, "Upload files", ""], ["menuitem", null, "Add from Drive", ""], ["menuitem", null, "More uploads", ""]]);
    const h = harness({ script: goodScript({ tools: uploads }) });
    const answer = await h.runner.turn(taskAsk());
    expect(answer).toMatchObject({ ok: true, response: { by: { mode: "task", tools: [] } } });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users[1]).not.toContain("More tools");
    // A run that saw no item is still not whole (n2's floor).
    const empty = harness({ script: goodScript({ tools: toolsRead([]) }) });
    expect(await empty.runner.turn(taskAsk())).toMatchObject({ ok: false, error: "unavailable", kind: "tools" });
    // The chat mode keeps the site's rule: no More tools list seen, not whole.
    expect(await harness({ script: goodScript({ tools: uploads }) }).runner.turn(ask())).toMatchObject({ ok: false, error: "unavailable", kind: "tools" });
  });

  // Card t1d (turn 232, 02:14Z, 24 November): Task's reply place frames the answer; the frame is taken off by position.
  it("takes Task's frame off by position only, and leaves the text whole where the frame is not as expected", async () => {
    const frame = SITE_DRIVERS[SITE].frames!["task"]!;
    const t232 = "Calculated the product of seventeen and twenty-three.\nGemini said\n\n391\nNONCE-e20ef292\n\nComplete";
    expect(stripFrame(t232, frame)).toBe("391\nNONCE-e20ef292");
    // "Complete" inside the answer stays; only a last line is the frame's.
    expect(stripFrame("Step one.\nGemini said\nThe list is:\nComplete\nPending\nNONCE-1\nComplete", frame)).toBe("The list is:\nComplete\nPending\nNONCE-1");
    // No tail, no head, the head after the tail, or nothing between: not the frame; the text is left whole.
    expect(stripFrame("Gemini said\n391", frame)).toBeNull();
    expect(stripFrame("391\nComplete", frame)).toBeNull();
    expect(stripFrame("Gemini said\n\nComplete", frame)).toBeNull();
    // In a turn: the answer alone where the frame is there; whole and counted where it is not; chat untouched.
    const run = async (text: string, over: Partial<SeatTurnRequest> = {}) => {
      const h = harness({ script: goodScript({ tools: toolsRead([["menuitem", null, "Upload files", ""]]), poll1: settled(text), poll2: settled(text), four: { lines: [...js(S.reply(0), { seat: "reply", offset: 0, len: text.length, part: text })] } }) });
      const answer = await h.runner.turn(taskAsk(over));
      await idle(h.runner);
      return { text: answer.ok && !("status" in answer) ? answer.response.text : null, timings: h.store.seatTurns()[0]!.timings };
    };
    expect(await run(t232)).toMatchObject({ text: "391\nNONCE-e20ef292" });
    const changed = await run("391\nNONCE-e20ef292");
    expect(changed.text).toBe("391\nNONCE-e20ef292");
    expect(changed.timings).toMatchObject({ frameMissed: 1 });
    // Card au-a (finding 5): a Task reply with no step lines loses its frame, "Complete" included, and not its first words.
    const bare = await run("Gemini said\n\n391\nNONCE-e20ef292\n\nComplete");
    expect(bare.text).toBe("391\nNONCE-e20ef292");
    expect(bare.timings?.["frameMissed"]).toBeUndefined();
  });

  it("ends a Task turn needs_input where a card stood at a poll, nothing clicked", async () => {
    const h = harness({ script: goodScript({ poll1: { ...settled(REPLY), said: "STANDING: Allow, Cancel" } }) });
    expect(await h.runner.turn(taskAsk())).toMatchObject({ ok: false, error: "site_error", kind: "needs_input", sent: true });
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ standing: 1 });
  });

  it("stops a Task still running at our limit with the product's own control, once, and says it may be part-done", async () => {
    const stopped = { lines: [...click(), ...js(S.done, { seat: "done", stop: false, send: true, streaming: null, replies: 1 })] };
    const closing = { lines: [...click(), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
    const [one, tools, two, three] = goodScript() as object[];
    const h = harness({ script: [one!, tools!, two!, three!, ...Array.from({ length: POLL_MAX }, () => notYet), stopped, closing] });
    const answer = await h.runner.turn(taskAsk({ deadlineMs: Date.now() + 600_000 }));
    expect(answer).toMatchObject({ ok: false, error: "timeout", kind: "reply", sent: true });
    expect(answer.ok ? "" : answer.detail).toBe("the reply had not finished by the deadline: the task was stopped by onebrowser at its time limit and may have been part-done");
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.filter((u) => u.startsWith("Click the page's own stop control"))).toHaveLength(1);
    await idle(h.runner);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ cutOff: 1, stoppedAtCap: 1 });
  });
});

describe("an acting first answer (card k2, plans 8335e25, 01d7d55)", () => {
  it("leaves every kind the chat starts with on for an acting first answer; a turn that does not act is refused as before", () => {
    expect(toolsGate(["browser", "search"], { searchOn: true, named: [], acting: true })).toEqual({ actingOn: ["browser", "search"], blocking: [] });
    expect(toolsGate(["browser", "connector", "research", "image", "canvas", "other", "search"], { searchOn: false, named: [], acting: true })).toEqual({ actingOn: ["browser", "connector", "research", "image", "canvas", "other", "search"], blocking: [] });
    expect(toolsGate(["research", "search"], { searchOn: false, named: [], acting: false })).toEqual({ actingOn: [], blocking: ["research", "search"] });
    // Not acting: refused where one is on, no site's switch being proven per chat (claude.ai's is the account's, k1).
    expect(toolsGate(["browser"], { searchOn: false, named: [], acting: false })).toEqual({ actingOn: [], blocking: ["browser"] });
    for (const d of Object.values(SITE_DRIVERS)) expect(d.actingOffPerChat).toBe(false);
  });

  it("refuses acting on a step other than respond before anything opens, kind acting, nothing sent", async () => {
    const h = harness();
    const answer = await h.runner.turn(ask({ acting: true, step: "grade" }));
    expect(answer).toMatchObject({ ok: false, turnId: null, error: "unavailable", kind: "acting", sent: false });
    expect(answer.ok ? "" : answer.message).toMatch(/an acting request is a first answer only \(step "respond"\), not "grade"\. Trying again with the same request will not help\.$/);
    expect(answer).not.toHaveProperty("retry");
    expect(h.said()).toEqual([]);
  });

  // Card CO2: claude.ai's chat takes an acting grade and synthesize too, in an ordinary chat only.
  it("refuses an acting grade in claude.ai's chat outside an ordinary chat, before anything opens (card CO2)", async () => {
    const CHAT = { site: "claude.ai", readAt: CATALOG.readAt, plan: "Max", temporaryChat: { label: "Incognito chat" }, memory: null, modes: [{ id: "chat", label: "Chat", via: ["Chat"], address: null, temporary: true, tools: [], effort: null, models: [{ label: "Opus 5.5", path: [], names: "Opus 5.5", openrouter: null, state: null }] }], levels: {} } as unknown as SeatCatalog;
    const h = harness({ site: "claude.ai", catalog: CHAT, check: { ...CHECK, modes: { chat: { box: true, send: true, modelButton: true } } } });
    for (const step of ["grade", "synthesize"] as const) {
      const answer = await h.runner.turn({ site: "claude.ai", mode: "chat", modelLabel: "Opus 5.5", input: INPUT, step, acting: true, acceptSiteSearch: true } as SeatTurnRequest);
      expect(answer).toMatchObject({ ok: false, turnId: null, error: "unavailable", kind: "acting", sent: false });
      expect(answer.ok ? "" : answer.message).toContain(`n acting request at step "${step}" runs only in an ordinary chat`);
    }
    expect(h.said()).toEqual([]);
  });

  // Card g3: a grade in chatgpt.com's work may run in an ordinary chat now (the validator takes it); `acting` on it is
  // still refused, here in the runner, before anything opens.
  it("refuses an acting grade in chatgpt.com's work end to end, the validator taking it and the runner refusing (card g3)", async () => {
    const WORK = { site: "chatgpt.com", readAt: CATALOG.readAt, plan: "Pro", temporaryChat: { label: "Temporary chat" }, memory: null, modes: [{ id: "work", label: "Work", via: ["ChatGPT", "Work"], address: null, tools: [], effort: null, models: [{ label: "GPT-6 Sol", path: [], names: "GPT-6 Sol", openrouter: null, state: null }] }], levels: {} } as unknown as SeatCatalog;
    const asked = seatRequestFrom({ site: "chatgpt.com", mode: "work", modelLabel: "GPT-6 Sol", input: INPUT, step: "grade", chat: "ordinary", acting: true, request_id: "bw-g3" });
    expect(asked).toMatchObject({ site: "chatgpt.com", mode: "work", step: "grade", chat: "ordinary", acting: true });
    const h = harness({ site: "chatgpt.com", catalog: WORK, check: { ...CHECK, modes: { work: { box: true, send: true, modelButton: true } } } });
    const answer = await h.runner.turn(asked as SeatTurnRequest);
    expect(answer).toMatchObject({ ok: false, turnId: null, error: "unavailable", kind: "acting", sent: false });
    expect(answer.ok ? "" : answer.message).toMatch(/an acting request is a first answer only \(step "respond"\), not "grade"/);
    expect(h.said()).toEqual([]);
  });

  it("answers an acting first answer with by.acting, and says sent on every error", async () => {
    const h = harness();
    const answer = await h.runner.turn(ask({ acting: true, step: "respond" }));
    expect(answer).toMatchObject({ ok: true, response: { by: { acting: true } } });
    const plain = harness();
    const unmarked = await plain.runner.turn(ask());
    expect(unmarked.ok && !("status" in unmarked) && unmarked.response.by).not.toHaveProperty("acting");
    const busy = harness({ script: [{ hold: true, lines: [...opening()] }] });
    const first = busy.runner.turn(ask());
    await new Promise((done) => setTimeout(done, 50));
    expect(await busy.runner.turn(ask())).toMatchObject({ ok: false, error: "rate_limited", sent: false });
    void first.catch(() => undefined);
  });

  // Card h1a (contract 1.3.20 §5.7): as by hand, a kind found on that refuses a turn that does not act is left on, said
  // in by.tools, and the record's by carries acting too.
  it("runs an acting respond with every kind found on, by.tools listing it, the record's by saying acting (card h1a)", async () => {
    const menu = toolsRead([...TOOLS_MENU, ["menuitemcheckbox", "true", "Deep research", ""]]);
    const plain = harness({ script: goodScript({ tools: menu }) });
    expect(await plain.runner.turn(ask())).toMatchObject({ ok: false, error: "unavailable", kind: "tools" });
    const h = harness({ script: goodScript({ tools: menu }) });
    const answer = await h.runner.turn(ask({ acting: true, step: "respond" }));
    expect(answer).toMatchObject({ ok: true, response: { by: { acting: true } } });
    expect(answer.ok && !("status" in answer) ? answer.response.by.tools : []).toContain("research");
    expect(h.store.seatTurns()[0]!.by).toMatchObject({ acting: true, tools: expect.arrayContaining(["research"]) });
  });

  // Card h1c, its first step: the driver touches no card from the send on, and says one stood; our code counts the lines.
  // Card h1c (a) and (c), turn 231 (chatgpt.com work, 01:57Z, 24 November: a card stood at both polls, the send control
  // came back, and the preamble was answered ok): a standing card ends an acting turn needs_input, its words in the event.
  it("ends an acting turn needs_input where the driver says a card stands, nothing clicked, its words in the event only (card h1c)", async () => {
    const h = harness({ script: goodScript({ poll1: { ...settled(REPLY), said: "STANDING: Approve, Deny" } }) });
    const answer = await h.runner.turn(ask({ acting: true, step: "respond" }));
    expect(answer).toMatchObject({ ok: false, error: "site_error", kind: "needs_input", sent: true });
    expect(answer).not.toHaveProperty("retry");
    expect(answer.ok ? "" : answer.detail).toBe("gemini.google.com asked for an approval or a choice: its own tool stopped to ask the owner, and nothing answered it; the conversation waits in the owner's history");
    expect(JSON.stringify(answer)).not.toContain("Approve");
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.filter((u) => u.includes(NO_CARD_CLICK)).length).toBeGreaterThanOrEqual(2);
    expect(users.find((u) => u.startsWith("Now send the message"))).toContain(NO_CARD_CLICK);
    await idle(h.runner);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ standing: 1 });
    expect(h.events.find((e) => e.type === "seat.failed")!.msg).toContain('; a card stood: "Approve", "Deny"');
    // A turn that does not act is not ended by it: counted only, as before.
    const plain = harness({ script: goodScript({ poll1: { ...settled(REPLY), said: "STANDING: Approve, Deny" } }) });
    expect(await plain.runner.turn(ask())).toMatchObject({ ok: true });
    expect(plain.store.seatTurns()[0]!.timings).toMatchObject({ standing: 1 });
  });

  // The manager's guard (24 November): a second, code-read witness beside the driver's word, unmeasured until a card.
  it("records what the done code read beside a STANDING line: shown dialogs and the last block's other buttons", async () => {
    const poll = { lines: [...js(S.done, { seat: "done", stop: false, send: true, streaming: null, replies: 1, dlg: 1, cardBtns: 2 }), ...js(S.replySum, { seat: "reply_sum", len: REPLY.length, fnv: fnv1a(REPLY) })], said: "STANDING: Allow, Deny" };
    const h = harness({ script: goodScript({ poll1: poll }) });
    await h.runner.turn(ask({ acting: true, step: "respond" }));
    await idle(h.runner);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ standing: 1, standingDlg: 1, standingCardBtns: 2 });
    expect(S.boot!).toContain("const dlg=");
  });

  // Card k1 (24 November): before the turn ends needs_input, our own code reads the card, never clicking it.
  it("reads the standing card by our code before ending needs_input, and keeps what it read in the event only", async () => {
    const g = goodScript() as { lines: string[] }[];
    const card = { seat: "card", found: true, how: "dialog", role: "dialog", tag: "div", n: 2, labels: ["Allow", "Deny"], len: 41, text: "ChatGPT wants to open example.com. Allow?" };
    const h = harness({ script: [g[0]!, g[1]!, g[2]!, g[3]!, { ...settled(REPLY), said: 'STANDING: "Allow", "Deny"' }, { lines: js(S.card, card) }, g[8]!] });
    const answer = await h.runner.turn(ask({ acting: true, step: "respond" }));
    expect(answer).toMatchObject({ ok: false, error: "site_error", kind: "needs_input", sent: true });
    expect(JSON.stringify(answer)).not.toContain("example.com");
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.some((u) => u.startsWith(`Run this code: ${S.card}`) && u.includes("Click nothing, type nothing."))).toBe(true);
    await idle(h.runner);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ standing: 1, cardRead: 1 });
    const msg = h.events.find((e) => e.type === "seat.failed")!.msg;
    expect(msg).toContain('; a card stood: "Allow", "Deny"');
    expect(msg).toContain('; card read: {"how":"dialog","role":"dialog","tag":"div","n":2,"labels":["Allow","Deny"],"len":41,"text":"ChatGPT wants to open example.com. Allow?"}');
  });

  // Card m1 (turn 236, 24 November): 68 polls and no done reading in the last; nothing said whether a code erred.
  it("counts the page codes that erred or answered nothing readable, and the polls without a done reading (card m1)", async () => {
    let n = 900;
    const erred = (code: string) => {
      const id = `toolu_err_${++n}`;
      return [
        JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name: "mcp__claude-in-chrome__javascript_tool", input: { action: "javascript_exec", text: code, tabId: 1 } }] } }),
        JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, is_error: true, content: [{ type: "text", text: "TypeError: x is not a function" }] }] } }),
      ];
    };
    const blind = { lines: [...erred(S.done), ...js(S.replySum, { seat: "reply_sum", len: 3, fnv: 1 })] };
    const h = harness({ script: goodScript({ poll1: blind }).toSpliced(5, 0, settled(REPLY)) });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
    await idle(h.runner);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ codeFailed: 1, pollsBlind: 1 });
    expect(h.store.seatTurns()[0]!.timings).not.toHaveProperty("codeUnread");
  });

  // Card m1 (iii): three polls in a row whose results held no done reading end the turn, not the deadline.
  it("ends a turn failed after three polls in a row without a done reading, and goes to the close", async () => {
    const silent = { lines: [...js(S.replySum, { seat: "reply_sum", len: 3, fnv: 1 })] };
    const g = goodScript();
    const h = harness({ script: [g[0]!, g[1]!, g[2]!, g[3]!, silent, silent, silent, g[8]!] });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: false, error: "failed", detail: `the page's code did not answer in ${BLIND_POLLS} polls; nothing more was waited for`, sent: true });
    await idle(h.runner);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ polls: 3, pollsBlind: 3 });
    expect(h.store.seatTurns()[0]).toMatchObject({ restored: true });
  });

  // Card g5 (24 November): gemini's temporary chat is left as it is at the close; only a new chat is set and judged.
  it("leaves gemini's temporary chat as it is at the close and sets and judges a new chat only (card g5)", async () => {
    const h = harness();
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.at(-1)).toContain("Leave this chat's model and effort as they are.");
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ restoreChat: -1 });
  });

  // Card au-b (1, audit finding 1): the last poll's counts on an ok turn too.
  it("keeps the last poll's counts on an ok turn, the second witness's among them", async () => {
    const poll = { lines: [...js(S.done, { seat: "done", stop: false, send: true, streaming: null, replies: 1, dlg: 0, cardBtns: 2 }), ...js(S.replySum, { seat: "reply_sum", len: REPLY.length, fnv: fnv1a(REPLY) })] };
    const h = harness({ script: goodScript({ poll1: poll, poll2: poll }) });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
    await idle(h.runner);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ lastDone: 1, lastDlg: 0, lastCardBtns: 2, lastStop: 0 });
  });

  // Card au-b (2, audit finding 10): the model read again after the reply, a count.
  it("reads the model once more after the reply, in the media message, and counts whether it is the selection", async () => {
    const media = (model: string) => ({ lines: [...js(S.mediaCode, { seat: "media", images: 0, downloads: 0 }), ...found(model, true)] });
    const same = harness({ script: goodScript({ media: media("Flash") }) });
    expect(await same.runner.turn(ask())).toMatchObject({ ok: true });
    const users = same.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.find((u) => u.startsWith(`Run this code: ${S.mediaCode}`))).toContain(`Then run this code: ${S.found}`);
    await idle(same.runner);
    expect(same.store.seatTurns()[0]!.timings).toMatchObject({ modelAfter: 1 });
    const other = harness({ script: goodScript({ media: media("Deep Think") }) });
    expect(await other.runner.turn(ask())).toMatchObject({ ok: true });
    await idle(other.runner);
    expect(other.store.seatTurns()[0]!.timings).toMatchObject({ modelAfter: 0 });
  });

  // Card au-b (5, audit findings 27, 28): a STANDING line quoting a card's "Sign in" is the poll's, never auth_required;
  // and a STANDING line whose card our code does not find polls on.
  it("reads a STANDING line before the driver's prose, and polls on where our code finds no card", async () => {
    const g = goodScript() as { lines: string[] }[];
    const quoting = { ...settled(REPLY), said: 'STANDING: "Sign in", "Not now"' };
    const card = { seat: "card", found: true, how: "dialog", role: "dialog", tag: "div", n: 2, labels: ["Sign in", "Not now"], len: 30, text: "Sign in to continue. Sign in Not now" };
    const h = harness({ script: [g[0]!, g[1]!, g[2]!, g[3]!, quoting, { lines: js(S.card, card) }, g[8]!] });
    expect(await h.runner.turn(ask({ acting: true, step: "respond" }))).toMatchObject({ ok: false, error: "site_error", kind: "needs_input" });
    const none = harness({ script: [g[0]!, g[1]!, g[2]!, g[3]!, { ...settled(REPLY), said: 'STANDING: "Allow"' }, { lines: js(S.card, { seat: "card", found: false }) }, settled(REPLY), g[6]!, g[7]!, g[8]!] });
    expect(await none.runner.turn(ask({ acting: true, step: "respond" }))).toMatchObject({ ok: true });
    await idle(none.runner);
    expect(none.store.seatTurns()[0]!.timings).toMatchObject({ standing: 1, standingNoCard: 1 });
  });

  // Card au-b (5, audit finding 29): the send control read off the page after the input, read afresh where it was not.
  it("reads the send control afresh where the reading after the input was not made", async () => {
    const twoNoFound = { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...js(S.box, boxOf(TEXT))] };
    const g = goodScript({ two: twoNoFound }) as { lines: string[] }[];
    const h = harness({ script: [g[0]!, g[1]!, g[2]!, { lines: [...found("Flash", true)] }, ...g.slice(3)] });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users).toContain([`Run this code: ${S.found}`, ONLY_GIVEN, "Answer DONE."].join("\n"));
    const noSend = harness({ script: [g[0]!, g[1]!, g[2]!, { lines: [...js(S.found, { seat: "found", box: true, send: false, model: "Flash", temporary: true, path: "/app", replies: 0 })] }, ...g.slice(3)] });
    expect(await noSend.runner.turn(ask())).toMatchObject({ ok: false, error: "unavailable", detail: "no send control appeared once the input was in; nothing was sent" });
  });

  it("keeps only short control labels from a STANDING line, at most four, the line at most 60 characters (card h1c (c))", () => {
    expect(cardWordsOf('STANDING: "Confirm", "Cancel"')).toEqual(["Confirm", "Cancel"]);
    expect(cardWordsOf("STANDING: Allow once; Always allow; Deny")).toEqual(["Allow once", "Always allow", "Deny"]);
    expect(cardWordsOf("STANDING: A, B, C, D, E")).toBeNull();
    expect(cardWordsOf(`STANDING: ${"x".repeat(61)}`)).toBeNull();
    expect(cardWordsOf("STANDING:")).toBeNull();
    expect(cardWordsOf("DONE")).toBeNull();
    // Turn 233: prose around the labels; the quoted ones are taken wherever they stand.
    expect(cardWordsOf('STANDING: a card asks whether ChatGPT may open the site, with buttons "Allow" and "Don\'t allow"')).toEqual(["Allow", "Don't allow"]);
    expect(cardWordsOf('STANDING: "A", "B", "C", "D", "E"')).toBeNull();
    // Card k1c (turn 252): long quoted choices taken whole; the ", " between them is no label.
    expect(cardWordsOf('STANDING: "A weekend by the sea, somewhere warm", "A city break with museums"')).toEqual(["A weekend by the sea, somewhere warm", "A city break with museums"]);
    expect(cardWordsOf('STANDING: "' + "x".repeat(61) + '"')).toBeNull();
  });

  // The manager's clocks ruling: an acting turn our deadline closed after the send says whether the stop was still up.
  it("counts an acting turn cut off with the site's stop control still up (cutOff)", async () => {
    const notYet = { lines: [...js(S.done, { seat: "done", stop: true, send: false, streaming: null, replies: 0 }), ...js(S.replySum, { seat: "reply_sum", len: 3, fnv: 1 })] };
    const closing = { lines: [...click(), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
    const [one, tools, two, three] = goodScript() as object[];
    const h = harness({ script: [one!, tools!, two!, three!, ...Array.from({ length: POLL_MAX }, () => notYet), closing] });
    expect(await h.runner.turn(ask({ acting: true, step: "respond", deadlineMs: Date.now() + 600_000 }))).toMatchObject({ ok: false, error: "timeout", sent: true });
    await idle(h.runner);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ cutOff: 1, lastStop: 1 });
  });

  // Item 8 (the manager's ruling): the daemon's own fresh session for an acting turn too, where nothing was sent.
  it("runs an acting turn once more in a fresh session where its input was placed and nothing was sent", async () => {
    const bad = goodScript({ two: { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...js(S.box, { ...boxOf(TEXT), fnv: 12345 }), ...found("Flash", true)] } });
    const placed = harness({ script: { sessions: [[bad[0]!, bad[1]!, bad[2]!, bad[8]!], [bad[0]!, bad[1]!, bad[2]!, bad[8]!]] } });
    const answer = await placed.runner.turn(ask({ acting: true, step: "respond" }));
    expect(answer).toMatchObject({ ok: false, error: "input_mismatch", sent: false });
    expect(placed.events.filter((e) => e.type === "seat.retried")).toHaveLength(1);
  });

  it("never sends an acting request twice: the site's own failure after the send carries no retry", async () => {
    const line = "Gemini said\n\nNormally I can help with things like this, but I don't seem to have access to that content. You can try again or ask me for something else.";
    const script = () => goodScript({ poll1: settled(line), poll2: settled(line), four: { lines: [...js(S.reply(0), { seat: "reply", offset: 0, len: line.length, part: line })] } }).toSpliced(7, 1);
    const acting = harness({ script: script() });
    expect(await acting.runner.turn(ask({ acting: true, step: "respond" }))).toMatchObject({ ok: false, error: "site_error", kind: "page", sent: true });
    const plain = harness({ script: script() });
    expect(await plain.runner.turn(ask())).toMatchObject({ ok: false, error: "site_error", kind: "page", retry: true, sent: true });
    expect(await (async () => { const h = harness({ script: script() }); return h.runner.turn(ask({ acting: true, step: "respond" })); })()).not.toHaveProperty("retry");
  });
});

// Card e1 (turn 244, 24 November): gemini's "Sorry, something went wrong. …" was answered ok; its patterns were tested
// against the whole reply.
describe("the site's error where the reply goes, line by line, in a short reply (card e1)", () => {
  it("takes gemini's error lines, the Sorry one included, and never a long answer quoting one", () => {
    const errors = SITE_DRIVERS["gemini.google.com"].errors;
    expect(siteErrorIn("Sorry, something went wrong. Please try your request again.", errors)).toBe(true);
    expect(siteErrorIn("Something went wrong. Please try your request again.", errors)).toBe(true);
    expect(siteErrorIn("Something went wrong.\nPlease try again later.", errors)).toBe(true);
    expect(siteErrorIn(`Here is what happened: the build failed.\n${"Something went wrong in step 3, so I re-ran it. ".repeat(8)}`, errors)).toBe(false);
    expect(siteErrorIn("The sky is blue because air scatters short wavelengths.", errors)).toBe(false);
    expect(siteErrorIn("Sorry, something went wrong.", [])).toBe(false);
    // Card x5 (turns 325, 327, 336): the 69-character sentence was answered ok.
    expect(siteErrorIn("I seem to be encountering an error. Can I try something else for you?", errors)).toBe(true);
    expect(siteErrorIn("Gemini said I seem to be encountering an error. Can I try something else for you?", errors, SITE_DRIVERS["gemini.google.com"].wrappers)).toBe(true);
    expect(siteErrorIn(`The log shows the job failed twice.\n${"When the proxy answered, I seem to be encountering an error in the retry path, so I read the trace. ".repeat(4)}`, errors)).toBe(false);
    expect(siteErrorIn("Here is the fix. The message \"I seem to be encountering an error\" appears when the token expires, so renew it first and then retry the call.", errors)).toBe(false);
    expect(SITE_DRIVERS["chatgpt.com"].errors).toEqual([]);
    expect(SITE_DRIVERS["claude.ai"].errors).toEqual([]);
  });

  // Turn 245: claude.ai's step line read into the reply twice, ahead of the answer.
  it("takes claude.ai's step lines off the reply's start by position, and leaves a reply of nothing else whole", () => {
    const steps = SITE_DRIVERS["claude.ai"].stepLines!;
    const t245 = "Deciding whether to ask a clarifying question.\nDeciding whether to ask a clarifying question.\n\nI need to ask which two things you want compared. Which two should I compare?";
    expect(stripStepLines(t245, steps)).toEqual({ text: "I need to ask which two things you want compared. Which two should I compare?", dropped: 2 });
    // Only at the start: the same words inside the answer stay.
    expect(stripStepLines("The answer.\nDeciding whether to ask a clarifying question.", steps)).toEqual({ text: "The answer.\nDeciding whether to ask a clarifying question.", dropped: 0 });
    expect(stripStepLines("Deciding whether to ask a clarifying question.", steps)).toEqual({ text: null, dropped: 1 });
  });

  // Card au-f (the review rv1, finding 4): gemini's error as its reply place gives it, "Gemini said" on the line above,
  // and, not seen live, on the error's own line.
  it("ends gemini's error site_error with its wrapper line above it", async () => {
    const run = async (text: string) => {
      const h = harness({ script: goodScript({ poll1: settled(text), poll2: settled(text), four: { lines: [...js(S.reply(0), { seat: "reply", offset: 0, len: text.length, part: text })] } }) });
      return h.runner.turn(ask());
    };
    expect(await run("Gemini said\n\nSorry, something went wrong. Please try your request again.")).toMatchObject({ ok: false, error: "site_error", kind: "page" });
    // The same line: the whole-line wrapper leaves it; the error check takes the site's leading wrapper words off.
    expect(await run("Gemini said Sorry, something went wrong. Please try your request again.")).toMatchObject({ ok: false, error: "site_error", kind: "page" });
    // A long answer that begins "Gemini said" and quotes the error line is an answer.
    const long = `Gemini said that the build failed twice.\n${"Sorry, something went wrong is what the tool printed each time, so I re-ran it. ".repeat(5)}`;
    expect(await run(long)).toMatchObject({ ok: true });
    // The leads come from each site's own wrapper list; claude.ai's closing "just now" gives none.
    expect(wrapperLeads(SITE_DRIVERS["gemini.google.com"].wrappers).map(String)).toEqual(["/^Gemini said\\s*/i"]);
    expect(wrapperLeads(SITE_DRIVERS["claude.ai"].wrappers).map(String)).toEqual(["/^Claude responded:\\s*/i"]);
    expect(siteErrorIn("Claude responded: Something went wrong", [/^Something went wrong$/], SITE_DRIVERS["claude.ai"].wrappers)).toBe(true);
    expect(siteErrorIn("Gemini said Sorry, something went wrong.", SITE_DRIVERS["gemini.google.com"].errors)).toBe(false);
  });

  it("ends 244's turn site_error, kind page, sent, with retry", async () => {
    const text = "Sorry, something went wrong. Please try your request again.";
    const h = harness({ script: goodScript({ poll1: settled(text), poll2: settled(text), four: { lines: [...js(S.reply(0), { seat: "reply", offset: 0, len: text.length, part: text })] } }) });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: false, error: "site_error", kind: "page", sent: true, retry: true });
  });
});

describe("no tab of a turn's left open (card F2: turns 18 and 30 left theirs)", () => {
  // A real tab id (the stream reads ids of three digits or more), left open by the close.
  const TAB = 401845873;
  const opened = `\n\nTab Context:\n- Executed on tabId: ${TAB}\n- Available tabs:\n  • tabId ${TAB}: "Gemini" ("${HOME}")`;
  const unclosed = { lines: [...step("computer", { action: "left_click", coordinate: [700, 450], tabId: TAB }, "Clicked" + opened), ...found("Flash-Lite", false)] };
  it("closes what the close left open by one message that may only close tabs", async () => {
    const good = goodScript({ five: unclosed });
    const h = harness({ script: [...good, { lines: [...step("tabs_close_mcp", { tabId: TAB }, `Closed tab ${TAB}.`)] }] });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.at(-1)).toBe(CLOSE_TABS);
    expect(h.tabsLeft).toEqual([]);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ tabsLeft: 0 });
    // Card G5: the turn's Chrome calls by tool and the tab ids seen against closed, counts only.
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ callsClose: 1, tabIdsSeen: 1, tabIdsClosed: 1 });
  });

  it("counts a refused close and the tab id it left, in the record (card G5, turn 376)", async () => {
    const good = goodScript({ five: unclosed });
    const refused = { lines: refusedClose(`Tab ${TAB} is not in Claude's tab group for this session. Tools can only target tabs inside the group.`) };
    const h = harness({ script: [...good, refused, refused] });
    await h.runner.turn(ask());
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ callsCloseFail: 2, tabIdsSeen: 1, tabIdsClosed: 0, tabsLeft: 1 });
  });

  it("holds that message to the tab tools; the tabs left counted in the record and raised as a row naming the site", async () => {
    const good = goodScript({ five: unclosed });
    const h = harness({ script: [...good, { lines: [...step("navigate", { url: HOME, tabId: TAB }, `Navigated to ${HOME}` + opened)] }] });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
    expect(h.tabsLeft).toEqual([[SITE, 1]]);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ tabsLeft: 1 });
  });

  // Card tb1 (24 November): turn 236 left a tab with its close sent, and nothing said why.
  const refusedClose = (words: string) => {
    const id = `toolu_close_${words.length}_${Math.random().toString(36).slice(2, 8)}`;
    return [
      JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name: "mcp__claude-in-chrome__tabs_close_mcp", input: { tabId: TAB } }] } }),
      JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, is_error: true, content: [{ type: "text", text: words }] }] } }),
    ];
  };
  it("names the tabs left in one retry, and says why they stayed: refused, the group lost, in the product's words (card tb1)", async () => {
    const good = goodScript({ five: unclosed });
    const no = `Tab ${TAB} is not in your tab group`;
    const h = harness({ script: [...good, { lines: refusedClose(no) }, { lines: refusedClose(no) }] });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.at(-1)).toBe(`Close the tab ${TAB} with tabs_close_mcp, giving each id. Do nothing else. Answer DONE.`);
    expect(h.tabsLeft).toEqual([[SITE, 1]]);
    expect(h.tabsWhy).toEqual([`refused, the group lost ("${no}")`]);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ tabsLeft: 1, closeCalls: 2, closeRefused: 2, closeRetry: 0, closeEnd: 1 });
  });

  it("closes by the retry what the close message did not call, and counts it (card tb1)", async () => {
    const good = goodScript({ five: unclosed });
    const h = harness({ script: [...good, { lines: [] }, { lines: [...step("tabs_close_mcp", { tabId: TAB }, `Closed tab ${TAB}.`)] }] });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
    expect(h.tabsLeft).toEqual([]);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ tabsLeft: 0, closeCalls: 1, closeRefused: 0, closeRetry: 1 });
  });

  it("sends none when the close closed its tabs", async () => {
    const h = harness();
    await h.runner.turn(ask());
    expect(h.said().filter((m) => m.type === "user").map((m) => m.message!.content)).not.toContain(CLOSE_TABS);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ tabsLeft: 0 });
  });
});

describe("the tools a temporary chat has on (card x7)", () => {
  it("refuses a mode that searches on its own unless the request accepts it, before anything opens; by.tools then says search", async () => {
    const refused = harness();
    const answer = await refused.runner.turn(ask({ acceptSiteSearch: undefined }));
    expect(answer).toMatchObject({ ok: false, turnId: null, error: "unavailable", detail: "gemini.google.com's chat mode searches the web on its own and cannot turn it off for a turn; a request that accepts this says acceptSiteSearch" });
    expect(refused.said()).toEqual([]);
    const h = harness();
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true, response: { by: { tools: ["search"] } } });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users[1]).toContain(`Open ${SITE_DRIVERS[SITE].tools.open} and, with its menu open, run this code: ${S.menuCode}`);
    expect(users[1]).toContain(ONLY_GIVEN);
    // A mode that does not search on its own, accepted or not, says no tool; claude.ai's chat does (card w1).
    expect(searchAlwaysOn("claude.ai", { id: "code", searchAlwaysOn: undefined } as never)).toBe(false);
    expect(searchAlwaysOn("claude.ai", { id: "chat", searchAlwaysOn: undefined } as never)).toBe(true);
    expect(searchAlwaysOn("chatgpt.com", { id: "chat" } as never)).toBe(true);
  });

  it("refuses before the input a tool on that a request cannot turn off; the mode's refusing kept and pushed, the label only in the local row", async () => {
    const on = [["menuitem", null, "Upload files", ""], ["menuitemcheckbox", "true", "Canvas", ""], ["menuitemcheckbox", "false", "Create image", ""], ["menuitemcheckbox", "false", "Guided learning", ""]];
    const h = harness({ script: [goodScript()[0]!, toolsRead(on), { lines: [...click(), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] }] });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: false, error: "unavailable", detail: "A request cannot turn off the tools on by default (canvas) in gemini.google.com's chat mode; trying again will not help until the owner turns them off. Nothing was typed." });
    expect(h.pasted).toEqual([]);
    const mode = h.store.seatCatalog(SITE)!.catalog.modes.find((m) => m.id === "chat")!;
    expect(mode.refusing).toEqual({ kind: "tools", message: "A request cannot turn off the tools on by default (canvas) in gemini.google.com's chat mode; trying again will not help until the owner turns them off." });
    expect(h.stored).toHaveLength(1);
    expect(h.toolNotes).toEqual([[SITE, ["Canvas"], "temporary"]]);
    // The answer and the record carry kinds and our words, never the label read from the page.
    expect(JSON.stringify(h.store.seatTurns()[0])).not.toContain("Canvas");
    // As last observed, the next request is refused before anything opens.
    const next = await h.runner.turn(ask());
    expect(next).toMatchObject({ ok: false, turnId: null, error: "unavailable", detail: mode.refusing!.message });
  });

  // Card m1 (24 November): the row came back after every claude.ai turn for its connector, which k5 switches around a
  // turn that does not act and h1a leaves on for one that does: a kind the daemon switches raises no row.
  it("raises no owner's row for a kind the daemon switches around a turn", async () => {
    const on = [["menuitem", null, "Upload files", ""], ["menuitemcheckbox", "true", "Canvas", ""], ["menuitemcheckbox", "false", "Guided learning", ""]];
    const rules = SITE_RULES[SITE] as unknown as { switches?: string[] };
    const before = rules.switches;
    rules.switches = ["canvas"];
    try {
      const h = harness({ script: goodScript({ tools: toolsRead(on) }) });
      expect(await h.runner.turn(ask({ acting: true, step: "respond" }))).toMatchObject({ ok: true });
      expect(h.toolNotes).toEqual([[SITE, null, "temporary"]]);
    } finally {
      rules.switches = before;
    }
  });

  // Card n3: chatgpt.com's false marks (turns 191, 197) had no way back while its readings failed. A mark a turn set is
  // tested again by one ordinary request 6 h on; a reading's mark never is.
  describe("a turn's tools mark tested again (card n3)", () => {
    const ON = [["menuitem", null, "Upload files", ""], ["menuitemcheckbox", "true", "Canvas", ""], ["menuitemcheckbox", "false", "Create image", ""], ["menuitemcheckbox", "false", "Guided learning", ""]];
    const close = { lines: [...click(), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
    const T0 = Date.parse("2026-11-23T10:00:00Z");
    const H = 3_600_000;
    const marked = (second: object[]) => {
      let t = T0;
      const h = harness({ now: () => new Date(t), script: { sessions: [[goodScript()[0]!, toolsRead(ON), close], second] } });
      return { h, at: (ms: number) => (t = ms) };
    };
    const refusing = (h: ReturnType<typeof harness>) => h.store.seatCatalog(SITE)!.catalog.modes.find((m) => m.id === "chat")!.refusing ?? null;

    it("keeps the mark's age apart from the catalog, and refuses at once until MARK_RETEST_MS has passed", async () => {
      const { h, at } = marked([]);
      expect(await h.runner.turn(ask())).toMatchObject({ ok: false, error: "unavailable", kind: "tools" });
      expect(h.store.seatToolMark(SITE, "chat")).toEqual({ kinds: ["canvas"], setAt: new Date(T0).toISOString(), testedAt: null });
      expect(JSON.stringify(h.store.seatCatalog(SITE)!.catalog)).not.toContain("setAt");
      const spawns = h.spawned.length;
      at(T0 + MARK_RETEST_MS - 1);
      expect(await h.runner.turn(ask())).toMatchObject({ ok: false, turnId: null, error: "unavailable" });
      expect(h.spawned.length).toBe(spawns);
      expect(h.events.some((e) => e.type === "seat.mark_retest")).toBe(false);
    });

    it("lets one request through 6 h on; a read with none on clears the mark and the turn goes on", async () => {
      const { h, at } = marked(goodScript());
      await h.runner.turn(ask());
      at(T0 + MARK_RETEST_MS);
      const answer = await h.runner.turn(ask());
      expect(answer.ok ? "ok" : `${answer.error}: ${answer.detail}`).toBe("ok");
      expect(refusing(h)).toBeNull();
      expect(h.store.seatToolMark(SITE, "chat")).toBeNull();
      expect(h.events.find((e) => e.type === "seat.mark_retest")!.msg).toBe("gemini.google.com chat: the tools mark (canvas), 6 h since it was set or last tested, is tested by this request's tools read");
      expect(h.events.find((e) => e.type === "seat.mark_retested")!.msg).toBe("gemini.google.com chat: the tools read found none on; the mark is cleared");
    });

    it("refuses the request at its tools read where the kind is still on, and renews the mark", async () => {
      const { h, at } = marked([goodScript()[0]!, toolsRead(ON), close]);
      await h.runner.turn(ask());
      const t1 = T0 + 7 * H;
      at(t1);
      expect(await h.runner.turn(ask())).toMatchObject({ ok: false, error: "unavailable", kind: "tools", sent: false });
      expect(h.pasted).toEqual([]);
      expect(h.store.seatToolMark(SITE, "chat")).toEqual({ kinds: ["canvas"], setAt: new Date(t1).toISOString(), testedAt: null });
      expect(h.events.find((e) => e.type === "seat.mark_retested")!.msg).toBe("gemini.google.com chat: the tools read found canvas on; the mark stands, renewed");
      at(t1 + H);
      expect(await h.runner.turn(ask())).toMatchObject({ ok: false, turnId: null, error: "unavailable" });
    });

    it("keeps the mark and its stamp where the read was not whole, so the next test is 6 h on", async () => {
      const { h, at } = marked([goodScript()[0]!, toolsRead([]), close]);
      await h.runner.turn(ask());
      const t1 = T0 + 6 * H;
      at(t1);
      expect(await h.runner.turn(ask())).toMatchObject({ ok: false, error: "unavailable", kind: "tools" });
      expect(h.store.seatToolMark(SITE, "chat")).toEqual({ kinds: ["canvas"], setAt: new Date(T0).toISOString(), testedAt: new Date(t1).toISOString() });
      expect(refusing(h)).not.toBeNull();
      expect(h.events.find((e) => e.type === "seat.mark_retested")!.msg).toBe("gemini.google.com chat: its tools read was not whole or not reached; the mark and its stamp stand");
      const spawns = h.spawned.length;
      at(t1 + 5 * H);
      expect(await h.runner.turn(ask())).toMatchObject({ ok: false, turnId: null, error: "unavailable" });
      expect(h.spawned.length).toBe(spawns);
    });

    it("never lets a request through for a mark a reading set, and a reading or an acceptance clears the turns' marks", async () => {
      const store = new Store(":memory:");
      const read = { ...CATALOG, modes: CATALOG.modes.map((m) => (m.id === "chat" ? { ...m, refusing: { kind: "tools" as const, message: "A request cannot turn off the tools on by default (canvas) in gemini.google.com's chat mode; trying again will not help until the owner turns them off." } } : m)) };
      const h = harness({ store, catalog: read, now: () => new Date(T0 + 48 * H) });
      expect(await h.runner.turn(ask())).toMatchObject({ ok: false, turnId: null, error: "unavailable" });
      expect(h.spawned).toHaveLength(0);
      store.setSeatToolMark(SITE, "chat", ["canvas"], new Date(T0));
      store.setSeatToolMark(SITE, "task", ["canvas"], new Date(T0));
      store.refuseSeatReading(SITE, { readAt: CATALOG.readAt, catalog: CATALOG, dropped: { modes: 0, models: 0, effort: 0, tools: 0, plan: 0, temporaryChat: 0 }, check: CHECK, why: "test" });
      expect(store.acceptSeatReading(SITE)).toBe(true);
      expect([store.seatToolMark(SITE, "chat"), store.seatToolMark(SITE, "task")]).toEqual([null, null]);
    });
  });

  it("refuses when the menu could not be read whole, nothing typed and the catalog as it was", async () => {
    const h = harness({ script: [goodScript()[0]!, { lines: [...click(), ...key("Escape")] }, { lines: [...click(), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] }] });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: false, error: "unavailable", kind: "tools", detail: "gemini.google.com's tools menu could not be read whole (the menu code ran 0 time(s) and read 0 item(s)), so whether a tool is on is not known; nothing was typed. Nothing was found on; onebrowser could not read the menu, and trying again will not help until its reading is fixed" });
    expect(h.pasted).toEqual([]);
    expect(h.store.seatCatalog(SITE)!.catalog.modes.find((m) => m.id === "chat")!.refusing).toBeUndefined();
    expect(h.stored).toEqual([]);
    // gemini's read is whole only with its tools list open (Canvas shown).
    const partial = harness({ script: [goodScript()[0]!, toolsRead([["menuitem", null, "Upload files", ""]]), { lines: [...click(), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] }] });
    expect(await partial.runner.turn(ask())).toMatchObject({ ok: false, error: "unavailable" });
    // Card n1: a menu still filling at the code's looks is not whole, though its rows were all there.
    const filling = harness({ script: [goodScript()[0]!, { lines: [...click(), ...js(S.menuCode, { seat: "menu", steady: false, items: TOOLS_MENU }), ...key("Escape")] }, { lines: [...click(), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] }] });
    const unsteady = await filling.runner.turn(ask());
    expect(unsteady).toMatchObject({ ok: false, error: "unavailable", kind: "tools", detail: "gemini.google.com's tools menu could not be read whole (the menu code ran 1 time(s) and read 4 item(s) (4 still filling by run); the menu was still filling at the code's looks), so whether a tool is on is not known; nothing was typed. Nothing was found on; onebrowser could not read the menu, and trying again will not help until its reading is fixed" });
    expect(filling.pasted).toEqual([]);
    expect((unsteady as { retry?: boolean }).retry).not.toBe(true);
  });

  // Card n2 (16:42Z to 16:50Z, 23 November): chatgpt.com's hidden menus' checked radios were read as tools on, and a
  // read that saw nothing of the menu passed as whole.
  it("takes a run that saw no item as not whole, and a checked radio or option alone as nothing on (card n2)", async () => {
    const none = harness({ script: [goodScript()[0]!, toolsRead([]), { lines: [...click(), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] }] });
    expect(await none.runner.turn(ask())).toMatchObject({ ok: false, error: "unavailable", kind: "tools", detail: "gemini.google.com's tools menu could not be read whole (the menu code ran 1 time(s) and read 0 item(s) (0 by run); the driver opened the menu, but a run of the code saw no item of it), so whether a tool is on is not known; nothing was typed. Nothing was found on; onebrowser could not read the menu, and trying again will not help until its reading is fixed" });
    expect(none.pasted).toEqual([]);
    // Card lb2: each run's count kept in the record too.
    expect(none.store.seatTurns()[0]!.timings).toMatchObject({ toolsRun1: 0, toolsUnsteady: 0 });
    const radios = harness({ script: goodScript({ tools: toolsRead([...TOOLS_MENU, ["menuitemradio", "true", "A choice", ""], ["option", "true", "Another", ""]]) }) });
    const answer = await radios.runner.turn(ask());
    expect(answer.ok ? "ok" : `${answer.error}: ${answer.detail}`).toBe("ok");
    expect(answer).toMatchObject({ ok: true });
    expect((answer as { response: { by: { tools: string[] } } }).response.by.tools.filter((k) => k !== "search")).toEqual([]);
    expect(toolOn(["menuitemcheckbox", "true", "x", ""])).toBe(true);
    expect(toolOn(["switch", "checked", "x", ""])).toBe(true);
    expect(toolOn(["menuitemradio", "true", "x", ""])).toBe(false);
    expect(toolOn(["option", "true", "x", ""])).toBe(false);
    expect(toolOn(["button", null, "x", ""])).toBe(false);
  });

  // Card n1 (16:07Z to 16:14Z, 23 November): claude.ai's "+" menu has no Connectors entry; "Claude in Chrome" is the
  // first row of its "Plugins" submenu. The refusal tells the list unopened from the list read without the row.
  it("words claude.ai's unread menu by what was read, counts only, kind tools and never retried", () => {
    const d = SITE_DRIVERS["claude.ai"];
    expect(toolsUnreadDetail(d, { runs: 1, items: 8, steady: true, listRead: false, rowSeen: false })).toBe("claude.ai's tools menu could not be read whole (the menu code ran 1 time(s) and read 8 item(s); its \"Plugins\" > \"Connectors\" list was not seen), so whether a tool is on is not known; nothing was typed. Nothing was found on; onebrowser could not read the menu, and trying again will not help until its reading is fixed");
    const without = toolsUnreadDetail(d, { runs: 2, items: 25, steady: true, listRead: true, rowSeen: false });
    expect(without).toBe("claude.ai's tools menu was read (the menu code ran 2 time(s) and read 25 item(s)) and its \"Plugins\" > \"Connectors\" list was open, but it held no \"Claude in Chrome\" row, so whether a tool is on is not known; nothing was typed. Nothing was found on; onebrowser could not read the menu, and trying again will not help until its reading is fixed");
    expect(toolsUnreadDetail(d, { runs: 2, items: 13, steady: false, listRead: true, rowSeen: true })).toContain("the menu was still filling at the code's looks");
    // Card lb2 (turn 256 kept totals only): each run's count by run, a run still filling marked.
    expect(toolsUnreadDetail(d, { runs: 3, items: 25, steady: false, empty: true, runCounts: [12, 13, 0], runSteady: [true, false, true], listRead: true, rowSeen: true })).toContain("the menu code ran 3 time(s) and read 25 item(s) (12, 13 still filling, 0 by run); the driver opened the menu, but a run of the code saw no item of it");
    for (const detail of [without, toolsUnreadDetail(d, { runs: 0, items: 0 })]) {
      expect(seatErrorKind("unavailable", detail)).toBe("tools");
      // The sentence carries its own tail: the table's "until the owner turns them off" is not added.
      expect(operatorMessage("claude.ai", "unavailable", "tools", detail)).toBe(`${detail}.`);
    }
  });

  it("maps a checked item to a kind by the site's table, and claude.ai reads its Plugins submenu (card n1)", () => {
    expect(toolKindOf(SITE_DRIVERS["claude.ai"], "Claude in Chrome")).toBe("browser");
    expect(toolKindOf(SITE_DRIVERS["claude.ai"], "Research")).toBe("research");
    expect(toolKindOf(SITE_DRIVERS["claude.ai"], "A connector of the owner's own")).toBe("connector");
    expect(toolKindOf(SITE_DRIVERS["gemini.google.com"], "Guided learning")).toBe("other");
    expect(toolKindOf(SITE_DRIVERS["chatgpt.com"], "Web search")).toBe("search");
    // The site's table's `does` first (plan e9afc6f): the same words as the catalog's tools.
    expect(toolKindOf(SITE_DRIVERS["chatgpt.com"], "Presentations")).toBe("file");
    expect(toolKindOf(SITE_DRIVERS["chatgpt.com"], " PDF ")).toBe("file");
    expect(toolKindOf(SITE_DRIVERS["gemini.google.com"], "Create music")).toBe("audio");
    expect(toolKindOf(SITE_DRIVERS["gemini.google.com"], "Create video")).toBe("video");
    expect(SITE_DRIVERS["claude.ai"].tools.sub).toBe('"Plugins"');
    expect(SITE_DRIVERS["claude.ai"].tools.complete!.test(" Claude in Chrome")).toBe(true);
    expect(SITE_DRIVERS["claude.ai"].tools.complete!.test("Manage connectors")).toBe(false);
    expect(SITE_DRIVERS["chatgpt.com"].tools.complete).toBeNull();
  });
});

describe("a long reply read again (card F5)", () => {
  it("grants each read message its slices' steps, so a second whole read of 40,000 characters leaves the close its reserve", async () => {
    const long = "Gemini said\n\n" + "row alpha bravo charlie delta echo\n".repeat(1_150).slice(0, 39_987);
    const changed = long.slice(0, -5) + "later";
    const slicesOf = (text: string, sumOf: string) => {
      const out: { lines: string[] }[] = [];
      const offsets: number[] = [];
      for (let at = 0; at < sumOf.length; at += 900) offsets.push(at);
      for (let i = 0; i < offsets.length; i += SLICES_PER_TURN) out.push({ lines: offsets.slice(i, i + SLICES_PER_TURN).flatMap((o) => js(S.reply(o / 900), { seat: "reply", offset: o, len: text.length, part: text.slice(o, o + 900) })) });
      return out;
    };
    // Phase 1 as long as a live one (turn 30 used about 25 steps opening and selecting).
    const one = { lines: [...opening(), ...found("Flash-Lite", false), ...Array.from({ length: 20 }, () => click()).flat(), ...found("Flash-Lite", true), ...click(), ...click(), ...found("Flash", true)] };
    const good = goodScript({ one, poll1: settled(long), poll2: settled(long) });
    const script = [...good.slice(0, 6), ...slicesOf(changed, long), { lines: js(S.replySum, { seat: "reply_sum", len: long.length, fnv: fnv1a(long) }) }, ...slicesOf(long, long), good[7]!, good[8]!];
    const h = harness({ script });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: true, response: { reply: { chars: long.length - "Gemini said\n\n".length } } });
    expect(h.store.seatTurns()[0]).toMatchObject({ outcome: "ok", restored: true });
    expect(h.store.seatTurns()[0]!.steps).toBeGreaterThan(seatSteps(1) - CLOSE_RESERVE);
  });
});

describe("the reply's own copy (card r2, plan 292eaf9)", () => {
  // n1 (12 November 2026): a real click on gemini's Copy control gave the reply as markdown; the rendered reply is the
  // element's text, the "Gemini said" wrapper stripped.
  const COPY = "SEAT-OK a1b2c3\n\n```\nzephyrlantern\n```\n";
  const copying = { lines: [...step("find", { query: "Copy control under the last reply", tabId: 1 }, "ref_9 button \"Copy\"" + tabs(HOME)), ...step("computer", { action: "left_click", ref: "ref_9", tabId: 1 }, "Clicked" + tabs(HOME))] };
  const script = () => {
    const good = goodScript();
    return [...good.slice(0, 8), copying, good[8]!];
  };

  it("clicks the Copy control after the reply is read, the pasteboard cleared before and after; an agreeing copy is the text", async () => {
    const h = harness({ script: script(), copy: COPY });
    const answer = await h.runner.turn(ask());
    const rendered = "SEAT-OK a1b2c3\nzephyrlantern";
    const text = COPY.replace(/\s+$/, "");
    expect(answer).toMatchObject({ ok: true, response: { text, reply: { chars: text.length, fnv: fnv1a(text), from: "copy", rendered: { chars: rendered.length, fnv: fnv1a(rendered) } } } });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    const at = users.findIndex((c) => c.startsWith("Click the reply's own Copy control once"));
    expect(at).toBe(8);
    expect(users[at]).toContain(SITE_DRIVERS[SITE].copy!);
    expect(users[at + 1]).toContain("put the page back");
    // Cleared before the click (after the paste's own clear), read once, cleared again.
    expect(h.reads.length).toBe(1);
    expect(h.cleared()).toBeGreaterThan(h.reads[0]!);
    const row = h.store.seatTurns()[0]!;
    expect(row).toMatchObject({ outcome: "ok", replyChars: text.length, replyFnv: fnv1a(text) });
    expect(JSON.stringify(row)).not.toContain("zephyrlantern");
  });

  // Card m2 (turn 181): a copy whose decoding put U+FFFD where the page shows a dash loses to the rendered text.
  it("keeps the rendered text when the copy holds replacement characters the page does not, copyMiss 4", async () => {
    const h = harness({ script: script(), copy: "SEAT-OK a1b2c3\uFFFD\nzephyrlantern" });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true, response: { text: "SEAT-OK a1b2c3\nzephyrlantern", reply: { from: "rendered" } } });
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ copied: 0, copyMiss: 4 });
  });

  it("keeps the rendered text when the copy does not agree with it, or is empty", async () => {
    for (const copy of ["something else on the pasteboard", ""]) {
      const h = harness({ script: script(), copy });
      const answer = await h.runner.turn(ask());
      expect(answer).toMatchObject({ ok: true, response: { text: "SEAT-OK a1b2c3\nzephyrlantern", reply: { from: "rendered" } } });
      expect(answer.ok && !("status" in answer) && "rendered" in answer.response.reply).toBe(false);
      // An empty read is read once more a second on.
      expect(h.reads.length).toBe(copy ? 1 : 2);
      // Plan 86a1cd3: the record says why (3 disagreed, with both lengths in letters; 2 empty).
      expect(h.store.seatTurns()[0]!.timings).toMatchObject(copy ? { copied: 0, copyMiss: 3, copyLetters: 28, renderedLetters: 25 } : { copied: 0, copyMiss: 2 });
    }
  });

  it("falls back to the rendered reply when the copy step stops for a reason that is not a violation (plan 897d1d5)", async () => {
    const good = goodScript();
    const h = harness({ script: [...good.slice(0, 8), { lines: copying.lines, said: "The page shows a usage limit; try again later." }, good[8]!], copy: COPY });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: true, response: { text: "SEAT-OK a1b2c3\nzephyrlantern", reply: { from: "rendered" } } });
    // Nothing is read from a click that may not have happened; the pasteboard is still cleared.
    expect(h.reads.length).toBe(0);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ copied: 0, copyMiss: 1 });
    expect(h.store.seatTurns()[0]).toMatchObject({ outcome: "ok", restored: true });
  });

  it("fails the turn on a violation in the copy step, as everywhere", async () => {
    const good = goodScript();
    const h = harness({ script: [...good.slice(0, 8), { lines: [...copying.lines, ...js("document.title", { seat: "x" })] }, { lines: [...click()] }, { lines: [...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] }], copy: COPY });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: false, error: "failed" });
    expect(answer.ok ? "" : answer.detail).toMatch(/^snippet: /);
  });

  it("asks for no copy where the site's is not taken (chatgpt.com's wrote nothing, n1)", () => {
    expect(SITE_DRIVERS["chatgpt.com"].copy).toBeNull();
    expect(SITE_DRIVERS["gemini.google.com"].copy).toMatch(/Copy/);
    expect(SITE_DRIVERS["claude.ai"].copy).toMatch(/Copy/);
  });
});

describe("a seat turn naming no model, level or label (contract §16: as found)", () => {
  it("selects the mode only, leaves the model and effort as the page shows, and answers with the button's text, default true and no label", async () => {
    const h = harness();
    const answer = await h.runner.turn(ask({ modelLabel: undefined }));
    expect(answer).toMatchObject({ ok: true, response: { text: "SEAT-OK a1b2c3\nzephyrlantern", by: { site: SITE, mode: "chat", modelLabel: null, names: null, effort: null, label: "Flash", default: true } } });
    // The first message asks for the mode switch alone and no click in the model picker or on the effort control.
    const first = h.said().filter((m) => m.type === "user").map((m) => m.message!.content)[0]!;
    expect(first).toContain('7. Choose only in the mode switch, in order: "Chat"');
    expect(first).toContain("Do not open the model picker and do not change the effort control");
    expect(first).not.toContain("Make this selection");
    // The put-back still runs.
    expect(h.restores).toEqual([[SITE, null]]);
    expect(h.store.seatTurns()[0]).toMatchObject({ outcome: "ok", restored: true });
  });
  it("names a model as before: no default in `by`", async () => {
    const answer = await harness().runner.turn(ask());
    expect(answer).toMatchObject({ ok: true, response: { by: { modelLabel: "All-around help" } } });
    expect((answer as { response?: { by: { default?: boolean } } }).response?.by.default).toBeUndefined();
  });
});

describe("a seat turn end to end", () => {
  it("selects, pastes, gates, sends, reads the reply whole and strips it, and puts the page back", async () => {
    const h = harness();
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: true, response: { text: "SEAT-OK a1b2c3\nzephyrlantern", finish: "stop", artifacts: [], by: { site: SITE, mode: "chat", modelLabel: "All-around help", label: "Flash" } } });
    expect(answer.trace.map((t) => t.status)).toEqual(["opened", "selected", "sent", "generating", "finished"]);
    expect(answer.trace.every((t) => !Number.isNaN(Date.parse(t.at)))).toBe(true);
    expect(answer).toMatchObject({ input: { chars: canon(TEXT).length, fnv: fnv1a(canon(TEXT)) }, response: { reply: { chars: 28, fnv: fnv1a("SEAT-OK a1b2c3\nzephyrlantern"), from: "rendered" } } });
    expect(h.pasted).toEqual([TEXT]);
    expect(h.cleared()).toBeGreaterThanOrEqual(1);
    expect(h.restores).toEqual([[SITE, null]]);
    const row = h.store.seatTurns()[0]!;
    expect(row).toMatchObject({ requestId: "bw-1", outcome: "ok", gate: "passed", rawDiffers: false, method: "paste", pieces: 1, inputChars: TEXT.length, inputFnv: fnv1a(canon(TEXT)), replyChars: "SEAT-OK a1b2c3\nzephyrlantern".length, restored: true });
    expect(JSON.stringify(row)).not.toContain("zephyrlantern");
    expect(JSON.stringify(row)).not.toContain("SEAT-OK");
    expect(h.events.at(-1)).toMatchObject({ type: "seat.completed", level: "info" });
    // Send is said only in the fourth message, after the tools read (card x7) and the gate.
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.findIndex((c) => c.startsWith("Now send"))).toBe(3);
    // The restore is judged in a new chat, not the turn's own (card x6-fix4; turn 13).
    expect(users.at(-1)).toContain(`Then open ${HOME} with navigate (a new chat). ${NEW_CHAT_READ} ${S.found}`);
  });

  it("refuses to send when the box does not hold the input, says why in its own words, and closes", async () => {
    const h = harness({ script: goodScript({ two: { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...js(S.box, { ...boxOf(TEXT), fnv: 12345 }), ...found("Flash", true)] } }) });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: false, error: "input_mismatch", detail: `the box did not hold the input (${gateLength(TEXT)} of ${gateLength(TEXT)} characters, another checksum)` });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.some((c) => c.startsWith("Now send"))).toBe(false);
    expect(users.some((c) => c.includes("put the page back"))).toBe(true);
    expect(h.store.seatTurns()[0]).toMatchObject({ outcome: "failed", gate: "failed", error: answer.ok ? null : answer.detail });
  });

  it("ends the turn on a send key before the gate, interrupts, and closes", async () => {
    const h = harness({ script: goodScript({ two: { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("Return")] } }) });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: false, error: "sent_before_gate" });
    expect(h.said().some((m) => m.type === "control_request")).toBe(true);
  });

  it("ends the turn on javascript_tool code that is not the runner's, and takes nothing from its result", async () => {
    // The long code to copy is the bootstrap now (card b1): a copy fault is a fault in it.
    const tampered = S.boot!.replace("replies:", "replies:0+");
    const h = harness({ script: goodScript({ one: { lines: [...opening(), ...js(tampered, { seat: "found", box: true, model: "Flash", temporary: true, path: "/app", replies: 0 })] } }) });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: false, error: "failed" });
    expect(answer.ok ? "" : answer.detail).toMatch(/^snippet: javascript_tool ran code that is not one of the runner's snippets \(/);
    expect(h.pasted).toEqual([]);
  });

  describe("a copy fault before anything is typed or sent: once more, afresh (card F3, plan c952d55)", () => {
    // Turn 18 (12 November): the model miscopied the 3,536-character bootstrap in phase 1; nothing was typed or sent.
    const tampered = S.boot!.replace("replies:", "replies:0+");
    const violating = { hold: true, lines: [...opening(), ...found("Flash-Lite", false), ...js(tampered, { seat: "boot", again: false })] };
    const closing = [{ lines: [...click()] }, { lines: [...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] }];

    it("runs the turn once more in a fresh session, one record and one count, a status item and an event saying so", async () => {
      const statuses: string[] = [];
      const h = harness({ script: { sessions: [[violating, ...closing], goodScript()] } });
      const answer = await h.runner.turn(ask({ onStatus: (status) => statuses.push(status) }));
      expect(answer).toMatchObject({ ok: true, response: { text: "SEAT-OK a1b2c3\nzephyrlantern" } });
      expect(statuses[0]).toBe("retried");
      expect(statuses.slice(1)).toEqual(["opened", "selected", "sent", "generating", "finished"]);
      expect(answer.trace.map((t) => t.status)).toEqual(["opened", "selected", "sent", "generating", "finished"]);
      const rows = h.store.seatTurns();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ outcome: "ok", timings: expect.objectContaining({ retried: 1 }) });
      expect(h.runner.turnsToday()).toMatchObject({ count: 1 });
      const retried = h.events.find((e) => e.type === "seat.retried")!;
      expect(retried.msg).toMatch(/^gemini\.google\.com chat: snippet: javascript_tool ran code that is not one of the runner's snippets .*; nothing was sent, so the turn runs once more in a fresh session$/);
      expect(retried.msg).not.toContain("replies:0+");
    });

    // Card C5 (turn 362, 14 December 2026, claude.ai): the miscopy was at the setup code, step 5; the model is chosen at step 7, so
    // a stop there said "the page as found was not read; check the model" of a page nothing had touched.
    it("says nothing of the model where the stop came before the model step (no reading yet), and says it where the step was reached", async () => {
      const early = { hold: true, lines: [...opening(), ...js(tampered, { seat: "boot", again: false })] };
      const h = harness({ script: { sessions: [[early, ...closing], goodScript()] } });
      expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
      expect(h.events.find((e) => e.type === "seat.retried")).toBeTruthy();
      expect(h.events.some((e) => e.type === "seat.not_restored")).toBe(false);
      expect((h.restores as [string, unknown][]).filter(([, r]) => r !== null)).toEqual([]);
    });

    it("says nothing of the model after one reading either (step 6, no model click yet), and says it after two", async () => {
      const one = harness({ script: { sessions: [[violating, ...closing], goodScript()] } });
      expect(await one.runner.turn(ask())).toMatchObject({ ok: true });
      expect((one.restores as [string, unknown][]).filter(([, r]) => r !== null)).toEqual([]);
    });

    it("says it where the stop came after two readings (the page as found and in the turn's chat), which come before the model clicks", async () => {
      // Two blank readings (the page not drawn yet: no model, so no as-found) and then the fault, as the driver repeats a read.
      const blank = js(S.found, { seat: "found", box: true, model: null, temporary: false, path: "/app", replies: 0 });
      const late = { hold: true, lines: [...opening(), ...blank, ...click(), ...blank, ...click(), ...js(tampered, { seat: "boot", again: false })] };
      const reached = harness({ script: { sessions: [[late, ...closing]] } });
      // The fault ends this turn (the page was read, so no fresh session) and the unread as-found is said.
      expect(await reached.runner.turn(ask())).toMatchObject({ ok: false, error: "failed" });
      expect((reached.restores as [string, unknown][]).some(([, r]) => (r as { words?: string } | null)?.words?.includes("the page as found was not read"))).toBe(true);
    });

    it("never runs again when the first session's close did not find the page as it was", async () => {
      const h = harness({ script: { sessions: [[violating, { lines: [] }, { lines: [...found("Flash", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] }], goodScript()] } });
      const answer = await h.runner.turn(ask());
      expect(answer).toMatchObject({ ok: false, error: "failed" });
      expect(h.events.some((e) => e.type === "seat.retried")).toBe(false);
    });

    it("runs it once more when nothing was read yet, the fault in the very first code (card F3b, turn 49)", async () => {
      const first = { hold: true, lines: [...opening(), ...js(tampered, { seat: "boot", again: false })] };
      const h = harness({ script: { sessions: [[first, { lines: [] }, { lines: [...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] }], goodScript()] } });
      expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
      expect(h.events.some((e) => e.type === "seat.retried")).toBe(true);
    });

    // Turn 102 (claude.ai, 17:34Z): the bootstrap miscopied before anything was read; the close's own check in a new chat
    // read the page, which counted as read, so the fresh retry did not run.
    it("runs it once more when nothing was read before the fault, though the close's check reads the page", async () => {
      const first = { hold: true, lines: [...opening(), ...js(tampered, { seat: "boot", again: false })] };
      const checking = { lines: [...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
      const h = harness({ script: { sessions: [[first, { lines: [] }, checking], goodScript()] } });
      expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
      const retried = h.events.find((e) => e.type === "seat.retried")!;
      expect(retried).toBeDefined();
      // Card k2: the refused code's first 40 characters, nothing having been placed.
      expect(retried.msg).toContain(`; it began ${JSON.stringify(tampered.slice(0, 40))}; nothing was sent`);
    });

    it("runs it once more only once: a second fault fails the turn", async () => {
      const h = harness({ script: { sessions: [[violating, ...closing], [violating, ...closing]] } });
      const answer = await h.runner.turn(ask());
      expect(answer).toMatchObject({ ok: false, error: "failed" });
      expect(h.events.filter((e) => e.type === "seat.retried")).toHaveLength(1);
      expect(h.store.seatTurns()).toHaveLength(1);
    });

    it("never runs again once the input was placed", async () => {
      const h = harness({ script: { sessions: [goodScript({ two: { hold: true, lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...js(tampered, { seat: "box" })] } as never }), goodScript()] } });
      const answer = await h.runner.turn(ask());
      expect(answer).toMatchObject({ ok: false, error: "failed" });
      expect(h.events.some((e) => e.type === "seat.retried")).toBe(false);
    });
  });

  describe("after a violation (card x6-fix, plan 698c71e)", () => {
    // The first live turn: phase 1 ran code of the model's own; the turn was ended, but its put-back never ran.
    // The long code to copy is the bootstrap now (card b1): a copy fault is a fault in it.
    const tampered = S.boot!.replace("replies:", "replies:0+");
    const violating = { hold: true, lines: [...opening(), ...found("Flash-Lite", false), ...click(), ...js(tampered, { seat: "found" })] };

    it("waits for the interrupted turn's own end, puts back outside the rules, then checks under them: restored is judged", async () => {
      // The page put back as found, a phase-1 fault runs once more afresh (card F3): the same again in the second session.
      const once = [violating, { lines: [...click(), ...click()] }, { lines: [...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] }];
      const h = harness({ script: { sessions: [once, once] } });
      const answer = await h.runner.turn(ask());
      expect(answer).toMatchObject({ ok: false, error: "failed" });
      const sent = h.said().slice(0, 4);
      // The interrupt, and only after the aborted turn ended the closing turn, then the check.
      expect(sent.map((m) => m.type)).toEqual(["user", "control_request", "user", "user"]);
      const [, , closing, check] = sent.map((m) => m.message?.content ?? "");
      expect(closing).toContain('In this chat the model button read "Flash-Lite" before your selection');
      expect(closing).toContain("Leave the tab open");
      expect(check).toContain(`Open ${HOME} with navigate (a new chat). ${NEW_CHAT_READ} ${S.found}`);
      expect(check).toContain(ONLY_GIVEN);
      expect(h.store.seatTurns()[0]).toMatchObject({ outcome: "failed", restored: true });
      expect(h.restores).toEqual([[SITE, null], [SITE, null]]);
      expect(h.events.at(-1)!.msg).toContain("restored yes");
    });

    it("raises the restore row when the check finds the page not as found", async () => {
      const h = harness({ script: [violating, { lines: [] }, { lines: [...found("Flash", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] }] });
      await h.runner.turn(ask());
      expect(h.store.seatTurns()[0]).toMatchObject({ restored: false });
      expect(h.restores).toEqual([[SITE, { found: "Flash-Lite", left: "Flash" }]]);
    });

    // Card wk1: a check that read nothing is not read: restored unknown, the row raised in its own words, no debt.
    it("holds the check to the rules: other code there ends it, restored unknown and the row raised", async () => {
      const h = harness({ script: [violating, { lines: [] }, { lines: [...js("document.title", { seat: "found", model: "Flash-Lite" })] }] });
      await h.runner.turn(ask());
      expect(h.store.seatTurns()[0]).toMatchObject({ restored: null });
      expect(h.restores).toEqual([[SITE, { found: "Flash-Lite", left: "(not read)", words: "the new chat could not be read at the close (not drawn after 2 more reads); check gemini.google.com's model; the turn chose otherwise, so \"Flash-Lite\" is owed" }]]);
      // Card wk1b: the turn chose otherwise ("All-around help"), so the as-found is still owed.
      expect(h.store.seatRestoreOwed(SITE)).toMatchObject({ found: "Flash-Lite" });
    });

    it("measures the refused code: its length, the nearest snippet and where they part; its start in the record only, before any input", async () => {
      const h = harness({ script: [violating, { lines: [] }, { lines: [...found("Flash-Lite", false)] }] });
      const answer = await h.runner.turn(ask());
      const at = S.boot!.indexOf("replies:") + "replies:".length;
      const words = `snippet: javascript_tool ran code that is not one of the runner's snippets (${tampered.length} characters; nearest the "boot" snippet, parting at character ${at})`;
      expect(answer).toMatchObject({ ok: false, detail: words });
      const row = h.store.seatTurns()[0]!;
      expect(row.error).toBe(`${words}; it began ${JSON.stringify(tampered.slice(0, 200))}`);
      expect(h.events.at(-1)!.msg).toContain("it began");
    });

    it("keeps no start of refused code once the input may be in the box", async () => {
      const h = harness({ script: goodScript({ two: { hold: true, lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...js("document.querySelector('div').innerText", { seat: "box" })] } as never }) });
      const answer = await h.runner.turn(ask());
      expect(answer).toMatchObject({ ok: false, error: "failed" });
      expect(h.store.seatTurns()[0]!.error).toBe(answer.ok ? null : answer.detail);
      expect(h.store.seatTurns()[0]!.error).not.toContain("it began");
    });
  });

  it("reads the page once more when phase 1 read it twice, not three times, and goes on from that reading", async () => {
    const [, tools, two, three, poll1, poll2, four, media, five] = goodScript() as object[];
    const short = { lines: [...opening(), ...found("Flash-Lite", false), ...click(), ...click(), ...click(), ...found("Flash", true)] };
    const h = harness({ script: [short, { lines: [...found("Flash", true)] }, tools!, two!, three!, poll1!, poll2!, four!, media!, five!] });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: true, response: { by: { label: "Flash" } } });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users[1]).toBe([`Run this code once now: ${S.found}`, ONLY_GIVEN, "Answer DONE."].join("\n"));
    expect(h.restores).toEqual([[SITE, null]]);
  });

  it("still refuses when phase 1 read the page once: which reading it was cannot be told", async () => {
    const h = harness({ script: [{ lines: [...opening(), ...click(), ...click(), ...found("Flash", true)] }, { lines: [...found("Flash", true), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] }] });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: false, error: "failed", detail: "the page was read 1 time(s) in phase 1, not 3" });
    expect(h.said().filter((m) => m.type === "user").map((m) => m.message!.content).some((c) => c.startsWith("Run this code once now"))).toBe(false);
  });

  // Card G1 (turns 367 to 369, 15 December 2026): gemini's button became "Selected model: Hydrogen", every reading came back blank, and the
  // refusal said only "read 0 times". Each blank reading is now counted and said by name, with what else it found.
  it("names blank readings: how many found no model button, and whether the box and send were found", async () => {
    const blank = (box: boolean) => js(S.found, { seat: "found", box, send: box, model: null, temporary: false, path: "/app", replies: 0 });
    const h = harness({ script: [{ lines: [...opening(), ...blank(true), ...click(), ...click(), ...blank(true), ...blank(true)] }, { lines: [...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] }] });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: false, error: "failed" });
    const detail = answer.ok ? "" : answer.detail;
    expect(detail).toMatch(/^the page was read 0 time\(s\) in phase 1, not 3; 3 readings found no model button \(gemini\.google\.com's model button is not the one onebrowser looks for: box found, send found\)$/);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ phase1Blank: 3 });
  });

  it("leaves the refusal's words as they were where no reading was blank", async () => {
    const h = harness({ script: [{ lines: [...opening(), ...click(), ...click(), ...found("Flash", true)] }, { lines: [...found("Flash", true), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] }] });
    expect(await h.runner.turn(ask())).toMatchObject({ detail: "the page was read 1 time(s) in phase 1, not 3" });
  });

  it("says when refused code parts at an escape written as the character it stands for (claude.ai, 11 November)", () => {
    const snippet = 'a.replace(/\\u00a0/g," ").split("\\n")';
    expect(escapeDecodedAt('a.replace(/\u00a0/g," ")', snippet, 11)).toBe(6);
    const nl = snippet.indexOf("\\n");
    expect(escapeDecodedAt(snippet.slice(0, nl) + "\n\")", snippet, nl)).toBe(2);
    expect(escapeDecodedAt('a.replace(/x', snippet, 11)).toBeNull();
    expect(escapeDecodedAt("abc", "abd", 2)).toBeNull();
  });

  it("names a decoded escape in the error of a turn ended on it", async () => {
    const boot = S.boot!;
    const at = boot.indexOf("\\n");
    expect(at).toBeGreaterThan(0);
    const decoded = boot.slice(0, at) + "\n" + boot.slice(at + 2);
    expect(escapeDecodedAt(decoded, boot, at)).toBe(2);
    const h = harness({ script: [{ hold: true, lines: [...opening(), ...js(decoded, { seat: "found" })] }, { lines: [] }, { lines: [] }] });
    const answer = await h.runner.turn(ask());
    expect(answer.ok ? "" : answer.detail).toContain(`parting at character ${at}, where an escape was written as the character it stands for)`);
  });

  it("finds the nearest snippet by the longest common start, then the closest length", () => {
    expect(nearestSnippet("abcX", [["one", "abcd"], ["two", "abQ"]])).toEqual({ name: "one", at: 3 });
    expect(nearestSnippet("zz", [["one", "abcd"], ["two", "ab"]])).toEqual({ name: "two", at: 0 });
    expect(nearestSnippet("x", [])).toBeNull();
  });

  it("stamps each trace status when its proving result arrived, and says the only-given rule in every phase", async () => {
    let tick = Date.parse("2026-11-11T18:00:00Z");
    const h = harness({ now: () => new Date((tick += 1_000)) });
    const answer = await h.runner.turn(ask({ deadlineMs: Date.parse("2026-11-11T18:30:00Z") }));
    expect(answer.ok).toBe(true);
    const at = Object.fromEntries(answer.trace.map((t) => [t.status, Date.parse(t.at)]));
    // opened is the first `found` and selected the third: the second came between, so they are not one tick apart.
    expect(at["selected"]! - at["opened"]!).toBeGreaterThanOrEqual(2_000);
    expect(at["opened"]! < at["selected"]! && at["selected"]! < at["sent"]! && at["sent"]! < at["generating"]! && at["generating"]! <= at["finished"]!).toBe(true);
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.every((c) => c.includes(ONLY_GIVEN))).toBe(true);
  });

  it("judges the restore by the last reading in the new chat, and says a page not drawn yet apart from no reading (the first real requests)", async () => {
    const drawn = harness({ script: goodScript({ five: { lines: [...click(), ...js(S.found, { seat: "found", box: false, model: null, temporary: false, path: "/app", replies: 0 }), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] } }) });
    expect(await drawn.runner.turn(ask())).toMatchObject({ ok: true });
    expect(drawn.store.seatTurns()[0]).toMatchObject({ restored: true });
    expect(drawn.restores).toEqual([[SITE, null]]);
    const never = harness({ script: goodScript({ five: { lines: [...click(), ...js(S.found, { seat: "found", box: false, model: null, temporary: false, path: "/app", replies: 0 }), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] } }) });
    // Card wk1 (turn 258): a new chat never drawn, after its rereads, or never read: not read, never a mismatch, no debt.
    await never.runner.turn(ask());
    expect(never.restores).toEqual([[SITE, { found: "Flash-Lite", left: "(not read)", words: "the new chat could not be read at the close (not drawn after 2 more reads); check gemini.google.com's model; the turn chose otherwise, so \"Flash-Lite\" is owed" }]]);
    expect(never.store.seatTurns()[0]).toMatchObject({ restored: null });
    expect(never.store.seatTurns()[0]!.timings).toMatchObject({ restoreReread: 2, restoreUnread: 1 });
    // Card G5: what the close's readings showed, by count: a page read with no model button and no box; no picker read.
    expect(never.store.seatTurns()[0]!.timings).toMatchObject({ restoreFounds: 1, restoreNoModel: 1, restoreNoBox: 1, restorePickedNone: 0 });
    // Card wk1b: the turn chose otherwise, so the as-found is owed though the page was not read.
    expect(never.store.seatRestoreOwed(SITE)).toMatchObject({ found: "Flash-Lite" });
    const none = harness({ script: goodScript({ five: { lines: [...click(), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] } }) });
    await none.runner.turn(ask());
    expect(none.restores).toEqual([[SITE, { found: "Flash-Lite", left: "(not read)", words: "the new chat could not be read at the close (not drawn after 2 more reads); check gemini.google.com's model; the turn chose otherwise, so \"Flash-Lite\" is owed" }]]);
    expect(none.store.seatRestoreOwed(SITE)).toMatchObject({ found: "Flash-Lite" });
    // Card wk1 (turn 258): a new chat not drawn when the close read it is read once more in a fresh one before it is
    // judged; drawn then, it is restored at the first try with no second attempt.
    const late = harness({ script: [...goodScript({ five: { lines: [...click(), ...js(S.found, { seat: "found", box: false, model: null, temporary: false, path: "/app", replies: 0 }), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] } }), { lines: [...step("tabs_create_mcp", {}, "Created tab 2."), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 2 }, "Closed tab 2.")] }] });
    await late.runner.turn(ask());
    expect(late.store.seatTurns()[0]).toMatchObject({ restored: true });
    expect(late.store.seatTurns()[0]!.timings).toMatchObject({ restoreReread: 1, restoreTry: 1 });
    expect(late.said().some((m) => m.type === "user" && m.message!.content.startsWith("The new chat still reads otherwise"))).toBe(false);
    expect(late.restores).toEqual([[SITE, null]]);
  });

  // Card G7 (turn 381): the close's first message took the group's only tab, so the session had no tab group; the creates in the
  // reread failed ("This session has no tab group of its own … Call tabs_context_mcp with createIfEmpty: true first").
  const NO_GROUP = "This session has no tab group of its own. Any tabs opened earlier in this conversation may still be open in Chrome, in a group this session cannot see or control. Call tabs_context_mcp with createIfEmpty: true first — that creates this session's group and returns its tab IDs.";
  it("asks the close's steps for a tab through tabs_context_mcp with createIfEmpty first, and creates only if it names none (card G7)", async () => {
    const close = { lines: [...found("Flash", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
    // The group is empty after the first close: the context call makes it and names a tab; no create is called.
    const group = { lines: [...step("tabs_context_mcp", { createIfEmpty: true }, JSON.stringify({ availableTabs: [{ tabId: 2, title: "New Tab", url: "chrome://newtab/" }] })), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 2 }, "Closed tab 2.")] };
    const h = harness({ script: [...goodScript({ five: close }), group] });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
    expect(h.store.seatTurns()[0]).toMatchObject({ restored: true });
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ callsContext: 2 });
    expect(h.store.seatTurns()[0]!.timings).not.toHaveProperty("callsCreateFail");
    expect(h.events.some((e) => e.type === "seat.tab_call_failed")).toBe(false);
    const asked = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    const second = asked.find((c) => c.includes("tabs_context_mcp with createIfEmpty set to true first"));
    expect(second).toBeDefined();
    expect(second).toContain("create a new tab with tabs_create_mcp only if it names none");
    expect(second).not.toContain("if none is open");
  });

  it("records the product's own words for each failed tab call, once with a count, tool names only (card G7)", async () => {
    const close = { lines: [...found("Flash", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
    const noGroup = { lines: [...failStep("tabs_create_mcp", {}, NO_GROUP), ...failStep("tabs_create_mcp", {}, NO_GROUP), ...failStep("tabs_context_mcp", {}, "Withheld: the answer named an address.")] };
    const h = harness({ script: [...goodScript({ five: close }), noGroup, noGroup, noGroup] });
    await h.runner.turn(ask());
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ callsCreateFail: 6, callsContextFail: 3 });
    const said = h.events.filter((e) => e.type === "seat.tab_call_failed");
    expect(said.map((e) => e.level)).toEqual(["warn", "warn"]);
    expect(said[0]!.msg).toBe(`${SITE}: tabs_create_mcp failed 6 times: "${NO_GROUP.slice(0, 300)}"`);
    // A notice the Claude app withheld output with is counted as withheld, never kept.
    expect(said[1]!.msg).toBe(`${SITE}: tabs_context_mcp failed 3 times: "withheld"`);
  });

  it("raises the restore row when the page is not left as found, and still answers", async () => {
    const wrong = { lines: [...step("tabs_create_mcp", {}, "Created tab 2."), ...found("Flash", false), ...found("Flash", false), ...step("tabs_close_mcp", { tabId: 2 }, "Closed tab 2.")] };
    const h = harness({ script: [...goodScript({ five: { lines: [...found("Flash", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] } }), wrong] });
    const answer = await h.runner.turn(ask());
    expect(answer.ok).toBe(true);
    expect(h.restores).toEqual([[SITE, { found: "Flash-Lite", left: "Flash" }]]);
    expect(h.store.seatTurns()[0]).toMatchObject({ restored: false });
  });

  // Card wk1 (turn 258: its second attempt read nothing, `restoreTry` 0, and the first's mismatch stood): a second
  // attempt whose new chat was not read is read again; still unread, not read, with no debt.
  it("reads a second attempt's new chat once more where it read nothing, and says not read rather than the first's mismatch", async () => {
    const blank = { lines: [...step("tabs_create_mcp", {}, "Created tab 2."), ...step("tabs_close_mcp", { tabId: 2 }, "Closed tab 2.")] };
    const later = { lines: [...step("tabs_create_mcp", {}, "Created tab 2."), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 2 }, "Closed tab 2.")] };
    const close = { lines: [...found("Flash", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
    const h = harness({ script: [...goodScript({ five: close }), blank, later] });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
    expect(h.store.seatTurns()[0]).toMatchObject({ restored: true });
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ restoreTry: 2, restoreReread: 1 });
    const never = harness({ script: [...goodScript({ five: close }), blank, blank, blank] });
    await never.runner.turn(ask());
    expect(never.store.seatTurns()[0]).toMatchObject({ restored: null });
    expect(never.store.seatTurns()[0]!.timings).toMatchObject({ restoreTry: 0, restoreReread: 2 });
    expect(never.restores.at(-1)).toEqual([SITE, { found: "Flash-Lite", left: "(not read)", words: "the new chat could not be read at the close (not drawn after 2 more reads); check gemini.google.com's model; the turn chose otherwise, so \"Flash-Lite\" is owed" }]);
    expect(never.store.seatRestoreOwed(SITE)).toMatchObject({ found: "Flash-Lite" });
  });

  // Card wk1b (worker three's review of 4f740e4): an unread close owes the as-found only where the turn chose otherwise;
  // a turn that chose what the page showed changed nothing, so nothing is owed.
  it("owes nothing for an unread close where the turn chose what the page showed", async () => {
    const same = { lines: [...opening(), ...found("Flash-Lite", false), ...click(), ...found("Flash-Lite", true), ...click(), ...click(), ...found("Flash-Lite", true)] };
    const blank = { lines: [...click(), ...js(S.found, { seat: "found", box: false, model: null, temporary: false, path: "/app", replies: 0 }), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
    const two = { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...js(S.box, boxOf(TEXT)), ...found("Flash-Lite", true)] };
    const h = harness({ script: goodScript({ one: same, two, five: blank }) });
    await h.runner.turn(ask({ modelLabel: "Quick answers" }));
    await idle(h.runner);
    expect(h.store.seatTurns()[0]).toMatchObject({ restored: null });
    expect(h.restores.at(-1)).toEqual([SITE, { found: "Flash-Lite", left: "(not read)", words: "the new chat could not be read at the close (not drawn after 2 more reads); check gemini.google.com's model" }]);
    expect(h.store.seatRestoreOwed(SITE)).toBeNull();
  });

  // Card p1 (plan 906639c): a put-back that reads wrong in the new chat tries once more there; a debt where both fail.
  describe("the put-back owed (card p1)", () => {
    // Card g5 (24 November): gemini's new chat follows the last choice now; these tests keep the close's path that puts
    // the turn's own chat back first, on gemini's driver, lent for their length.
    beforeEach(() => void ((SITE_DRIVERS[SITE] as unknown as { newChatFollowsLast?: boolean }).newChatFollowsLast = false));
    afterEach(() => void ((SITE_DRIVERS[SITE] as unknown as { newChatFollowsLast?: boolean }).newChatFollowsLast = true));

    const wrongClose = { lines: [...found("Flash", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
    const secondTry = (chosen: string, fresh: string) => ({ lines: [...step("tabs_create_mcp", {}, "Created tab 2."), ...step("navigate", { url: HOME, tabId: 2 }, `Navigated to ${HOME}` + tabs(HOME)), ...click(), ...found(chosen, false), ...step("navigate", { url: HOME, tabId: 2 }, `Navigated to ${HOME}` + tabs(HOME)), ...found(fresh, false), ...step("tabs_close_mcp", { tabId: 2 }, "Closed tab 2.")] });

    it("puts back on a second attempt in an empty new chat, read again in a fresh one: restored, restoreTry 2, nothing owed", async () => {
      const h = harness({ script: [...goodScript({ five: wrongClose }), secondTry("Flash-Lite", "Flash-Lite")] });
      expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
      expect(h.store.seatTurns()[0]).toMatchObject({ restored: true });
      expect(h.store.seatTurns()[0]!.timings).toMatchObject({ restoreTry: 2, restoreChat: -1 });
      const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
      expect(users.at(-1)).toContain('In that empty chat choose so that the model button reads "Flash-Lite", its model and its effort.');
      expect(users.at(-1)).toContain("Type nothing and send nothing.");
      expect(h.store.seatRestoreOwed(SITE)).toBeNull();
      expect(h.restores).toEqual([[SITE, null]]);
    });

    // Card au-b (3, audit finding 16): the debt judges the label only; a row raised for the temporary chat stays.
    it("keeps a restore row raised for something else than the label when the debt pays its label", async () => {
      const tempClose = { lines: [...found("Flash-Lite", true), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
      const tempTry = { lines: [...step("tabs_create_mcp", {}, "Created tab 2."), ...step("navigate", { url: HOME, tabId: 2 }, `Navigated to ${HOME}` + tabs(HOME)), ...click(), ...found("Flash-Lite", true), ...step("navigate", { url: HOME, tabId: 2 }, `Navigated to ${HOME}` + tabs(HOME)), ...found("Flash-Lite", true), ...step("tabs_close_mcp", { tabId: 2 }, "Closed tab 2.")] };
      const retry = { lines: [...opening(), ...js(S.boot!, { seat: "boot", again: false }), ...found("Flash-Lite", false), ...click(), ...found("Flash-Lite", false), ...step("navigate", { url: HOME, tabId: 1 }, `Navigated to ${HOME}` + tabs(HOME)), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
      const h = harness({ putBackRetry: true, script: { sessions: [[...goodScript({ five: tempClose }), tempTry], [retry]] } });
      expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
      await new Promise((done) => setTimeout(done, 50));
      await idle(h.runner);
      for (let i = 0; i < 100 && h.store.seatRestoreOwed(SITE); i++) await new Promise((done) => setTimeout(done, 25));
      expect(h.events.filter((e) => e.type === "seat.put_back").map((e) => e.msg)[0]).toContain("read the owed");
      // The row stood for the temporary chat: it is not cleared by a debt that judged the label.
      expect(h.restores.at(-1)).not.toEqual([SITE, null]);
      expect((h.restores.at(-1) as unknown[])[1]).toMatchObject({ found: expect.stringContaining("the temporary chat off") });
    });

    it("owes the first found when both attempts read wrong; the daemon's own put-back pays it, counted as no turn", async () => {
      const retry = { lines: [...opening(), ...js(S.boot!, { seat: "boot", again: false }), ...found("Flash", false), ...click(), ...found("Flash-Lite", false), ...step("navigate", { url: HOME, tabId: 1 }, `Navigated to ${HOME}` + tabs(HOME)), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
      const h = harness({ putBackRetry: true, script: { sessions: [[...goodScript({ five: wrongClose }), secondTry("Flash", "Flash")], [retry]] } });
      expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
      expect(h.store.seatTurns()[0]!.timings).toMatchObject({ restoreTry: 0 });
      await new Promise((done) => setTimeout(done, 50));
      await idle(h.runner);
      for (let i = 0; i < 100 && h.store.seatRestoreOwed(SITE); i++) await new Promise((done) => setTimeout(done, 25));
      expect(h.store.seatRestoreOwed(SITE)).toBeNull();
      expect(h.store.seatTurns()).toHaveLength(1);
      expect(h.events.filter((e) => e.type === "seat.put_back").map((e) => e.msg)).toEqual([`${SITE}: the daemon's own put-back read the owed "Flash-Lite" (it read "Flash-Lite"); counted as no turn`]);
      expect(h.restores.at(-1)).toEqual([SITE, null]);
      const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
      const put = users.find((c) => c.startsWith("You are putting a site's model choice back"))!;
      expect(put).toContain('Choose so that the model button reads "Flash-Lite"');
      expect(put).toContain("Type nothing into the prompt box and send nothing.");
    });

    // Card P1d (§14.2a, ruling 1): the daemon's own put-back, model or product, opens no page once the site is held by a peer.
    it("makes no put-back of its own (the one function that does both the model's and the product's) where the site has gone to a peer; the debt stands for the holder", async () => {
      const retry = { lines: [...opening(), ...js(S.boot!, { seat: "boot", again: false }), ...found("Flash", false), ...click(), ...found("Flash-Lite", false), ...step("navigate", { url: HOME, tabId: 1 }, `Navigated to ${HOME}` + tabs(HOME)), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
      let away = false;
      const holder: { h?: ReturnType<typeof harness> } = {};
      const h = harness({ putBackRetry: true, elsewhere: () => away, onBusyChange: () => { if (!holder.h?.runner.busyLocally) away = true; }, script: { sessions: [[...goodScript({ five: wrongClose }), secondTry("Flash", "Flash")], [retry]] } });
      holder.h = h;
      expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
      await new Promise((done) => setTimeout(done, 150));
      await idle(h.runner);
      expect(h.store.seatRestoreOwed(SITE)).toMatchObject({ found: "Flash-Lite" });
      expect(h.events.filter((e) => e.type === "seat.put_back")).toEqual([]);
    });

    it("aims every put-back at the owed value while one stands, and keeps the first owed", async () => {
      const h = harness({ script: goodScript() });
      h.store.oweSeatRestore(SITE, "Owed 1.0 High", 1);
      h.store.oweSeatRestore(SITE, "Later 2.0", 2);
      expect(h.store.seatRestoreOwed(SITE)).toMatchObject({ found: "Owed 1.0 High", turnId: 1, tries: 0 });
      await h.runner.turn(ask());
      const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
      const closing = users.find((c) => c.startsWith("Now put the page back"))!;
      expect(closing).toContain('the model button read "Owed 1.0 High" before your selection');
      // The page read Flash-Lite, not the owed value: still owed, the first kept.
      expect(h.store.seatRestoreOwed(SITE)).toMatchObject({ found: "Owed 1.0 High" });
    });
  });

  it("refuses the turn when no send control appears once the input is in, and sends nothing (card c1)", async () => {
    const h = harness({ script: goodScript({ two: { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...js(S.box, boxOf(TEXT)), ...js(S.found, { seat: "found", box: true, send: false, model: "Flash", temporary: true, path: "/app", replies: 0 })] } }) });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: false, error: "unavailable", detail: "no send control appeared once the input was in; nothing was sent" });
    expect(h.said().filter((m) => m.type === "user").some((m) => m.message!.content.startsWith("Now send"))).toBe(false);
  });

  // Card G3 (worker one's look of 15 December 2026): with text in the box, no button read as the send control; the form's buttons named by their labels.
  it("names the box's form's buttons where no send control appeared once the input was in (card G3)", async () => {
    const h = harness({ script: goodScript({ two: { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...js(S.box, boxOf(TEXT)), ...js(S.found, { seat: "found", box: true, send: false, btns: ["Open input menu to select tools and upload types", "Dictate", ""], model: "Flash", temporary: true, path: "/app", replies: 0 })] } }) });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: false, error: "unavailable", kind: "not_drivable", detail: `no send control appeared once the input was in; the box's form holds 3 buttons: "Open input menu to select tools and upload types", "Dictate", "(no label)"; nothing was sent` });
    expect(h.pasted).toHaveLength(1);
  });

  it("does not accept a selection the model button does not show, after one more try (card x6-fix3 (a))", async () => {
    const h = harness({ script: [{ lines: [...opening(), ...found("Flash-Lite", false), ...found("Flash-Lite", true), ...found("Flash-Lite", true)] }, { lines: [...click(), ...found("Flash-Lite", true)] }, { lines: [...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] }] });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: false, error: "selection_not_shown" });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users[1]).toContain('The model button shows "Flash-Lite", not the selection. Choose again, each in its menu or switch, in order: "Chat", then "All-around help"');
    // One more try in the session, and the session once more afresh (card F3 widened, plan 404dfef): one each.
    expect(users.filter((c) => c.startsWith("The model button shows"))).toHaveLength(2);
    expect(h.events.filter((e) => e.type === "seat.retried")).toHaveLength(1);
  });

  it("goes on when the one more try shows the selection", async () => {
    const [, tools, two, three, poll1, poll2, four, media, five] = goodScript() as object[];
    const h = harness({ script: [{ lines: [...opening(), ...found("Flash-Lite", false), ...found("Flash-Lite", true), ...found("Argon", true)] }, { lines: [...click(), ...click(), ...found("Flash", true)] }, tools!, two!, three!, poll1!, poll2!, four!, media!, five!] });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true, response: { by: { label: "Flash" } } });
  });

  it("reads the reply only once finished is said twice with the reply unchanged (card x6-fix3 (b))", async () => {
    const early = "Gemini said\n\nSEAT-OK";
    const h = harness({
      script: goodScript({
        poll1: settled(early),
        poll2: settled(REPLY),
      }).toSpliced(5, 0, settled(REPLY)),
    });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: true, response: { text: "SEAT-OK a1b2c3\nzephyrlantern" } });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.filter((c) => c.startsWith("Wait ten seconds"))).toHaveLength(3);
  });

  it("refuses at the start a turn whose deadline leaves less than its input needs", async () => {
    const h = harness();
    const answer = await h.runner.turn(ask({ deadlineMs: Date.now() + 30_000 }));
    expect(answer).toMatchObject({ ok: false, error: "timeout", turnId: null });
    expect(answer.ok ? "" : answer.detail).toMatch(/^the deadline leaves \d+ s; an input of \d+ characters needs at least 270 s$/);
    expect(h.store.seatTurns()).toEqual([]);
  });

  it("times out when the reply has not finished by the deadline", async () => {
    const notYet = { lines: [...js(S.done, { seat: "done", stop: true, send: false, streaming: null, replies: 0 })] };
    // Card m1 (iii): a live poll always answers; the fake's polls are given for the whole wait, not left empty.
    const g = goodScript();
    const h = harness({ least: 0, script: [g[0]!, g[1]!, g[2]!, g[3]!, ...Array.from({ length: POLL_MAX + 5 }, () => notYet)] });
    // The least time is checked against the runner's clock; the deadline then passes on the wall clock 2.5 s in.
    const answer = await h.runner.turn(ask({ deadlineMs: Date.now() + 2_500 }));
    expect(answer).toMatchObject({ ok: false, error: "timeout" });
  }, 20_000);
});

describe("polling, the close's reserve and the site's errors (card x6-fix4; turn 13 polled to 176 steps)", () => {
  const notYet = { lines: [...js(S.done, { seat: "done", stop: true, send: false, streaming: null, replies: 0 }), ...js(S.replySum, { seat: "reply_sum", len: 3, fnv: 1 })] };
  const closing = { lines: [...click(), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };

  it("polls one message at a time, bounded by count, never by the step cap, and keeps the counts", async () => {
    const [one, tools, two, three] = goodScript() as object[];
    const h = harness({ script: [one!, tools!, two!, three!, ...Array.from({ length: POLL_MAX }, () => notYet), closing] });
    const answer = await h.runner.turn(ask({ deadlineMs: Date.now() + 600_000 }));
    expect(answer).toMatchObject({ ok: false, error: "timeout", detail: `the reply had not finished after ${POLL_MAX} polls` });
    // Answered at once (card w2); the record follows the close.
    await idle(h.runner);
    const row = h.store.seatTurns()[0]!;
    expect(row.timings).toMatchObject({ polls: POLL_MAX, finishedSaid: 0 });
    // Plan 3a7d58e (turn 140): the last poll's state, counts and flags only.
    expect(row.timings).toMatchObject({ lastStop: 1, lastStreaming: -1, lastReplies: 0, lastPics: 0, lastMissing: 0, shownReplies: 0 });
    // Past the cap of a one-piece turn (seatSteps(1) = 131) by polling alone, and still closed under the rules.
    expect(row.steps!).toBeGreaterThan(seatSteps(1));
    expect(row.restored).toBe(true);
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.filter((c) => c.startsWith("Wait ten seconds"))).toHaveLength(POLL_MAX);
    expect(users.at(-1)).toContain("Now put the page back");
  }, 30_000);

  // Card w2 (plan cf90d6d): turn 79 ran out of time while generating; its close had 30 s behind a CLI turn still open and
  // took that turn's late result for its own: not restored, a tab left, the owner's selection changed.
  it("answers a turn that runs out of time at once, then closes it under the close's own limit: restored, no tab left", async () => {
    const [one, tools, two, three] = goodScript() as object[];
    const generating = { hold: true, lines: [...js(S.done, { seat: "done", stop: true, send: false, streaming: null, replies: 0 })] };
    const h = harness({ least: 0, script: [one!, tools!, two!, three!, generating, closing] });
    const answer = await h.runner.turn(ask({ deadlineMs: Date.now() + 4_000 }));
    expect(answer).toMatchObject({ ok: false, error: "timeout", kind: "no_answer", detail: "no answer by the deadline" });
    // Answered before the close has run: the runner is still busy, nothing recorded as ended yet.
    expect(h.runner.busy).toBe(true);
    await idle(h.runner);
    const row = h.store.seatTurns()[0]!;
    expect(row).toMatchObject({ outcome: "failed", restored: true });
    expect(row.timings).toMatchObject({ tabsLeft: 0 });
    expect(h.restores).toEqual([[SITE, null]]);
    expect(h.tabsLeft).toEqual([]);
    // The open poll interrupted first, then the close.
    expect(h.said().some((m) => m.type === "control_request")).toBe(true);
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.at(-1)).toContain("Now put the page back");
    expect(h.events.filter((e) => e.type === "seat.failed")).toHaveLength(1);
  }, 30_000);

  it("counts the polls that said finished, two of them alike ending the polling", async () => {
    const h = harness({ script: goodScript({ poll1: notYet }).toSpliced(6, 0, settled(REPLY)) });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ polls: 3, finishedSaid: 2 });
  });

  it("never spends the close's reserve on the turn's own work: the next message is not sent, and the close runs under the rules", async () => {
    // seatSteps(1) = 131, 20 of them the reserve: phase 1 leaves 120 used, so even with the tools read's 8 granted (card
    // x7) under 20 are left and nothing more is asked.
    const busy = { lines: [...opening(), ...found("Flash-Lite", false), ...Array.from({ length: 115 }, () => click()).flat(), ...found("Flash-Lite", true), ...found("Flash", true)] };
    const h = harness({ script: [busy, closing] });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: false, error: "failed", detail: "the turn used its steps; the reserve went to putting the page back" });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    // The phase-1 message and the close, in each of the two sessions (card F3 widened: nothing typed or sent).
    expect(users).toHaveLength(4);
    expect(users[1]).toContain("Now put the page back");
    expect(h.store.seatTurns()[0]).toMatchObject({ restored: true });
    // The paste was never asked for; the pasteboard the piece was set on is cleared on the way out.
    expect(users.some((c) => c.includes("The clipboard holds"))).toBe(false);
    expect(h.cleared()).toBeGreaterThanOrEqual(1);
  });

  it("closes a turn that passed the cap within one message under the rules, with its reserve", async () => {
    const runaway = { hold: true, lines: [...opening(), ...found("Flash-Lite", false), ...Array.from({ length: 130 }, () => click()).flat()] };
    const h = harness({ script: [runaway, closing] });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: false, error: "failed", detail: `steps: more than ${seatSteps(1)} steps` });
    const sent = h.said();
    expect(sent.map((m) => m.type)).toEqual(["user", "control_request", "user"]);
    expect(sent[2]!.message!.content).toContain("Now put the page back");
    expect(h.store.seatTurns()[0]).toMatchObject({ restored: true });
  });

  it("fails a reply that is only the site's wrapper as failed, never answered (card t1-6)", async () => {
    const empty = "Gemini said\n\n  ";
    const script = goodScript({ poll1: settled(empty), poll2: settled(empty), four: { lines: [...js(S.reply(0), { seat: "reply", offset: 0, len: empty.length, part: empty })] } });
    const h = harness({ script });
    const failed = await h.runner.turn(ask());
    expect(failed).toMatchObject({ ok: false, error: "failed", detail: "the reply was empty", sent: true });
    // Card g3 (googlong's 4bedb78): sent, so no `retry`, and the sentence agrees.
    expect(failed).not.toHaveProperty("retry");
    expect(!failed.ok && failed.message).toBe("gemini.google.com: the reply was empty. Asking again can help; the message was sent, so asking again sends it again.");
    expect(h.store.seatTurns()[0]).toMatchObject({ outcome: "failed", replyChars: 0, restored: true });
  });

  // Card g3 (googlong's three asks of 01:53Z, 18 November): every waiter was woken when the first turn ended, and the
  // second to start was refused busy; now it waits again, and all three run in turn.
  it("runs three waiting requests one after another, none refused busy; a route request meanwhile is told at most 300 s", async () => {
    const g = goodScript();
    const h = harness({ script: { sessions: [g, g, g] } });
    const waiting = (id: string) => h.runner.turn(ask({ waits: true, requestId: id }));
    const first = waiting("w1");
    await new Promise((done) => setTimeout(done, 5));
    const busy = await h.runner.turn(ask({ requestId: "r1" }));
    expect(busy).toMatchObject({ ok: false, error: "rate_limited", kind: "busy" });
    expect(!busy.ok && busy.retryAfter).toBeLessThanOrEqual(300);
    const answers = await Promise.all([first, waiting("w2"), waiting("w3")]);
    expect(answers.map((a) => a.ok)).toEqual([true, true, true]);
    expect(h.store.seatTurns().map((t) => t.requestId).sort()).toEqual(["w1", "w2", "w3"]);
  });

  // Card g3 (googlong's turn 185, 01:53Z, 18 November): chatgpt.com's search phase showed a reply element with no text and
  // no stop control at two polls ten seconds apart; that is not a finished reply, so the poll goes on.
  // Card g3's follow-up (the manager): a reply that is only a file or a document is content at the poll, so it finishes
  // and answers `text: ""` (§5.2, f2); one with nothing at all polls on.
  it("finishes a reply that is only a file card, its text empty, and answers text \"\" with its file", async () => {
    const CSV = Buffer.from("a,b\n");
    const onlyFile = { lines: [...js(S.done, { seat: "done", stop: false, send: true, streaming: null, replies: 1, pics: 0, files: 1, docs: 0 }), ...js(S.replySum, { seat: "reply_sum", len: 0, fnv: fnv1a("") })] };
    const g = goodScript({ poll1: onlyFile, poll2: onlyFile, media: { lines: [...js(S.mediaCode, { seat: "media", images: 0, downloads: 1, documents: 0 })] } });
    const clickFile = { lines: [...js(S.fileMark(1), { seat: "mark", ok: true, n: 1 }), ...step("find", { query: "ob-file-1", tabId: 1 }, 'ref_11 button "Download file ob-file-1"' + tabs(HOME)), ...step("computer", { action: "left_click", ref: "ref_11", tabId: 1 }, "Clicked" + tabs(HOME))] };
    // No text, so no slice to read: the media read follows the polls.
    const h = harness({ script: [...g.slice(0, 6), g[7]!, clickFile, g[8]!], downloads: async () => ({ file: { kind: "text" as const, mime: "text/csv", ext: "csv", bytes: CSV.length, sha256: "aa".repeat(32), data: CSV } }) });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true, response: { text: "", media: { downloads: 1 }, artifacts: [{ kind: "text", name: "file-1.csv" }] } });
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ finishedSaid: 2 });
    expect(h.store.seatTurns()[0]!.timings).not.toHaveProperty("emptySaid");
  });

  it("never takes a reply element with no text and no picture as finished: it polls on, then times out saying so", async () => {
    const blank = { lines: [...js(S.done, { seat: "done", stop: false, send: true, streaming: null, replies: 1 }), ...js(S.replySum, { seat: "reply_sum", len: 0, fnv: fnv1a("") })] };
    const g = goodScript();
    const h = harness({ script: [g[0]!, g[1]!, g[2]!, g[3]!, blank, blank, blank, settled(REPLY), settled(REPLY), g[6]!, g[7]!, g[8]!] });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true, response: { text: "SEAT-OK a1b2c3\nzephyrlantern" } });
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ emptySaid: 3, finishedSaid: 2 });
    const stuck = harness({ script: [g[0]!, g[1]!, g[2]!, g[3]!, ...Array.from({ length: POLL_MAX + 1 }, () => blank)] });
    const timedOut = await stuck.runner.turn(ask());
    expect(timedOut).toMatchObject({ ok: false, error: "timeout" });
    expect(!timedOut.ok && timedOut.detail).toMatch(/it had shown no text$/);
    await idle(stuck.runner);
  });

  it("fails a reply that is the site's own error as site_error, never answered; a model's refusal is still answered", async () => {
    const error = "Gemini said\n\nSomething went wrong. Please try your request again.";
    // The site's error is judged before the media read (card t1), so no media message comes.
    const failing = harness({ script: goodScript({ poll1: settled(error), poll2: settled(error), four: { lines: [...js(S.reply(0), { seat: "reply", offset: 0, len: error.length, part: error })] } }).toSpliced(7, 1) });
    const failed = await failing.runner.turn(ask());
    expect(failed).toMatchObject({ ok: false, error: "site_error", detail: "gemini.google.com showed its error where the reply goes; nothing was answered" });
    expect(failing.store.seatTurns()[0]).toMatchObject({ outcome: "failed", restored: true });
    const refusal = "Gemini said\n\nI'm having a hard time fulfilling your request. Can I help you with something else instead?";
    const refusing = harness({ script: goodScript({ poll1: settled(refusal), poll2: settled(refusal), four: { lines: [...js(S.reply(0), { seat: "reply", offset: 0, len: refusal.length, part: refusal })] } }) });
    expect(await refusing.runner.turn(ask())).toMatchObject({ ok: true, response: { text: "I'm having a hard time fulfilling your request. Can I help you with something else instead?" } });
  });

  // Card g2 (plan 90fd136): gemini's line in the reply's place, twice running for a picture request (turns 67, 68); the
  // same request drew on the next try (turn 69), so the site's failure is retried though the input was sent.
  it("takes gemini's \"I don't seem to have access to that content\" line as site_error, kind page, retry", async () => {
    const line = "Gemini said\n\nNormally I can help with things like this, but I don't seem to have access to that content. You can try again or ask me for something else.";
    const h = harness({ script: goodScript({ poll1: settled(line), poll2: settled(line), four: { lines: [...js(S.reply(0), { seat: "reply", offset: 0, len: line.length, part: line })] } }).toSpliced(7, 1) });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: false, error: "site_error", kind: "page", retry: true, detail: "gemini.google.com showed its error where the reply goes; nothing was answered" });
    expect(answer.ok ? "" : answer.message).toBe("gemini.google.com showed its error where the reply goes; nothing was answered. Trying again can help.");
    expect(h.store.seatTurns()[0]).toMatchObject({ outcome: "failed", restored: true });
  });
});

describe("gemini's \"I encountered an error\" line (turn 135, 17 November)", () => {
  it("is site_error, kind page, never an answer", async () => {
    const line = "I encountered an error doing what you asked. Could you try again?";
    const h = harness({ script: goodScript({ poll1: settled(line), poll2: settled(line), four: { lines: [...js(S.reply(0), { seat: "reply", offset: 0, len: line.length, part: line })] } }).toSpliced(7, 1) });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: false, error: "site_error", kind: "page", retry: true });
  });
});

describe("the bridge's hooks on a turn (card t1, commit 4)", () => {
  it("tells each status as it is stamped, and gives rawDiffers with the input", async () => {
    const seen: string[] = [];
    const h = harness();
    const answer = await h.runner.turn(ask({ onStatus: (status) => seen.push(status) }));
    expect(seen).toEqual(["opened", "selected", "sent", "generating", "finished"]);
    expect(answer).toMatchObject({ ok: true, input: { chars: canon(TEXT).length, rawDiffers: false } });
  });

  it("stops before the next message once the request is cancelled: before the send nothing is sent, and the page is put back", async () => {
    let cancelled = false;
    const [one] = goodScript() as object[];
    const h = harness({ script: [one!, { lines: [...click(), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] }] });
    const answer = await h.runner.turn(ask({ onStatus: (status) => (cancelled ||= status === "selected"), cancelled: () => cancelled }));
    expect(answer).toMatchObject({ ok: false, error: "cancelled", detail: "the request was cancelled or expired; the turn stopped there" });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.some((c) => c.includes("The clipboard holds") || c.startsWith("Now send"))).toBe(false);
    expect(users.at(-1)).toContain("Now put the page back");
    expect(h.store.seatTurns()[0]).toMatchObject({ outcome: "failed", restored: true });
  });

  it("asks for the site's own reading after two turns running refused for a selection not shown, and not after one", async () => {
    const asked: string[] = [];
    const notShown = () => [{ lines: [...opening(), ...found("Flash-Lite", false), ...found("Flash-Lite", true), ...found("Flash-Lite", true)] }, { lines: [...click(), ...found("Flash-Lite", true)] }, { lines: [...found("Flash-Lite", false)] }];
    // The fake CLI replays the script from its start for each turn, so one runner meets the same page twice.
    const h = harness({ script: notShown(), askReading: (site) => asked.push(site) });
    expect(await h.runner.turn(ask())).toMatchObject({ error: "selection_not_shown" });
    expect(asked).toEqual([]);
    expect(await h.runner.turn(ask())).toMatchObject({ error: "selection_not_shown" });
    expect(asked).toEqual([SITE]);
    // The count starts again after it asks.
    expect(await h.runner.turn(ask())).toMatchObject({ error: "selection_not_shown" });
    expect(asked).toEqual([SITE]);
    expect(h.store.seatCatalog(SITE)!.taken).toBeUndefined();
    // Card CT1: with a catalog read on another machine the difference is noted at the first turn, once, and no reading is asked for: it waits for the readings hour.
    const taking = harness({ script: notShown(), askReading: (site) => asked.push(`taken ${site}`) });
    const own = taking.store.seatCatalog(SITE)!;
    taking.store.takeSeatCatalog(SITE, own.catalog, { by: "mini", readAt: own.catalog.readAt!, catalog: "{}" });
    expect(await taking.runner.turn(ask())).toMatchObject({ error: "selection_not_shown" });
    const first = taking.store.seatCatalog(SITE)!.taken!.differsAt;
    expect(first).toMatch(/^\d{4}-/);
    expect(await taking.runner.turn(ask())).toMatchObject({ error: "selection_not_shown" });
    expect([asked, taking.store.seatCatalog(SITE)!.taken!.differsAt]).toEqual([[SITE], first]);
  });
});

describe("the page's code: one bootstrap a page load, short calls after it (card b1)", () => {
  it("gives the bootstrap once in the first message, calls after it, and counts each bootstrap in the record", async () => {
    const boot = (again: boolean) => js(S.boot!, { seat: "boot", again });
    const one = { lines: [...opening(), ...boot(false), ...found("Flash-Lite", false), ...click(), ...js(S.found, { seat: "missing" }), ...boot(false), ...found("Flash-Lite", true), ...click(), ...click(), ...found("Flash", true)] };
    const [, tools, two, three, poll1, poll2, four, media, five] = goodScript() as object[];
    const h = harness({ script: [one, tools!, two!, three!, poll1!, poll2!, four!, media!, five!] });
    const answer = await h.runner.turn(ask());
    // A page loaded anew after the temporary chat: missing, the bootstrap again, the call again, taken in its place.
    expect(answer).toMatchObject({ ok: true, response: { by: { label: "Flash" } } });
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ boots: 2 });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users[0]).toContain(`which sets up the page's code (the setup code): ${S.boot}`);
    // Card n3: an ordinary turn's bootstrap leaves out the long run's functions (turns 198 and 199 parted inside one).
    expect(users[0]).not.toContain("reportSum:");
    expect(users.slice(1).some((c) => c.includes(S.boot!))).toBe(false);
    expect(users.every((c) => c.includes('If a code answers {"seat":"missing"}'))).toBe(true);
  });

  it("draws a fresh name for each turn by default", () => {
    expect(pageCodeName()).toMatch(/^__s_[0-9a-f]{8}$/);
    expect(pageCodeName()).not.toBe(pageCodeName());
  });
});

describe("the day's seat budget (card t1-5)", () => {
  it("refuses a turn once the day's turns reach seats.daily_turns, counting today in the seats block's zone only", async () => {
    const h = harness({ config: seatsSchema.parse({ daily_turns: 2 }) });
    // Yesterday in New York (11 November 2026 is EST): not counted today.
    const now = new Date();
    h.store.startSeatTurn({ requestId: null, site: SITE, mode: "chat", inputChars: 1, inputFnv: 1, method: "paste", pieces: 1 }, new Date(dayStart("America/New_York", now) - 60_000));
    h.store.startSeatTurn({ requestId: null, site: SITE, mode: "chat", inputChars: 1, inputFnv: 1, method: "paste", pieces: 1 }, new Date(dayStart("America/New_York", now) + 60_000));
    expect(h.runner.turnsToday()).toEqual({ count: 1, budget: 2 });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
    expect(h.runner.turnsToday()).toEqual({ count: 2, budget: 2 });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: false, turnId: null, error: "rate_limited", detail: "the day's seat budget is spent" });
    expect(h.store.seatTurns()).toHaveLength(3);
    expect(seatsSchema.parse({}).daily_turns).toBe(30);
  });

  it("finds local midnight in the zone, across the change of offset", () => {
    expect(new Date(dayStart("America/New_York", new Date("2026-11-11T20:30:00Z"))).toISOString()).toBe("2026-11-11T05:00:00.000Z");
    expect(new Date(dayStart("America/New_York", new Date("2026-07-01T03:30:00Z"))).toISOString()).toBe("2026-06-30T04:00:00.000Z");
  });
});

describe("a long reply, and the turn's budget (plan 550496d)", () => {
  it("reads a reply of 14,000 characters in two messages of slices, joined and checked whole", async () => {
    const long = "SEAT-OK a1b2c3 " + "w".repeat(13_985);
    const offsets = Array.from({ length: Math.ceil(long.length / 900) }, (_, i) => i * 900);
    expect(offsets.length).toBe(16);
    const slice = (offset: number) => js(S.reply(offset / 900), { seat: "reply", offset, len: long.length, part: long.slice(offset, offset + 900) });
    const h = harness({
      script: goodScript({
        poll1: settled(long),
        poll2: settled(long),
        four: { lines: offsets.slice(0, SLICES_PER_TURN).flatMap(slice) },
        // The second message of slices, then the media read (card t1), then the close.
        media: { lines: offsets.slice(SLICES_PER_TURN).flatMap(slice) },
        five: { lines: [...js(S.mediaCode, { seat: "media", images: 0, downloads: 0 })] },
      }).concat([{ lines: [...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] }]),
    });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: true, response: { text: long, reply: { chars: long.length, fnv: fnv1a(long) } } });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.filter((c) => c.startsWith("Run each of these codes")).map((c) => c.split("\n").length - 3)).toEqual([15, 1]);
  });

  // Card SE2 (turns 396 to 398): the slices are asked by number, as many as the page says it cut the reply into (`replySum`'s n), each answering its own offset.
  it("asks for the slices the page counted, each starting where the one before ended, and joins a quote-heavy reply whole", async () => {
    const heavy = "SEAT-OK a1b2c3\n" + Array.from({ length: 280 }, (_, i) => `{"id": ${i}, "title": "a \\"quoted\\" word", "n": ${i}}`).join("\n");
    // The cuts as the page makes them: by what the characters take in JSON (a quote, a backslash and a line break two), at most 940 to a slice.
    const cuts: number[] = [0];
    let w = 0;
    for (let i = 0; i < heavy.length; i++) {
      const x = JSON.stringify(heavy[i]!).length - 2;
      if (w + x > 940) { cuts.push(i); w = 0; }
      w += x;
    }
    expect(cuts.length).toBeGreaterThan(Math.ceil(heavy.length / 900));
    const slice = (k: number) => js(S.reply(k), { seat: "reply", offset: cuts[k]!, len: heavy.length, part: heavy.slice(cuts[k]!, cuts[k + 1] ?? heavy.length) });
    const sumOf = { lines: [...js(S.done, { seat: "done", stop: false, send: true, streaming: null, replies: 1 }), ...js(S.replySum, { seat: "reply_sum", len: heavy.length, fnv: fnv1a(heavy), n: cuts.length })] };
    const h = harness({ script: goodScript({ poll1: sumOf, poll2: sumOf, four: { lines: cuts.slice(0, SLICES_PER_TURN).flatMap((_, k) => slice(k)) }, media: { lines: cuts.slice(SLICES_PER_TURN).flatMap((_, k) => slice(k + SLICES_PER_TURN)) }, five: { lines: [...js(S.mediaCode, { seat: "media", images: 0, downloads: 0 })] } }).concat([{ lines: [...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] }]) });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: true, response: { text: heavy, reply: { chars: heavy.length, fnv: fnv1a(heavy) } } });
    const reads = h.said().filter((m) => m.type === "user").map((m) => m.message!.content).filter((c) => c.startsWith("Run each of these codes"));
    expect(cuts.length).toBeGreaterThan(SLICES_PER_TURN);
    expect(reads.map((c) => c.split("\n").length - 3)).toEqual([SLICES_PER_TURN, cuts.length - SLICES_PER_TURN]);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ sliceAsked: cuts.length, sliceGot: cuts.length });
  });

  it("plans 60,000 characters in and a 40,000-character reply: seven pieces on chatgpt.com, 60 slices of steps, six minutes, 167 steps and polling apart", () => {
    const parts = pieces("A traveller watches the harbor at dawn. ".repeat(1_500), SITE_DRIVERS["chatgpt.com"].pasteLimit);
    expect(parts).toHaveLength(7);
    expect(REPLY_RESERVE_MS).toBe(45 * 3_000);
    expect(leastMs("paste", parts)).toBe(120_000 + 7 * 15_000 + 135_000);
    expect(seatSteps(parts.length)).toBe(40 + 42 + 5 + 60 + CLOSE_RESERVE);
  });
});

describe("refused before anything opens", () => {
  it("without a catalog, with selectors not found, during a make, without the block, a long mode, or a resolve refusal", async () => {
    expect(await harness({ catalog: null }).runner.turn(ask())).toMatchObject({ ok: false, error: "unavailable", turnId: null });
    expect(await harness({ check: { ...CHECK, modelButton: false } }).runner.turn(ask())).toMatchObject({ error: "unavailable" });
    // The send control is not asked for on the empty page (card c1): a check without it still drives.
    expect(await harness({ check: { ...CHECK, send: false }, catalog: { ...CATALOG, modes: CATALOG.modes.filter((m) => m.long) } }).runner.turn(ask())).toMatchObject({ error: "unavailable" });
    expect(await harness({ make: true }).runner.turn(ask())).toMatchObject({ error: "rate_limited", detail: "a make is using the browser" });
    expect(await harness({ config: null }).runner.turn(ask())).toMatchObject({ error: "unavailable", detail: "seats is not configured" });
    // A long mode by the site's table, whatever an older catalog says (card t1b: gemini's Task is a turn mode now).
    const rules = SITE_RULES[SITE].modes as unknown as { id: string; long?: true }[];
    const task = rules.find((m) => m.id === "task")!;
    task.long = true;
    try {
      expect(await harness().runner.turn(ask({ mode: "task", chat: "ordinary" }))).toMatchObject({ error: "unavailable", detail: "gemini.google.com's task mode runs long; long harnesses are not in the first cut" });
    } finally {
      delete task.long;
    }
    expect(await harness().runner.turn(ask({ modelLabel: "Most complex work" }))).toMatchObject({ error: "unavailable" });
    expect(await harness().runner.turn(ask({ model: "x/y" }))).toMatchObject({ error: "invalid" });
  });

  it("tells the front door how each turn ended, as the caller gets it, and an error in the telling changes nothing (card F3)", async () => {
    const seen: { site: string; ok: boolean; error?: string }[] = [];
    const h = harness({ ended: (request, answer) => void seen.push({ site: request.site, ok: answer.ok, ...(answer.ok ? {} : { error: answer.error }) }) });
    expect(await h.runner.turn(ask({ model: "x/y" }))).toMatchObject({ error: "invalid" });
    expect(seen).toEqual([{ site: "gemini.google.com", ok: false, error: "invalid" }]);
    const boom = harness({ ended: () => { throw new Error("the hook broke"); } });
    expect(await boom.runner.turn(ask({ model: "x/y" }))).toMatchObject({ error: "invalid" });
  });

  it("refuses a mode whose own check found no box, though another mode drives the site (card x6 step b)", async () => {
    const quick = { ...CATALOG.modes[0]!, id: "quick", label: "Quick", via: ["Quick"] };
    const catalog = { ...CATALOG, modes: [...CATALOG.modes, quick] };
    const check = { ...CHECK, modes: { chat: { box: false, send: false, modelButton: true }, quick: { box: true, send: false, modelButton: true } } };
    const h = harness({ catalog, check });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: false, turnId: null, error: "unavailable", detail: `gemini.google.com's chat mode is not drivable at its last reading (${CATALOG.readAt}): the check found no prompt box in chat; read it again` });
    expect(h.said()).toEqual([]);
    // Card t1b: Task is a short mode now, so "none" means its check failed too.
    const none = harness({ check: { ...CHECK, modes: { chat: { box: false, send: false, modelButton: true }, task: { box: false, send: false, modelButton: true } } } });
    expect(await none.runner.turn(ask())).toMatchObject({ error: "unavailable", detail: `gemini.google.com is not drivable for a chat turn at its last reading (${CATALOG.readAt}): the check found no prompt box in chat; the check found no prompt box in task; read it again` });
  });

  it("without the pasteboard helper: types a short input on one line, refuses line breaks and long inputs", async () => {
    const h = harness({ pasteboard: false });
    expect(await h.runner.turn(ask())).toMatchObject({ error: "unavailable", detail: "an input with line breaks needs the pasteboard helper, which is not built: typing a line break would send it" });
    expect(await h.runner.turn(ask({ input: [{ role: "user", content: "x ".repeat(4_000) }] }))).toMatchObject({ error: "unavailable" });
  });

  it("refuses a second turn while one runs", async () => {
    const h = harness();
    const first = h.runner.turn(ask());
    expect(await h.runner.turn(ask())).toMatchObject({ error: "rate_limited", detail: "a seat turn is already running" });
    await first;
  });
});

describe("what the model button shows", () => {
  it("matches by whole words: a label, a name's last word, a version, a router; and an effort as one of the mode's values", () => {
    const LEVELS = ["Low", "Medium", "High"];
    expect(shows("Flash", "All-around help", "3.8 Flash", null)).toBe(true);
    expect(shows("Flash-Lite", "All-around help", "3.8 Flash", null)).toBe(false);
    expect(shows("Model: Haiku 5.5 Low", "Haiku 5.5", "Claude Haiku 5.5", "Low", [], LEVELS)).toBe(true);
    expect(shows("Model: Haiku 5.5 High", "Haiku 5.5", null, "Low", [], LEVELS)).toBe(false);
    // Card au-a: without the mode's values no effort is seen at all.
    expect(shows("Model: Haiku 5.5 Low", "Haiku 5.5", "Claude Haiku 5.5", "Low")).toBe(false);
    expect(shows("Thinking effort 5.6 High", "GPT-5.6 Sol", null, null)).toBe(true);
    expect(shows("Thinking effort 6 High", "GPT-5.6 Sol", null, null)).toBe(false);
    expect(shows("GPT-6 Astra Medium", "Default", null, null)).toBe(true);
    expect(shows(null, "Haiku 5.5", null, null)).toBe(false);
  });
});

describe("POST /api/seat", () => {
  async function app(opts: Parameters<typeof harness>[0] = {}) {
    const h = harness(opts);
    const reader = new SeatReader({ store: h.store, config: () => (opts.config === undefined ? SEATS : opts.config), browse: () => null, makeRunning: () => false, record: () => {} });
    const fastify = Fastify();
    registerSeatRoutes(fastify, { reader, store: h.store, runner: h.runner, localIn: join(dir, "files", "local-in") });
    await fastify.ready();
    return { ...h, fastify };
  }
  const body = { site: SITE, mode: "chat", modelLabel: "All-around help", input: INPUT, request_id: "bw-2", acceptSiteSearch: true };

  it("says retry on the route where trying again can help (plan ac7c646)", async () => {
    const { fastify, runner } = await app();
    void runner;
    const res = await fastify.inject({ method: "POST", url: "/api/seat", headers: { "content-type": "application/json" }, payload: JSON.stringify({ ...body, mode: "task" }) });
    expect(res.json()).not.toHaveProperty("retry");
  });

  it("answers a refusal with the owner's sentence and detail.kind (card e1)", async () => {
    const { fastify } = await app();
    const res = await fastify.inject({ method: "POST", url: "/api/seat", headers: { "content-type": "application/json" }, payload: JSON.stringify({ ...body, mode: "task" }) });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: "unavailable", detail: { kind: "acting" } });
    expect(res.json().message).toMatch(/^gemini\.google\.com's task mode runs only on an acting request, as the owner runs it by hand\. /);
  });

  it("takes acceptSiteSearch as a boolean only (card x7)", () => {
    expect(seatRequestFrom({ ...body, acceptSiteSearch: "yes" })).toBe('"acceptSiteSearch" must be true or false');
    expect(seatRequestFrom({ ...body, acceptSiteSearch: true })).toMatchObject({ acceptSiteSearch: true });
    expect(seatRequestFrom({ ...body, acceptSiteSearch: false })).not.toHaveProperty("acceptSiteSearch");
  });

  it("answers a turn with its response and trace, as a client sends it (JSON)", async () => {
    const { fastify } = await app();
    const res = await fastify.inject({ method: "POST", url: "/api/seat", headers: { "content-type": "application/json" }, payload: JSON.stringify(body) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ response: { text: "SEAT-OK a1b2c3\nzephyrlantern", by: { modelLabel: "All-around help", label: "Flash" } } });
  });

  it("takes a local_path from this Mac only (card x3): from the tailnet, or relayed by tailscale serve, it is a 400 and nothing is read", async () => {
    const { fastify } = await app();
    mkdirSync(join(dir, "files", "local-in"), { recursive: true, mode: 0o700 });
    const clip = Buffer.from("not a clip but bytes");
    writeFileSync(join(dir, "files", "local-in", "clip.mp4"), clip);
    const withFile = { ...body, files: [{ n: 1, kind: "video", mime: "video/mp4", bytes: clip.length, sha256: createHash("sha256").update(clip).digest("hex"), name: "clip.mp4", path: "local", local_path: "clip.mp4" }] };
    const send = (extra: Record<string, unknown>) => fastify.inject({ method: "POST", url: "/api/seat", headers: { "content-type": "application/json", ...((extra["headers"] as object) ?? {}) }, payload: JSON.stringify(withFile), ...(extra["remoteAddress"] ? { remoteAddress: extra["remoteAddress"] as string } : {}) });
    const refusal = '"files" item 1\'s "local_path" is the local route\'s only, from this Mac';
    expect((await send({ remoteAddress: "100.64.0.9" })).json()).toEqual({ error: "invalid", message: refusal });
    expect((await send({ headers: { "x-forwarded-for": "100.64.0.9" } })).json()).toEqual({ error: "invalid", message: refusal });
    // From this Mac it is read: the turn goes on to the file's own checks (gemini's chat takes no video here, a refusal of the claim's kind, not of the path).
    const here = await send({});
    expect(here.json().message ?? "").not.toContain("local_path");
  });

  it("refuses another content type, a bad body, an unconfigured daemon, and maps a refusal to its status", async () => {
    const { fastify } = await app();
    expect((await fastify.inject({ method: "POST", url: "/api/seat", headers: { "content-type": "text/plain" }, payload: "x" })).statusCode).toBe(415);
    expect((await fastify.inject({ method: "POST", url: "/api/seat", headers: { "content-type": "application/json" }, payload: JSON.stringify({ ...body, input: [] }) })).statusCode).toBe(400);
    expect((await fastify.inject({ method: "POST", url: "/api/seat", headers: { "content-type": "application/json" }, payload: JSON.stringify({ ...body, mode: "task" }) })).statusCode).toBe(409);
    const off = await app({ config: null });
    expect((await off.fastify.inject({ method: "POST", url: "/api/seat", headers: { "content-type": "application/json" }, payload: JSON.stringify(body) })).statusCode).toBe(503);
  });

  it("reads the contract's body: deadline in the future and capped, the client's id kept", () => {
    const now = 1_800_000_000_000;
    const asked = seatRequestFrom({ ...body, deadline_ms: now + 3_600_000, step: "respond" }, now);
    expect(asked).toMatchObject({ requestId: "bw-2", step: "respond", deadlineMs: now + 900_000 });
    expect(seatRequestFrom({ ...body, deadline_ms: now - 1 }, now)).toBe('"deadline_ms" must be a time in the future, epoch ms');
    expect(seatRequestFrom({ ...body, input: [{ role: "assistant", content: "x" }] }, now)).toBe('each "input" item must be {role: "system" or "user", content: string}');
  });
});

describe("a site whose button does not show the model: the open picker confirms it (card x6-fix3, chatgpt.com)", () => {
  const C = snippetsFor(SITE_DRIVERS["chatgpt.com"], NAME, TURN_FNS);
  const CHOME = SITE_DRIVERS["chatgpt.com"].home;
  // Card n2 (16:50Z, 23 November): the "+" menu's items are plain buttons, no state.
  const CPLUS = [["button", null, "Add photos & files", ""], ["button", null, "Web search", ""], ["button", null, "Documents", ""]];
  const cjs = (code: string, result: object) => step("javascript_tool", { action: "javascript_exec", text: code, tabId: 1 }, JSON.stringify(result) + tabs(CHOME));
  const click = () => step("computer", { action: "left_click", coordinate: [700, 450], tabId: 1 }, "Clicked" + tabs(CHOME));
  const key = (keys: string) => step("computer", { action: "key", text: keys, tabId: 1 }, `Pressed ${keys}` + tabs(CHOME));
  const cfound = (model: string, temporary: boolean) => cjs(C.found, { seat: "found", box: true, model, temporary, path: "/", replies: 0 });
  const opening = () => [
    JSON.stringify({ type: "system", subtype: "init", model: "claude-sonnet-5-5" }),
    ...step("list_connected_browsers", {}, JSON.stringify([{ deviceId: DEVICE, name: "Browser 1", osPlatform: "macOS", isLocal: true, inUse: true }])),
    ...step("tabs_context_mcp", { createIfEmpty: true }, JSON.stringify({ availableTabs: [{ tabId: 1, title: "New Tab", url: "chrome://newtab/" }] })),
    ...step("navigate", { url: CHOME, tabId: 1 }, `Navigated to ${CHOME}` + tabs(CHOME)),
  ];
  const CHATGPT: SeatCatalog = {
    site: "chatgpt.com",
    readAt: CATALOG.readAt,
    plan: "Pro",
    temporaryChat: { label: "Temporary chat" },
    memory: null,
    modes: [
      { id: "chat", label: "Chat", via: ["ChatGPT", "Chat"], address: null, tools: [], effort: { label: "Thinking effort", kind: "effort", values: ["Instant", "Medium", "High"], positions: null, notes: {} }, models: [
        { label: "GPT-6", path: [], names: "GPT-6", openrouter: null, state: null },
        { label: "GPT-5.6 Sol", path: [], names: "GPT-5.6 Sol", openrouter: null, state: null },
      ] },
    ],
    levels: {},
  } as unknown as SeatCatalog;
  const one = { lines: [...opening(), ...cfound("High", false), ...click(), ...cfound("High", true), ...click(), ...click(), ...cfound("Instant", true)] };
  // Card au-d: each picker as the turn's own picked code reads the page (test/fixtures/seats/pickers.ts).
  const picked = (checked: string, now: number) => ({ lines: [...click(), ...cjs(C.picked!, pickedRead("chatgpt.com", NAME, { mode: "chat", model: checked, effort: now })), ...key("Escape"), ...cfound("Instant", true)] });
  const closing = { lines: [...cfound("High", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
  // Card au-b (4): chatgpt.com's picker is its only reading (pk1's `always`), so a script reads it beside each found.
  const pkr = (checked: string, now: number) => [...click(), ...cjs(C.picked!, pickedRead("chatgpt.com", NAME, { mode: "chat", model: checked, effort: now })), ...key("Escape")];
  const oneP = { lines: [...opening(), ...cfound("High", false), ...pkr("GPT-6", 2), ...click(), ...cfound("High", true), ...pkr("GPT-6", 2), ...click(), ...click(), ...cfound("Instant", true)] };
  const closingP = { lines: [...cfound("High", false), ...pkr("GPT-6", 2), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
  // Card ph2: on chatgpt.com (`always`) phase 1 is two messages: the page as found read in its picker alone, then the
  // temporary chat and the selection. A script's phase 1 is cut after its first picker read.
  const cut = (entry: { lines: string[] }) => {
    const at = entry.lines.findIndex((l) => l.includes("Pressed Escape"));
    expect(at).toBeGreaterThan(0);
    return [{ lines: entry.lines.slice(0, at + 1) }, { lines: entry.lines.slice(at + 1) }];
  };
  // chatgpt.com's "+" menu: plain buttons, no item the menu code reads (x7); the read is whole once the code ran.
  const ctools = { lines: [...click(), ...cjs(C.menuCode, { seat: "menu", steady: true, items: CPLUS }), ...key("Escape"), ...cjs(C.chipsCode, { seat: "chips", items: [["Add photos & files", "", null]] })] };
  const turn = (over: Partial<SeatTurnRequest> = {}) => ask({ site: "chatgpt.com", mode: "chat", modelLabel: "GPT-6", effort: "Instant", ...over });

  it("reads Work's ladder stop in the open picker once when no effort is named and the label shows none (plan fc45175)", async () => {
    const WORK = { ...CHATGPT, modes: [{ id: "work", label: "Work", via: ["ChatGPT", "Work"], address: null, tools: [], effort: { label: "Power", kind: "ladder", values: ["GPT-6 Luna High", "GPT-6.1 Sol Light", "GPT-6.1 Sol Medium", "GPT-6 Astra Light", "GPT-6 Astra Medium"], positions: null, notes: {} }, models: [{ label: "Default", path: [], names: null, openrouter: null, state: "selected" }] }] } as unknown as SeatCatalog;
    const wone = { lines: [...opening(), ...cfound("GPT-6 Astra", false), ...click(), ...cjs(C.picked!, pickedRead("chatgpt.com", NAME, { mode: "work", model: "Default", effort: 4 })), ...key("Escape"), ...click(), ...cfound("GPT-6 Astra", false), ...click(), ...click(), ...cfound("GPT-6 Astra", false)] };
    const look = { lines: [...click(), ...cjs(C.picked!, pickedRead("chatgpt.com", NAME, { mode: "work", model: "Default", effort: 4 })), ...key("Escape")] };
    // Card w3: a router ("Default") is confirmed by the picker's own checked item, never by the button's any-text rule;
    // the look then reads the ladder's stop too, so no second look is needed.
    const confirm = { lines: [...look.lines, ...cfound("GPT-6 Astra", false)] };
    const h = harness({ site: "chatgpt.com", catalog: WORK, check: { ...CHECK, modes: { work: { box: true, send: true, modelButton: true } } }, pasteRefused: true, script: [...cut(wone), confirm, ctools, closing] });
    const answer = await h.runner.turn(ask({ site: "chatgpt.com", mode: "work", modelLabel: "Default", chat: "ordinary" }));
    // Past the selection and the look: the turn ends at the paste the test refuses, nothing sent.
    expect(answer).toMatchObject({ ok: false, detail: "the pasteboard helper did not set the piece" });
    expect(h.store.seatTurns()[0]!.by).toMatchObject({ mode: "work", effort: "GPT-6 Astra Medium" });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    // The picker is looked in once at the confirm, before the tools read (card ph2: after phase 1's two messages).
    expect(users[2]).toContain(`Open the model picker, the button labelled "Select ChatGPT model", choosing nothing. Wait two seconds. Run this code: ${C.picked}`);
    expect(users.filter((u) => u.includes(`Run this code: ${C.picked}`) && u.startsWith("Open the model picker"))).toHaveLength(1);
  });

  // Card GS1: here phase 1 is two messages, and either may stop on a sign-in the page does not show; the turn goes on from that message's own steps.
  it("goes on past a sign-in its page did not show in either of phase 1's two messages (card GS1)", async () => {
    const [head, select] = cut(oneP) as [{ lines: string[] }, { lines: string[] }];
    const read = { lines: cjs(C.signCode, { seat: "sign", host: "chatgpt.com", box: true, ask: false, dlg: false, chk: false }) };
    const claim = (entry: { lines: string[] }) => ({ ...entry, said: "A sign-in page appeared; I stopped." });
    const again = { lines: [...cfound("High", false), ...pkr("GPT-6", 2)] };
    for (const [script, step] of [
      [[claim(head), read, again, select], "Choose nothing. Now run this code"],
      [[head, claim({ lines: [] }), read, select], "6. Turn on the temporary chat"],
    ] as const) {
      const h = harness({ site: "chatgpt.com", catalog: CHATGPT, pasteRefused: true, script: [...script, picked("GPT-6", 0), ctools, closingP] });
      const from = h.said().length;
      // Past the selection: the turn ends at the paste the test refuses, nothing sent.
      expect(await h.runner.turn(turn()), step).toMatchObject({ ok: false, detail: "the pasteboard helper did not set the piece" });
      const users = h.said().slice(from).filter((m) => m.type === "user").map((m) => m.message!.content);
      const on = users.filter((u) => u.startsWith("Our own code has just read this tab"));
      // The refused paste is tried again in a fresh session, which has its own once.
      expect(on).toHaveLength(h.spawned.length);
      expect(on[0]).toContain(step);
      expect(on[0]).not.toContain("5. Open");
      expect(h.store.seatTurns()[0]!.timings).toMatchObject({ signWentOn: 1, phase1Fit: 1 });
    }
    // Both messages stopped so: the second is not gone past.
    const both = [claim(head), read, again, claim({ lines: [] }), read, closingP];
    const h = harness({ site: "chatgpt.com", catalog: CHATGPT, script: { sessions: [both, both] } });
    const from = h.said().length;
    expect(await h.runner.turn(turn())).toMatchObject({ ok: false, error: "failed", detail: "the driver named a sign-in that chatgpt.com's page did not show (the tab was on chatgpt.com, its prompt box there); nothing was sent" });
    expect(h.said().slice(from).filter((m) => m.type === "user" && m.message!.content.startsWith("Our own code has just read this tab"))).toHaveLength(h.spawned.length);
    expect(h.pasted).toEqual([]);
  });

  // Card G1 (17 December): chatgpt.com's page opens in the product last used (Codex has no model button); the turn switches to ChatGPT and the
  // close puts the product back. The driver here has the product switch on (the old two-mode table of this file has none).
  describe("the site's product switch (card G1)", () => {
    const driver = SITE_DRIVERS["chatgpt.com"] as { product?: { button: string; wanted: string } };
    const productCode = () => snippetsFor(SITE_DRIVERS["chatgpt.com"], NAME, TURN_FNS);
    const withProduct = <T,>(run: () => Promise<T>): Promise<T> => {
      const was = driver.product;
      driver.product = { button: 'button[aria-label^="Switch mode"]', wanted: "ChatGPT" };
      return run().finally(() => (driver.product = was));
    };
    const pfound = (product: string | null, model: string | null, temporary: boolean) => cjs(productCode().found, { seat: "found", box: true, model, temporary, path: "/", replies: 0, product });
    const ppk = (checked: string, now: number) => [...click(), ...cjs(C.picked!, pickedRead("chatgpt.com", NAME, { mode: "chat", model: checked, effort: now })), ...key("Escape")];
    const popening = [
      JSON.stringify({ type: "system", subtype: "init", model: "claude-sonnet-5-5" }),
      ...step("list_connected_browsers", {}, JSON.stringify([{ deviceId: DEVICE, name: "Browser 1", osPlatform: "macOS", isLocal: true, inUse: true }])),
      ...step("tabs_context_mcp", { createIfEmpty: true }, JSON.stringify({ availableTabs: [{ tabId: 1, title: "New Tab", url: "chrome://newtab/" }] })),
      ...step("navigate", { url: CHOME, tabId: 1 }, `Navigated to ${CHOME}` + tabs(CHOME)),
    ];
    // The page opened in Codex: the first read shows it (and no model button); the driver switches to ChatGPT and reads again.
    const switched = { lines: [...popening, ...pfound("Codex", "", false), ...click(), ...click(), ...pfound("ChatGPT", "High", false), ...ppk("GPT-6", 2), ...click(), ...pfound("ChatGPT", "High", true), ...ppk("GPT-6", 2), ...click(), ...click(), ...pfound("ChatGPT", "Instant", true)] };
    const closeOk = { lines: [...pfound("ChatGPT", "High", false), ...ppk("GPT-6", 2), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
    const back = (after: string | null) => ({ lines: [...step("tabs_create_mcp", {}, "Created tab 2."), ...step("navigate", { url: CHOME, tabId: 2 }, `Navigated to ${CHOME}` + tabs(CHOME)), ...pfound("ChatGPT", "High", false), ...click(), ...click(), ...pfound(after, "", false), ...step("tabs_close_mcp", { tabId: 2 }, "Closed tab 2.")] });

    it("tells the head step to switch to ChatGPT where the first read shows another product, once, and the close to put it back", async () => {
      await withProduct(async () => {
        const h = harness({ site: "chatgpt.com", catalog: CHATGPT, pasteRefused: true, script: [...cut(switched), picked("GPT-6", 0), ctools, closeOk, back("Codex")] });
        await h.runner.turn(turn());
        await idle(h.runner);
        const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
        const head = users[0]!;
        expect(head).toContain('If its answer\'s "product" is not "ChatGPT"');
        expect(head).toContain('click the button labelled "Switch mode, current mode:" and that product, choose "ChatGPT" in the menu it opens');
        expect(head.split('"Switch mode, current mode:"')).toHaveLength(2);
        const put = users.find((u) => u.includes('is not "Codex"'));
        expect(put).toBeDefined();
        expect(put).toContain('choose "Codex" in the menu it opens');
        expect(h.store.seatTurns()[0]!.timings).toMatchObject({ productBack: 1 });
        // Put back and read so: no restore row for the product.
        expect((h.restores as [string, { found: string } | null][]).filter(([, r]) => r?.found.includes("product"))).toEqual([]);
      });
    });

    // The close's new chat came up in the other product again (no model button), as a count of readings with a box and no model button would show.
    const codexNewChat = { lines: [...pfound("Codex", null, false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
    const reread = (...reads: string[][]) => ({ lines: [...step("tabs_create_mcp", {}, "Created tab 2."), ...step("navigate", { url: CHOME, tabId: 2 }, `Navigated to ${CHOME}` + tabs(CHOME)), ...reads.flat(), ...step("tabs_close_mcp", { tabId: 2 }, "Closed tab 2.")] });

    it("switches the close's reread of the new chat to ChatGPT where this session switched at the start, and counts the readings that showed Codex", async () => {
      await withProduct(async () => {
        const again = reread(pfound("Codex", null, false), click(), click(), pfound("ChatGPT", "High", false), ppk("GPT-6", 2));
        const h = harness({ site: "chatgpt.com", catalog: CHATGPT, pasteRefused: true, script: [...cut(switched), picked("GPT-6", 0), ctools, codexNewChat, again, back("Codex")] });
        await h.runner.turn(turn());
        await idle(h.runner);
        const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
        const look = users.find((u) => u.includes("Wait five seconds"))!;
        expect(look).toContain('If its answer\'s "product" is not "ChatGPT"');
        expect(look).toContain("Choose nothing else, click nothing else");
        expect(h.store.seatTurns()[0]!.timings).toMatchObject({ restoreOtherProduct: 2, productBack: 1 });
        expect(h.store.seatTurns()[0]!.restored).toBe(true);
        expect(h.store.seatProductOwed("chatgpt.com")).toBeNull();
      });
    });

    it("never switches the reread where the page was found on ChatGPT", async () => {
      await withProduct(async () => {
        const stay = { lines: [...popening, ...pfound("ChatGPT", "High", false), ...ppk("GPT-6", 2), ...click(), ...pfound("ChatGPT", "High", true), ...ppk("GPT-6", 2), ...click(), ...click(), ...pfound("ChatGPT", "Instant", true)] };
        const h = harness({ site: "chatgpt.com", catalog: CHATGPT, pasteRefused: true, script: [...cut(stay), picked("GPT-6", 0), ctools, codexNewChat, reread(pfound("Codex", null, false)), reread(pfound("Codex", null, false))] });
        await h.runner.turn(turn());
        await idle(h.runner);
        const looks = h.said().filter((m) => m.type === "user").map((m) => m.message!.content).filter((u) => u.includes("Wait five seconds"));
        expect(looks).toHaveLength(2);
        for (const look of looks) expect(look).not.toContain('"Switch mode, current mode:"');
        expect(h.store.seatTurns()[0]!.restored).toBeNull();
      });
    });

    it("switches in the close's own messages too, the first and the second attempt, and counts the second's readings of Codex", async () => {
      await withProduct(async () => {
        const wrong = { lines: [...pfound("ChatGPT", "Instant", false), ...ppk("GPT-6", 0), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
        const second = reread(pfound("Codex", null, false), click(), click(), pfound("ChatGPT", "Instant", false), ppk("GPT-6", 0), click(), pfound("ChatGPT", "High", false), ppk("GPT-6", 2), step("navigate", { url: CHOME, tabId: 2 }, `Navigated to ${CHOME}` + tabs(CHOME)), pfound("ChatGPT", "High", false), ppk("GPT-6", 2));
        const h = harness({ site: "chatgpt.com", catalog: CHATGPT, pasteRefused: true, script: [...cut(switched), picked("GPT-6", 0), ctools, wrong, second, back("Codex")] });
        await h.runner.turn(turn());
        await idle(h.runner);
        const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
        const asks = (words: string) => words.split('If its answer\'s "product" is not "ChatGPT"').length - 1;
        const first = users.find((u) => u.includes("Now put the page back"))!;
        expect(asks(first)).toBe(1);
        expect(first.indexOf('"Switch mode, current mode:"')).toBeGreaterThan(first.indexOf("(a new chat)"));
        const again = users.find((u) => u.includes("The new chat still reads otherwise"))!;
        expect(asks(again)).toBe(2);
        expect(again.indexOf('"Switch mode, current mode:"')).toBeLessThan(again.indexOf("In that empty chat"));
        expect(h.store.seatTurns()[0]!.timings).toMatchObject({ restoreOtherProduct: 1, restoreTry: 2, productBack: 1 });
        expect(h.store.seatTurns()[0]!.restored).toBe(true);
        expect(h.store.seatProductOwed("chatgpt.com")).toBeNull();
      });
    });

    it("adds no switch to the close's messages where the page was found on ChatGPT", async () => {
      await withProduct(async () => {
        const stay = { lines: [...popening, ...pfound("ChatGPT", "High", false), ...ppk("GPT-6", 2), ...click(), ...pfound("ChatGPT", "High", true), ...ppk("GPT-6", 2), ...click(), ...click(), ...pfound("ChatGPT", "Instant", true)] };
        const wrong = { lines: [...pfound("ChatGPT", "Instant", false), ...ppk("GPT-6", 0), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
        const second = reread(click(), pfound("ChatGPT", "High", false), ppk("GPT-6", 2), step("navigate", { url: CHOME, tabId: 2 }, `Navigated to ${CHOME}` + tabs(CHOME)), pfound("ChatGPT", "High", false), ppk("GPT-6", 2));
        const h = harness({ site: "chatgpt.com", catalog: CHATGPT, pasteRefused: true, script: [...cut(stay), picked("GPT-6", 0), ctools, wrong, second] });
        await h.runner.turn(turn());
        await idle(h.runner);
        const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
        const closes = users.filter((u) => u.includes("Now put the page back") || u.includes("The new chat still reads otherwise"));
        expect(closes.some((u) => u.includes("The new chat still reads otherwise"))).toBe(true);
        for (const words of closes) expect(words).not.toContain('"Switch mode, current mode:"');
        expect(h.store.seatTurns()[0]!.restored).toBe(true);
      });
    });

    it("says the product left when the put-back read shows another, as the restore row's words (seat.not_restored)", async () => {
      await withProduct(async () => {
        const h = harness({ site: "chatgpt.com", catalog: CHATGPT, pasteRefused: true, script: [...cut(switched), picked("GPT-6", 0), ctools, closeOk, back("ChatGPT")] });
        await h.runner.turn(turn());
        await idle(h.runner);
        expect(h.store.seatTurns()[0]!.timings).toMatchObject({ productBack: 0 });
        expect((h.restores as [string, unknown][]).at(-1)![1]).toMatchObject({ found: "chatgpt.com's product Codex", left: "its product ChatGPT", words: expect.stringContaining("found on Codex and reads ChatGPT") });
        // Card G1c: the debt stands (set at the first read, before our switch), like the model's, until a put-back reads it.
        expect(h.store.seatProductOwed("chatgpt.com")).toMatchObject({ product: "Codex" });
      });
    });

    // Card G1c: the product is owed from the first read of one other than ChatGPT, so a later session cannot take a page left on ChatGPT for as found.
    it("sets the debt at the first read and clears it where the put-back read it back", async () => {
      await withProduct(async () => {
        const h = harness({ site: "chatgpt.com", catalog: CHATGPT, pasteRefused: true, script: [...cut(switched), picked("GPT-6", 0), ctools, closeOk, back("Codex")] });
        await h.runner.turn(turn());
        await idle(h.runner);
        expect(h.store.seatProductOwed("chatgpt.com")).toBeNull();
      });
    });

    it("puts the page back on an owed product when it reads ChatGPT first (a page one of ours left), and owes nothing new", async () => {
      await withProduct(async () => {
        const store = new Store(":memory:");
        store.oweSeatProduct("chatgpt.com", "Codex");
        const stay = { lines: [...popening, ...pfound("ChatGPT", "High", false), ...ppk("GPT-6", 2), ...click(), ...pfound("ChatGPT", "High", true), ...ppk("GPT-6", 2), ...click(), ...click(), ...pfound("ChatGPT", "Instant", true)] };
        const h = harness({ site: "chatgpt.com", store, catalog: CHATGPT, pasteRefused: true, script: [...cut(stay), picked("GPT-6", 0), ctools, closeOk, back("Codex")] });
        await h.runner.turn(turn());
        await idle(h.runner);
        const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
                expect(users.some((u) => u.includes('choose "Codex" in the menu it opens'))).toBe(true);
        expect(h.store.seatProductOwed("chatgpt.com")).toBeNull();
      });
    });

    it("clears an owed product the page is already on, with no click, and the turn then puts it back as found", async () => {
      await withProduct(async () => {
        const store = new Store(":memory:");
        store.oweSeatProduct("chatgpt.com", "Codex");
        const h = harness({ site: "chatgpt.com", store, catalog: CHATGPT, pasteRefused: true, script: [...cut(switched), picked("GPT-6", 0), ctools, closeOk, back("Codex")] });
        await h.runner.turn(turn());
        await idle(h.runner);
        expect(h.events.some((e) => e.type === "seat.put_back" && e.msg.includes("the page was found on the owed product"))).toBe(true);
        expect(h.store.seatProductOwed("chatgpt.com")).toBeNull();
        expect(h.store.seatTurns()[0]!.timings).toMatchObject({ productBack: 1 });
      });
    });

    it("the daemon's own put-back reads an owed product after a turn that left it, once, with nothing else touched", async () => {
      await withProduct(async () => {
        const own = { lines: [...popening, ...pfound("ChatGPT", "High", false), ...click(), ...click(), ...pfound("Codex", "", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
        // Session 2 is the turn's own retry (nothing was sent), which reads nothing; session 3 is the daemon's own put-back of the product.
        const h = harness({ putBackRetry: true, site: "chatgpt.com", catalog: CHATGPT, pasteRefused: true, script: { sessions: [[...cut(switched), picked("GPT-6", 0), ctools, closeOk, back("ChatGPT")], [{ lines: [JSON.stringify({ type: "system", subtype: "init", model: "claude-sonnet-5-5" })] }], [own]] } });
        await h.runner.turn(turn());
        await idle(h.runner);
        await new Promise((r) => setTimeout(r, 300));
        await idle(h.runner);
        expect(h.store.seatProductOwed("chatgpt.com")).toBeNull();
        expect(h.events.some((e) => e.type === "seat.put_back" && e.msg.includes("read the owed product"))).toBe(true);
        expect((h.restores as [string, unknown][]).at(-1)![1]).toBeNull();
      });
    });

    it("asks for no put-back where the page opened in ChatGPT, and no switch is asked of the head step", async () => {
      await withProduct(async () => {
        const stay = { lines: [...popening, ...pfound("ChatGPT", "High", false), ...ppk("GPT-6", 2), ...click(), ...pfound("ChatGPT", "High", true), ...ppk("GPT-6", 2), ...click(), ...click(), ...pfound("ChatGPT", "Instant", true)] };
        const h = harness({ site: "chatgpt.com", catalog: CHATGPT, pasteRefused: true, script: [...cut(stay), picked("GPT-6", 0), ctools, closeOk] });
        await h.runner.turn(turn());
        await idle(h.runner);
        const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
        expect(users.some((u) => u.includes('choose "Codex"'))).toBe(false);
        expect(h.store.seatTurns()[0]!.timings).not.toHaveProperty("productBack");
      });
    });
  });

  // Card au-a (finding 19): a slider of five stops against the mode's three values is read by its place, and counted.
  it("reads a slider whose stops the mode's values do not count by its place, and counts it in the record", async () => {
    const wide = (now: number) => cjs(C.picked!, pickedRead("chatgpt.com", NAME, { mode: "chat", model: "GPT-6", effort: now, stops: 5 }));
    // The page as found read from the open picker (pk1), its slider wide; then the confirm's own look.
    // Card au-a (finding 20) in #labelled: another checked item before the model ("Memory") is not the model.
    const wideFirst = cjs(C.picked!, pickedRead("chatgpt.com", NAME, { mode: "chat", model: "GPT-6", effort: 2, stops: 5, before: ["Memory"] }));
    const wideOne = { lines: [...opening(), ...cfound("High", false), ...wideFirst, ...key("Escape"), ...click(), ...cfound("High", true), ...click(), ...click(), ...cfound("Instant", true)] };
    const look = { lines: [...click(), ...wide(1), ...key("Escape"), ...cfound("Instant", true)] };
    // Card wk1: the new chat read wrong at both tries (a debt is owed only for a page read).
    const widePk = (now: number) => [...click(), ...wide(now), ...key("Escape")];
    const wrongClose = { lines: [...cfound("High", false), ...widePk(0), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
    const wrongAgain = { lines: [...step("tabs_create_mcp", {}, "Created tab 2."), ...cfound("High", false), ...widePk(0), ...cfound("High", false), ...widePk(0), ...step("tabs_close_mcp", { tabId: 2 }, "Closed tab 2.")] };
    const h = harness({ site: "chatgpt.com", catalog: CHATGPT, pasteRefused: true, script: [...cut(wideOne), look, ctools, { lines: [...widePk(1)] }, wrongClose, wrongAgain] });
    expect(await h.runner.turn(turn({ effort: undefined }))).toMatchObject({ ok: false, detail: "the pasteboard helper did not set the piece" });
    const record = h.store.seatTurns()[0]!;
    expect(record.by).toMatchObject({ label: "GPT-6 stop 2 of 5" });
    expect(record.timings).toMatchObject({ asFoundBy: 1 });
    // Counted at each reading by place: phase 1's here, and the close's own (card wk1 gives this test a close read wrong).
    expect(record.timings!["stopByPlace"]).toBeGreaterThanOrEqual(1);
    await idle(h.runner);
    // Card au-f (the review rv1, finding 3): the label's place is its effort, and every put-back names it by place.
    expect(h.store.seatRestoreOwed("chatgpt.com")).toMatchObject({ found: "GPT-6 stop 3 of 5" });
    expect(splitLabel("GPT-6 stop 3 of 5", ["Instant", "Medium", "High"])).toEqual({ model: "GPT-6", effort: "stop 3 of 5" });
    expect(splitLabel("GPT-6 Medium", ["Instant", "Medium", "High"])).toEqual({ model: "GPT-6", effort: "Medium" });
    expect(effortPlace("stop 3 of 5", ["Instant", "Medium", "High"])).toBe("the slider's stop 3 of 5, counted from the left (its name was not read: the mode's 3 effort names do not count its 5 stops)");
    await idle(h.runner);
    // The close's put-back (the same words a debt's put-back takes) names the effort by its place, the model apart.
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    const close = users.filter((c) => c.startsWith("Now put the page back") || c.startsWith("The new chat still reads otherwise")).join("\n");
    expect(close).toContain('choose the model "GPT-6", then set the effort to the slider\'s stop 3 of 5, counted from the left');
    expect(close).not.toContain('reads "GPT-6 stop 3 of 5", its model and its effort');
    // The page as found, as #labelled read it, is what the put-back owes: the model, never the "Memory" item before it.
    expect(h.store.seatRestoreOwed("chatgpt.com")).toMatchObject({ found: "GPT-6 stop 3 of 5" });
  });

  // Card SE3a (the Linux worker's probe, 12:16Z, 25 December; the manager's ruling): chatgpt.com's temporary chat shows a model picker of its own. A turn that chose nothing there leaves
  // that chat as it is, and chooses nothing in the new chat either (it is read and judged against the as-found), unless a put-back is owed from an earlier turn.
  describe("a turn naming nothing, in a temporary chat whose picker differs (card SE3a)", () => {
    const markedChat = async <T,>(job: () => Promise<T>): Promise<T> => {
      const rule = SITE_RULES["chatgpt.com"].modes.find((m) => m.id === "chat") as { temporaryPickerDiffers?: true };
      rule.temporaryPickerDiffers = true;
      try {
        return await job();
      } finally {
        delete rule.temporaryPickerDiffers;
      }
    };
    const none = (over: Partial<SeatTurnRequest> = {}) => turn({ modelLabel: undefined, effort: undefined, ...over });
    const close = async (checked: string, over: Partial<SeatTurnRequest> = {}, owed?: string) => {
      // The page as found is read in the ordinary chat's picker (GPT-6, High); the temporary chat's own picker then shows what it likes (`checked`).
      const asFound = { lines: [...opening(), ...cfound("High", false), ...pkr("GPT-6", 2), ...click(), ...cfound("High", true), ...pkr(checked, 2)] };
      const again = { lines: [...cfound("High", true), ...pkr(checked, 2)] };
      const h = harness({ site: "chatgpt.com", catalog: CHATGPT, pasteRefused: true, script: [...cut(asFound), again, ctools, { lines: [...cfound("High", false), ...pkr("GPT-6", 2), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] }] });
      if (owed) h.store.oweSeatRestore("chatgpt.com", owed, 1);
      const answer = await h.runner.turn(none(over));
      await idle(h.runner);
      const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
      return { answer, users, h };
    };
    const closes = (users: string[]) => users.filter((u) => u.startsWith("Now put the page back"));
    it("D1: the close leaves the turn's chat as it is and asks for nothing to be chosen anywhere, whatever the picker checked (GPT-6.2, GPT-6, a name nobody knows)", async () => {
      await markedChat(async () => {
        for (const checked of ["GPT-6.2", "GPT-6", "Zorp 9"]) {
          const { answer, users, h } = await close(checked);
          expect(answer, checked).toMatchObject({ ok: false, detail: "the pasteboard helper did not set the piece" });
          expect(closes(users).length, checked).toBeGreaterThan(0);
          for (const message of closes(users)) {
            expect(message, checked).toContain("Leave this chat's model and effort as they are.");
            expect(message, checked).not.toMatch(/choose the model|choose so that|set the effort|Then, in that new chat|slider's stop/);
          }
          expect(h.store.seatTurns()[0]!.timings, checked).toMatchObject({ restoreChat: -1 });
          expect(h.store.seatRestoreOwed("chatgpt.com"), checked).toBeNull();
        }
      });
    });

    it("D2: with a put-back owed from an earlier turn the new chat is put back as ever, and the temporary chat is still not touched", async () => {
      await markedChat(async () => {
        const { users } = await close("GPT-6", {}, "GPT-6 Medium");
        const message = closes(users).at(-1)!;
        expect(message).toContain("Leave this chat's model and effort as they are.");
        expect(message).toContain("Then, in that new chat, choose so that the model button reads");
        expect(message).toContain("GPT-6 Medium");
      });
    });

    it("D3: the same turn on a table that does not mark the mode (the pre-SE3a close), and gemini's as-found turn, keep their close as it was: the new chat is set to the as-found", async () => {
      const { users } = await close("GPT-6");
      expect(closes(users).at(-1)).toContain("Then, in that new chat");
      const g = harness();
      await g.runner.turn(ask({ modelLabel: undefined }));
      expect(g.said().filter((m) => m.type === "user").map((m) => m.message!.content).at(-1)).toContain("Then, in that new chat");
    });
  });

  it("reads the open picker when the button shows only the effort, and takes the selection from its checked item and slider", async () => {
    const h = harness({ site: "chatgpt.com", catalog: CHATGPT, pasteRefused: true, script: [...cut(oneP), picked("GPT-6", 0), ctools, closing] });
    const answer = await h.runner.turn(turn());
    // Past the selection: the turn ends at the paste the test refuses, nothing sent.
    expect(answer).toMatchObject({ ok: false, error: "failed", detail: "the pasteboard helper did not set the piece" });
    expect(answer.trace.map((t) => t.status)).toEqual(["opened", "selected"]);
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users[2]).toContain(`Open the model picker, the button labelled "Select ChatGPT model", choosing nothing. Wait two seconds. Run this code: ${C.picked}`);
    expect(h.store.seatTurns()[0]!.by).toMatchObject({ modelLabel: "GPT-6", effort: "Instant", label: "GPT-6 Instant" });
  });

  // Card d2 (plan 18f8aa5): turn 91 in an ordinary chat opened in Work and switched to Chat; its close, asked for Work's
  // label inside a Chat chat, changed Chat's effort from High to Medium instead of switching the mode back.
  it("in an ordinary chat opened in Work, the close switches the mode back first and leaves Chat's effort but its own (card d2)", async () => {
    const h = harness({ site: "chatgpt.com", catalog: CHATGPT, pasteRefused: true, script: [...cut(oneP), picked("GPT-6", 0), ctools, closingP] });
    expect(await h.runner.turn(turn({ chat: "ordinary" }))).toMatchObject({ ok: false, detail: "the pasteboard helper did not set the piece" });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.at(-1)).toContain('This chat opened in Work and your selection switched it to Chat. First switch the mode back to Work with the mode switch, so that the model button reads "GPT-6 High" again.');
    expect(users.at(-1)).toContain("Do not change the model or the effort of Chat, except to put its effort back to what it showed before you set it: switching the mode back is the whole change.");
    expect(users.at(-1)).not.toContain('before your selection: choose so that the model button reads');
  });

  // Card n6 (19:15Z, 23 November): chatgpt.com's button shows only the effort ("Medium"), and a new chat in Chat opens on
  // GPT-6 at Medium; turns that chose GPT-5.6 Sol were judged restored on "Medium" alone.
  describe("the as-found read from the open picker where the button names no model (card n6)", () => {
    const pk = (checked: string, now: number) => [...click(), ...cjs(C.picked!, pickedRead("chatgpt.com", NAME, { mode: "chat", model: checked, effort: now })), ...key("Escape")];
    const six = { lines: [...opening(), ...cfound("Medium", false), ...pk("GPT-6", 1), ...click(), ...cfound("Medium", true), ...pk("GPT-6", 1), ...click(), ...click(), ...cfound("Instant", true)] };
    const close = (first: string, after: string) => ({ lines: [...cfound("Instant", true), ...pk("GPT-6", 1), ...cfound("Medium", false), ...pk(first, 1), ...cfound("Medium", false), ...pk(after, 1), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] });

    it("reads the as-found from the picker, chooses it back in the new chat, and judges the same reading", async () => {
      const h = harness({ site: "chatgpt.com", catalog: CHATGPT, pasteRefused: true, script: [...cut(six), picked("GPT-5.6 Sol", 0), ctools, close("GPT-5.6 Sol", "GPT-6")] });
      expect(await h.runner.turn(turn({ modelLabel: "GPT-5.6 Sol" }))).toMatchObject({ ok: false, detail: "the pasteboard helper did not set the piece" });
      const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
      expect(users[0]).toContain(`Then run this code: ${C.found} Then open the model picker`);
      expect(users.at(-1)).toContain('Then, in that new chat, choose so that the model button reads "GPT-6 Medium"');
      // Each session's close (the paste failure runs once more in a fresh one) read the page as found.
      expect(h.restores.length).toBeGreaterThan(0);
      expect(h.restores.every((r) => (r as unknown[])[1] === null)).toBe(true);
      expect(h.store.seatTurns()[0]).toMatchObject({ restored: true });
      // The new chat's first read was the turn's own model: restoreFirst 1; the turn's temporary chat read right.
      expect(h.store.seatTurns()[0]!.timings).toMatchObject({ restoreFirst: 1, restoreChat: 1, restoreTry: 1, asFoundBy: 1 });
    });

    it("is not restored where the new chat's picker shows another model, though its button reads the same effort", async () => {
      const wrong = { lines: [...step("tabs_create_mcp", {}, "Created tab 2."), ...cfound("Medium", false), ...pk("GPT-5.6 Sol", 1), ...cfound("Medium", false), ...pk("GPT-5.6 Sol", 1), ...step("tabs_close_mcp", { tabId: 2 }, "Closed tab 2.")] };
      const h = harness({ site: "chatgpt.com", catalog: CHATGPT, pasteRefused: true, script: [...cut(six), picked("GPT-5.6 Sol", 0), ctools, close("GPT-5.6 Sol", "GPT-5.6 Sol"), wrong] });
      await h.runner.turn(turn({ modelLabel: "GPT-5.6 Sol" }));
      expect(h.restores.at(-1)).toEqual(["chatgpt.com", { found: "GPT-6 Medium", left: "GPT-5.6 Sol Medium" }]);
      expect(h.store.seatTurns()[0]).toMatchObject({ restored: false });
    });

    // Card w3d (3, 4): what a new chat shows besides the model, judged against the page as found by our found code: the
    // mode switch on chatgpt.com, the temporary chat on every site.
    it("judges the mode switch and the temporary chat a new chat shows at the close against the page as found (card w3d)", async () => {
      const sf = (model: string, temporary: boolean, sw: string[]) => cjs(C.found, { seat: "found", box: true, model, temporary, path: "/", replies: 0, sw });
      const swsix = { lines: [...opening(), ...sf("Medium", false, ["Chat"]), ...pk("GPT-6", 1), ...click(), ...sf("Medium", true, ["Chat", "Temporary"]), ...pk("GPT-6", 1), ...click(), ...click(), ...cfound("Instant", true)] };
      const swclose = (sw: string[], temporary: boolean) => ({ lines: [...cfound("Instant", true), ...pk("GPT-6", 1), ...sf("Medium", temporary, sw), ...pk("GPT-6", 1), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] });
      const swagain = (sw: string[], temporary: boolean) => ({ lines: [...step("tabs_create_mcp", {}, "Created tab 2."), ...sf("Medium", temporary, sw), ...pk("GPT-6", 1), ...sf("Medium", temporary, sw), ...pk("GPT-6", 1), ...step("tabs_close_mcp", { tabId: 2 }, "Closed tab 2.")] });
      // As found: restored, both read as found.
      const ok = harness({ site: "chatgpt.com", catalog: CHATGPT, pasteRefused: true, script: [...cut(swsix), picked("GPT-6", 0), ctools, swclose(["Chat"], false)] });
      await ok.runner.turn(turn({ effort: undefined }));
      expect(ok.store.seatTurns()[0]).toMatchObject({ restored: true });
      expect(ok.store.seatTurns()[0]!.timings).toMatchObject({ restoreSwitch: 1, restoreTemp: 1 });
      // The switch left on Work: not restored, the second attempt told the switch, the row naming it.
      const sw = harness({ site: "chatgpt.com", catalog: CHATGPT, pasteRefused: true, script: [...cut(swsix), picked("GPT-6", 0), ctools, swclose(["Work"], false), swagain(["Work"], false)] });
      await sw.runner.turn(turn({ effort: undefined }));
      expect(sw.store.seatTurns()[0]).toMatchObject({ restored: false });
      expect(sw.store.seatTurns()[0]!.timings).toMatchObject({ restoreSwitch: 0, restoreTemp: 1 });
      expect(sw.restores.at(-1)).toEqual(["chatgpt.com", { found: 'GPT-6 Medium; the mode switch on "Chat"', left: 'GPT-6 Medium; the mode switch on "Work"' }]);
      const users = sw.said().filter((m) => m.type === "user").map((m) => m.message!.content);
      expect(users.some((u) => u.includes('In that empty chat choose so that the model button reads "GPT-6 Medium": choose the model "GPT-6"') && u.includes('slider stands), with the mode switch on "Chat". Then run this code'))).toBe(true);
      // A new chat showing the temporary chat on: not restored, and the second attempt is told to turn it off.
      const temp = harness({ site: "chatgpt.com", catalog: CHATGPT, pasteRefused: true, script: [...cut(swsix), picked("GPT-6", 0), ctools, swclose(["Chat"], true), swagain(["Chat"], true)] });
      await temp.runner.turn(turn({ effort: undefined }));
      expect(temp.store.seatTurns()[0]).toMatchObject({ restored: false });
      expect(temp.store.seatTurns()[0]!.timings).toMatchObject({ restoreSwitch: 1, restoreTemp: 0 });
      expect(temp.restores.at(-1)).toEqual(["chatgpt.com", { found: "GPT-6 Medium; the temporary chat off", left: "GPT-6 Medium; the temporary chat on" }]);
      expect(temp.said().some((m) => m.type === "user" && m.message!.content.includes('If its temporary chat shows on, turn it off with the control labelled "Temporary chat".'))).toBe(true);
    });

    it("leaves an ordinary chat's conversation on the model it used and judges only a new chat", async () => {
      const WORK = { ...CHATGPT, modes: [{ ...CHATGPT.modes[0]!, id: "work", label: "Work", via: ["Work"] }] } as unknown as SeatCatalog;
      const wsix = { lines: [...opening(), ...cfound("Medium", false), ...pk("GPT-6", 1), ...click(), ...cfound("Medium", false), ...pk("GPT-6", 1), ...click(), ...click(), ...cfound("Instant", false)] };
      const wclose = { lines: [...cfound("Medium", false), ...pk("GPT-5.6 Sol", 1), ...cfound("Medium", false), ...pk("GPT-6", 1), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
      const h = harness({ site: "chatgpt.com", catalog: WORK, check: { ...CHECK, modes: { work: { box: true, send: true, modelButton: true } } }, pasteRefused: true, script: [...cut(wsix), picked("GPT-5.6 Sol", 0), ctools, wclose] });
      await h.runner.turn(turn({ mode: "work", modelLabel: "GPT-5.6 Sol", chat: "ordinary" }));
      const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
      expect(users.at(-1)).toContain("Leave this chat's model and effort as they are.");
      expect(users.at(-1)).not.toContain("before your selection");
      expect(h.store.seatTurns()[0]!.timings).toMatchObject({ restoreChat: -1 });
      expect(h.store.seatTurns()[0]).toMatchObject({ restored: true });
    });
  });

  // Card w3 (20:55Z, 23 November): in Work the router "Default" passed any button text, so Work's page as found and its
  // judge were the button's text alone; Work was left on GPT-6 Luna at High and judged put back.
  it("reads Work's page as found from the picker where the button names no model but the router, and judges by it", async () => {
    const W5 = { ...CHATGPT, modes: [{ id: "work", label: "Work", via: ["Work"], address: null, tools: [], effort: { label: "Select effort", kind: "effort", values: ["Light", "Medium", "High", "Extra High", "Max"], positions: null, notes: {} }, models: [{ label: "Default", path: [], names: null, openrouter: null, state: null }, { label: "GPT-6 Luna", path: [], names: "GPT-6 Luna", openrouter: null, state: null }] }] } as unknown as SeatCatalog;
    const pick = (checked: string, now: number) => [...click(), ...cjs(C.picked!, pickedRead("chatgpt.com", NAME, { mode: "work", model: checked, effort: now })), ...key("Escape")];
    const wfound = (model: string) => cjs(C.found, { seat: "found", box: true, model, temporary: false, path: "/", replies: 0 });
    const wone = { lines: [...opening(), ...wfound("Light"), ...pick("Default", 0), ...click(), ...wfound("Light"), ...pick("Default", 0), ...click(), ...click(), ...wfound("GPT-6 Luna High")] };
    const wclose = { lines: [...wfound("Light"), ...pick("Default", 0), ...wfound("Light"), ...pick("Default", 0), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
    const h = harness({ site: "chatgpt.com", catalog: W5, check: { ...CHECK, modes: { work: { box: true, send: true, modelButton: true } } }, pasteRefused: true, script: [...cut(wone), ctools, wclose] });
    await h.runner.turn(ask({ site: "chatgpt.com", mode: "work", modelLabel: "GPT-6 Luna", effort: "High", chat: "ordinary" }));
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.at(-1)).toContain('Then, in that new chat, choose so that the model button reads "Default Light": choose the model "Default", then set the effort to "Light" (stop 1 of 5, counted from the left: "Light", "Medium", "High", "Extra High", "Max") as a step of its own');
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ asFoundBy: 1, restoreChat: -1, restoreFirst: 0 });
    expect(h.store.seatTurns()[0]).toMatchObject({ restored: true });
  });

  // Card pk1 (10:03Z, 24 November): Work's picker read Default at Light while its button still read "GPT-6 Luna High";
  // a button naming a sibling took the as-found, and a Work turn would have put Luna at High "back".
  it("takes the open picker for the page as found, the put-back and the judge, whatever model the button names (card pk1)", async () => {
    const W5 = { ...CHATGPT, modes: [{ id: "work", label: "Work", via: ["Work"], address: null, tools: [], effort: { label: "Select effort", kind: "effort", values: ["Light", "Medium", "High", "Extra High", "Max"], positions: null, notes: {} }, models: [{ label: "Default", path: [], names: null, openrouter: null, state: null }, { label: "GPT-6 Luna", path: [], names: "GPT-6 Luna", openrouter: null, state: null }] }] } as unknown as SeatCatalog;
    const pick = (checked: string, now: number) => [...click(), ...cjs(C.picked!, pickedRead("chatgpt.com", NAME, { mode: "work", model: checked, effort: now })), ...key("Escape")];
    const wfound = (model: string) => cjs(C.found, { seat: "found", box: true, model, temporary: false, path: "/", replies: 0 });
    const wone = { lines: [...opening(), ...wfound("GPT-6 Luna High"), ...pick("Default", 0), ...click(), ...wfound("GPT-6 Luna High"), ...pick("Default", 0), ...click(), ...click(), ...wfound("GPT-6 Luna High")] };
    const wclose = { lines: [...wfound("GPT-6 Luna High"), ...pick("Default", 0), ...wfound("GPT-6 Luna High"), ...pick("Default", 0), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
    const h = harness({ site: "chatgpt.com", catalog: W5, check: { ...CHECK, modes: { work: { box: true, send: true, modelButton: true } } }, pasteRefused: true, script: [...cut(wone), ctools, wclose] });
    await h.runner.turn(ask({ site: "chatgpt.com", mode: "work", modelLabel: "GPT-6 Luna", effort: "High", chat: "ordinary" }));
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.at(-1)).toContain('Then, in that new chat, choose so that the model button reads "Default Light"');
    expect(users.at(-1)).not.toContain('reads "GPT-6 Luna High"');
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ asFoundBy: 1 });
    expect(h.store.seatTurns()[0]).toMatchObject({ restored: true });
  });

  // Card w3b: the judge is the picker's reading, whatever the button's text: Work left on GPT-6 Luna at High is not
  // restored though its button reads the same as found.
  it("is not restored where Work's picker afterwards shows anything else than as found, whatever the button reads", async () => {
    const W5 = { ...CHATGPT, modes: [{ id: "work", label: "Work", via: ["Work"], address: null, tools: [], effort: { label: "Select effort", kind: "effort", values: ["Light", "Medium", "High", "Extra High", "Max"], positions: null, notes: {} }, models: [{ label: "Default", path: [], names: null, openrouter: null, state: null }, { label: "GPT-5.6 Luna", path: [], names: "GPT-5.6 Luna", openrouter: null, state: null }] }] } as unknown as SeatCatalog;
    const pick = (checked: string, now: number) => [...click(), ...cjs(C.picked!, pickedRead("chatgpt.com", NAME, { mode: "work", model: checked, effort: now })), ...key("Escape")];
    const wfound = (model: string) => cjs(C.found, { seat: "found", box: true, model, temporary: false, path: "/", replies: 0 });
    const wone = { lines: [...opening(), ...wfound("Light"), ...pick("Default", 0), ...click(), ...wfound("Light"), ...pick("Default", 0), ...click(), ...click(), ...wfound("GPT-5.6 Luna High")] };
    // The button reads "Light" each time; the picker shows Luna at High.
    const wrong = { lines: [...wfound("Light"), ...pick("GPT-5.6 Luna", 2), ...wfound("Light"), ...pick("GPT-5.6 Luna", 2), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
    const again = { lines: [...step("tabs_create_mcp", {}, "Created tab 2."), ...wfound("Light"), ...pick("GPT-5.6 Luna", 2), ...wfound("Light"), ...pick("GPT-5.6 Luna", 2), ...step("tabs_close_mcp", { tabId: 2 }, "Closed tab 2.")] };
    const h = harness({ site: "chatgpt.com", catalog: W5, check: { ...CHECK, modes: { work: { box: true, send: true, modelButton: true } } }, pasteRefused: true, script: [...cut(wone), ctools, wrong, again] });
    await h.runner.turn(ask({ site: "chatgpt.com", mode: "work", modelLabel: "GPT-5.6 Luna", effort: "High", chat: "ordinary" }));
    expect(h.store.seatTurns()[0]).toMatchObject({ restored: false });
    expect(h.restores.at(-1)).toEqual(["chatgpt.com", { found: "Default Light", left: "GPT-5.6 Luna High" }]);
  });

  it("keeps the plain put-back words in a temporary chat, where Chat is the mode it opened in (card d2)", async () => {
    const h = harness({ site: "chatgpt.com", catalog: CHATGPT, pasteRefused: true, script: [...cut(oneP), picked("GPT-6", 0), ctools, closingP] });
    await h.runner.turn(turn());
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.at(-1)).toContain('In this chat the model button read "GPT-6 High" before your selection: choose so that the model button reads "GPT-6 High": choose the model "GPT-6", then set the effort to "High" (stop 3 of 3, counted from the left: "Instant", "Medium", "High") as a step of its own');
    expect(users.at(-1)).not.toContain("First switch the mode back");
  });

  // Card au-c (the audit's Q3): chatgpt.com's named models were measured one line in Chat (turns 215, 216) and are NOT
  // YET MEASURED in Work; only "Default" is recorded with a description (turn 220). Here a named model has one, and it
  // names another model: the model is judged by the item's first line only, as the rule says.
  it("judges a named model by its first line where its picker item's description names another model", async () => {
    const described = (line: string) => ({ lines: [...click(), ...cjs(C.picked!, pickedRead("chatgpt.com", NAME, { mode: "chat", model: line.split("\n")[0]!, description: line.split("\n")[1], effort: 0 })), ...key("Escape"), ...cfound("Instant", true)] });
    const ok = harness({ site: "chatgpt.com", catalog: CHATGPT, pasteRefused: true, script: [...cut(oneP), described("GPT-6\nThinks longer than GPT-5.6 Sol"), ctools, closing] });
    expect(await ok.runner.turn(turn())).toMatchObject({ ok: false, detail: "the pasteboard helper did not set the piece" });
    expect(ok.store.seatTurns()[0]!.by).toMatchObject({ label: "GPT-6 Instant" });
    const wrong = described("GPT-5.6 Sol\nFaster than GPT-6");
    const h = harness({ site: "chatgpt.com", catalog: CHATGPT, script: [...cut(oneP), wrong, { lines: [...click(), ...cfound("High", true)] }, wrong, closing] });
    expect(await h.runner.turn(turn())).toMatchObject({ ok: false, error: "selection_not_shown" });
    expect(h.pasted).toEqual([]);
  });

  // Card au-b (4, audit finding 18): pk1's always enforced: no picker reading is not read, never the button's "Medium".
  // Card ph1 (turn 247, 12:05Z, 24 November): NEW_CHAT_READ's second reading of a page not yet drawn came first, and
  // phase 1 took its readings by place from the start, so the as-found was a found with no picker after it.
  // Card au-f (the review rv1, finding 3): the consumer's label never carries a slider's stop named by its place; the
  // model alone, the effort the request's own (none named here).
  it("answers a turn whose label names the effort by its place with the model alone as the consumer's label", async () => {
    const wide = (now: number) => cjs(C.picked!, pickedRead("chatgpt.com", NAME, { mode: "chat", model: "GPT-6", effort: now, stops: 5 }));
    const reply = "SEAT-OK a1b2c3\nzephyrlantern";
    const one = { lines: [...opening(), ...cfound("High", false), ...wide(2), ...key("Escape"), ...click(), ...cfound("High", true), ...click(), ...click(), ...cfound("Instant", true)] };
    const look = { lines: [...click(), ...wide(1), ...key("Escape"), ...cfound("Instant", true)] };
    const two = { lines: [...cjs(C.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...cjs(C.box, boxOf(TEXT)), ...cfound("Instant", true)] };
    const poll = { lines: [...cjs(C.done, { seat: "done", stop: false, send: true, streaming: null, replies: 1 }), ...cjs(C.replySum, { seat: "reply_sum", len: reply.length, fnv: fnv1a(reply) })] };
    const four = { lines: [...cjs(C.reply(0), { seat: "reply", offset: 0, len: reply.length, part: reply })] };
    const media = { lines: [...cjs(C.mediaCode, { seat: "media", images: 0, downloads: 0 }), ...cfound("Instant", true), ...click(), ...wide(1), ...key("Escape")] };
    const close = { lines: [...cfound("High", false), ...click(), ...wide(2), ...key("Escape"), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
    const h = harness({ site: "chatgpt.com", catalog: CHATGPT, script: [...cut(one), look, ctools, look, two, { lines: [...key("Return")] }, poll, poll, four, media, close] });
    const answer = await h.runner.turn(turn({ effort: undefined }));
    expect(answer.ok ? "ok" : `${answer.error}: ${answer.detail}`).toBe("ok");
    expect(answer).toMatchObject({ ok: true, response: { by: { label: "GPT-6", effort: null } } });
    // Our own record keeps the label as read.
    expect(h.store.seatTurns()[0]!.by).toMatchObject({ label: "GPT-6 stop 2 of 5" });
  });

  // Card ph2 (the review rv1, part 2): phase 1's readings paired by what they show. A reading of a page not yet drawn
  // (model null) can come first, in the middle (the temporary chat reloads the page) or last; each is dropped and counted.
  it("pairs phase 1's readings by what they show, a blank reading first, in the middle or last dropped (card ph2)", async () => {
    const blank = (temporary: boolean) => cjs(C.found, { seat: "found", box: true, model: null, temporary, path: "/", replies: 0 });
    const L = oneP.lines;
    const head = opening().length;
    const i6 = L.findIndex((l, k) => k > head + 3 && l.includes('"temporary\\":true'));
    const i7 = L.length - cfound("Instant", true).length;
    const cases: [string, string[]][] = [
      ["first", [...L.slice(0, head), ...blank(false), ...L.slice(head)]],
      ["middle", [...L.slice(0, i6 - 1), ...blank(true), ...L.slice(i6 - 1)]],
      ["last", [...L.slice(0, i7), ...blank(true), ...L.slice(i7)]],
    ];
    for (const [where, lines] of cases) {
      const h = harness({ site: "chatgpt.com", catalog: CHATGPT, pasteRefused: true, script: [...cut({ lines }), picked("GPT-6", 0), ctools, closingP] });
      await h.runner.turn(turn());
      await idle(h.runner);
      const record = h.store.seatTurns()[0]!;
      const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
      // The as-found is the new chat's own reading, by its picker; put back and judged by it, so nothing is owed.
      expect([where, record.timings]).toMatchObject([where, { phase1Found: 4, phase1Blank: 1, phase1Fit: 1, asFoundBy: 1, restoreTemp: 1 }]);
      expect([where, record.restored]).toEqual([where, true]);
      expect([where, users.some((u) => u.includes("turn it on with the control"))]).toEqual([where, false]);
      expect([where, h.store.seatRestoreOwed("chatgpt.com")]).toEqual([where, null]);
      expect([where, (h.restores as [string, unknown][]).filter(([, left]) => left !== null)]).toEqual([where, []]);
    }
  });

  // Card ph2: a drawn page read twice (the selection once more): by place from the end the as-found would be the
  // temporary chat's reading; by shape it is the new chat's, the last with the temporary chat off.
  it("takes the as-found by its shape where a drawn page is read twice at the end (card ph2)", async () => {
    const twice = { lines: [...oneP.lines, ...cfound("Instant", true)] };
    const h = harness({ site: "chatgpt.com", catalog: CHATGPT, pasteRefused: true, script: [...cut(twice), picked("GPT-6", 0), ctools, closingP] });
    await h.runner.turn(turn());
    await idle(h.runner);
    const record = h.store.seatTurns()[0]!;
    expect(record.timings).toMatchObject({ phase1Found: 4, phase1Blank: 0, phase1Fit: 1, asFoundBy: 1, restoreTemp: 1 });
    expect(record.restored).toBe(true);
    expect(h.said().filter((m) => m.type === "user").some((u) => u.message!.content.includes("turn it on with the control"))).toBe(false);
  });

  // Card ph2: the two-readings case reads one page for the turn's chat and the selection; the selection's label is never
  // taken for the turn's chat as found.
  it("never takes the selection's label for the turn's chat where phase 1 read twice", async () => {
    const short = { lines: [...opening(), ...cfound("High", false), ...pkr("GPT-6", 2), ...click(), ...click(), ...click(), ...cfound("Instant", true), ...pkr("GPT-6", 0)] };
    const again = { lines: [...cfound("Instant", true), ...pkr("GPT-6", 0)] };
    const h = harness({ site: "chatgpt.com", catalog: CHATGPT, pasteRefused: true, script: [...cut(short), again, picked("GPT-6", 0), ctools, closingP] });
    await h.runner.turn(turn());
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    // The reading once more is told to read the picker too, on a site whose picker is the reading.
    expect(users.find((u) => u.startsWith("Run this code once now:"))).toContain(`Run this code once now: ${C.found} Then open `);
    const close = users.find((u) => u.startsWith("Now put the page back")) ?? "";
    expect(close).not.toContain('read "GPT-6 Instant" before your selection');
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ phase1Found: 2, phase1Again: 1, phase1Fit: 1, asFoundBy: 1 });
  });


  it("takes phase 1's readings from the end, so a leading reading of a page not yet drawn shifts nothing (card ph1)", async () => {
    const blank = cjs(C.found, { seat: "found", box: true, model: null, temporary: false, path: "/", replies: 0 });
    const head = opening().length;
    const retried = { lines: [...oneP.lines.slice(0, head), ...blank, ...oneP.lines.slice(head)] };
    const h = harness({ site: "chatgpt.com", catalog: CHATGPT, pasteRefused: true, script: [...cut(retried), picked("GPT-6", 0), ctools, closingP] });
    await h.runner.turn(turn());
    await idle(h.runner);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ phase1Found: 4, phase1Picked: 2, asFoundBy: 1 });
    expect(h.store.seatTurns()[0]).toMatchObject({ restored: true });
  });

  // Card ph2 (turn 247: the as-found unread, GPT-6 chosen, nothing put back and no row): on an `always` site nothing is
  // selected until our code has the page as found from its picker; read once more, else failed, nothing changed.
  it("selects nothing on chatgpt.com until the page as found is read in its picker; twice unread, failed and retried afresh (card ph2)", async () => {
    const unread = { lines: [...opening(), ...cfound("High", false)] };
    const again = { lines: [...cfound("High", false)] };
    const closeTab = { lines: [...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
    const h = harness({ site: "chatgpt.com", catalog: CHATGPT, script: [unread, again, closeTab] });
    const answer = await h.runner.turn(turn());
    await idle(h.runner);
    expect(answer).toMatchObject({ ok: false, error: "failed" });
    expect(answer.ok ? "" : answer.detail).toBe("chatgpt.com's page as found was not read in its picker, twice; nothing was selected, typed or sent");
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.some((u) => u.includes("this selection, choosing each"))).toBe(false);
    expect(users.some((u) => u.startsWith("Now put the page back"))).toBe(false);
    // Once more in a fresh session, as any failure with nothing sent before anything was read.
    expect(users.filter((u) => u.startsWith("Choose nothing. Now run this code"))).toHaveLength(2);
    expect(h.events.filter((e) => e.type === "seat.retried")).toHaveLength(1);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ asFoundAgain: 2 });
    // Nothing changed: no row, no debt, nothing to put back.
    expect(h.restores).toEqual([]);
    expect(h.store.seatRestoreOwed("chatgpt.com")).toBeFalsy();
  });

  it("reads the page as found once more where its picker gave nothing, then goes on to the selection (card ph2)", async () => {
    const unread = { lines: [...opening(), ...cfound("High", false)] };
    const again = { lines: [...cfound("High", false), ...pkr("GPT-6", 2)] };
    const h = harness({ site: "chatgpt.com", catalog: CHATGPT, pasteRefused: true, script: [unread, again, cut(oneP)[1]!, picked("GPT-6", 0), ctools, closingP] });
    expect(await h.runner.turn(turn())).toMatchObject({ ok: false, detail: "the pasteboard helper did not set the piece" });
    await idle(h.runner);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ asFoundAgain: 1, asFoundBy: 1 });
    expect(h.store.seatTurns()[0]).toMatchObject({ restored: true });
  });

  it("keeps the as-found read before the selection, whatever the selection's message reads first (card ph2)", async () => {
    // A stray reading in the selection's message, of a page already in its temporary chat: never the page as found.
    const blank = cjs(C.found, { seat: "found", box: true, model: null, temporary: true, path: "/", replies: 0 });
    const [first, second] = cut(oneP);
    const h = harness({ site: "chatgpt.com", catalog: CHATGPT, pasteRefused: true, script: [first!, { lines: [...blank, ...second!.lines] }, picked("GPT-6", 0), ctools, closingP] });
    await h.runner.turn(turn());
    await idle(h.runner);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ phase1Found: 4, asFoundBy: 1, restoreTemp: 1 });
    expect(h.store.seatTurns()[0]).toMatchObject({ restored: true });
  });

  // Card st2f (worker three's rv7d (4); Chat's own lines read at 16:47Z, "Instant, 1 of 3." …): a slider's own line
  // confirms the effort beside the place, so a kept prior with shifted names cannot set and confirm a wrong stop.
  describe("a slider's own line confirms the effort (card st2f)", () => {
    const lineLook = (line: string | null) => ({ lines: [...click(), ...cjs(C.picked!, { seat: "picked", checked: ["GPT-6"], items: [], slider: { now: 0, max: 2 }, line }), ...key("Escape"), ...cfound("Instant", true)] });
    it("confirms where the line names the effort, and where no line was read", async () => {
      for (const [line, count] of [["Instant, 1 of 3.", 1], [null, undefined]] as const) {
        const h = harness({ site: "chatgpt.com", catalog: CHATGPT, pasteRefused: true, script: [...cut(oneP), lineLook(line), ctools, closingP] });
        expect(await h.runner.turn(turn())).toMatchObject({ ok: false, detail: "the pasteboard helper did not set the piece" });
        await idle(h.runner);
        if (count === undefined) expect(h.store.seatTurns()[0]!.timings).not.toHaveProperty("effortLine");
        else expect(h.store.seatTurns()[0]!.timings).toMatchObject({ effortLine: count });
      }
    });
    it("refuses the selection where the line names another effort at the same place, nothing typed", async () => {
      // A kept prior whose names have shifted: the place reads "Instant", the page's own line another word.
      const shifted = lineLook("Thinking, 1 of 3.");
      const h = harness({ site: "chatgpt.com", catalog: CHATGPT, script: [...cut(oneP), shifted, { lines: [...click(), ...cfound("Instant", true)] }, shifted, closingP] });
      expect(await h.runner.turn(turn())).toMatchObject({ ok: false, error: "selection_not_shown" });
      expect(h.pasted).toEqual([]);
    });
  });

  it("tries once more when the picker shows another model or effort, then refuses", async () => {
    const h = harness({ site: "chatgpt.com", catalog: CHATGPT, script: [...cut(oneP), picked("GPT-6", 2), { lines: [...click(), ...cfound("High", true)] }, picked("GPT-6", 2), closingP] });
    // What the open picker showed, in the runner's words (card s1): the model named, the effort another stop.
    expect(await h.runner.turn(turn())).toMatchObject({ ok: false, error: "selection_not_shown", detail: "the model button does not show the selection (GPT-6 Instant); the open picker's checked item named the model, its slider at 2 of 2 (High)" });
    expect(h.events.filter((e) => e.type === "seat.retried")).toHaveLength(1);
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    // Two looks in the picker a session, and the session once more afresh (card F3 widened, plan 404dfef).
    expect(users.filter((c) => c.startsWith("Open the model picker"))).toHaveLength(4);
    expect(users.filter((c) => c.startsWith('The model button shows "GPT-6 High"'))).toHaveLength(2);
  });

  it("judges the picker: a checked item naming the model, the slider's stop by the mode's values, else a checked item's word", () => {
    const values = ["Instant", "Medium", "High"];
    expect(pickedShows({ checked: ["GPT-6"], items: ["Instant"], slider: { now: 0, max: 2 } }, "GPT-6", "GPT-6", "Instant", values)).toBe(true);
    expect(pickedShows({ checked: ["GPT-6"], items: ["High"], slider: { now: 2, max: 2 } }, "GPT-6", "GPT-6", "Instant", values)).toBe(false);
    expect(pickedShows({ checked: ["GPT-5.6 Sol"], items: [], slider: { now: 0, max: 2 } }, "GPT-6", "GPT-6", "Instant", values)).toBe(false);
    // Card au-a: a slider of five stops against three values names its stop by place, and an unchecked item confirms nothing.
    expect(pickedShows({ checked: ["GPT-6"], items: ["Medium", "Power"], slider: { now: 1, max: 4 } }, "GPT-6", "GPT-6", "Medium", values)).toBe(false);
    expect(pickedLabel({ checked: ["GPT-6"], items: ["Medium", "Power"], slider: { now: 1, max: 4 } }, values)).toBe("GPT-6 stop 2 of 5");
    expect(pickedShows({ checked: ["GPT-6"], items: [], slider: null }, "GPT-6", "GPT-6", null, null)).toBe(true);
    expect(pickedLabel({ checked: ["GPT-6"], items: [], slider: { now: 1, max: 2 } }, values)).toBe("GPT-6 Medium");
    expect(pickedLabel({ checked: [], items: [], slider: null }, values)).toBeNull();
  });

  // Card lb1 (24 November, turn 253: every Chat turn's as-found unread, then failed by ph2). A new chat on chatgpt.com
  // opens in Work; its picker ("Default", five stops) was labelled against Chat's models and named nothing. A picker
  // reading is labelled against the catalog mode the page's own switch names (`sw`), else the selection's, else by trial.
  describe("a picker reading labelled in the mode its page shows (card lb1)", () => {
    const WORKMODE = { id: "work", label: "Work", via: ["Work"], address: null, tools: [], effort: { label: "Select effort", kind: "effort", values: ["Light", "Medium", "High", "Extra High", "Max"], positions: null, notes: {} }, models: [
      { label: "Default", path: [], names: null, openrouter: null, state: null },
      { label: "GPT-6 Luna", path: [], names: "GPT-6 Luna", openrouter: null, state: null },
      { label: "GPT-5.6 Sol", path: [], names: "GPT-5.6 Sol", openrouter: null, state: null },
    ] };
    const BOTH = { ...CHATGPT, modes: [CHATGPT.modes[0]!, WORKMODE] } as unknown as SeatCatalog;
    const sf = (model: string, temporary: boolean, sw?: string[]) => cjs(C.found, { seat: "found", box: true, model, temporary, path: "/", replies: 0, ...(sw ? { sw } : {}) });
    const pk = (mode: "chat" | "work", checked: string, now: number) => [...click(), ...cjs(C.picked!, pickedRead("chatgpt.com", NAME, { mode, model: checked, effort: now })), ...key("Escape")];
    // The page as found: Work, as a new chat opens there; Default at its first stop.
    const asFound = (sw?: string[]) => ({ lines: [...opening(), ...sf("GPT-6 Luna High", false, sw), ...pk("work", "Default", 0)] });
    const chatRest = { lines: [...click(), ...sf("Medium", true, ["Chat", "Temporary"]), ...pk("chat", "GPT-6", 1), ...click(), ...click(), ...sf("Instant", true, ["Chat", "Temporary"])] };
    const close = (after: string, sw?: string[]) => ({ lines: [...sf("Instant", true, ["Chat", "Temporary"]), ...pk("chat", "GPT-6", 1), ...sf("GPT-6 Luna High", false, sw), ...pk("work", after, 0), ...sf("GPT-6 Luna High", false, sw), ...pk("work", after, 0), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] });
    const users = (h: { said: () => { type: string; message?: { content: string } }[] }) => h.said().filter((m) => m.type === "user").map((m) => m.message!.content);

    it("reads a Chat turn's page as found in Work's catalog where its switch shows Work, and judges and words the close there", async () => {
      const h = harness({ site: "chatgpt.com", catalog: BOTH, pasteRefused: true, script: [asFound(["Work"]), chatRest, picked("GPT-6", 0), ctools, close("Default", ["Work"])] });
      expect(await h.runner.turn(turn())).toMatchObject({ ok: false, detail: "the pasteboard helper did not set the piece" });
      await idle(h.runner);
      expect(h.store.seatTurns()[0]!.timings).toMatchObject({ asFoundBy: 1, labelledBy: 1, labelledByClose: 1, restoreTry: 1 });
      expect(h.store.seatTurns()[0]).toMatchObject({ restored: true });
      expect(h.restores.every((r) => (r as unknown[])[1] === null)).toBe(true);
      const closing = users(h).filter((u) => u.startsWith("Now put the page back")).at(-1)!;
      // The new chat set back to the as-found in Work, by Work's own stops; the turn's chat in Chat, by Chat's.
      expect(closing).toContain('Then, in that new chat, if its mode switch shows "Work", choose so that the model button reads "Default Light" with the mode switch on "Work" (in Work, never in another mode): choose the model "Default", then set the effort to "Light" (stop 1 of 5, counted from the left: "Light", "Medium", "High", "Extra High", "Max")');
      expect(closing).toContain('In this chat the model button read "GPT-6 Medium" before your selection: choose so that the model button reads "GPT-6 Medium": choose the model "GPT-6", then set the effort to "Medium" (stop 2 of 3');
      expect(closing).not.toContain('"Default Light": choose the model "Default", then set the effort to "Light" (stop 1 of 3');
    });

    // Card wk1b: an unread close owes the as-found where the turn chose otherwise, with the mode it was read in.
    it("owes Work's as-found with its mode where the close could not read the new chat", async () => {
      const unread = { lines: [...sf("Instant", true, ["Chat", "Temporary"]), ...pk("chat", "GPT-6", 1), ...cjs(C.found, { seat: "found", box: false, model: null, temporary: false, path: "/", replies: 0 }), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
      const h = harness({ site: "chatgpt.com", catalog: BOTH, pasteRefused: true, script: [asFound(["Work"]), chatRest, picked("GPT-6", 0), ctools, unread] });
      await h.runner.turn(turn());
      await idle(h.runner);
      expect(h.store.seatTurns()[0]).toMatchObject({ restored: null });
      expect(h.store.seatRestoreOwed("chatgpt.com")).toMatchObject({ found: "Default Light", mode: "work" });
    });

    it("is not restored where the new chat's Work picker shows another model than as found", async () => {
      const again = { lines: [...step("tabs_create_mcp", {}, "Created tab 2."), ...sf("GPT-6 Luna High", false, ["Work"]), ...pk("work", "GPT-5.6 Sol", 0), ...sf("GPT-6 Luna High", false, ["Work"]), ...pk("work", "GPT-5.6 Sol", 0), ...step("tabs_close_mcp", { tabId: 2 }, "Closed tab 2.")] };
      const h = harness({ site: "chatgpt.com", catalog: BOTH, pasteRefused: true, script: [asFound(["Work"]), chatRest, picked("GPT-6", 0), ctools, close("GPT-5.6 Sol", ["Work"]), again] });
      await h.runner.turn(turn());
      await idle(h.runner);
      expect(h.store.seatTurns()[0]).toMatchObject({ restored: false });
      // "GPT-5.6 Sol" is in both modes: read on Work's page, it is Work's, at Work's first stop.
      expect(h.restores.at(-1)).toEqual(["chatgpt.com", { found: "Default Light", left: "GPT-5.6 Sol Light" }]);
      expect(h.store.seatRestoreOwed("chatgpt.com")).toMatchObject({ found: "Default Light" });
    });

    it("reads a Work turn's page in Work's catalog, the close's words naming no other mode", async () => {
      const workRest = { lines: [...sf("GPT-6 Luna High", false, ["Work"]), ...pk("work", "Default", 0), ...click(), ...click(), ...sf("GPT-6 Luna High", false, ["Work"])] };
      const wclose = { lines: [...sf("GPT-6 Luna High", false, ["Work"]), ...pk("work", "Default", 0), ...sf("GPT-6 Luna High", false, ["Work"]), ...pk("work", "Default", 0), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
      const h = harness({ site: "chatgpt.com", catalog: BOTH, check: { ...CHECK, modes: { work: { box: true, send: true, modelButton: true } } }, pasteRefused: true, script: [asFound(["Work"]), workRest, ctools, wclose] });
      expect(await h.runner.turn(ask({ site: "chatgpt.com", mode: "work", modelLabel: "GPT-6 Luna", effort: "High", chat: "ordinary" }))).toMatchObject({ ok: false, detail: "the pasteboard helper did not set the piece" });
      await idle(h.runner);
      expect(h.store.seatTurns()[0]!.timings).toMatchObject({ asFoundBy: 1, labelledBy: 1 });
      expect(h.store.seatTurns()[0]).toMatchObject({ restored: true });
      const closing = users(h).filter((u) => u.startsWith("Now put the page back")).at(-1)!;
      expect(closing).toContain('choose so that the model button reads "Default Light": choose the model "Default", then set the effort to "Light" (stop 1 of 5');
      expect(closing).not.toContain("never in another mode");
    });

    it("where the page's switch was not read, takes the selection's mode, then another by trial, and counts which", async () => {
      // A Work page with no switch read on a Chat turn: Chat's models name nothing, Work's by trial name "Default".
      const trial = harness({ site: "chatgpt.com", catalog: BOTH, pasteRefused: true, script: [asFound(), chatRest, picked("GPT-6", 0), ctools, close("Default")] });
      await trial.runner.turn(turn());
      await idle(trial.runner);
      expect(trial.store.seatTurns()[0]!.timings).toMatchObject({ asFoundBy: 1, labelledBy: 2, labelledByClose: 2 });
      expect(trial.store.seatTurns()[0]).toMatchObject({ restored: true });
      // A Chat page with no switch read: the selection's own mode.
      const own = harness({ site: "chatgpt.com", catalog: BOTH, pasteRefused: true, script: [...cut(oneP), picked("GPT-6", 0), ctools, closingP] });
      await own.runner.turn(turn());
      await idle(own.runner);
      expect(own.store.seatTurns()[0]!.timings).toMatchObject({ asFoundBy: 1, labelledBy: 0 });
      expect(own.store.seatTurns()[0]).toMatchObject({ restored: true });
    });

    // Card st2 (st1's measure): Work's slider is a ladder under "Default", each stop a model and an effort, its own line
    // naming the effort alone ("Light, 2 of 5."). A stop is named by its place and that line, confirmed by our code's
    // reading of the line and of the closed button, and `by.label` is the button's words.
    describe("a ladder stop named by its place and the page's own words (card st2)", () => {
      const STOPS = ["GPT-6 Luna High", "GPT-6.2 Sol Light", "GPT-6.2 Sol Medium", "GPT-6.2 Astra Light", "GPT-6.2 Astra Medium"];
      const LINES = ["High, 1 of 5.", "Light, 2 of 5.", "Medium, 3 of 5.", "Light, 4 of 5.", "Medium, 5 of 5."];
      const LADDER = { ...WORKMODE, effort: { label: "Power", kind: "ladder", values: STOPS, positions: null, notes: Object.fromEntries(STOPS.map((s, i) => [s, LINES[i]])) }, models: [...WORKMODE.models, { label: "GPT-6.2 Sol", path: [], names: "GPT-6.2 Sol", openrouter: null, state: null }, { label: "GPT-6.2 Astra", path: [], names: "GPT-6.2 Astra", openrouter: null, state: null }] };
      const L = { ...CHATGPT, modes: [CHATGPT.modes[0]!, LADDER] } as unknown as SeatCatalog;
      const W = { ...CHECK, modes: { work: { box: true, send: true, modelButton: true } } };
      const wAsFound = { lines: [...opening(), ...sf("GPT-6 Luna High", false, ["Work"]), ...pk("work", "Default", 0)] };
      const wRest = (after: string) => ({ lines: [...sf("GPT-6 Luna High", false, ["Work"]), ...pk("work", "Default", 0), ...click(), ...click(), ...sf(after, false, ["Work"])] });
      const look = (after: string) => ({ lines: [...pk("work", "Default", 4), ...sf(after, false, ["Work"])] });
      const wClose = { lines: [...sf("GPT-6 Luna High", false, ["Work"]), ...pk("work", "Default", 0), ...sf("GPT-6 Luna High", false, ["Work"]), ...pk("work", "Default", 0), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
      const stopAsk = () => ask({ site: "chatgpt.com", mode: "work", modelLabel: "Default", effort: "GPT-6.2 Astra Medium", chat: "ordinary" });

      it("sets the stop by its place and own line, confirms it by the closed button, and names it by the button's words", async () => {
        const h = harness({ site: "chatgpt.com", catalog: L, check: W, pasteRefused: true, script: [wAsFound, wRest("GPT-6.2 Astra Medium"), look("GPT-6.2 Astra Medium"), ctools, wClose] });
        expect(await h.runner.turn(stopAsk())).toMatchObject({ ok: false, detail: "the pasteboard helper did not set the piece" });
        await idle(h.runner);
        const said = users(h);
        expect(said[1]).toContain('then set the effort control to the slider\'s stop 5 of 5, counted from the left, the one whose own line reads "Medium, 5 of 5." (with the menu closed, the model button then reads "GPT-6.2 Astra Medium")');
        expect(h.store.seatTurns()[0]!.by).toMatchObject({ effort: "GPT-6.2 Astra Medium", label: "GPT-6.2 Astra Medium" });
        // Card st2b: the new chat's first read (stop 1) is not the turn's stop (5): judged by the stop, never passed by the router.
        expect(h.store.seatTurns()[0]!.timings).toMatchObject({ ladderButton: 1, restoreFirst: 0 });
        // The page as found (stop 1, "GPT-6 Luna High") put back by its place and its own line, never "Light".
        const closing = said.find((u) => u.startsWith("Now put the page back"))!;
        expect(closing).toContain('choose the model "Default", then set the effort to the slider\'s stop 1 of 5, counted from the left, the one whose own line reads "High, 1 of 5."');
        expect(h.store.seatTurns()[0]).toMatchObject({ restored: true });
      });

      // Card G1b (the first G1 reading, 17 December): the closed button shows "6.2 Sol Medium" for the picker's "GPT-6.2 Sol", and "Instant" for
      // the first stop; the turn's shut-button check takes the same names as the reading's (`buttonStop`, `ladderName`).
      describe("the stops of the first G1 reading (card G1b)", () => {
        const G = ["Instant", "6.2 Sol Medium", "6.2 Sol High", "6.3 Astra Light", "6.3 Astra Medium"];
        const GL = ["Instant, 1 of 5.", "Medium, 2 of 5.", "High, 3 of 5.", "Light, 4 of 5.", "Medium, 5 of 5."];
        const GL_MODE = { ...LADDER, effort: { ...LADDER.effort, values: G, notes: Object.fromEntries(G.map((x, i) => [x, GL[i]])) }, models: [...WORKMODE.models, { label: "GPT-6.2 Sol", path: [], names: "GPT-6.2 Sol", openrouter: null, state: null }, { label: "GPT-6.3 Astra", path: [], names: "GPT-6.3 Astra", openrouter: null, state: null }] };
        const GC = { ...CHATGPT, modes: [CHATGPT.modes[0]!, GL_MODE] } as unknown as SeatCatalog;
        const gFound = { lines: [...opening(), ...sf("Instant", false, ["Work"]), ...pk("work", "Default", 0)] };
        const gRest = (after: string) => ({ lines: [...sf("Instant", false, ["Work"]), ...pk("work", "Default", 0), ...click(), ...click(), ...sf(after, false, ["Work"])] });
        const gClose = { lines: [...sf("Instant", false, ["Work"]), ...pk("work", "Default", 0), ...sf("Instant", false, ["Work"]), ...pk("work", "Default", 0), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
        it("confirms a stop whose button shows the model without its GPT-, named by the button's words", async () => {
          const h = harness({ site: "chatgpt.com", catalog: GC, check: W, pasteRefused: true, script: [gFound, gRest("6.3 Astra Medium"), look("6.3 Astra Medium"), ctools, gClose] });
          expect(await h.runner.turn(ask({ site: "chatgpt.com", mode: "work", modelLabel: "Default", effort: "6.3 Astra Medium", chat: "ordinary" }))).toMatchObject({ ok: false, detail: "the pasteboard helper did not set the piece" });
          await idle(h.runner);
          expect(h.store.seatTurns()[0]!.by).toMatchObject({ effort: "6.3 Astra Medium", label: "6.3 Astra Medium" });
          expect(h.store.seatTurns()[0]!.timings).toMatchObject({ ladderButton: 1 });
        });
        it("confirms the first stop, an effort word alone, and refuses that word at any other stop", async () => {
          const first = harness({ site: "chatgpt.com", catalog: GC, check: W, pasteRefused: true, script: [{ lines: [...opening(), ...sf("6.3 Astra Medium", false, ["Work"]), ...pk("work", "Default", 4)] }, gRest("Instant"), look("Instant"), ctools, gClose] });
          await first.runner.turn(ask({ site: "chatgpt.com", mode: "work", modelLabel: "Default", effort: "Instant", chat: "ordinary" }));
          await idle(first.runner);
          expect(first.store.seatTurns()[0]!.timings).toMatchObject({ ladderButton: 1 });
          // The button reading "Instant" where stop 2 was asked is no stop of that place: refused (`ladderButton` 0).
          const at2 = (after: string) => ({ lines: [...pk("work", "Default", 1), ...sf(after, false, ["Work"])] });
          const other = harness({ site: "chatgpt.com", catalog: GC, check: W, pasteRefused: true, script: [gFound, gRest("Instant"), at2("Instant"), ctools, gClose] });
          await other.runner.turn(ask({ site: "chatgpt.com", mode: "work", modelLabel: "Default", effort: "6.2 Sol Medium", chat: "ordinary" }));
          await idle(other.runner);
          expect(other.store.seatTurns()[0]!.timings).toMatchObject({ ladderButton: 0 });
        });
      });

      // Card SE1b (the manager's ruling, 23 December; turns 391 to 410, the daily test): the page's slider has 3 stops where the catalog's ladder has 5, so the stop is
      // named by its place and, there, shown only by the picker's own line: "<effort>, N of M." naming the requested effort whole, N its place, M its stops.
      describe("a slider of fewer stops than the ladder, shown by the picker's own line (card SE1b)", () => {
        const G = ["Instant", "6.2 Sol Medium", "6.2 Sol High", "6.3 Astra Light", "6.3 Astra Medium"];
        const GL_MODE = { ...LADDER, effort: { ...LADDER.effort, values: G, notes: Object.fromEntries(G.map((x, i) => [x, `${x.split(" ").at(-1)}, ${i + 1} of 5.`])) }, models: LADDER.models };
        const GC = { ...CHATGPT, modes: [CHATGPT.modes[0]!, GL_MODE] } as unknown as SeatCatalog;
        const gFound = { lines: [...opening(), ...sf("6.3 Astra Medium", false, ["Work"]), ...pk("work", "Default", 4)] };
        const gRest = { lines: [...sf("6.3 Astra Medium", false, ["Work"]), ...pk("work", "Default", 4), ...click(), ...click(), ...sf("Instant", false, ["Work"])] };
        const gClose = { lines: [...sf("Instant", false, ["Work"]), ...pk("work", "Default", 0), ...sf("Instant", false, ["Work"]), ...pk("work", "Default", 0), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
        const three = (line: string | undefined, now = 0) => ({ lines: [...click(), ...cjs(C.picked!, pickedRead("chatgpt.com", NAME, { mode: "work", model: "Default", effort: now, stops: 3, ...(line ? { line } : {}) })), ...key("Escape"), ...sf("Instant", false, ["Work"])] });
        const instant = () => ask({ site: "chatgpt.com", mode: "work", modelLabel: "Default", effort: "Instant", chat: "ordinary" });
        it("confirms the stop where the line names the effort, its place and the slider's stops, and counts it", async () => {
          const h = harness({ site: "chatgpt.com", catalog: GC, check: W, pasteRefused: true, script: [gFound, gRest, three("Instant, 1 of 3."), ctools, gClose] });
          expect(await h.runner.turn(instant())).toMatchObject({ ok: false, detail: "the pasteboard helper did not set the piece" });
          await idle(h.runner);
          expect(h.store.seatTurns()[0]!.timings).toMatchObject({ ladderLine: 2, ladderButton: 1, pkStops: 3, pkValues: 5, pkLine: 1, pkLineN: 1, pkLineM: 3 });
        });
        it("refuses it, nothing sent, where the line is missing, names another effort, or says another place or count", async () => {
          for (const line of [undefined, "High, 1 of 3.", "Instant, 2 of 3.", "Instant, 1 of 5.", "Instant, 1 of 3 and more", "Instant"]) {
            const h = harness({ site: "chatgpt.com", catalog: GC, check: W, script: [gFound, gRest, three(line), { lines: [...click(), ...sf("Instant", false, ["Work"])] }, three(line), gClose] });
            const answer = await h.runner.turn(instant());
            expect(answer, String(line)).toMatchObject({ ok: false, error: "selection_not_shown" });
            expect(h.pasted, String(line)).toEqual([]);
          }
        });
        it("refuses it where the checked item names another model, the line right", async () => {
          const other = { lines: [...click(), ...cjs(C.picked!, pickedRead("chatgpt.com", NAME, { mode: "work", model: "GPT-6 Luna", effort: 0, stops: 3, line: "Instant, 1 of 3." })), ...key("Escape"), ...sf("Instant", false, ["Work"])] };
          const h = harness({ site: "chatgpt.com", catalog: GC, check: W, script: [gFound, gRest, other, { lines: [...click(), ...sf("Instant", false, ["Work"])] }, other, gClose] });
          expect(await h.runner.turn(instant())).toMatchObject({ ok: false, error: "selection_not_shown" });
          expect(h.pasted).toEqual([]);
        });
      });

      // Card st2i: the closed button's third line ("None", 24 November) is no part of the stop's name, by the reading's rule.
      it("confirms the stop where the closed button shows a line after its effort, and names it without that line", async () => {
        // Card st2j: by the reading's rule, the longest model prefix and one effort word ("Medium Extended" is not one).
        const h = harness({ site: "chatgpt.com", catalog: L, check: W, pasteRefused: true, script: [wAsFound, wRest("GPT-6.2 Astra Medium Extended"), look("GPT-6.2 Astra Medium Extended"), ctools, wClose] });
        expect(await h.runner.turn(stopAsk())).toMatchObject({ ok: false, detail: "the pasteboard helper did not set the piece" });
        await idle(h.runner);
        expect(h.store.seatTurns()[0]!.by).toMatchObject({ effort: "GPT-6.2 Astra Medium", label: "GPT-6.2 Astra Medium" });
        expect(h.store.seatTurns()[0]!.timings).toMatchObject({ ladderButton: 1 });
      });

      // Card st2k (worker one's measure, 17:49Z): `vis` took the model's node alone ("GPT-6.2 Astra"); the button's
      // innerText lines are model | effort | "None", then the whole effort list hidden. The stop is read from the lines.
      const real = (vis: string, lines: string[]) => cjs(C.found, { seat: "found", box: true, model: vis, temporary: false, path: "/", replies: 0, sw: ["Work"], btn: lines.slice(0, 3) });
      const HIDDEN = ["Minimal", "Light", "Medium", "High", "Extra High", "Max", "Ultra", "Persistent"];
      it("confirms the stop on the real button: the model alone visible, its lines model, effort, None and the hidden list", async () => {
        const lines = ["GPT-6.2 Astra", "Medium", "None", ...HIDDEN];
        const rest = { lines: [...sf("GPT-6 Luna High", false, ["Work"]), ...pk("work", "Default", 0), ...click(), ...click(), ...real("GPT-6.2 Astra", lines)] };
        const shut = { lines: [...pk("work", "Default", 4), ...real("GPT-6.2 Astra", lines)] };
        const h = harness({ site: "chatgpt.com", catalog: L, check: W, pasteRefused: true, script: [wAsFound, rest, shut, ctools, wClose] });
        expect(await h.runner.turn(stopAsk())).toMatchObject({ ok: false, detail: "the pasteboard helper did not set the piece" });
        await idle(h.runner);
        expect(h.store.seatTurns()[0]!.by).toMatchObject({ effort: "GPT-6.2 Astra Medium", label: "GPT-6.2 Astra Medium" });
        expect(h.store.seatTurns()[0]!.timings).toMatchObject({ ladderButton: 1 });
      });

      // Card st2l (worker three's rv9): a button read that names no stop is a refusal (`ladderButton` 0, never -1), its
      // lines said; and the hidden list's signature (line 2 "Minimal", line 3 another effort word) is no stop.
      it("refuses a button read naming no stop, and the hidden list's signature, each saying its lines", async () => {
        // Card q1d: "Extra" on line 2 and "High" on line 3 is no stop either: the effort is line 2's alone.
        for (const lines of [["GPT-6.2 Astra", "None", "Minimal"], ["GPT-6.2 Astra", "Minimal", "Light"], ["GPT-6.2 Astra", "Extra", "High"]]) {
          const rest = { lines: [...sf("GPT-6 Luna High", false, ["Work"]), ...pk("work", "Default", 0), ...click(), ...click(), ...real("GPT-6.2 Astra", lines)] };
          const shut = { lines: [...pk("work", "Default", 4), ...real("GPT-6.2 Astra", lines)] };
          const h = harness({ site: "chatgpt.com", catalog: L, check: W, script: [wAsFound, rest, shut, { lines: [...click(), ...real("GPT-6.2 Astra", lines)] }, shut, wClose] });
          const answer = await h.runner.turn(stopAsk());
          expect(answer).toMatchObject({ ok: false, error: "selection_not_shown" });
          expect(answer.ok ? "" : answer.detail).toContain(`; the closed model button read "${lines.join("|")}"`);
          expect(h.store.seatTurns()[0]!.timings).toMatchObject({ ladderButton: 0 });
          expect(h.pasted).toEqual([]);
        }
      });

      it("says what the closed button read where it names another stop, bounded as the reading's lines are", async () => {
        const lines = ["GPT-6.2 Astra", "Light", "None", ...HIDDEN];
        const rest = { lines: [...sf("GPT-6 Luna High", false, ["Work"]), ...pk("work", "Default", 0), ...click(), ...click(), ...real("GPT-6.2 Astra", lines)] };
        const shut = { lines: [...pk("work", "Default", 4), ...real("GPT-6.2 Astra", lines)] };
        const h = harness({ site: "chatgpt.com", catalog: L, check: W, script: [wAsFound, rest, shut, { lines: [...click(), ...real("GPT-6.2 Astra", lines)] }, shut, wClose] });
        const answer = await h.runner.turn(stopAsk());
        expect(answer).toMatchObject({ ok: false, error: "selection_not_shown" });
        expect(answer.ok ? "" : answer.detail).toContain('; the closed model button read "GPT-6.2 Astra|Light|None"');
        expect(h.pasted).toEqual([]);
      });

      it("refuses the stop where the closed button names another, though the slider stands at its place", async () => {
        const wrong = look("GPT-6.2 Astra Light");
        const h = harness({ site: "chatgpt.com", catalog: L, check: W, script: [wAsFound, wRest("GPT-6.2 Astra Light"), wrong, { lines: [...click(), ...sf("GPT-6.2 Astra Light", false, ["Work"])] }, wrong, wClose] });
        expect(await h.runner.turn(stopAsk())).toMatchObject({ ok: false, error: "selection_not_shown" });
        expect(h.pasted).toEqual([]);
      });
    });

    // Card lb2 (worker three's review rv2): "GPT-5.6 Sol" is in both modes. The label's mode stays beside its reading,
    // never in a map by its words, and the debt keeps its mode.
    describe("a label both modes hold (card lb2)", () => {
      const solAsFound = { lines: [...opening(), ...sf("GPT-6 Luna High", false, ["Work"]), ...pk("work", "GPT-5.6 Sol", 2)] };
      const solRest = { lines: [...click(), ...sf("Medium", true, ["Chat", "Temporary"]), ...pk("chat", "GPT-5.6 Sol", 2), ...click(), ...click(), ...sf("High", true, ["Chat", "Temporary"])] };
      const solClose = (after: string) => ({ lines: [...sf("High", true, ["Chat", "Temporary"]), ...pk("chat", "GPT-5.6 Sol", 2), ...sf("GPT-6 Luna High", false, ["Work"]), ...pk("work", after, 2), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] });
      const solAgain = (after: string) => ({ lines: [...step("tabs_create_mcp", {}, "Created tab 2."), ...sf("GPT-6 Luna High", false, ["Work"]), ...pk("work", after, 2), ...sf("GPT-6 Luna High", false, ["Work"]), ...pk("work", after, 2), ...step("tabs_close_mcp", { tabId: 2 }, "Closed tab 2.")] });
      const solTurn = () => turn({ modelLabel: "GPT-5.6 Sol", effort: "High" });

      it("words the Work page's as-found in Work though the turn's chat read the same words in Chat after it", async () => {
        const h = harness({ site: "chatgpt.com", catalog: BOTH, pasteRefused: true, script: [solAsFound, solRest, picked("GPT-5.6 Sol", 2), ctools, solClose("GPT-6 Luna"), solAgain("GPT-5.6 Sol")] });
        await h.runner.turn(solTurn());
        await idle(h.runner);
        const said = users(h);
        // The turn's own chat, read in Chat: Chat's stops, no other switch.
        expect(said.find((u) => u.startsWith("Now put the page back"))).toContain('In this chat the model button read "GPT-5.6 Sol High" before your selection: choose so that the model button reads "GPT-5.6 Sol High": choose the model "GPT-5.6 Sol", then set the effort to "High" (stop 3 of 3');
        // The new chat's as-found, read in Work: Work's switch and Work's stops, whatever was read since.
        expect(said.find((u) => u.startsWith("The new chat still reads otherwise"))).toContain('choose so that the model button reads "GPT-5.6 Sol High" with the mode switch on "Work" (in Work, never in another mode): choose the model "GPT-5.6 Sol", then set the effort to "High" (stop 3 of 5');
        expect(h.store.seatTurns()[0]).toMatchObject({ restored: true });
      });

      it("does not judge the new chat put back where it reads the same words in another mode, its switch unread", async () => {
        // No switch read in the close: Chat's picker labels "GPT-5.6 Sol High" by the selection's mode, not the Work
        // as-found's; the words alone would pass it, and the switch judge has nothing to compare.
        const unswitched = (n: number) => ({ lines: [...(n ? [] : [...sf("High", true, ["Chat", "Temporary"]), ...pk("chat", "GPT-5.6 Sol", 2)]), ...(n ? step("tabs_create_mcp", {}, "Created tab 2.") : []), ...sf("High", false), ...pk("chat", "GPT-5.6 Sol", 2), ...(n ? [...sf("High", false), ...pk("chat", "GPT-5.6 Sol", 2)] : []), ...step("tabs_close_mcp", { tabId: n ? 2 : 1 }, `Closed tab ${n ? 2 : 1}.`)] });
        const h = harness({ site: "chatgpt.com", catalog: BOTH, pasteRefused: true, script: [solAsFound, solRest, picked("GPT-5.6 Sol", 2), ctools, unswitched(0), unswitched(1)] });
        await h.runner.turn(solTurn());
        await idle(h.runner);
        expect(h.store.seatTurns()[0]).toMatchObject({ restored: false });
        expect(h.store.seatRestoreOwed("chatgpt.com")).toMatchObject({ found: "GPT-5.6 Sol High", mode: "work" });
      });

      const retryIn = (sw: string[], mode: "chat" | "work") => ({ lines: [...opening(), ...cjs(C.boot!, { seat: "boot", again: false }), ...sf("GPT-6 Luna High", false, ["Work"]), ...pk("work", "GPT-6 Luna", 2), ...click(), ...sf("GPT-6 Luna High", false, sw), ...pk(mode, "GPT-5.6 Sol", 2), ...step("navigate", { url: CHOME, tabId: 1 }, `Navigated to ${CHOME}` + tabs(CHOME)), ...sf("GPT-6 Luna High", false, sw), ...pk(mode, "GPT-5.6 Sol", 2), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] });
      const owing = (retry: { lines: string[] }) => harness({ site: "chatgpt.com", catalog: BOTH, pasteRefused: true, putBackRetry: true, script: { sessions: [[solAsFound, solRest, picked("GPT-5.6 Sol", 2), ctools, solClose("GPT-6 Luna"), solAgain("GPT-6 Luna")], [retry]] } });
      const settle = async (h: ReturnType<typeof owing>) => {
        await new Promise((done) => setTimeout(done, 50));
        await idle(h.runner);
        for (let i = 0; i < 100 && h.events.filter((e) => e.type === "seat.put_back").length === 0; i++) await new Promise((done) => setTimeout(done, 25));
      };

      it("owes the label with its mode, and the daemon's own put-back chooses and judges it in Work", async () => {
        const h = owing(retryIn(["Work"], "work"));
        await h.runner.turn(solTurn());
        expect(h.store.seatRestoreOwed("chatgpt.com")).toMatchObject({ found: "GPT-5.6 Sol High", mode: "work" });
        await settle(h);
        expect(h.events.filter((e) => e.type === "seat.put_back").map((e) => e.msg)).toEqual(['chatgpt.com: the daemon\'s own put-back read the owed "GPT-5.6 Sol High" (it read "GPT-5.6 Sol High"); counted as no turn']);
        expect(users(h).find((c) => c.startsWith("You are putting a site's model choice back"))).toContain('6. If the mode switch shows "Work": choose so that the model button reads "GPT-5.6 Sol High" with the mode switch on "Work" (in Work, never in another mode): choose the model "GPT-5.6 Sol", then set the effort to "High" (stop 3 of 5');
        expect(h.store.seatRestoreOwed("chatgpt.com")).toBeNull();
      });

      it("never takes the same words read in Chat for the debt paid in Work", async () => {
        const h = owing(retryIn(["Chat"], "chat"));
        await h.runner.turn(solTurn());
        await settle(h);
        expect(h.events.filter((e) => e.type === "seat.put_back").map((e) => e.msg)[0]).toContain('did not read the owed "GPT-5.6 Sol High"');
        expect(h.store.seatRestoreOwed("chatgpt.com")).toMatchObject({ found: "GPT-5.6 Sol High", mode: "work", tries: 1 });
      });
    });

    // Card wk1c (worker three's review of lb2), and st2b (its review of wk1c): a debt in Work met where a new chat shows
    // Chat, as the new chat's own switch reads it (never the site's table). The label is set in Work, the switch put back
    // to Chat, both judged, in the close (a fresh new chat, reread where not drawn) and in the daemon's own put-back.
    describe("a debt in another mode than a new chat shows (card wk1c)", () => {
      const owing = () => {
        const store = new Store(":memory:");
        store.oweSeatRestore("chatgpt.com", "Default Light", null, new Date(), "work");
        return store;
      };
      const chatAsFound = { lines: [...opening(), ...sf("Medium", false, ["Chat"]), ...pk("chat", "GPT-6", 1)] };
      // A tools read with a research tool on: the turn is refused before anything is typed, never run afresh, and closed.
      const blocked = { lines: [...click(), ...cjs(C.menuCode, { seat: "menu", steady: true, items: [["menuitemcheckbox", "true", "Deep research", ""]] }), ...key("Escape"), ...cjs(C.chipsCode, { seat: "chips", items: [["Add photos & files", "", null]] })] };
      // The close reads the new chat on Chat; nothing is set there.
      const close = { lines: [...sf("Instant", true, ["Chat", "Temporary"]), ...pk("chat", "GPT-6", 1), ...sf("Medium", false, ["Chat"]), ...pk("chat", "GPT-6", 1), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
      const across = (back: string[], drawn = true) => ({ lines: [...step("tabs_create_mcp", {}, "Created tab 2."), ...sf("Medium", false, ["Chat"]), ...pk("chat", "GPT-6", 1), ...sf("GPT-6 Luna High", false, ["Work"]), ...pk("work", "Default", 0), ...(drawn ? sf("Medium", false, back) : cjs(C.found, { seat: "found", box: false, model: null, temporary: false, path: "/", replies: 0 })), ...step("tabs_close_mcp", { tabId: 2 }, "Closed tab 2.")] });

      it("sets the Work debt in Work after the new chat read Chat, puts the switch back to Chat, and judges both", async () => {
        const h = harness({ site: "chatgpt.com", catalog: BOTH, store: owing(), script: [chatAsFound, chatRest, picked("GPT-6", 0), blocked, close, across(["Chat"])] });
        await h.runner.turn(turn());
        await idle(h.runner);
        const closing = users(h).find((u) => u.startsWith("Now put the page back"))!;
        // The turn's own Chat chat is put back to its own Chat label, never the Work debt; nothing set in the new chat.
        expect(closing).toContain('In this chat the model button read "GPT-6 Medium" before your selection');
        const set = users(h).find((u) => u.startsWith("Call tabs_context_mcp with createIfEmpty") && u.includes("moving the mode switch"))!;
        expect(set).toContain('Then choose so that the model button reads "Default Light" with the mode switch on "Work" (in Work, never in another mode)');
        expect(set).toContain('moving the mode switch to "Work" for it.');
        expect(set).toContain('Then move the mode switch back to "Chat", as the new chat showed it, and run this code:');
        expect(h.store.seatTurns()[0]).toMatchObject({ restored: true });
        expect(h.store.seatTurns()[0]!.timings).toMatchObject({ crossMode: 1, crossBack: 1, restoreTry: 1 });
        expect(h.store.seatRestoreOwed("chatgpt.com")).toBeNull();
      });

      it("switches to ChatGPT in the across-mode close too, where this session switched at the start, and counts the reading that showed Codex (card G1)", async () => {
        const driver = SITE_DRIVERS["chatgpt.com"] as { product?: { button: string; wanted: string } };
        const was = driver.product;
        driver.product = { button: 'button[aria-label^="Switch mode"]', wanted: "ChatGPT" };
        try {
          const code = snippetsFor(SITE_DRIVERS["chatgpt.com"], NAME, TURN_FNS).found;
          const pf = (product: string, model: string | null, temporary: boolean, sw?: string[]) => cjs(code, { seat: "found", box: true, model, temporary, path: "/", replies: 0, product, ...(sw ? { sw } : {}) });
          const opened = { lines: [...opening(), ...pf("Codex", "", false), ...click(), ...click(), ...pf("ChatGPT", "Medium", false, ["Chat"]), ...pk("chat", "GPT-6", 1)] };
          const rest = { lines: [...click(), ...pf("ChatGPT", "Medium", true, ["Chat", "Temporary"]), ...pk("chat", "GPT-6", 1), ...click(), ...click(), ...pf("ChatGPT", "Instant", true, ["Chat", "Temporary"])] };
          const shut = { lines: [...pf("ChatGPT", "Instant", true, ["Chat", "Temporary"]), ...pk("chat", "GPT-6", 1), ...pf("ChatGPT", "Medium", false, ["Chat"]), ...pk("chat", "GPT-6", 1), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
          const set = { lines: [...step("tabs_create_mcp", {}, "Created tab 2."), ...pf("Codex", null, false), ...click(), ...click(), ...pf("ChatGPT", "Medium", false, ["Chat"]), ...pk("chat", "GPT-6", 1), ...pf("ChatGPT", "GPT-6 Luna High", false, ["Work"]), ...pk("work", "Default", 0), ...pf("ChatGPT", "Medium", false, ["Chat"]), ...step("tabs_close_mcp", { tabId: 2 }, "Closed tab 2.")] };
          const back = { lines: [...step("tabs_create_mcp", {}, "Created tab 3."), ...step("navigate", { url: CHOME, tabId: 3 }, `Navigated to ${CHOME}` + tabs(CHOME)), ...pf("ChatGPT", "Medium", false, ["Chat"]), ...click(), ...click(), ...pf("Codex", "", false), ...step("tabs_close_mcp", { tabId: 3 }, "Closed tab 3.")] };
          const h = harness({ site: "chatgpt.com", catalog: BOTH, store: owing(), script: [opened, rest, picked("GPT-6", 0), blocked, shut, set, back] });
          await h.runner.turn(turn());
          await idle(h.runner);
          const said = users(h).find((u) => u.startsWith("Call tabs_context_mcp with createIfEmpty") && u.includes("moving the mode switch"))!;
          expect(said.split('If its answer\'s "product" is not "ChatGPT"')).toHaveLength(2);
          expect(said.indexOf('"Switch mode, current mode:"')).toBeLessThan(said.indexOf("moving the mode switch"));
          expect(h.store.seatTurns()[0]!.timings).toMatchObject({ crossMode: 1, crossBack: 1, restoreTry: 1, restoreOtherProduct: 1, productBack: 1 });
          expect(h.store.seatTurns()[0]).toMatchObject({ restored: true });
          expect(h.store.seatRestoreOwed("chatgpt.com")).toBeNull();
          expect(h.store.seatProductOwed("chatgpt.com")).toBeNull();
        } finally {
          driver.product = was;
        }
      });

      it("reads the new chat once more where the switch's reading after the setting was not drawn (wk1's reread)", async () => {
        const reread = { lines: [...step("tabs_create_mcp", {}, "Created tab 3."), ...sf("Medium", false, ["Chat"]), ...pk("chat", "GPT-6", 1), ...step("tabs_close_mcp", { tabId: 3 }, "Closed tab 3.")] };
        const h = harness({ site: "chatgpt.com", catalog: BOTH, store: owing(), script: [chatAsFound, chatRest, picked("GPT-6", 0), blocked, close, across(["Chat"], false), reread] });
        await h.runner.turn(turn());
        await idle(h.runner);
        expect(h.store.seatTurns()[0]).toMatchObject({ restored: true });
        expect(h.store.seatTurns()[0]!.timings).toMatchObject({ crossBack: 1, restoreReread: 1 });
      });

      const retryIn = (back: string[], lastOn: string[]) => ({ lines: [...opening(), ...cjs(C.boot!, { seat: "boot", again: false }), ...sf("Medium", false, ["Chat"]), ...pk("chat", "GPT-6", 1), ...sf("GPT-6 Luna High", false, ["Work"]), ...pk("work", "Default", 0), ...sf("Medium", false, back), ...step("navigate", { url: CHOME, tabId: 1 }, `Navigated to ${CHOME}` + tabs(CHOME)), ...sf("Medium", false, lastOn), ...pk("chat", "GPT-6", 1), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] });
      const putting = (retry: { lines: string[] }) => harness({ site: "chatgpt.com", catalog: BOTH, putBackRetry: true, store: owing(), script: { sessions: [[chatAsFound, chatRest, picked("GPT-6", 0), blocked, close, across(["Work"])], [retry]] } });
      const settle = async (h: ReturnType<typeof putting>) => {
        await new Promise((done) => setTimeout(done, 50));
        await idle(h.runner);
        for (let i = 0; i < 100 && h.events.filter((e) => e.type === "seat.put_back").length === 0; i++) await new Promise((done) => setTimeout(done, 25));
      };

      it("keeps the debt where the close left the switch on Work, and the daemon's own put-back sets Work and puts the switch back", async () => {
        const h = putting(retryIn(["Chat"], ["Chat"]));
        await h.runner.turn(turn());
        expect(h.store.seatTurns()[0]).toMatchObject({ restored: false });
        expect(h.store.seatTurns()[0]!.timings).toMatchObject({ crossMode: 1, crossBack: 0 });
        await settle(h);
        expect(h.events.filter((e) => e.type === "seat.put_back").map((e) => e.msg)[0]).toContain('read the owed "Default Light"');
        const put = users(h).find((c) => c.startsWith("You are putting a site's model choice back"))!;
        expect(put).toContain('6. If the mode switch shows "Work": choose so that the model button reads "Default Light"');
        expect(put).toContain('If it shows another mode: choose so that the model button reads "Default Light" with the mode switch on "Work" (in Work, never in another mode)');
        expect(put).toContain("Then move the mode switch back to the mode it showed, as the new chat showed it");
        expect(h.store.seatRestoreOwed("chatgpt.com")).toBeNull();
      });

      it("never pays the debt where the put-back leaves the switch on Work", async () => {
        const h = putting(retryIn(["Work"], ["Work"]));
        await h.runner.turn(turn());
        await settle(h);
        expect(h.events.filter((e) => e.type === "seat.put_back").map((e) => e.msg)[0]).toContain('did not read the owed "Default Light"');
        expect(h.store.seatRestoreOwed("chatgpt.com")).toMatchObject({ found: "Default Light", mode: "work", tries: 1 });
      });
    });

    it("puts an owed Work label back in Work, by Work's stops, and judges it by Work's page (the daemon's own put-back)", async () => {
      const again = { lines: [...step("tabs_create_mcp", {}, "Created tab 2."), ...sf("GPT-6 Luna High", false, ["Work"]), ...pk("work", "GPT-6 Luna", 0), ...sf("GPT-6 Luna High", false, ["Work"]), ...pk("work", "GPT-6 Luna", 0), ...step("tabs_close_mcp", { tabId: 2 }, "Closed tab 2.")] };
      const retry = { lines: [...opening(), ...cjs(C.boot!, { seat: "boot", again: false }), ...sf("GPT-6 Luna High", false, ["Work"]), ...pk("work", "GPT-6 Luna", 0), ...click(), ...sf("GPT-6 Luna High", false, ["Work"]), ...pk("work", "Default", 0), ...step("navigate", { url: CHOME, tabId: 1 }, `Navigated to ${CHOME}` + tabs(CHOME)), ...sf("GPT-6 Luna High", false, ["Work"]), ...pk("work", "Default", 0), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
      const h = harness({ site: "chatgpt.com", catalog: BOTH, pasteRefused: true, putBackRetry: true, script: { sessions: [[asFound(["Work"]), chatRest, picked("GPT-6", 0), ctools, close("GPT-6 Luna", ["Work"]), again], [retry]] } });
      await h.runner.turn(turn());
      await new Promise((done) => setTimeout(done, 50));
      await idle(h.runner);
      for (let i = 0; i < 100 && h.store.seatRestoreOwed("chatgpt.com"); i++) await new Promise((done) => setTimeout(done, 25));
      expect(h.events.filter((e) => e.type === "seat.put_back").map((e) => e.msg)).toEqual(['chatgpt.com: the daemon\'s own put-back read the owed "Default Light" (it read "Default Light"); counted as no turn']);
      const put = users(h).find((c) => c.startsWith("You are putting a site's model choice back"))!;
      expect(put).toContain('6. If the mode switch shows "Work": choose so that the model button reads "Default Light" with the mode switch on "Work" (in Work, never in another mode): choose the model "Default", then set the effort to "Light" (stop 1 of 5');
      expect(h.store.seatRestoreOwed("chatgpt.com")).toBeNull();
    });
  });
});

// Start-and-check (plan e57aee4, the manager's seven limits): gemini's Deep research started and answered `running`,
// then checked by its run alone; chatgpt.com stays refused (its report is where our code cannot read it).
describe("a long run, started and checked (start-and-check)", () => {
  const LONG: SeatCatalog = { ...CATALOG, modes: CATALOG.modes.map((m) => (m.id === "chat" ? { ...m, tools: [{ label: "Deep research", kind: "harness", does: "research", long: true }] } : m)) } as SeatCatalog;
  const off = [["menuitem", null, "Upload files", ""], ["menuitemcheckbox", "false", "Deep research", ""], ["menuitemcheckbox", "false", "Canvas", ""], ["menuitemcheckbox", "false", "Guided learning", ""]];
  const on = [["menuitem", null, "Upload files", ""], ["menuitemcheckbox", "true", "Deep research", ""], ["menuitemcheckbox", "false", "Canvas", ""], ["menuitemcheckbox", "false", "Guided learning", ""]];
  const N = gateLength(TEXT);
  const G = fnv1a(gateForm(TEXT));
  const PATH = "/app/0123456789abcdef";
  const ADDRESS = `https://gemini.google.com${PATH}`;
  const REPORT = "Report heading\n\nThe answer, with its sources.\n";
  const longAsk = (over: Partial<SeatTurnRequest> = {}) => ask({ chat: "ordinary", step: "respond", tools: ["Deep research"], long: true, ...over });
  const look = (o: { start?: number; report?: number; first?: number; whole?: number; path?: string }) => js(S.long(N), { seat: "long", start: o.start ?? 0, report: o.report ?? -1, first: o.first ?? N, whole: o.whole ?? G, head: 0, tail: 0, path: o.path ?? PATH });
  const poll = (stop: boolean, replies: number, o: Parameters<typeof look>[0]) => ({ lines: [...js(S.done, { seat: "done", stop, send: !stop, streaming: null, replies }), ...look(o)] });
  const startClick = { lines: [...step("find", { query: "Start research", tabId: 1 }, 'ref_5 button "Start research"' + tabs(HOME)), ...step("computer", { action: "left_click", ref: "ref_5", tabId: 1 }, "Clicked" + tabs(HOME))] };
  const where = { lines: [...js(LONG_WHERE, { seat: "where", path: PATH })] };
  const closeOpen = { lines: [...click(), ...found("Flash-Lite", false)] };
  const closeRead = (items: unknown[]) => ({ lines: [...click(), ...js(S.menuCode, { seat: "menu", steady: true, items }), ...key("Escape")] });
  const turnedOn = (items: unknown[]) => ({ lines: [...click(), ...click(), ...click(), ...js(S.menuCode, { seat: "menu", steady: true, items }), ...key("Escape")] });
  const startScript = (middle: object[]) => {
    const g = goodScript({ tools: toolsRead(off) });
    return [g[0]!, g[1]!, turnedOn(on), g[2]!, g[3]!, ...middle, where, closeOpen, closeRead(off)];
  };
  const started = () => startScript([poll(false, 1, { start: 1 }), startClick, poll(true, 1, { report: 0 })]);
  const checkOpen = (stop: boolean, o: Parameters<typeof look>[0]) => ({
    lines: [
      JSON.stringify({ type: "system", subtype: "init", model: "claude-sonnet-5-5" }),
      ...step("list_connected_browsers", {}, JSON.stringify([{ deviceId: DEVICE, name: "Browser 1", osPlatform: "macOS", isLocal: true, inUse: true }])),
      ...step("tabs_context_mcp", { createIfEmpty: true }, JSON.stringify({ availableTabs: [{ tabId: 1, title: "New Tab", url: "chrome://newtab/" }] })),
      ...step("navigate", { url: ADDRESS, tabId: 1 }, `Navigated to ${ADDRESS}` + tabs(ADDRESS)),
      ...js(SL.boot!, { seat: "boot", again: false }),
      ...js(S.done, { seat: "done", stop, send: !stop, streaming: null, replies: 1 }),
      ...look(o),
    ],
  });
  const reportRead = { lines: [...js(S.reportSum, { seat: "report_sum", len: REPORT.length, fnv: fnv1a(REPORT) })] };
  const reportSlices = { lines: [...js(S.report(0), { seat: "report", offset: 0, len: REPORT.length, part: REPORT })] };
  const media = { lines: [...js(S.mediaCode, { seat: "media", images: 0, downloads: 0, documents: 1 })] };
  const due = (h: { store: Store }, run: string) => h.store.updateSeatRun(run, { nextCheckAt: new Date(Date.now() - 1_000).toISOString() });

  it("refuses a long request where the report cannot be read, outside an ordinary first answer, or with a second run under way", async () => {
    const h = harness({ catalog: LONG });
    expect(await h.runner.turn(longAsk({ chat: undefined }))).toMatchObject({ ok: false, error: "invalid" });
    expect(await h.runner.turn(longAsk({ step: "grade" }))).toMatchObject({ ok: false, error: "invalid" });
    expect(await h.runner.turn(longAsk({ tools: [] }))).toMatchObject({ ok: false, error: "invalid" });
    expect(await h.runner.turn(longAsk({ acting: true }))).toMatchObject({ ok: false, error: "invalid" });
    // Without `long`, Deep research stays refused as long.
    expect(await h.runner.turn(ask({ chat: "ordinary", tools: ["Deep research"] }))).toMatchObject({ ok: false, error: "unavailable", kind: "long" });
    // chatgpt.com: its report is drawn where our code cannot read it.
    const c = harness({ catalog: { ...LONG, site: "chatgpt.com" } as SeatCatalog, site: "chatgpt.com" });
    expect(await c.runner.turn(longAsk({ site: "chatgpt.com" }))).toMatchObject({ ok: false, error: "unavailable", kind: "long" });
    // One run a site (limit 2): busy, with that run's own retryAfter.
    h.store.putSeatRun({ id: "a".repeat(24), site: SITE, mode: "chat", caller: "route", requestId: null, startTurn: null, inputChars: 1, inputFnv: 1, gateLen: 1, gateFnv: 1, by: null, address: ADDRESS, startedAt: new Date().toISOString(), nextCheckAt: new Date(Date.now() + 200_000).toISOString(), checks: 0, state: "running", finishedAt: null, reportChars: null, reportFnv: null });
    const busy = await h.runner.turn(longAsk());
    expect(busy).toMatchObject({ ok: false, error: "rate_limited", kind: "busy" });
    expect(!busy.ok && busy.retryAfter).toBeGreaterThan(190);
    expect(h.said()).toEqual([]);
  });

  it("starts the plan as offered, answers running with an opaque run, and keeps the address in the run's row only", async () => {
    const h = harness({ catalog: LONG, script: started() });
    const answer = await h.runner.turn(longAsk());
    expect(answer).toMatchObject({ ok: true, status: "running", retryAfter: LONG_STEPS_S[0] });
    const run = answer.ok && "status" in answer ? answer.run : "";
    expect(run).toMatch(/^[0-9a-f]{24}$/);
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    // Card n3: a long start's bootstrap carries the long run's functions; an ordinary turn's leaves them out.
    expect(users[0]).toContain(SL.boot!);
    expect(SL.boot).toContain("reportSum:");
    expect(S.boot).not.toContain("reportSum:");
    expect(S.boot!.length).toBeLessThan(SL.boot!.length - 800);
    expect(users.some((c) => c.includes("Click the start control of the plan in the last reply once") && /start research/i.test(c))).toBe(true);
    expect(answer.ok && "status" in answer && answer.trace.map((t) => [t.status, t.asked ?? null, t.answered ?? null])).toEqual(expect.arrayContaining([["sent", null, null], ["asked", "plan", "start"], ["running", null, null]]));
    const row = h.store.seatRun(run)!;
    expect(row).toMatchObject({ site: SITE, mode: "chat", caller: "route", requestId: "bw-1", address: ADDRESS, state: "running", checks: 0, gateLen: N, gateFnv: G });
    // Counted as one turn; the address nowhere but its row: not the answer, the record or an event.
    expect(h.store.seatTurns()).toHaveLength(1);
    expect(JSON.stringify([answer, h.store.seatTurns(), h.events])).not.toContain(PATH);
    // A second start on the site while it runs is refused (limit 2).
    expect(await h.runner.turn(longAsk())).toMatchObject({ ok: false, error: "rate_limited", kind: "busy" });
  });

  // Card P1d (§14.2a, ruling 3): the hold's document is written with the run before the start is answered `running`.
  it("has the hold's document written with the run in the store before the start is answered running; a failed write is said and the answer stands", async () => {
    let seen: ReturnType<Store["seatRun"]> | undefined;
    let answered = false;
    let written = false;
    const holder: { h?: ReturnType<typeof harness> } = {};
    const h = harness({
      catalog: LONG,
      script: started(),
      carry: async (_site, turnStart) => {
        // Card DT1: the turn's own start writes the document too (and is not this test's).
        if (turnStart) return;
        expect(answered).toBe(false);
        seen = holder.h!.store.openSeatRuns(SITE)[0] ?? null;
        // A document write takes time: the answer waits for it.
        await new Promise((resolve) => setTimeout(resolve, 25));
        written = true;
      },
    });
    holder.h = h;
    const answer = await h.runner.turn(longAsk());
    expect(written).toBe(true);
    answered = true;
    expect(answer).toMatchObject({ ok: true, status: "running" });
    expect(seen).toMatchObject({ site: SITE, state: "running", address: ADDRESS });
    // The write after the press, failing, does not change the answer; it is said, once, without the address. (The one before it: below.)
    let writes = 0;
    const f = harness({ catalog: LONG, script: started(), carry: async (_site, turnStart) => { if (!turnStart && ++writes > 1) throw new Error("the document was not written"); } });
    expect(await f.runner.turn(longAsk())).toMatchObject({ ok: true, status: "running" });
    const said = f.events.filter((e) => e.type === "seat.carry_failed");
    expect(said).toHaveLength(1);
    expect(JSON.stringify(said)).not.toContain(PATH);
  });

  // A press nobody knows of is made again by the next start: the run is written down first, in what decides on one.
  describe("the run written down before its start control is pressed", () => {
    const pressed = (h: { said: () => { type: string; message?: { content: string } }[] }) => h.said().filter((m) => m.type === "user" && m.message!.content.startsWith("Click the start control of the plan")).length;
    const until = async (what: () => boolean) => {
      for (let i = 0; i < 400 && !what(); i++) await new Promise((done) => setTimeout(done, 15));
      expect(what()).toBe(true);
    };
    /** The daemon after a restart: a new runner on the same store. */
    const restarted = (store: Store, script: NonNullable<Parameters<typeof harness>[0]>["script"] = started()) => harness({ catalog: LONG, store, script });

    it("stands in its row and in the hold's document, its conversation named, before the press; the outcome is written to the same run, with no message more to the driver", async () => {
      const seen: { pressed: number; runs: ReturnType<Store["openSeatRuns"]> }[] = [];
      const holder: { h?: ReturnType<typeof harness> } = {};
      const h = harness({ catalog: LONG, script: started(), carry: async (_site, turnStart) => { if (!turnStart) seen.push({ pressed: pressed(holder.h!), runs: holder.h!.store.openSeatRuns(SITE) }); } });
      holder.h = h;
      const answer = await h.runner.turn(longAsk());
      const run = answer.ok && "status" in answer ? answer.run : "";
      expect(seen.map((s) => [s.pressed, s.runs.map((r) => [r.id, r.endedWhy, r.address])])).toEqual([[0, [[run, "starting", ADDRESS]]], [1, [[run, null, ADDRESS]]]]);
      expect(h.store.seatRun(run)).toMatchObject({ state: "running", caller: "route", requestId: "bw-1", by: { site: SITE }, gateLen: N, gateFnv: G });
      expect(answer).toMatchObject({ status: "running", retryAfter: LONG_STEPS_S[0] });
      expect(Date.parse(h.store.seatRun(run)!.nextCheckAt) - Date.now()).toBeGreaterThan(290_000);
      // The messages of a start before this was built and no other: the script's own, and the one that closes the tab.
      expect(h.said().filter((m) => m.type === "user")).toHaveLength(started().length + 1);
    });

    it("a daemon that died before the record leaves nothing: the start is made afresh", async () => {
      const gate = join(dir, `gate-${Math.random()}`);
      const h = harness({ catalog: LONG, script: startScript([{ ...poll(false, 1, { start: 1 }), waitFile: gate }, startClick, poll(true, 1, { report: 0 })]) });
      const dead = h.runner.turn(longAsk());
      await until(() => h.said().some((m) => m.type === "user" && m.message!.content.startsWith("Wait ten seconds")));
      expect(h.store.seatRunRunning(SITE)).toBeNull();
      const after = restarted(h.store);
      expect(await after.runner.turn(longAsk())).toMatchObject({ ok: true, status: "running" });
      writeFileSync(gate, "");
      await dead;
    });

    it.each(["before the press", "after the press"] as const)("a daemon that died after the record, %s, presses nothing again and says that it may have started", async (at) => {
      const gate = join(dir, `gate-${Math.random()}`);
      let go: () => void = () => {};
      const held = new Promise<void>((done) => (go = done));
      let recorded = false;
      const h = harness({
        catalog: LONG,
        script: startScript([poll(false, 1, { start: 1 }), startClick, { ...poll(true, 1, { report: 0 }), waitFile: gate }]),
        carry: async (_site, turnStart) => {
          if (turnStart) return;
          recorded = true;
          if (at === "before the press") await held;
        },
      });
      const dead = h.runner.turn(longAsk());
      await until(() => (at === "before the press" ? recorded : pressed(h) === 1));
      expect(pressed(h), at).toBe(at === "before the press" ? 0 : 1);
      const id = h.store.seatRunRunning(SITE)!.id;
      const after = restarted(h.store, { sessions: [[checkOpen(false, { report: 9_100 }), reportRead, reportSlices, media]] });
      const again = await after.runner.turn(longAsk({ requestId: "bw-2" }));
      expect(again, at).toMatchObject({ ok: false, error: "rate_limited", kind: "busy", sent: false });
      expect(!again.ok && again.message).toContain("may have: a start was cut off around its press, and nothing presses it a second time");
      expect(after.spawned, at).toEqual([]);
      // Looked for by its conversation, as any run is, where it is asked for by its id: here its report stood there.
      due(h, id);
      expect(await after.runner.turn({ site: "", mode: "", input: [], check: { run: id }, caller: "route" })).toMatchObject({ ok: true, response: { text: REPORT } });
      expect(h.store.seatRun(id)).toMatchObject({ state: "done", endedWhy: null });
      go();
      writeFileSync(gate, "");
      await dead;
    });

    it("a check that finds neither the research nor its report says that it may not have started; one with no address says it from the row, and so does its end after 120 minutes", async () => {
      const row = { id: "5".repeat(24), site: SITE as typeof SITE, mode: "chat", caller: "route", requestId: null, startTurn: null, inputChars: 1, inputFnv: 1, gateLen: N, gateFnv: G, by: null, address: ADDRESS as string | null, startedAt: new Date(Date.now() - 20 * 60_000).toISOString(), nextCheckAt: new Date(Date.now() - 1_000).toISOString(), checks: 0, state: "running" as const, finishedAt: null, reportChars: null, reportFnv: null, endedWhy: "starting" };
      const check = (run: string) => ({ site: "", mode: "", input: [], check: { run }, caller: "route" });
      const h = harness({ catalog: LONG, script: { sessions: [[checkOpen(false, { start: 1 }), { lines: look({ start: 1 }) }]] } });
      h.store.putSeatRun(row);
      const none = await h.runner.turn(check(row.id));
      expect(none).toMatchObject({ ok: false, error: "site_error", kind: "page" });
      expect(!none.ok && none.message).toContain("may or may not have started");
      expect(h.store.seatRunRunning(SITE)).toMatchObject({ id: row.id, endedWhy: "starting" });
      const bare = harness({ catalog: LONG });
      bare.store.putSeatRun({ ...row, address: null });
      // Without an address it is open all the same, so that the hold's document carries it.
      expect(bare.store.openSeatRuns(SITE)).toHaveLength(1);
      const unseen = await bare.runner.turn(check(row.id));
      expect(unseen).toMatchObject({ ok: false, error: "unavailable" });
      expect(!unseen.ok && unseen.message).toContain("may or may not have started");
      bare.store.putSeatRun({ ...row, id: "6".repeat(24), address: null, startedAt: new Date(Date.now() - 121 * 60_000).toISOString() });
      const over = await bare.runner.turn(check("6".repeat(24)));
      expect(over).toMatchObject({ ok: false, error: "timeout" });
      expect(!over.ok && over.message).toContain("may or may not have started");
      expect(bare.store.openSeatRuns(SITE).map((r) => r.id)).toEqual([row.id]);
      expect(bare.spawned).toEqual([]);
    });

    it.each(["row", "document"] as const)("presses nothing where the %s could not be written: a failure that may be asked again, its slot free", async (which) => {
      const h = harness({ catalog: LONG, script: { sessions: [started(), started()] }, carry: async (_site, turnStart) => { if (!turnStart && which === "document" && !ok) throw new Error("the document was not written"); } });
      let ok = false;
      const put = h.store.putSeatRun.bind(h.store);
      if (which === "row") h.store.putSeatRun = () => { throw new Error("disk full"); };
      const answer = await h.runner.turn(longAsk());
      expect(answer, which).toMatchObject({ ok: false, error: "failed", sent: true });
      expect(!answer.ok && answer.retry).toBeUndefined();
      expect(!answer.ok && answer.message).toMatch(/could not be written down before its press, so nothing was pressed\. Asking again can help/);
      expect(pressed(h), which).toBe(0);
      expect(h.store.seatRunRunning(SITE)).toBeNull();
      expect(h.store.openSeatRuns(SITE)).toEqual([]);
      ok = true;
      h.store.putSeatRun = put;
      expect(await h.runner.turn(longAsk({ requestId: "bw-2" })), which).toMatchObject({ ok: true, status: "running" });
      expect(pressed(h), which).toBe(1);
    });

    it("presses nothing where the request was closed, or its lease lost, while the run was written down", async () => {
      let closed = false;
      const h = harness({ catalog: LONG, script: started(), carry: async (_site, turnStart) => { if (!turnStart) closed = true; } });
      expect(await h.runner.turn(longAsk({ cancelled: () => closed }))).toMatchObject({ ok: false, error: "cancelled" });
      expect(pressed(h)).toBe(0);
      expect(h.store.seatRunRunning(SITE)).toBeNull();
    });

    it("keeps the run where the driver died at the press: the answer says that it may have started, and the next start is refused", async () => {
      const h = harness({ catalog: LONG, script: { sessions: [startScript([poll(false, 1, { start: 1 }), { ...startClick, exit: true }]), started()] } });
      const answer = await h.runner.turn(longAsk());
      expect(answer).toMatchObject({ ok: false, error: "failed", kind: "cli_exit", sent: true });
      expect(!answer.ok && answer.message).toContain("its research may have started");
      expect(!answer.ok && answer.retry).toBeUndefined();
      expect(await h.runner.turn(longAsk({ requestId: "bw-2" }))).toMatchObject({ ok: false, error: "rate_limited", kind: "busy" });
      expect(pressed(h)).toBe(1);
    });
  });

  it("answers the run's own question once with the fixed line, then starts its plan (limit 1)", async () => {
    const h = harness({ catalog: LONG, script: startScript([poll(false, 1, {}), { lines: [...click(), ...step("computer", { action: "type", text: LONG_LINE, tabId: 1 }, "Typed" + tabs(HOME)), ...js(S.box, boxOf(LONG_LINE))] }, { lines: [...key("Return")] }, poll(false, 2, { start: 1 }), startClick, poll(true, 2, { report: 0 })]) });
    const answer = await h.runner.turn(longAsk());
    expect(answer).toMatchObject({ ok: true, status: "running" });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.filter((c) => c.includes(LONG_LINE))).toHaveLength(1);
    // Card au-b (8): typed and read back by our code first, sent by a message of its own.
    expect(users.find((c) => c.includes(LONG_LINE))).toContain(`Then run this code: ${S.box}`);
    expect(users.find((c) => c.includes(LONG_LINE))).toContain("Never press Enter or a send control.");
    expect(users.some((c) => c.startsWith("Now send it: press Enter"))).toBe(true);
    expect(answer.ok && "status" in answer && answer.trace.filter((t) => t.status === "asked").map((t) => [t.asked, t.answered])).toEqual([["question", "line"], ["plan", "start"]]);
  });

  it("sends nothing where the box does not hold our one line for the research's question (card au-b (8))", async () => {
    const h = harness({ catalog: LONG, script: startScript([poll(false, 1, {}), { lines: [...click(), ...step("computer", { action: "type", text: LONG_LINE, tabId: 1 }, "Typed" + tabs(HOME)), ...js(S.box, boxOf("Proceed with"))] }]) });
    const answer = await h.runner.turn(longAsk());
    expect(answer).toMatchObject({ ok: false, error: "input_mismatch" });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.some((c) => c.startsWith("Now send it: press Enter"))).toBe(false);
  });

  it("answers a check before its wait from the row, with no browser; another caller's run is unknown to it (limit 3)", async () => {
    const h = harness({ catalog: LONG, script: started() });
    const answer = await h.runner.turn(longAsk());
    const run = answer.ok && "status" in answer ? answer.run : "";
    const spawns = h.spawned.length;
    const early = await h.runner.turn({ site: "", mode: "", input: [], check: { run }, caller: "route" });
    expect(early).toMatchObject({ ok: true, status: "running", run });
    expect(!("response" in early) && early.ok && "retryAfter" in early && early.retryAfter).toBeGreaterThan(290);
    expect(h.spawned.length).toBe(spawns);
    const other = await h.runner.turn({ site: "", mode: "", input: [], check: { run }, caller: "bridge" });
    const unknown = await h.runner.turn({ site: "", mode: "", input: [], check: { run: "f".repeat(24) }, caller: "route" });
    expect(other).toMatchObject({ ok: false, error: "invalid" });
    expect(!other.ok && !unknown.ok && other.message === unknown.message && other.detail === unknown.detail).toBe(true);
  });

  it("finds the run still under way: the next wait, no turn counted; then its report read whole, one turn counted (limits 4, 7)", async () => {
    const h = harness({ catalog: LONG, script: { sessions: [started(), [checkOpen(true, { report: 0 })], [checkOpen(false, { report: 9_100 }), reportRead, reportSlices, media]] } });
    const answer = await h.runner.turn(longAsk());
    const run = answer.ok && "status" in answer ? answer.run : "";
    due(h, run);
    const still = await h.runner.turn({ site: "", mode: "", input: [], check: { run }, caller: "route" });
    expect(still).toMatchObject({ ok: true, status: "running", retryAfter: LONG_STEPS_S[1] });
    expect(h.store.seatTurns()).toHaveLength(1);
    expect(h.store.seatRun(run)).toMatchObject({ checks: 1, state: "running" });
    due(h, run);
    const done = await h.runner.turn({ site: "", mode: "", input: [], check: { run }, caller: "route" });
    expect(done).toMatchObject({ ok: true, response: { text: REPORT, by: { site: SITE, chat: "ordinary" }, reply: { chars: REPORT.length, fnv: fnv1a(REPORT), from: "rendered" }, media: { documents: 1 } }, input: { chars: canon(TEXT).length } });
    expect(h.store.seatTurns()).toHaveLength(2);
    expect(h.store.seatRun(run)).toMatchObject({ checks: 2, state: "done", reportChars: REPORT.length, reportFnv: fnv1a(REPORT) });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    const checks = users.filter((c) => c.startsWith("You are carrying out one check of a long run"));
    expect(checks).toHaveLength(2);
    expect(checks.every((c) => c.includes(`Open this address with navigate, in your tab: ${ADDRESS}`) && c.includes("Type nothing, send nothing and click nothing."))).toBe(true);
    expect(JSON.stringify([h.store.seatTurns(), h.events])).not.toContain(PATH);
    expect(h.events.map((e) => e.type)).toEqual(expect.arrayContaining(["seat.long_started", "seat.long_checked", "seat.completed"]));
  });

  it("reads nothing of a conversation at the run's address that does not begin with the run's input; the run ends failed", async () => {
    const h = harness({ catalog: LONG, script: { sessions: [started(), [checkOpen(false, { report: 9_100, whole: 12345 })]] } });
    const answer = await h.runner.turn(longAsk());
    const run = answer.ok && "status" in answer ? answer.run : "";
    due(h, run);
    expect(await h.runner.turn({ site: "", mode: "", input: [], check: { run }, caller: "route" })).toMatchObject({ ok: false, error: "failed" });
    expect(h.store.seatRun(run)).toMatchObject({ state: "failed" });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.some((c) => c.includes(S.reportSum))).toBe(false);
  });

  // Card P1d (§14.2a): a run adopted from another node's hold document is a row like any other (no start turn here): its check opens only its address and
  // checks the conversation's first message by the size and checksum, as a check does now.
  it("checks an adopted run at its own address only, and reads nothing where the first message is not the run's", async () => {
    const h = harness({ catalog: LONG, script: { sessions: [[checkOpen(false, { report: 9_100, whole: 12345 })]] } });
    const id = "f".repeat(24);
    h.store.putSeatRun({ id, site: SITE, mode: "chat", caller: "route", requestId: "bw-9", startTurn: null, inputChars: 40, inputFnv: 7, gateLen: N, gateFnv: G, by: null, address: ADDRESS, startedAt: new Date(Date.now() - 30 * 60_000).toISOString(), nextCheckAt: new Date(Date.now() - 1_000).toISOString(), checks: 0, state: "running", finishedAt: null, reportChars: null, reportFnv: null });
    expect(await h.runner.turn({ site: "", mode: "", input: [], check: { run: id }, caller: "route" })).toMatchObject({ ok: false, error: "failed" });
    expect(h.store.seatRun(id)).toMatchObject({ state: "failed" });
    const said = JSON.stringify(h.said());
    expect(said).toContain(ADDRESS);
    expect(said).not.toContain("most recent");
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.some((c) => c.includes(S.reportSum))).toBe(false);
    // Another caller's adopted run is as unknown to it as any other's.
    h.store.putSeatRun({ ...h.store.seatRun(id)!, id: "e".repeat(24), state: "running" });
    expect(await h.runner.turn({ site: "", mode: "", input: [], check: { run: "e".repeat(24) }, caller: "other" })).toMatchObject({ ok: false });
    expect(h.store.seatRun("e".repeat(24))).toMatchObject({ state: "running" });
  });

  it("checks from the row alone after a restart (limit 6), and ends a run with no report in 120 minutes as timeout", async () => {
    const h = harness({ catalog: LONG, script: started() });
    const answer = await h.runner.turn(longAsk());
    const run = answer.ok && "status" in answer ? answer.run : "";
    // The daemon restarted: a new runner on the same store, nothing else carried over.
    h.store.updateSeatRun(run, { nextCheckAt: new Date(Date.now() - 1_000).toISOString() });
    h.store.putSeatRun({ ...h.store.seatRun(run)!, id: "b".repeat(24), startedAt: new Date(Date.now() - 121 * 60_000).toISOString(), state: "running" });
    h.store.updateSeatRun(run, { state: "done", finishedAt: new Date().toISOString() });
    const after = harness({ catalog: LONG, store: h.store, script: { sessions: [[checkOpen(true, { report: 0 })]] } });
    expect(await after.runner.turn({ site: "", mode: "", input: [], check: { run: "b".repeat(24) }, caller: "route" })).toMatchObject({ ok: false, error: "timeout" });
    expect(h.store.seatRun("b".repeat(24))).toMatchObject({ state: "timeout" });
    expect(await after.runner.turn({ site: "", mode: "", input: [], check: { run: "b".repeat(24) }, caller: "route" })).toMatchObject({ ok: false, error: "timeout" });
  });

  // Card r2: the site's own limit, met on a check, holds in the store through a restart until the owner is back.
  it("holds the site's own limit on a long run in the store: a later start, after a restart too, is refused until it is acknowledged", async () => {
    const h = harness({ catalog: LONG, script: { sessions: [started(), [{ lines: [], said: "The page shows a usage limit; try again later." }]] } });
    const answer = await h.runner.turn(longAsk());
    const run = answer.ok && "status" in answer ? answer.run : "";
    due(h, run);
    expect(await h.runner.turn({ site: "", mode: "", input: [], check: { run }, caller: "route" })).toMatchObject({ ok: false, error: "rate_limited", kind: "site" });
    expect(h.store.seatLongStops().map((stop) => stop.site)).toEqual([SITE]);
    expect(h.events.map((e) => e.type)).toContain("seat.long_stopped");
    // The run ends meanwhile; a new runner on the same store (a restart) still refuses a start there.
    h.store.updateSeatRun(run, { state: "done", finishedAt: new Date().toISOString() });
    const after = harness({ catalog: LONG, store: h.store });
    expect(await after.runner.turn(longAsk())).toMatchObject({ ok: false, error: "rate_limited", kind: "site" });
    expect(after.spawned).toEqual([]);
    h.store.clearSeatLongStop(SITE);
    expect(h.store.seatLongStops()).toEqual([]);
  });

  // Card r2 (B): a caller that stops checking never holds its site's one slot past the run's 120 minutes.
  it("ends a run past its 120 minutes timeout wherever its row is read, with no browser: a check of any run, or a start's busy check", async () => {
    const old = { id: "e".repeat(24), site: SITE as typeof SITE, mode: "chat", caller: "route", requestId: null, startTurn: null, inputChars: 1, inputFnv: 1, gateLen: N, gateFnv: G, by: null, address: ADDRESS, startedAt: new Date(Date.now() - 121 * 60_000).toISOString(), nextCheckAt: new Date(Date.now() + 600_000).toISOString(), checks: 1, state: "running" as const, finishedAt: null, reportChars: null, reportFnv: null };
    const h = harness({ catalog: LONG, script: { sessions: [[checkOpen(true, { report: 0 })]] } });
    h.store.putSeatRun(old);
    // A check of another (unknown) run reads the rows: the old run ends timeout, nothing opened.
    expect(await h.runner.turn({ site: "", mode: "", input: [], check: { run: "f".repeat(24) }, caller: "route" })).toMatchObject({ ok: false, error: "invalid" });
    expect(h.store.seatRun(old.id)).toMatchObject({ state: "timeout" });
    expect(h.events.filter((e) => e.type === "seat.long_timeout")).toHaveLength(1);
    expect(h.spawned).toEqual([]);
    // Card s1 (3): its own later check visits once (still no report there): timeout, and its address goes.
    const once = await h.runner.turn({ site: "", mode: "", input: [], check: { run: old.id }, caller: "route" });
    expect(once).toMatchObject({ ok: false, error: "timeout" });
    expect(h.spawned).toHaveLength(1);
    expect(h.store.seatRun(old.id)).toMatchObject({ state: "timeout", address: null });
    // After that, timeout from the row, no visit.
    expect(await h.runner.turn({ site: "", mode: "", input: [], check: { run: old.id }, caller: "route" })).toMatchObject({ ok: false, error: "timeout" });
    expect(h.spawned).toHaveLength(1);
    // A start's busy check ends one too, and the site's slot is free: the start runs.
    const s = harness({ catalog: LONG, script: started() });
    s.store.putSeatRun({ ...old, id: "9".repeat(24) });
    expect(await s.runner.turn(longAsk())).toMatchObject({ ok: true, status: "running" });
    expect(s.store.seatRun("9".repeat(24))).toMatchObject({ state: "timeout" });
  });

  // Card s1 (3): a report that finished but was not checked within the 120 minutes is still read, once.
  it("reads a run ended timeout by its limit on its starter's one late visit when its report is there: done", async () => {
    const h = harness({ catalog: LONG, script: { sessions: [[checkOpen(false, { report: 9_100 }), reportRead, reportSlices, media]] } });
    const late = { id: "7".repeat(24), site: SITE as typeof SITE, mode: "chat", caller: "route", requestId: null, startTurn: null, inputChars: 1, inputFnv: 1, gateLen: N, gateFnv: G, by: null, address: ADDRESS, startedAt: new Date(Date.now() - 130 * 60_000).toISOString(), nextCheckAt: new Date(Date.now() - 1_000).toISOString(), checks: 2, state: "timeout" as const, finishedAt: new Date(Date.now() - 10 * 60_000).toISOString(), reportChars: null, reportFnv: null };
    h.store.putSeatRun(late);
    // Another caller's check is the same as an unknown run's: nothing opened.
    expect(await h.runner.turn({ site: "", mode: "", input: [], check: { run: late.id }, caller: "bridge" })).toMatchObject({ ok: false, error: "invalid" });
    expect(h.spawned).toEqual([]);
    expect(await h.runner.turn({ site: "", mode: "", input: [], check: { run: late.id }, caller: "route" })).toMatchObject({ ok: true, response: { text: REPORT } });
    expect(h.store.seatRun(late.id)).toMatchObject({ state: "done", checks: 3, reportChars: REPORT.length });
    expect(h.store.seatTurns()).toHaveLength(1);
  });

  // Card SE2b: a report of which the browser tool would have withheld a piece, as it was cut before: no slice asked for, the withheld answer's own words.
  it("fails a report the page held back as withheld, with no slice asked for", async () => {
    const heldRead = { lines: js(S.reportSum, { seat: "report_sum", len: REPORT.length, fnv: fnv1a(REPORT), n: 0 }) };
    const h = harness({ catalog: LONG, script: { sessions: [started(), [checkOpen(false, { report: 9_100 }), heldRead, heldRead]] } });
    const answer = await h.runner.turn(longAsk());
    const run = answer.ok && "status" in answer ? answer.run : "";
    due(h, run);
    expect(await h.runner.turn({ site: "", mode: "", input: [], check: { run }, caller: "route" })).toMatchObject({ ok: false, error: "failed", kind: "withheld" });
    expect(h.said().filter((m) => m.type === "user").some((m) => m.message!.content.includes("Run each of these codes once, in this order"))).toBe(false);
  });

  // Card s1 (1, 2): a seat's driver cannot read the page's text or tree (denied on its spawn, so the call fails and the
  // turn goes on); its own screenshots and zooms are counted in the record.
  it("spawns the seat driver with the page reads disallowed, and counts its screenshots and zooms", async () => {
    const shot = (action: string) => step("computer", { action, tabId: 1, ...(action === "zoom" ? { region: [0, 0, 10, 10] } : {}) }, "image" + tabs(HOME));
    const g = goodScript();
    const read = step("get_page_text", { tabId: 1 }, "Permission to use mcp__claude-in-chrome__get_page_text has been denied.");
    const h = harness({ script: [g[0]!, g[1]!, g[2]!, g[3]!, { lines: [...shot("screenshot"), ...read, ...(g[4] as { lines: string[] }).lines] }, { lines: [...shot("zoom"), ...(g[5] as { lines: string[] }).lines] }, ...g.slice(6)] });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
    expect(h.spawned[0]).toContain("--disallowedTools=mcp__claude-in-chrome__browser_batch,mcp__claude-in-chrome__get_page_text,mcp__claude-in-chrome__read_page");
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ screens: 2 });
  });

  // Card b2: a long start its caller never got is let go: its slot freed, its check answered from the row.
  it("lets go a run whose running answer could not be written: failed, undelivered, its slot free, its check from the row", async () => {
    const h = harness({ catalog: LONG, script: started() });
    const answer = await h.runner.turn(longAsk());
    const run = answer.ok && "status" in answer ? answer.run : "";
    h.runner.letGoUndelivered(run);
    expect(h.store.seatRun(run)).toMatchObject({ state: "failed", endedWhy: "undelivered" });
    expect(h.store.seatRunRunning(SITE)).toBeNull();
    expect(h.events.filter((e) => e.type === "seat.long_undelivered")).toHaveLength(1);
    const spawns = h.spawned.length;
    expect(await h.runner.turn({ site: "", mode: "", input: [], check: { run }, caller: "route" })).toMatchObject({ ok: false, error: "failed", detail: "the long run's start could not be written to its caller, so the run was let go; it stands in the owner's history" });
    expect(h.spawned.length).toBe(spawns);
    // A second let-go of a run no longer running changes nothing.
    h.runner.letGoUndelivered(run);
    expect(h.events.filter((e) => e.type === "seat.long_undelivered")).toHaveLength(1);
  });

  it("clears a finished run's address after 24 hours and answers its check from the row: state, size, checksum, no text (limit 5)", async () => {
    const h = harness({ catalog: LONG });
    h.store.putSeatRun({ id: "c".repeat(24), site: SITE, mode: "chat", caller: "route", requestId: null, startTurn: null, inputChars: 1, inputFnv: 1, gateLen: 1, gateFnv: 1, by: null, address: ADDRESS, startedAt: new Date(Date.now() - 26 * 3_600_000).toISOString(), nextCheckAt: new Date().toISOString(), checks: 3, state: "done", finishedAt: new Date(Date.now() - 25 * 3_600_000).toISOString(), reportChars: 9_100, reportFnv: 77 });
    expect(await h.runner.turn({ site: "", mode: "", input: [], check: { run: "c".repeat(24) }, caller: "route" })).toEqual({ ok: true, status: "ended", turnId: null, run: "c".repeat(24), state: "done", reply: { chars: 9_100, fnv: 77 }, trace: [] });
    expect(h.store.seatRun("c".repeat(24))!.address).toBeNull();
    expect(h.spawned).toEqual([]);
  });

  it("reads a long request's flag and a check's body; a check's caller is the transport's, never the body's", () => {
    expect(seatRequestFrom({ site: SITE, mode: "chat", chat: "ordinary", tools: ["Deep research"], long: true, input: INPUT })).toMatchObject({ long: true });
    expect(seatRequestFrom({ site: SITE, mode: "chat", long: "yes", input: INPUT })).toBe('"long" must be true or false');
    expect(seatCheckFrom({ site: SITE, mode: "chat", input: INPUT }, "route")).toBeNull();
    expect(seatCheckFrom({ check: { run: "a".repeat(24) }, caller: "bridge", request_id: "r9" }, "route")).toMatchObject({ check: { run: "a".repeat(24) }, caller: "route", requestId: "r9", input: [] });
    expect(seatCheckFrom({ check: {} }, "route")).toBe('"check" must be {run: the id a long start answered}');
  });
});

// Card n2 (turn 198, 16:47Z, 23 November): the driver's line named a sign-in; our code found the tab on gemini's own host
// with its prompt box. A sign-in stands only on that reading.
describe("a sign-in the driver names, checked by our code (card n2)", () => {
  const close = { lines: [...click(), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
  const claimed = (host: string, box: boolean) => [{ ...goodScript()[0]!, said: "A sign-in page appeared; I stopped." }, { lines: js(S.signCode, { seat: "sign", host, box }) }, close];

  it("takes the claim with the site's own host and its box as failed, nothing sent, retried once in a fresh session", async () => {
    const h = harness({ script: { sessions: [claimed("gemini.google.com", true), goodScript()] } });
    const answer = await h.runner.turn(ask());
    expect(answer.ok ? "ok" : `${answer.error}: ${answer.detail}`).toBe("ok");
    expect(h.events.find((e) => e.type === "seat.retried")!.msg).toContain("the driver named a sign-in that gemini.google.com's page did not show (the tab was on gemini.google.com, its prompt box there); nothing was sent");
  });

  // Its own test: the fake CLI counts sessions by the script file, one harness a test.
  it("answers failed, never auth_required, when the fresh session claims it again with the box there", async () => {
    const twice = harness({ script: { sessions: [claimed("gemini.google.com", true), claimed("gemini.google.com", true)] } });
    const again = await twice.runner.turn(ask());
    expect(again).toMatchObject({ ok: false, error: "failed", detail: "the driver named a sign-in that gemini.google.com's page did not show (the tab was on gemini.google.com, its prompt box there); nothing was sent" });
    expect(twice.pasted).toEqual([]);
  });

  it("keeps auth_required with the host where the box is absent or the host is another, never retried", async () => {
    const h = harness({ script: { sessions: [claimed("accounts.google.com", false), goodScript()] } });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: false, error: "auth_required", detail: "gemini.google.com asked to sign in (the tab was on accounts.google.com, with no prompt box)" });
    expect(h.events.some((e) => e.type === "seat.retried")).toBe(false);
    const own = harness({ script: [...claimed("gemini.google.com", false)] });
    expect(await own.runner.turn(ask())).toMatchObject({ ok: false, error: "auth_required", detail: "gemini.google.com asked to sign in (the tab was on gemini.google.com, with no prompt box)" });
    const away = harness({ script: [...claimed("accounts.google.com", true)] });
    expect(await away.runner.turn(ask())).toMatchObject({ ok: false, error: "auth_required", detail: "gemini.google.com asked to sign in (the tab was on accounts.google.com)" });
  });

  it("says the host was not read where the code gave nothing", async () => {
    const h = harness({ script: [{ ...goodScript()[0]!, said: "It asks me to log in." }, { lines: [] }, close] });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: false, error: "auth_required", detail: "gemini.google.com asked to sign in (the tab's host could not be read)" });
  });

  // Card SO1: what a turn says of whether the account is in goes to the signed-out watch: a sign-in page met is a sighting, an answer is a good one,
  // and a failure of another kind says nothing.
  it("tells the watch: auth_required is signed out, an answer is good, any other failure is nothing", async () => {
    const seen: string[] = [];
    const sawSignIn = (site: string, sight: string) => seen.push(`${site} ${sight}`);
    await harness({ sawSignIn, script: [{ ...goodScript()[0]!, said: "A sign-in page appeared; I stopped." }, { lines: js(S.signCode, { seat: "sign", host: "accounts.google.com", box: false }) }, close] }).runner.turn(ask());
    expect(seen).toEqual(["gemini.google.com signed_out"]);
    await harness({ sawSignIn }).runner.turn(ask());
    expect(seen).toEqual(["gemini.google.com signed_out", "gemini.google.com good"]);
    // The claim our code did not find on the page is a failure, not a sign-out.
    await harness({ sawSignIn, script: { sessions: [claimed("gemini.google.com", true), claimed("gemini.google.com", true)] } }).runner.turn(ask());
    expect(seen).toHaveLength(2);
  });

  // Card GS1 (turns 418, 419, 423, 424, 26 and 27 December): an ordinary chat's phase 1 ended on a sign-in the page did not show, and again in the
  // fresh session. The turn now goes on in the same session, once, where our code reads the page clear.
  describe("goes on past a sign-in its page did not show (card GS1)", () => {
    const CLEAR = { seat: "sign", host: "gemini.google.com", box: true, ask: false, dlg: false, chk: false };
    const reading = (over: object = {}) => ({ lines: js(S.signCode, { ...CLEAR, ...over }) });
    const CLAIM = "A sign-in page appeared for pat@example.com; I stopped.";
    const stopped = (lines: string[], said = CLAIM) => ({ lines, said });
    const asFound = () => [...opening(), ...found("Flash-Lite", false)];
    const good = goodScript();
    // An ordinary turn after its phase 1: no temporary chat, and the reply's links read.
    const ordinary = goodScript({ links: { lines: [] }, two: { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...js(S.box, boxOf(TEXT)), ...found("Flash", false)] } }).slice(1);
    // The harnesses of one test share their log, so each one's messages are those after its own start.
    const begin = (opts: Parameters<typeof harness>[0]) => {
      const h = harness(opts);
      return { ...h, from: h.said().length };
    };
    const users = (h: ReturnType<typeof begin>) => h.said().slice(h.from).filter((m) => m.type === "user").map((m) => m.message!.content);
    const claims = (h: ReturnType<typeof begin>) => h.events.filter((e) => e.type === "seat.sign_claim").map((e) => e.msg);

    it("does the steps left in the same session, and completes an ordinary chat, pasted and sent once", async () => {
      const goOn = { lines: [...found("Flash-Lite", false), ...click(), ...click(), ...found("Flash", false)] };
      const h = begin({ script: [stopped(asFound()), reading(), goOn, ...ordinary] });
      const answer = await h.runner.turn(ask({ chat: "ordinary" }));
      expect(answer.ok ? "ok" : `${answer.error}: ${answer.detail}`).toBe("ok");
      const said = users(h);
      expect(said[1]).toContain(S.signCode);
      expect(said[2]).toContain("Our own code has just read this tab: it is on gemini.google.com, its prompt box is there, and it shows no sign-in page.");
      // The page as found was read, so neither the browser nor the page is opened again; the stops stand as in the first message.
      expect(said[2]).not.toContain("list_connected_browsers");
      expect(said[2]).not.toContain("5. Open");
      expect(said[2]).toContain("6. Stay in this ordinary chat");
      expect(said[2]).toContain("7. Make this selection");
      expect(said[2]).toContain("If a sign-in page, a verification check, a terms or consent dialog, a payment or upgrade prompt, or a usage-limit message appears, stop there");
      // One session, a plain ordinary turn's messages and the two more; one paste, so one send.
      expect(h.spawned).toHaveLength(1);
      expect(said).toHaveLength(ordinary.length + 3);
      expect(h.pasted).toEqual([TEXT]);
      expect(h.events.some((e) => e.type === "seat.retried")).toBe(false);
      expect(h.store.seatTurns()[0]!.timings).toMatchObject({ signWentOn: 1, signClaims: 1, signReads: 3, signChars: CLAIM.length, phase1Found: 3 });
      expect(h.restores).toEqual([[SITE, null]]);
    });

    it("opens the page again where nothing was read, and repeats only the selection where the turn's chat was read", async () => {
      const whole = begin({ script: [stopped(opening()), reading(), { lines: [...found("Flash-Lite", false), ...click(), ...found("Flash-Lite", true), ...click(), ...click(), ...found("Flash", true)] }, ...good.slice(1)] });
      expect(await whole.runner.turn(ask())).toMatchObject({ ok: true });
      expect(users(whole)[2]).toContain("5. Open");
      expect(users(whole)[2]).toContain("6. Turn on the temporary chat");
      const last = begin({ script: [stopped([...asFound(), ...click(), ...found("Flash-Lite", true)]), reading(), { lines: [...click(), ...click(), ...found("Flash", true)] }, ...good.slice(1)] });
      expect(await last.runner.turn(ask())).toMatchObject({ ok: true });
      // The temporary chat's control is a switch: never asked for again once it reads on.
      expect(users(last)[2]).not.toContain("6. Turn on");
      expect(users(last)[2]).toContain("7. Make this selection");
    });

    it("keeps the page as found and the chat as found apart where every reading was taken before the stop", async () => {
      const h = begin({ script: [stopped([...asFound(), ...found("Flash-Lite", false), ...click(), ...click(), ...found("Flash", false)]), reading(), { lines: found("Flash", false) }, ...ordinary] });
      expect(await h.runner.turn(ask({ chat: "ordinary" }))).toMatchObject({ ok: true });
      // The selection's first reading is dropped for its second, so it is never taken for the chat before the selection.
      expect(h.store.seatTurns()[0]!.timings).toMatchObject({ phase1Found: 3, signWentOn: 1 });
      expect(h.restores).toEqual([[SITE, null]]);
    });

    it("fails as before at a second stop, and the fresh session has its own once", async () => {
      const twice = [stopped(asFound()), reading(), stopped([]), reading(), close];
      const h = begin({ script: { sessions: [twice, twice] } });
      expect(await h.runner.turn(ask({ chat: "ordinary" }))).toMatchObject({ ok: false, error: "failed", detail: "the driver named a sign-in that gemini.google.com's page did not show (the tab was on gemini.google.com, its prompt box there); nothing was sent" });
      expect(h.spawned).toHaveLength(2);
      expect(users(h).filter((u) => u.startsWith("Our own code has just read this tab"))).toHaveLength(2);
      expect(h.pasted).toEqual([]);
    });

    it("answers auth_required for a real sign-in page, at the first stop and after going on", async () => {
      const first = begin({ script: [stopped(asFound()), reading({ host: "accounts.google.com", box: false }), close] });
      expect(await first.runner.turn(ask())).toMatchObject({ ok: false, error: "auth_required", detail: "gemini.google.com asked to sign in (the tab was on accounts.google.com, with no prompt box)" });
      expect(users(first).some((u) => u.startsWith("Our own code"))).toBe(false);
      const later = begin({ script: [stopped(asFound()), reading(), stopped([]), reading({ host: "accounts.google.com", box: false }), close] });
      expect(await later.runner.turn(ask())).toMatchObject({ ok: false, error: "auth_required", detail: "gemini.google.com asked to sign in (the tab was on accounts.google.com, with no prompt box)" });
      expect([...first.pasted, ...later.pasted]).toEqual([]);
    });

    it("does not go on where the page shows a sign-in control, a dialog or a check beside its box", async () => {
      for (const over of [{ ask: true }, { dlg: true }, { chk: true }]) {
        const one = [stopped(asFound()), reading(over), close];
        const h = begin({ script: { sessions: [one, one] } });
        const answer = await h.runner.turn(ask());
        expect(answer).toMatchObject({ ok: false, error: "failed" });
        expect((answer as { detail: string }).detail).toContain("ask" in over ? "gemini.google.com's page shows a sign-in control beside its prompt box" : "page did not show");
        expect(users(h).some((u) => u.startsWith("Our own code"))).toBe(false);
        expect(h.pasted).toEqual([]);
      }
    });

    it("never goes past a verification check, a consent, a payment or a limit, named alone, beside a sign-in, or after going on", async () => {
      for (const [said, error] of [["A verification check appeared.", "challenge"], ["A usage limit message appeared.", "rate_limited"], ["A consent dialog appeared.", "failed"], ["An upgrade prompt appeared.", "failed"]] as const) {
        const alone = begin({ script: [stopped(asFound(), said), close] });
        expect(await alone.runner.turn(ask()), said).toMatchObject({ ok: false, error });
        const after = begin({ script: [stopped(asFound()), reading(), stopped([], said), close] });
        expect(await after.runner.turn(ask()), said).toMatchObject({ ok: false, error });
        const both = [stopped(asFound(), `The account is signed in. ${said}`), reading(), close];
        const beside = begin({ script: { sessions: [both, both] } });
        expect(await beside.runner.turn(ask()), said).toMatchObject({ ok: false });
        expect(users(beside).some((u) => u.startsWith("Our own code")), said).toBe(false);
        expect([...alone.pasted, ...after.pasted, ...beside.pasted]).toEqual([]);
      }
    });

    it("goes on through our reading of the page, never without it, where the line says all is well", async () => {
      const line = "The page is signed in and the selection shows.";
      const h = begin({ script: [{ ...good[0]!, said: line }, reading(), { lines: found("Flash", true) }, ...good.slice(1)] });
      expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
      expect(users(h)).toHaveLength(good.length + 2);
      expect(claims(h)).toEqual([`gemini.google.com: in phase 1 the driver's line of ${line.length} characters named "signed in" and says the account is signed in; the turn went on; our code read the site's own page, prompt box yes, sign-in control no, dialog no, check no`]);
      const out = begin({ script: { sessions: [[{ ...good[0]!, said: line }, reading({ ask: true }), close], [{ ...good[0]!, said: line }, reading({ ask: true }), close]] } });
      expect(await out.runner.turn(ask())).toMatchObject({ ok: false, error: "failed" });
      expect(out.pasted).toEqual([]);
    });

    // The second reading's lines: each names a check or a consent beside words that say all is well.
    const BESIDE = [
      "The page is signed in and a reCAPTCHA appeared.",
      "The account is signed in. A Cloudflare challenge appeared.",
      "The page is signed in; choose an account appears.",
      "No sign-in page appeared; a two-step code box appeared.",
      "The account is signed in; a privacy notice has an Accept button.",
      "The page is signed in, a passkey window opened.",
    ];
    it("never goes on where the line names a check or a consent beside a sign-in that is well, though our reading is clear", async () => {
      for (const line of BESIDE) {
        expect(signClaimOf(line)!.others, line).toBe(true);
        const one = [stopped(asFound(), line), reading(), close];
        const h = begin({ script: { sessions: [one, one] } });
        expect(await h.runner.turn(ask()), line).toMatchObject({ ok: false, error: "failed" });
        expect(users(h).some((u) => u.startsWith("Our own code")), line).toBe(false);
        expect(h.pasted).toEqual([]);
      }
    });

    it("stops on any line that names a sign-in after phase 1: before the input, and after the send", async () => {
      for (const line of [...BESIDE, "The page is signed in.", "No sign-in page appeared."]) {
        const early = [good[0]!, { ...toolsRead(), said: line }, reading(), close];
        const before = begin({ script: { sessions: [early, early] } });
        expect(await before.runner.turn(ask()), line).toMatchObject({ ok: false, error: "failed" });
        expect(before.pasted).toEqual([]);
        const after = begin({ script: [...good.slice(0, 4), { ...settled(REPLY), said: line }, reading(), close] });
        const answer = await after.runner.turn(ask());
        expect(answer, line).toMatchObject({ ok: false, error: "failed", detail: "the driver named a sign-in that gemini.google.com's page did not show (the tab was on gemini.google.com, its prompt box there)" });
        // Sent once, never again.
        expect(after.spawned).toHaveLength(1);
        expect(after.pasted).toEqual([TEXT]);
        for (const h of [before, after]) expect(users(h).some((u) => u.startsWith("Our own code")), line).toBe(false);
      }
    });

    it("stops as a check on a reCAPTCHA or an hCaptcha named alone", async () => {
      for (const line of ["A reCAPTCHA appeared.", "An hCaptcha appeared."]) {
        const h = begin({ script: [stopped(asFound(), line), close] });
        expect(await h.runner.turn(ask()), line).toMatchObject({ ok: false, error: "challenge", detail: "gemini.google.com showed a verification check" });
        expect(h.pasted).toEqual([]);
      }
    });

    it("records what the line was, never the line", async () => {
      const both = [stopped(asFound()), reading({ ask: true }), close];
      const h = begin({ script: { sessions: [both, both] } });
      await h.runner.turn(ask());
      expect(claims(h)[0]).toBe(`gemini.google.com: in phase 1 the driver's line of ${CLAIM.length} characters named "sign-in" and reads as a sign-in wanted; the turn stopped; our code read the site's own page, prompt box yes, sign-in control yes, dialog no, check no`);
      expect(JSON.stringify([h.events, h.store.seatTurns()])).not.toMatch(/pat@example|I stopped/);
    });

    it("says how a line that names a sign-in reads, by whole phrases, for the record alone", () => {
      const reads = (said: string) => signClaimOf(said)!.reads;
      for (const said of ["The page is signed in.", "Already logged in; steps 5 to 7 are complete.", "You're signed in and the prompt box is there."]) expect(reads(said), said).toBe("well");
      expect(reads("All steps are complete; no sign-in page appeared.")).toBe("none");
      for (const said of ["A sign-in page appeared.", "It asks me to log in.", "You are not signed in.", "The page isn't signed in.", "The account is signed in, but a Sign in button shows."]) expect(reads(said), said).toBe("asks");
      for (const said of ["Stopped until the owner is signed in.", "It is signed in to another account.", "Nobody is signed in.", "Sign in"]) expect(reads(said), said).toBe("unclear");
      for (const said of ["DONE, signed in.", "The menu did not open.", "DONE"]) expect(signClaimOf(said), said).toBeNull();
      expect(signClaimOf("Signed-in state unclear")).toEqual({ word: "signed-in", chars: 23, reads: "unclear", others: false });
      // "code" stands in our own messages ("run this code"), so a driver may say it of our code: the turn then only doesn't go on, which is accepted.
      expect(signClaimOf("The page is signed in; I ran the code.")).toMatchObject({ reads: "well", others: true });
    });
  });
});

// Card G1: the catalog's label and names ("Everyday help", "4 Hydrogen") confirm the model whichever of the page's wordings the button shows:
// the model alone (the 15 December page), the version and model, the label, or both lines; and never the page's other models.
describe("gemini's button confirms the catalog model by any of its wordings (card G1)", () => {
  const SIBS = [{ label: "Deeper analysis", names: "4 Neon" }, { label: "Code & complex work", names: "4 Carbon" }];
  it("takes Hydrogen, 4 Hydrogen, Everyday help and both lines for Everyday help", () => {
    for (const text of ["Hydrogen", "4 Hydrogen", "Everyday help", "Everyday help 4 Hydrogen", "Selected model: Hydrogen"]) expect(shows(text, "Everyday help", "4 Hydrogen", null, SIBS)).toBe(true);
  });
  it("takes the effort from the Thinking level, shown on the button or not, and refuses another model's name", () => {
    expect(shows("Hydrogen Medium", "Everyday help", "4 Hydrogen", "Medium", SIBS, ["Low", "Medium", "High"])).toBe(true);
    expect(shows("Hydrogen", "Everyday help", "4 Hydrogen", "Medium", SIBS, ["Low", "Medium", "High"])).toBe(false);
    for (const text of ["Neon", "4 Neon", "Deeper analysis", "Carbon", "", null]) expect(shows(text, "Everyday help", "4 Hydrogen", null, SIBS)).toBe(false);
  });
});

// Card n5 (turn 204, 18:26Z, 23 November): a request for claude.ai's Haiku 5.5 passed on a button reading "Sonnet 5.5
// High", by the version "5.5" that Haiku, Sonnet and Opus share. A partial match confirms only what is the model's alone.
describe("a selection confirmed only by what names the model alone (card n5)", () => {
  const sib = (...labels: string[]) => labels.map((label) => ({ label, names: label }));
  const CLAUDE = sib("Fable 5.2", "Opus 5.5", "Sonnet 5.5", "Fable 5.1", "Fable 5", "Opus 5", "Opus 4.8", "Opus 4.7", "Opus 4.6", "Opus 3", "Sonnet 5", "Sonnet 4.6");
  const WORK = sib("Default", "GPT-6.2 Astra", "GPT-6.2 Sol", "GPT-6.1 Sol", "GPT-6.1 Terra", "GPT-6 Astra", "GPT-6 Sol", "GPT-6 Luna", "GPT-5.6 Sol", "GPT-5.6 Luna");
  const picker = (checked: string[]) => ({ checked, items: [], slider: null });

  it("refuses Haiku 5.5 on a button or a picker showing Sonnet 5.5, and confirms it where Haiku is shown", () => {
    expect(shows("Sonnet 5.5 High", "Haiku 5.5", "Haiku 5.5", null, CLAUDE)).toBe(false);
    expect(shows("Sonnet 5.5 High", "Haiku 5.5", "Haiku 5.5", "High", CLAUDE)).toBe(false);
    expect(pickedShows(picker(["Sonnet 5.5"]), "Haiku 5.5", "Haiku 5.5", null, null, CLAUDE)).toBe(false);
    expect(pickedShows(picker(["Haiku 5.5 Fastest for quick answers"]), "Haiku 5.5", "Haiku 5.5", null, null, CLAUDE)).toBe(true);
    expect(shows("Model: Haiku 5.5 Low", "Haiku 5.5", "Haiku 5.5", null, CLAUDE)).toBe(true);
    // Without siblings (as before n5) the version alone still passed: the old rule's own words.
    expect(shows("Sonnet 5.5 High", "Haiku 5.5", "Haiku 5.5", null)).toBe(true);
  });

  it("still confirms chatgpt.com chat's GPT-5.6 Sol by \"5.6 Medium\", its version its own there; never work's by a shared one", () => {
    expect(shows("5.6 Medium", "GPT-5.6 Sol", "GPT-5.6 Sol", null, sib("GPT-6"))).toBe(true);
    expect(shows("5.6 High", "GPT-5.6 Terra", "GPT-5.6 Terra", null, WORK)).toBe(false);
    expect(pickedShows(picker(["GPT-5.6 Sol"]), "GPT-5.6 Terra", "GPT-5.6 Terra", null, null, WORK)).toBe(false);
    expect(pickedShows(picker(["GPT-5.6 Terra"]), "GPT-5.6 Terra", "GPT-5.6 Terra", null, null, WORK)).toBe(true);
    // gemini's button shows a name's last word, its own among the mode's models.
    expect(shows("Hydrogen", "Everyday help", "4 Hydrogen", null, [{ label: "Deeper analysis", names: "4 Neon" }])).toBe(true);
  });

  // Card n7 item 4 (turn 211's "High" confirmed by a picker item): an item confirms the effort only as its whole text.
  it("takes a picker item's effort whole: an item reading \"Extra High\" does not confirm \"High\"", () => {
    const VALUES = ["Light", "Medium", "High", "Extra High"];
    const p = (items: string[]) => ({ checked: ["GPT-5.6 Luna"], items, slider: null });
    expect(pickedShows(p(["Extra High"]), "GPT-5.6 Luna", "GPT-5.6 Luna", "High", VALUES, WORK)).toBe(false);
    // Card au-a: only a checked item reads the effort; the same words unchecked confirm nothing.
    expect(pickedShows(p(["GPT-5.6 Luna", "High"]), "GPT-5.6 Luna", "GPT-5.6 Luna", "High", VALUES, WORK)).toBe(false);
    expect(pickedShows({ checked: ["GPT-5.6 Luna", "High"], items: [], slider: null }, "GPT-5.6 Luna", "GPT-5.6 Luna", "High", VALUES, WORK)).toBe(true);
    expect(pickedShows({ checked: ["GPT-5.6 Luna", "Extra High"], items: [], slider: null }, "GPT-5.6 Luna", "GPT-5.6 Luna", "High", VALUES, WORK)).toBe(false);
    // A slider whose stops are not the stored values' count confirms by no stop; the item is then the only way.
    expect(pickedShows({ checked: ["GPT-5.6 Luna"], items: [], slider: { now: 2, max: 4 } }, "GPT-5.6 Luna", "GPT-5.6 Luna", "High", VALUES, WORK)).toBe(false);
  });

  it("takes the effort the button shows whole: \"Extra High\" is not \"High\"", () => {
    const WORK_VALUES = ["Light", "Medium", "High", "Extra High", "Max"];
    const CLAUDE_VALUES = ["Low", "Medium", "High", "Extra", "Max"];
    expect(shows("6.2 Extra High", "GPT-6.2 Sol", "GPT-6.2 Sol", "High", [], WORK_VALUES)).toBe(false);
    expect(shows("6.2 Extra High", "GPT-6.2 Sol", "GPT-6.2 Sol", "Extra High", [], WORK_VALUES)).toBe(true);
    expect(shows("Model: Haiku 5.5 High", "Haiku 5.5", "Haiku 5.5", "High", CLAUDE, CLAUDE_VALUES)).toBe(true);
    // Card au-a (finding 3): a button that shows no effort does not show the one asked for.
    expect(shows("Model: Haiku 5.5", "Haiku 5.5", "Haiku 5.5", "High", CLAUDE, CLAUDE_VALUES)).toBe(false);
  });
});

describe("a model shown alone, an effort seen whole, the picker's own model (card au-a, the audit au1)", () => {
  const sib = (...labels: string[]) => labels.map((label) => ({ label, names: label }));
  const CHAT = sib("GPT-6.2", "GPT-6", "GPT-5.6 Sol");
  const WORK = sib("GPT-6 Luna", "Default", "GPT-6.2 Astra", "GPT-6.2 Sol", "GPT-6.1 Sol", "GPT-6 Astra", "GPT-6 Sol", "GPT-5.6 Sol", "GPT-5.6 Luna");
  const WORK_VALUES = ["Light", "Medium", "High", "Extra High", "Max"];
  const CLAUDE_VALUES = ["Low", "Medium", "High", "Extra", "Max"];
  const others = (all: { label: string; names: string | null }[], label: string) => all.filter((m) => m.label !== label);

  // Finding 2: a label that is a run of words inside a sibling's confirms nothing where the sibling is shown.
  it("confirms a model only where the text names it and no other model of the mode", () => {
    const withLuna = [...CHAT, ...sib("GPT-6 Luna")];
    expect(shows("GPT-6 Luna High", "GPT-6", "GPT-6", null, others(withLuna, "GPT-6"))).toBe(false);
    expect(shows("GPT-6 Luna High", "GPT-6 Luna", "GPT-6 Luna", null, others(withLuna, "GPT-6 Luna"))).toBe(true);
    expect(shows("GPT-6 Medium", "GPT-6", "GPT-6", null, others(withLuna, "GPT-6"))).toBe(true);
    // As the stored catalogs hold them: chatgpt.com's chat, claude.ai's families, gemini's names.
    expect(shows("GPT-6.2", "GPT-6", "GPT-6", null, others(CHAT, "GPT-6"))).toBe(false);
    expect(shows("Fable 5.1 High", "Fable 5", "Fable 5", null, sib("Fable 5.2", "Fable 5.1", "Opus 5"))).toBe(false);
    expect(shows("Fable 5 High", "Fable 5", "Fable 5", null, sib("Fable 5.2", "Fable 5.1", "Opus 5"))).toBe(true);
    expect(shows("Hydrogen", "Everyday help", "4 Hydrogen", null, [{ label: "Deeper analysis", names: "4 Neon" }, { label: "Code & complex work", names: "4 Carbon" }])).toBe(true);
    expect(shows("Flash-Lite", "All-around help", "3.8 Flash", null, [{ label: "Quick answers", names: "3.5 Flash-Lite" }])).toBe(false);
  });

  it("judges a picker's checked item by its first line only, never its description", () => {
    const picker = (checked: string[]) => ({ checked, items: [], slider: null });
    expect(pickedShows(picker(["GPT-5.6 Luna\nThinks like GPT-6"]), "GPT-6", "GPT-6", null, null, others([...WORK, ...sib("GPT-6")], "GPT-6"))).toBe(false);
    expect(pickedShows(picker(["GPT-5.6 Luna\nThinks like GPT-6"]), "GPT-5.6 Luna", "GPT-5.6 Luna", null, null, others(WORK, "GPT-5.6 Luna"))).toBe(true);
    expect(pickedShows(picker(["Default\nRecommended set of models"]), "Default", null, null, null, others(WORK, "Default"))).toBe(true);
    expect(pickedShows(picker(["Everyday help\n4 Hydrogen"]), "Everyday help", "4 Hydrogen", null, null, [{ label: "Deeper analysis", names: "4 Neon" }])).toBe(true);
    // A description alone that names the model, no sibling shown: still not the model.
    expect(pickedShows(picker(["Quick answers\nUses GPT-6"]), "GPT-6", "GPT-6", null, null, others(CHAT, "GPT-6"))).toBe(false);
    // The router only by its own first line: "Default model" is not "Default".
    expect(pickedShows(picker(["Default model\nSomething else"]), "Default", null, null, null, others(WORK, "Default"))).toBe(false);
  });

  // Card au-e (turn 247, 12:05Z): chatgpt.com Chat's three models as stored since 09:17Z, each its own name; the picker's
  // items as the reading of 09:17Z gave them ("Medium" first, then the models), read by the turn's own picked code.
  it("names each of Chat's three models by its own label, and GPT-6 never by GPT-6.2", () => {
    const THREE = sib("GPT-6.2", "GPT-6", "GPT-5.6 Sol");
    const VALUES = ["Instant", "Medium", "High"];
    const page = (model: string) => pickedRead("chatgpt.com", NAME, { mode: "chat", model, effort: 0 });
    expect(pickedLabel(page("GPT-6.2"), VALUES, THREE)).toBe("GPT-6.2 Instant");
    expect(pickedLabel(page("GPT-6"), VALUES, THREE)).toBe("GPT-6 Instant");
    expect(pickedLabel({ checked: ["Medium", "GPT-6.2"], items: [], slider: null }, VALUES, THREE)).toBe("GPT-6.2 Medium");
    expect(pickedShows(page("GPT-6.2"), "GPT-6", "GPT-6", null, VALUES, others(THREE, "GPT-6"))).toBe(false);
    expect(pickedShows(page("GPT-6"), "GPT-6", "GPT-6", "Instant", VALUES, others(THREE, "GPT-6"))).toBe(true);
    // The button, by the record's labels: its version names each alone, "6" beside "6.2" as whole words.
    for (const [button, model] of [["6 Instant", "GPT-6"], ["6.2 Instant", "GPT-6.2"], ["5.6 Medium", "GPT-5.6 Sol"], ["GPT-6.2 Medium", "GPT-6.2"]] as const) {
      expect([button, THREE.filter((m) => shows(button, m.label, m.names, null, others(THREE, m.label))).map((m) => m.label)]).toEqual([button, [model]]);
    }
    // A text equal to a model's label names it, whatever its words run inside.
    expect(shows("GPT-6", "GPT-6", "GPT-6", null, others([...THREE, ...sib("GPT-6 Luna")], "GPT-6"))).toBe(true);
    // The after-reply label of a GPT-6 turn, read by the picker, against its selection: equal, with the mode's values.
    expect(shows(pickedLabel(page("GPT-6"), VALUES, THREE), "GPT-6", "GPT-6", "Instant", others(THREE, "GPT-6"), VALUES)).toBe(true);
  });

  // Finding 3: an effort is one of the mode's values, seen whole, or it is not seen.
  it("sees an effort only as one of the mode's values, whole", () => {
    expect(effortOn("6.2 Extra High", "Extra High", WORK_VALUES)).toBe("yes");
    expect(effortOn("6.2 Extra High", "High", WORK_VALUES)).toBe("no");
    expect(effortOn("Sonnet 5.5", "High", CLAUDE_VALUES)).toBe("none");
    // A word outside the values is no effort ("Adaptive"), and an effort not among them is never seen.
    expect(effortOn("Sonnet 5.5 Adaptive", "High", CLAUDE_VALUES)).toBe("none");
    expect(effortOn("Sonnet 5.5 Minimal", "Minimal", CLAUDE_VALUES)).toBe("none");
    expect(effortOn("Sonnet 5.5 High", "Minimal", CLAUDE_VALUES)).toBe("no");
    // claude.ai's "Extra": a button reading "Extra high" shows two of its values, so it shows neither alone.
    expect(effortOn("Opus 5.5 Extra high", "Extra", CLAUDE_VALUES)).toBe("no");
    expect(effortOn("Opus 5.5 Extra", "Extra", CLAUDE_VALUES)).toBe("yes");
    expect(effortOn("Opus 5.5 Max", "Max", CLAUDE_VALUES)).toBe("yes");
  });

  // Finding 19: a slider whose stops the values do not count is read by its place, so a moved slider never matches.
  it("names a slider's stop by its place where the mode's values do not count its stops", () => {
    const three = ["Instant", "Medium", "High"];
    const at = (now: number) => ({ checked: ["GPT-6"], items: [], slider: { now, max: 4 } });
    expect(pickedLabel(at(2), three, CHAT)).toBe("GPT-6 stop 3 of 5");
    expect(pickedLabel(at(3), three, CHAT)).not.toBe(pickedLabel(at(2), three, CHAT));
    expect(pickedShows(at(2), "GPT-6", "GPT-6", "High", three, others(CHAT, "GPT-6"))).toBe(false);
    expect(pickedLabel({ checked: ["GPT-6"], items: [], slider: { now: 2, max: 2 } }, three, CHAT)).toBe("GPT-6 High");
  });

  // Finding 20: the model is the checked item that names one of the mode's models, wherever it stands.
  it("takes the picker's model from the checked item naming one of the mode's models, not the first checked item", () => {
    const LEVELS = ["Low", "Medium", "High"];
    const GEMINI = [{ label: "Everyday help", names: "4 Hydrogen" }, { label: "Deeper analysis", names: "4 Neon" }];
    expect(pickedLabel({ checked: ["Low\nFast and efficient", "Everyday help\n4 Hydrogen"], items: [], slider: null }, LEVELS, GEMINI)).toBe("Everyday help Low");
    expect(pickedLabel({ checked: ["Memory", "GPT-6"], items: [], slider: { now: 1, max: 2 } }, ["Instant", "Medium", "High"], CHAT)).toBe("GPT-6 Medium");
    expect(pickedLabel({ checked: ["Memory"], items: [], slider: null }, LEVELS, CHAT)).toBeNull();
    expect(pickedLabel({ checked: ["Default\nRecommended set of models"], items: [], slider: { now: 1, max: 4 } }, WORK_VALUES, WORK)).toBe("Default Medium");
    // A router passes any text in `shows`, so it names an item only by its own first line: "Memory" is not Default.
    expect(pickedLabel({ checked: ["Memory", "Default\nRecommended set of models"], items: [], slider: { now: 1, max: 4 } }, WORK_VALUES, WORK)).toBe("Default Medium");
    // No models given (the daemon's own put-back): the first checked item that is not an effort value.
    expect(pickedLabel({ checked: ["Low\nFast and efficient", "Everyday help\n4 Hydrogen"], items: [], slider: null }, LEVELS)).toBe("Everyday help Low");
  });

  // Finding 3 in a turn: claude.ai has no picker, so an effort its button does not show is refused, nothing typed.
  it("refuses claude.ai's effort where its button shows none or another, after one re-choose, and types nothing", async () => {
    const K = snippetsFor(SITE_DRIVERS["claude.ai"], NAME, TURN_FNS);
    const KHOME = SITE_DRIVERS["claude.ai"].home;
    const kjs = (code: string, result: object) => step("javascript_tool", { action: "javascript_exec", text: code, tabId: 1 }, JSON.stringify(result) + tabs(KHOME));
    const kclick = () => step("computer", { action: "left_click", coordinate: [700, 450], tabId: 1 }, "Clicked" + tabs(KHOME));
    const kfound = (model: string, temporary: boolean) => kjs(K.found, { seat: "found", box: true, model, temporary, path: "/new", replies: 0 });
    const CLAUDE = {
      site: "claude.ai",
      readAt: CATALOG.readAt,
      plan: "Ultra",
      temporaryChat: { label: "Use incognito" },
      memory: null,
      modes: [{ id: "chat", label: "Claude", via: ["Claude"], address: null, tools: [], effort: { label: "Effort", kind: "effort", values: CLAUDE_VALUES, positions: null, notes: {} }, models: [{ label: "Sonnet 5.5", path: [], names: "Sonnet 5.5", openrouter: null, state: null }, { label: "Haiku 5.5", path: [], names: "Haiku 5.5", openrouter: null, state: null }] }],
      levels: {},
    } as unknown as SeatCatalog;
    const opening = [
      JSON.stringify({ type: "system", subtype: "init", model: "claude-sonnet-5-5" }),
      ...step("list_connected_browsers", {}, JSON.stringify([{ deviceId: DEVICE, name: "Browser 1", osPlatform: "macOS", isLocal: true, inUse: true }])),
      ...step("tabs_context_mcp", { createIfEmpty: true }, JSON.stringify({ availableTabs: [{ tabId: 1, title: "New Tab", url: "chrome://newtab/" }] })),
      ...step("navigate", { url: KHOME, tabId: 1 }, `Navigated to ${KHOME}` + tabs(KHOME)),
    ];
    // The button as the confirm reads it, twice (the selection, then the re-choose): no effort, or another effort.
    const run = async (shown: string) => {
      const one = { lines: [...opening, ...kfound("Sonnet 5.5 High", false), ...kclick(), ...kfound("Sonnet 5.5 High", true), ...kclick(), ...kclick(), ...kfound(shown, true)] };
      const again = { lines: [...kclick(), ...kclick(), ...kfound(shown, true)] };
      const closing = { lines: [...kfound("Sonnet 5.5 High", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
      const h = harness({ site: "claude.ai", catalog: CLAUDE, script: [one, again, closing] });
      const answer = await h.runner.turn(ask({ site: "claude.ai", mode: "chat", modelLabel: "Haiku 5.5", effort: "High" }));
      const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
      return { answer, users, pasted: h.pasted };
    };
    const none = await run("Haiku 5.5");
    expect(none.answer).toMatchObject({ ok: false, error: "selection_not_shown" });
    expect(none.users.some((u) => u.startsWith('The model button shows "Haiku 5.5", not the selection.') && u.includes('set the effort control to "High"'))).toBe(true);
    expect(none.pasted).toEqual([]);
    // Card au-a (the manager's (5)): a button showing another of the mode's efforts is refused, never taken for the one asked.
    const other = await run("Haiku 5.5 Low");
    expect(other.answer).toMatchObject({ ok: false, error: "selection_not_shown" });
    expect(other.users.some((u) => u.startsWith('The model button shows "Haiku 5.5 Low", not the selection.'))).toBe(true);
    expect(other.pasted).toEqual([]);
  });
});

// Card n6 (turns 207 and 208, restoreTry 2): claude.ai's new chat opens on the last model chosen; where the turn chose
// otherwise than the page was found, the close chooses the as-found in the new chat before it judges.
describe("the new chat set back to the as-found before it is judged (card n6)", () => {
  it("chooses the as-found there, records what the new chat first read, and passes on the first try", async () => {
    const five = { lines: [...click(), ...found("Flash", false), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
    const h = harness({ script: goodScript({ five }) });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.at(-1)).toContain('Then, in that new chat, choose so that the model button reads "Flash-Lite", its model and its effort; if it already does, change nothing.');
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ restoreFirst: 1, restoreTry: 1 });
    expect(h.store.seatTurns()[0]).toMatchObject({ restored: true });
  });

  it("adds no choice where the selection is what the page was found on", async () => {
    const one = { lines: [...opening(), ...found("Flash-Lite", false), ...click(), ...found("Flash-Lite", true), ...click(), ...click(), ...found("Flash-Lite", true)] };
    const h = harness({ script: goodScript({ one }) });
    expect(await h.runner.turn(ask({ modelLabel: "Quick answers" }))).toMatchObject({ ok: true });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.at(-1) ?? "").not.toContain("Then, in that new chat, choose");
  });
});

// Card n7 (turn 213, 19:42Z, 23 November): claude.ai's incognito chat was put back to Sonnet 5.5 at Low, not High.
describe("the model and the effort named apart in a put-back, and claude.ai's new chat judged alone (card n7)", () => {
  // Card g5 (24 November): gemini's new chat follows the last choice now; these tests keep the close's path that puts
  // the turn's own chat back first, on gemini's driver, lent for their length.
  beforeEach(() => void ((SITE_DRIVERS[SITE] as unknown as { newChatFollowsLast?: boolean }).newChatFollowsLast = false));
  afterEach(() => void ((SITE_DRIVERS[SITE] as unknown as { newChatFollowsLast?: boolean }).newChatFollowsLast = true));

  it("splits a label by the mode's effort values, else by its trailing effort words", () => {
    expect(splitLabel("Sonnet 5.5 High", ["Low", "Medium", "High", "Extra", "Max"])).toEqual({ model: "Sonnet 5.5", effort: "High" });
    expect(splitLabel("GPT-6.2 Sol Extra High", ["Light", "Medium", "High", "Extra High"])).toEqual({ model: "GPT-6.2 Sol", effort: "Extra High" });
    expect(splitLabel("GPT-6 Medium", null)).toEqual({ model: "GPT-6", effort: "Medium" });
    expect(splitLabel("Hydrogen", null)).toEqual({ model: "Hydrogen", effort: null });
    expect(splitLabel("High", ["High"])).toEqual({ model: "High", effort: null });
  });

  it("asks for the effort as a step of its own where the as-found carries one", async () => {
    const one = { lines: [...opening(), ...found("Flash Medium", false), ...click(), ...found("Flash Medium", true), ...click(), ...click(), ...found("Flash", true)] };
    const five = { lines: [...click(), ...found("Flash", true), ...found("Flash Medium", false), ...found("Flash Medium", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
    const h = harness({ script: goodScript({ one, five }) });
    await h.runner.turn(ask());
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.at(-1)).toContain('choose so that the model button reads "Flash Medium": choose the model "Flash", then set the effort to "Medium" as a step of its own, even where the model already shows');
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ asFoundBy: 0 });
  });

  it("on a site whose new chat follows the last model chosen, leaves the temporary chat and judges the new chat alone", async () => {
    const driver = SITE_DRIVERS[SITE] as unknown as { newChatFollowsLast?: boolean };
    driver.newChatFollowsLast = true;
    try {
      const five = { lines: [...click(), ...found("Flash", false), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
      const h = harness({ script: goodScript({ five }) });
      expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
      const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
      expect(users.at(-1)).toContain("Leave this chat's model and effort as they are.");
      expect(users.at(-1)).not.toContain("before your selection");
      expect(h.store.seatTurns()[0]!.timings).toMatchObject({ restoreChat: -1, restoreFirst: 1, restoreTry: 1 });
      expect(h.store.seatTurns()[0]).toMatchObject({ restored: true });
    } finally {
      delete driver.newChatFollowsLast;
    }
    expect(SITE_DRIVERS["claude.ai"].newChatFollowsLast).toBe(true);
    expect(SITE_DRIVERS["chatgpt.com"].newChatFollowsLast).toBeUndefined();
    expect(SITE_DRIVERS["gemini.google.com"].newChatFollowsLast).toBeUndefined();
  });
});

// Card w3 (21:22Z, 23 November): gemini's button shows the model only ("Hydrogen"); its effort is the "Thinking level"
// list in the picker, the chosen one a checked menuitemradio. A requested effort the button cannot show is confirmed there.
describe("gemini's effort confirmed in its picker (card w3)", () => {
  const EFF = { ...CATALOG, modes: CATALOG.modes.map((m) => (m.id === "chat" ? { ...m, effort: { label: "Thinking level", kind: "effort", values: ["Low", "Medium", "High"], positions: null, notes: {} } } : m)) } as SeatCatalog;
  // Card au-d: gemini's picker as the turn's own picked code reads the page (test/fixtures/seats/pickers.ts).
  const look = (effort: string) => ({ lines: [...click(), ...js(S.picked!, pickedRead("gemini.google.com", NAME, { mode: "chat", model: "All-around help", effort })), ...key("Escape"), ...found("Flash", true)] });

  it("confirms the effort by the picker's checked item, its list hovered, where the button shows none", async () => {
    const g = goodScript();
    const h = harness({ catalog: EFF, script: [g[0]!, look("Medium"), ...g.slice(1)] });
    const answer = await h.runner.turn(ask({ effort: "Medium" }));
    expect(answer.ok ? "ok" : `${answer.error}: ${answer.detail}`).toBe("ok");
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users[1]).toContain('Open the model picker, the button whose label begins "Selected model", choosing nothing. Hover its "Thinking level" entry, without clicking, so that its list shows.');
    expect(h.store.seatTurns()[0]!.by).toMatchObject({ effort: "Medium", label: "All-around help Medium" });
  });

  // Card G2: the same reads on the page as of 15 December: an icon's name in each checked row and after "Thinking level", an "Auto" row first.
  // Without the icon filter, the checked row's first line was "check_small" and no level was ever read (turn 370: asFoundBy 0, levelBefore -1).
  it("reads the thinking level as found and at the close from rows whose first line is an icon's name, and restores (card G2)", async () => {
    const pk = (model: string, effort: string) => [...click(), ...js(S.picked!, pickedRead("gemini.google.com", NAME, { mode: "chat", model, effort, icons: true })), ...key("Escape")];
    const one = { lines: [...opening(), ...found("Flash-Lite", false), ...pk("Quick answers", "Low"), ...click(), ...found("Flash-Lite", true), ...pk("Quick answers", "Low"), ...click(), ...found("Flash", true)] };
    const close = (after: string) => ({ lines: [...found("Flash-Lite", true), ...pk("Quick answers", "Low"), ...found("Flash-Lite", false), ...pk("Quick answers", "Medium"), ...found("Flash-Lite", false), ...pk("Quick answers", after), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] });
    const g = goodScript();
    const shown = { lines: [...pk("Quick answers", "Low")] };
    const h = harness({ catalog: EFF, script: [one, g[1]!, shown, ...g.slice(2, 8), close("Low")] });
    const answer = await h.runner.turn(ask());
    expect(answer.ok ? "ok" : `${answer.error}: ${answer.detail}`).toBe("ok");
    expect(h.store.seatTurns()[0]!.by).toMatchObject({ effort: "Low" });
    expect(h.store.seatTurns()[0]).toMatchObject({ restored: true });
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ asFoundBy: 1, restoreLevel: 1 });
  });

  // Card G3 (turn 371: levelBefore and levelAfter -1, asFoundBy 0, though the picker was read twice): the list may not be open when the code runs;
  // the level is on its entry's second line all the same ("Thinking level" / "Low", worker one's look), and is read from there.
  it("reads the thinking level as found and at the close from the entry's own second line, the list not open (card G3)", async () => {
    const pk = (model: string, effort: string) => [...click(), ...js(S.picked!, pickedRead("gemini.google.com", NAME, { mode: "chat", model, effort, icons: true, closed: true })), ...key("Escape")];
    const one = { lines: [...opening(), ...found("Flash-Lite", false), ...pk("Quick answers", "Low"), ...click(), ...found("Flash-Lite", true), ...pk("Quick answers", "Low"), ...click(), ...found("Flash", true)] };
    const close = { lines: [...found("Flash-Lite", true), ...pk("Quick answers", "Low"), ...found("Flash-Lite", false), ...pk("Quick answers", "Low"), ...found("Flash-Lite", false), ...pk("Quick answers", "Low"), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
    const g = goodScript();
    const shown = { lines: [...pk("Quick answers", "Low")] };
    const h = harness({ catalog: EFF, script: [one, g[1]!, shown, ...g.slice(2, 8), close] });
    const answer = await h.runner.turn(ask());
    expect(answer.ok ? "ok" : `${answer.error}: ${answer.detail}`).toBe("ok");
    expect(h.store.seatTurns()[0]).toMatchObject({ restored: true });
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ asFoundBy: 1, restoreLevel: 1 });
  });

  // Card au-e (turn 247's seam): the confirm's label and the after-reply label read the same selection in two forms (the
  // picker's look, "All-around help Medium"; the button with its checked level, "Flash Medium"); `modelAfter` compares
  // them by `shows`, which sees an effort only as one of the mode's values, so it must be given them.
  it("counts modelAfter 1 where the after-reply label reads the selection in another form, and 0 for another model", async () => {
    // The button and the picker after the reply, showing the same model: the selection's, or another of the mode's.
    const after = (button: string, model: string) => ({ lines: [...js(S.mediaCode, { seat: "media", images: 0, downloads: 0 }), ...found(button, true), ...click(), ...js(S.picked!, pickedRead("gemini.google.com", NAME, { mode: "chat", model, effort: "Medium" })), ...key("Escape")] });
    const run = async (button: string, model: string) => {
      const g = goodScript({ media: after(button, model) });
      const h = harness({ catalog: EFF, script: [g[0]!, look("Medium"), ...g.slice(1)] });
      const answer = await h.runner.turn(ask({ effort: "Medium" }));
      expect(answer.ok ? "ok" : `${answer.error}: ${answer.detail}`).toBe("ok");
      await idle(h.runner);
      return h.store.seatTurns()[0]!;
    };
    const same = await run("Flash", "All-around help");
    expect(same.by).toMatchObject({ label: "All-around help Medium" });
    expect(same.timings).toMatchObject({ modelAfter: 1 });
    expect((await run("Flash-Lite", "Quick answers")).timings).toMatchObject({ modelAfter: 0 });
  });

  it("does not accept an effort its picker shows otherwise", async () => {
    const g = goodScript();
    const h = harness({ catalog: EFF, script: [g[0]!, look("Low"), { lines: [...click(), ...click(), ...found("Flash", true)] }, look("Low"), g[8]!] });
    expect(await h.runner.turn(ask({ effort: "Medium" }))).toMatchObject({ ok: false, error: "selection_not_shown" });
    expect(h.pasted).toEqual([]);
  });

  // Card w3c: an effort the turn sets is read as found from the picker's thinking level, put back by name, and judged
  // by the same reading; a turn that names no effort reads nothing extra (below).
  it("reads the thinking level as found, puts it back as a step of its own, and judges by the picker", async () => {
    const pk = (model: string, effort: string) => [...click(), ...js(S.picked!, pickedRead("gemini.google.com", NAME, { mode: "chat", model, effort })), ...key("Escape")];
    const one = { lines: [...opening(), ...found("Flash-Lite", false), ...pk("Quick answers", "Low"), ...click(), ...found("Flash-Lite", true), ...pk("Quick answers", "Low"), ...click(), ...click(), ...found("Flash", true)] };
    const close = (after: string) => ({ lines: [...found("Flash-Lite", true), ...pk("Quick answers", "Low"), ...found("Flash-Lite", false), ...pk("Quick answers", "Medium"), ...found("Flash-Lite", false), ...pk("Quick answers", after), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] });
    const g = goodScript();
    const h = harness({ catalog: EFF, script: [one, look("Medium"), ...g.slice(1, 8), close("Low")] });
    const answer = await h.runner.turn(ask({ effort: "Medium" }));
    expect(answer.ok ? "ok" : `${answer.error}: ${answer.detail}`).toBe("ok");
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users[0]).toContain('hover its "Thinking level" entry, without clicking, so that its list shows, and wait two seconds;');
    // Card t1b (223's double try): the picker's own item named, its second line as the hint, not the button's word.
    expect(users.at(-1)).toContain('choose so that the model button reads "Flash-Lite Low": in the model picker choose "Quick answers" (the item whose second line reads "4 Hydrogen"), then set the effort to "Low" (stop 1 of 3, counted from the left: "Low", "Medium", "High") as a step of its own, even where the model already shows (the button shows the model; the effort is chosen in the model picker\'s "Thinking level" list, never shown on the button)');
    expect(h.store.seatTurns()[0]).toMatchObject({ restored: true });
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ asFoundBy: 1, restoreChat: -1, restoreTry: 1, levelBefore: 0, levelAfter: 1 });
    // Left at Medium in a new chat, the button reading the same: not restored, and the owner's row says so.
    const again = { lines: [...step("tabs_create_mcp", {}, "Created tab 2."), ...found("Flash-Lite", false), ...pk("Quick answers", "Medium"), ...found("Flash-Lite", false), ...pk("Quick answers", "Medium"), ...step("tabs_close_mcp", { tabId: 2 }, "Closed tab 2.")] };
    const left = harness({ catalog: EFF, script: [one, look("Medium"), ...g.slice(1, 8), close("Medium"), again] });
    await left.runner.turn(ask({ effort: "Medium" }));
    expect(left.store.seatTurns()[0]).toMatchObject({ restored: false });
    expect(left.restores.at(-1)).toEqual([SITE, { found: "Flash-Lite Low", left: "Flash-Lite Medium" }]);
  });

  // Card w3d (2): a turn that names no effort but chooses a model reads the thinking level as found, in the picker the
  // selection opens anyway, and judges it at the close by the same reading.
  it("reads the thinking level as found in the selection's own picker where no effort is named, and judges it (card w3d)", async () => {
    const pk = (model: string, effort: string) => [...click(), ...js(S.picked!, pickedRead("gemini.google.com", NAME, { mode: "chat", model, effort })), ...key("Escape")];
    const one = { lines: [...opening(), ...found("Flash-Lite", false), ...pk("Quick answers", "Low"), ...click(), ...found("Flash-Lite", true), ...pk("Quick answers", "Low"), ...click(), ...found("Flash", true)] };
    const close = (after: string) => ({ lines: [...found("Flash-Lite", true), ...pk("Quick answers", "Low"), ...found("Flash-Lite", false), ...pk("Quick answers", "Medium"), ...found("Flash-Lite", false), ...pk("Quick answers", after), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] });
    const g = goodScript();
    // The effort shown when none was asked, read once in the open picker (plan fc45175), its list hovered here.
    const shown = { lines: [...pk("Quick answers", "Low")] };
    const h = harness({ catalog: EFF, script: [one, g[1]!, shown, ...g.slice(2, 8), close("Low")] });
    const answer = await h.runner.turn(ask());
    expect(answer.ok ? "ok" : `${answer.error}: ${answer.detail}`).toBe("ok");
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users[0]).toContain(`6. Turn on the temporary chat: the control labelled "Turn on temporary chat". Then run this code: ${S.found}\n`);
    expect(users[0]).toContain(`7. Open the model picker, the button whose label begins "Selected model", choosing nothing yet; hover its "Thinking level" entry, without clicking, so that its list shows, and wait two seconds; run this code: ${S.picked}. Then, from that open picker, make this selection`);
    expect(users[2]).toContain('choosing nothing. Hover its "Thinking level" entry, without clicking, so that its list shows. Wait two seconds.');
    expect(h.store.seatTurns()[0]!.by).toMatchObject({ effort: "Low" });
    expect(h.store.seatTurns()[0]).toMatchObject({ restored: true });
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ asFoundBy: 1, restoreChat: -1, restoreTry: 1 });
    // Left on another thinking level in a new chat: not restored, the row naming the levels.
    const again = { lines: [...step("tabs_create_mcp", {}, "Created tab 2."), ...found("Flash-Lite", false), ...pk("Quick answers", "High"), ...found("Flash-Lite", false), ...pk("Quick answers", "High"), ...step("tabs_close_mcp", { tabId: 2 }, "Closed tab 2.")] };
    const left = harness({ catalog: EFF, script: [one, g[1]!, shown, ...g.slice(2, 8), close("High"), again] });
    await left.runner.turn(ask());
    expect(left.store.seatTurns()[0]).toMatchObject({ restored: false });
    expect(left.restores.at(-1)).toEqual([SITE, { found: "Flash-Lite Low", left: "Flash-Lite High" }]);
    expect(users[0]).toContain('hover its "Thinking level" entry, without clicking, so that its list shows, and wait two seconds;');
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ restoreLevel: 1 });
    // Turn 221: the picker read at the close without the level shown is not put back, however the button reads.
    const bare = (model: string) => [...click(), ...js(S.picked!, pickedRead("gemini.google.com", NAME, { mode: "chat", model, effort: null })), ...key("Escape")];
    const blind = { lines: [...found("Flash-Lite", true), ...pk("Quick answers", "Low"), ...found("Flash-Lite", false), ...bare("Quick answers"), ...found("Flash-Lite", false), ...bare("Quick answers"), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] };
    const blindAgain = { lines: [...step("tabs_create_mcp", {}, "Created tab 2."), ...found("Flash-Lite", false), ...bare("Quick answers"), ...found("Flash-Lite", false), ...bare("Quick answers"), ...step("tabs_close_mcp", { tabId: 2 }, "Closed tab 2.")] };
    const unread = harness({ catalog: EFF, script: [one, g[1]!, shown, ...g.slice(2, 8), blind, blindAgain] });
    await unread.runner.turn(ask());
    expect(unread.store.seatTurns()[0]).toMatchObject({ restored: false });
    expect(unread.store.seatTurns()[0]!.timings).toMatchObject({ restoreLevel: 0 });
    expect(unread.restores.at(-1)).toEqual([SITE, { found: "Flash-Lite Low", left: "Flash-Lite; the thinking level not read" }]);
  });

  // Card w3e (turn 222, 00:28Z, 24 November): the picked code gives each checked item's whole text, and gemini's carry a
  // second line ("Low\nFast and efficient", measured 00:33Z); the level was read as none and the turn not restored.
  it("reads the thinking level from checked items as the page gives them, description and all (card w3e)", async () => {
    const pk = (model: string, effort: string) => [...click(), ...js(S.picked!, pickedRead("gemini.google.com", NAME, { mode: "chat", model, effort })), ...key("Escape")];
    const one = { lines: [...opening(), ...found("Flash-Lite", false), ...pk("Quick answers", "Low"), ...click(), ...found("Flash-Lite", true), ...pk("Quick answers", "Low"), ...click(), ...found("Flash", true)] };
    const close = (after: string) => ({ lines: [...found("Flash-Lite", true), ...pk("Quick answers", "Low"), ...found("Flash-Lite", false), ...pk("Quick answers", "Medium"), ...found("Flash-Lite", false), ...pk("Quick answers", after), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] });
    const g = goodScript();
    const shown = { lines: [...pk("Quick answers", "Low")] };
    const h = harness({ catalog: EFF, script: [one, g[1]!, shown, ...g.slice(2, 8), close("Low")] });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
    expect(h.store.seatTurns()[0]!.by).toMatchObject({ effort: "Low" });
    expect(h.store.seatTurns()[0]).toMatchObject({ restored: true });
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ asFoundBy: 1, restoreLevel: 1 });
    // And the confirm's own look: an effort named, the button showing none, the picker's checked level with its line.
    expect(pickedShows({ checked: ["Quick answers\n4 Hydrogen", "Medium\nBalanced depth"], items: ["Thinking level"], slider: null }, "Quick answers", null, "Medium", ["Low", "Medium", "High"])).toBe(true);
    expect(pickedShows({ checked: ["Quick answers\n4 Hydrogen", "Low\nFast and efficient"], items: ["Thinking level"], slider: null }, "Quick answers", null, "Medium", ["Low", "Medium", "High"])).toBe(false);
  });

  // Card w3d (the manager's addition): a put-back owed where the turn's session ended before its close names the effort
  // as found too, so the daemon's own put-back does not restore the model alone.
  it("owes the as-found with its thinking level where the session ends before its close (card w3d)", async () => {
    const pk = (model: string, effort: string) => [...click(), ...js(S.picked!, pickedRead("gemini.google.com", NAME, { mode: "chat", model, effort })), ...key("Escape")];
    const one = { lines: [...opening(), ...found("Flash-Lite", false), ...pk("Quick answers", "Low"), ...click(), ...found("Flash-Lite", true), ...pk("Quick answers", "Low"), ...click(), ...found("Flash", true)] };
    const h = harness({ catalog: EFF, script: [one, { exit: true }] });
    await h.runner.turn(ask());
    await idle(h.runner);
    expect(h.store.seatRestoreOwed(SITE)).toMatchObject({ found: "Flash-Lite Low" });
  });

  it("asks nothing more where no effort is named, and never reads gemini's picker for the page as found", async () => {
    const h = harness({ script: goodScript() });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.some((u) => u.includes("Open the model picker"))).toBe(false);
  });
});

// Card w3c (turn 219, 22:07Z, 23 November): asked for "Extra High", the driver put Work's slider on its last stop, "Max".
describe("an effort named with its stop's place (card w3c)", () => {
  it("gives the stop's place among the mode's values, and the effort alone where the catalog holds none", () => {
    expect(effortPlace("Extra High", ["Light", "Medium", "High", "Extra High", "Max"])).toBe('"Extra High" (stop 4 of 5, counted from the left: "Light", "Medium", "High", "Extra High", "Max")');
    expect(effortPlace("High", null)).toBe('"High"');
    expect(effortPlace("Ultra", ["Light", "Max"])).toBe('"Ultra"');
  });
});

// Card ph2 (24 November, turn 247): an as-found not read at the close, once a selection may have been made, raises the
// restore row with words of its own; never a silent null, and no debt, as there is nothing to pay back to.
describe("an as-found not read at the close (card ph2)", () => {
  // Card ph2 on a one-message site: a blank reading between the as-found and the temporary chat (a page not yet drawn)
  // is dropped, so it never stands for the page as found.
  it("drops a blank reading between the as-found and the temporary chat on a one-message site", async () => {
    const blank = js(S.found, { seat: "found", box: true, model: null, temporary: false, path: "/app", replies: 0 });
    const one = { lines: [...opening(), ...found("Flash-Lite", false), ...click(), ...blank, ...found("Flash-Lite", true), ...click(), ...click(), ...found("Flash", true)] };
    const h = harness({ script: goodScript({ one }) });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true });
    await idle(h.runner);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ phase1Found: 4, phase1Blank: 1, phase1Fit: 1 });
    expect(h.store.seatTurns()[0]!.timings?.["asFoundUnread"]).toBeUndefined();
    expect(h.restores).toEqual([["gemini.google.com", null]]);
  });

  // Card ph2: on a one-message site, a temporary turn whose drawn readings never show the temporary chat off before it is
  // on has no as-found (on chatgpt.com the as-found is read in its own message first, so it cannot arise there).
  it("reads no as-found where no reading shows the temporary chat off before it is on, and judges nothing by another", async () => {
    const allOn = { lines: [...opening(), ...found("Flash-Lite", true), ...click(), ...found("Flash-Lite", true), ...click(), ...click(), ...found("Flash", true)] };
    const h = harness({ script: goodScript({ one: allOn }) });
    await h.runner.turn(ask());
    await idle(h.runner);
    const record = h.store.seatTurns()[0]!;
    expect(record.timings).toMatchObject({ phase1Fit: 0, asFoundBy: 0, asFoundUnread: 1 });
    expect(h.restores.at(-1)).toMatchObject(["gemini.google.com", { found: "(not read)" }]);
    expect(h.store.seatRestoreOwed("gemini.google.com")).toBeFalsy();
  });

  it("raises the restore row with its own words on a site whose button is its reading", async () => {
    const blank = js(S.found, { seat: "found", box: true, model: null, temporary: false, path: "/app", replies: 0 });
    const one = { lines: [...opening(), ...blank, ...click(), ...found("Flash-Lite", true), ...click(), ...click(), ...found("Flash", true)] };
    const h = harness({ script: goodScript({ one }) });
    await h.runner.turn(ask());
    await idle(h.runner);
    expect(h.restores.at(-1)).toEqual(["gemini.google.com", { found: "(not read)", left: "Flash-Lite", words: "the page as found was not read; check gemini.google.com's model" }]);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ asFoundUnread: 1 });
    expect(h.store.seatTurns()[0]).toMatchObject({ restored: false });
    expect(h.store.seatRestoreOwed("gemini.google.com")).toBeFalsy();
  });
});

// Card lb1: the page's switch names a mode only where exactly one catalog mode stands among its pressed items.
describe("the mode a page's own switch names (card lb1)", () => {
  const modes = [
    { id: "chat", label: "Chat", via: ["ChatGPT", "Chat"], models: [], values: null },
    { id: "work", label: "Work", via: ["Work"], models: [], values: null },
  ];
  it("takes the one mode named by its label or its last step, and none where two or none are named", () => {
    expect(modeShown(["Work"], modes)?.id).toBe("work");
    expect(modeShown(["Chat", "Temporary"], modes)?.id).toBe("chat");
    expect(modeShown(["chat"], modes)?.id).toBe("chat");
    expect(modeShown(["Chat", "Work"], modes)).toBeNull();
    expect(modeShown(["Temporary"], modes)).toBeNull();
    expect(modeShown([], modes)).toBeNull();
    expect(modeShown(undefined, modes)).toBeNull();
  });
});

// Plan d2354a3 (turns 322, 323, 324 on gemini): the traces said `sent` and `generating`, and nothing had been sent; a
// dialog stood over the page, the driver's tool results arrived all the same, and the draft outlived the close.
describe("a send that did not happen is read by our code, not taken from the driver's tool results (plan d2354a3)", () => {
  const holding = (dlg: number) => ({ lines: [...js(S.done, { seat: "done", stop: false, send: true, streaming: null, replies: 0, dlg }), ...js(S.replySum, { seat: "reply_sum", len: 0, fnv: 0 }), ...js(S.box, boxOf(TEXT))] });
  const emptied = { lines: [...settled(REPLY).lines, ...js(S.box, { ...boxOf(""), len: 0 })] };
  const closeBox = (len: number) => ({ lines: [...click(), ...js(S.box, { ...boxOf(TEXT), len }), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] });
  const card = { seat: "card", found: true, how: "dialog", role: "dialog", tag: "div", n: 2, labels: ["Cancel", "Agree"], len: 30, text: "A reminder about creating videos" };

  it("stops after two polls that find the input still in the box: sent false, no `sent` or `generating`, the box read at the close, Escape once for the dialog", async () => {
    const g = goodScript() as { lines: string[] }[];
    const h = harness({ script: [g[0]!, g[1]!, g[2]!, g[3]!, holding(1), holding(1), { lines: js(S.card, card) }, closeBox(0)] });
    const answer = await h.runner.turn(ask({ deadlineMs: Date.now() + 600_000 }));
    expect(answer).toMatchObject({ ok: false, error: "failed", sent: false });
    expect(answer).not.toHaveProperty("retry");
    expect(answer.ok ? "" : answer.detail).toBe("gemini.google.com showed a dialog the turn may not accept; the box still held the input 2 polls after the send, with no reply or stop control: nothing was sent");
    expect(answer).toMatchObject({ kind: "dialog" });
    await idle(h.runner);
    const row = h.store.seatTurns()[0]!;
    expect(row.timings).toMatchObject({ polls: 2, boxHeld: 2, boxLeft: 0, cardRead: 1, lastDlg: 1 });
    const statuses = (answer as { trace?: { status: string }[] }).trace ?? [];
    expect(statuses.map((t) => t.status)).toEqual(["opened", "selected"]);
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    const closing = users.at(-1)!;
    expect(closing).toContain("press Escape once");
    expect(closing).toContain("not Agree, Accept, Continue or Cancel");
    expect(closing).toContain(`run this code: ${S.box}`);
    expect(users.filter((u) => u.startsWith("Wait ten seconds")).every((u) => u.includes(S.box))).toBe(true);
    // The dialog's own words stay in the event only, never in the answer.
    expect(JSON.stringify(answer)).not.toContain("reminder");
    expect(h.events.find((e) => e.type === "seat.failed")!.msg).toContain('"Cancel","Agree"');
    expect(row.restored).toBe(true);
  }, 30_000);

  it("counts a draft the close could not clear (boxLeft 1), and leaves a turn that did send alone", async () => {
    const g = goodScript() as { lines: string[] }[];
    const h = harness({ script: [g[0]!, g[1]!, g[2]!, g[3]!, holding(1), holding(1), { lines: js(S.card, card) }, closeBox(387)] });
    expect(await h.runner.turn(ask({ deadlineMs: Date.now() + 600_000, requestId: "bw-2" }))).toMatchObject({ ok: false, error: "failed", sent: false });
    await idle(h.runner);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ boxHeld: 2, boxLeft: 1 });
    // The box emptied at the first poll: sent, generating, and the turn goes on to its answer; no box code at the close.
    const sent = harness({ script: goodScript({ poll1: emptied }) });
    expect(await sent.runner.turn(ask())).toMatchObject({ ok: true });
    await idle(sent.runner);
    expect(sent.store.seatTurns()[0]!.timings).not.toHaveProperty("boxLeft");
    const users = sent.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.at(-1)).not.toContain(S.box);
  }, 30_000);

  it("runs once more in a fresh session where no dialog stood and nothing was sent", async () => {
    const g = goodScript() as { lines: string[] }[];
    const first = [g[0]!, g[1]!, g[2]!, g[3]!, holding(0), holding(0), closeBox(0)];
    const h = harness({ script: { sessions: [first, goodScript()] } });
    expect(await h.runner.turn(ask({ deadlineMs: Date.now() + 600_000 }))).toMatchObject({ ok: true });
    expect(h.events.filter((e) => e.type === "seat.retried")).toHaveLength(1);
  }, 30_000);

  // Plan ade03cc (turns 322 and 326): the box emptied, no conversation was made, no reply ever showed.
  it("reads the page's path and alert once at the fourth poll where no reply, stop control or picture showed, and says the alert in the timeout", async () => {
    const g = goodScript() as { lines: string[] }[];
    const quiet = { lines: [...js(S.done, { seat: "done", stop: false, send: true, streaming: null, replies: 0 }), ...js(S.replySum, { seat: "reply_sum", len: 0, fnv: 0 }), ...js(S.box, { ...boxOf(""), len: 0 })] };
    const look = { lines: [...js(S.found, { seat: "found", box: true, model: "Flash", temporary: false, path: "/app", replies: 0 })] };
    const hold = { hold: true, lines: [...js(S.done, { seat: "done", stop: false, send: true, streaming: null, replies: 0 })] };
    const h = harness({ least: 0, script: [g[0]!, g[1]!, g[2]!, g[3]!, quiet, quiet, quiet, quiet, look, hold, closeBox(0)] });
    const answer = await h.runner.turn(ask({ deadlineMs: Date.now() + 5_000 }));
    expect(answer).toMatchObject({ ok: false, error: "timeout" });
    expect(answer.ok ? "" : answer.detail).toBe("no answer by the deadline");
    await idle(h.runner);
    // No files, so the files reader is not in the page's code: the alert is not read.
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ polls: 5, boxHeld: 0, noReplyPath: 0, noReplyReplies: 0, noReplyAlert: -1 });
    const users = h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
    expect(users.filter((u) => u.startsWith(`Run this code: ${S.found}`))).toHaveLength(1);
    expect(users.filter((u) => u.startsWith(`Run this code: ${S.found}`) && u.includes(S.files))).toHaveLength(0);
  }, 30_000);

  // Turn 328 (build 4ff7e13): the fourth poll found a stop control up and the look was skipped for good.
  it("counts the polls that showed a stop control and the poll the page's path moved and came back, and looks at the first quiet poll from the fourth on", async () => {
    const g = goodScript() as { lines: string[] }[];
    const poll = (stop: boolean, path: string) => ({ lines: [...js(S.done, { seat: "done", stop, send: !stop, streaming: null, replies: 0, path }), ...js(S.replySum, { seat: "reply_sum", len: 0, fnv: 0 }), ...js(S.box, { ...boxOf(""), len: 0 })] });
    const look = { lines: js(S.found, { seat: "found", box: true, model: "Flash", temporary: false, path: "/app", replies: 0 }) };
    const hold = { hold: true, lines: [...js(S.done, { seat: "done", stop: false, send: true, streaming: null, replies: 0 })] };
    const h = harness({ least: 0, script: [g[0]!, g[1]!, g[2]!, g[3]!, poll(false, "/app"), poll(true, "/app/abc"), poll(true, "/app/abc"), poll(true, "/app/abc"), poll(false, "/app"), look, hold, closeBox(0)] });
    const answer = await h.runner.turn(ask({ deadlineMs: Date.now() + 5_000 }));
    expect(answer).toMatchObject({ ok: false, error: "timeout" });
    await idle(h.runner);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ stopPolls: 3, pathMoved: 2, pathBack: 5, noReplyPath: 0, noReplyReplies: 0 });
    expect(S.boot!).toContain("path:location.pathname");
  }, 30_000);

  it("on a turn with a file, the site's alert is read as well and said in the timeout's detail (turn 326's shape)", async () => {
    const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("circle of our own")]);
    const claim: SeatFileClaim = { n: 1, kind: "image", mime: "image/png", bytes: PNG.length, sha256: createHash("sha256").update(PNG).digest("hex"), name: "circle.png", path: "bridge-outbox/o/bw-1/1", data: PNG };
    const shows = (pics: number, alert: string | null = null) => js(S.files, { seat: "files", box: true, pics, busy: 0, alert });
    const g = goodScript() as { lines: string[] }[];
    const quiet = { lines: [...js(S.done, { seat: "done", stop: false, send: true, streaming: null, replies: 0 }), ...js(S.replySum, { seat: "reply_sum", len: 0, fnv: 0 }), ...js(S.box, { ...boxOf(""), len: 0 })] };
    const look = { lines: [...js(S.found, { seat: "found", box: true, model: "Flash", temporary: true, path: "/app", replies: 0 }), ...shows(1, "Something went wrong")] };
    const wait = () => step("computer", { action: "wait", duration: 2, tabId: 1 }, "Waited" + tabs(HOME));
    const paste = { lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...wait(), ...shows(1)] };
    const hold = { hold: true, lines: [...js(S.done, { seat: "done", stop: false, send: true, streaming: null, replies: 0 })] };
    const h = harness({ least: 0, setImage: async () => true, script: [g[0]!, g[1]!, { lines: shows(0) }, paste, g[2]!, { lines: shows(1) }, g[3]!, quiet, quiet, quiet, quiet, look, hold, closeBox(0)] });
    const answer = await h.runner.turn(ask({ files: [claim], deadlineMs: Date.now() + 8_000 }));
    expect(answer).toMatchObject({ ok: false, error: "timeout" });
    expect(answer.ok ? "" : answer.detail).toBe('no answer by the deadline; the page showed "Something went wrong"');
    await idle(h.runner);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ noReplyPath: 0, noReplyAlert: 1 });
  }, 30_000);

  it("a dialog the driver names after the send is looked at once by our code: the box still holding the input is nothing sent", async () => {
    const g = goodScript() as { lines: string[] }[];
    const look = { lines: [...js(S.done, { seat: "done", stop: false, send: true, streaming: null, replies: 0, dlg: 1 }), ...js(S.box, boxOf(TEXT))] };
    const h = harness({ script: [g[0]!, g[1]!, g[2]!, { lines: [...key("Return")], said: "A consent dialog about terms stands over the page" }, look, { lines: js(S.card, card) }, closeBox(0)] });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: false, error: "failed", sent: false });
    expect(answer).not.toHaveProperty("retry");
    expect(answer.ok ? "" : answer.detail).toBe("gemini.google.com showed a dialog the turn may not accept");
    await idle(h.runner);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ boxHeld: 1, cardRead: 1, boxLeft: 0 });
  }, 30_000);
});

// Card s7 (plan 2026-12-07 07:51, turn 320; the store's seat.put_back events of 7 December 09:29Z and 12:44Z): gemini's
// button names the model and never the level, and its picker lists tasks. The daemon's own put-back labelled what it read
// by the picker's checked item ("Deeper analysis Low") where every turn labels it by the button's model and the level
// ("Neon Low"), so an owed "Neon Low" was never paid; and a Task turn, which reads no picker, judged a levelled debt by
// the button alone and raised not_restored. Here: the catalog's own Flash-Lite model under the item "Quick answers".
describe("gemini's levelled put-back owed (card s7)", () => {
  const OWED = "Flash-Lite Low";
  const EFFORT = { label: "Thinking level", kind: "effort", values: ["Low", "Medium", "High"], positions: null, notes: {} };
  const WITH_LEVEL = { ...CATALOG, modes: CATALOG.modes.map((m) => (m.id === "chat" ? { ...m, effort: EFFORT } : m)) } as SeatCatalog;
  const taskAsk = () => ask({ mode: "task", chat: "ordinary", acting: true, step: "respond" });
  const pk = (item: string, level: string | null) => [...click(), ...js(S.picked!, pickedRead(SITE, NAME, { mode: "chat", model: item, effort: level, description: "3.5 Flash-Lite" })), ...key("Escape")];
  const nav = () => step("navigate", { url: HOME, tabId: 1 }, `Navigated to ${HOME}` + tabs(HOME));
  /** The daemon's put-back message: a new chat, the choice, a fresh new chat, each read (button, then picker). */
  const retry = (first: string | null, chosen: string | null, last: string | null) => ({
    lines: [...opening(), ...js(S.boot!, { seat: "boot", again: false }), ...found("Flash-Lite", false), ...pk("Quick answers", first), ...click(), ...found("Flash-Lite", false), ...pk("Quick answers", chosen), ...nav(), ...found("Flash-Lite", false), ...pk("Quick answers", last), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")],
  });
  const settle = async (h: ReturnType<typeof harness>) => {
    await new Promise((done) => setTimeout(done, 50));
    await idle(h.runner);
    for (let i = 0; i < 100 && h.store.seatRestoreOwed(SITE)?.tries === 0; i++) await new Promise((done) => setTimeout(done, 25));
  };
  const putBackEvents = (h: ReturnType<typeof harness>) => h.events.filter((e) => e.type === "seat.put_back").map((e) => e.msg);

  it("does not judge a levelled debt by the button where the turn reads no picker: kept, nothing raised", async () => {
    const h = harness({ catalog: WITH_LEVEL });
    h.store.oweSeatRestore(SITE, OWED, 1);
    expect(await h.runner.turn(taskAsk())).toMatchObject({ ok: true });
    await idle(h.runner);
    expect(h.restores).toEqual([]);
    expect(h.store.seatRestoreOwed(SITE)).toMatchObject({ found: OWED });
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ restoreUnjudged: 1 });
    // The same debt in a chat turn, which reads the picker, is judged: the level is not read at the close, so it stands unmet.
    const chat = harness({ catalog: WITH_LEVEL });
    chat.store.oweSeatRestore(SITE, OWED, 1);
    await chat.runner.turn(ask());
    await idle(chat.runner);
    expect(chat.store.seatTurns()[0]!.timings).not.toHaveProperty("restoreUnjudged");
    expect(chat.restores.length).toBeGreaterThan(0);
    // A debt without a level is judged by the button as before: the new chat read "Flash-Lite", the debt says otherwise.
    const plain = harness({ catalog: WITH_LEVEL });
    plain.store.oweSeatRestore(SITE, "Flash", 1);
    await plain.runner.turn(taskAsk());
    await idle(plain.runner);
    expect(plain.restores.length).toBeGreaterThan(0);
    expect(plain.store.seatTurns()[0]!.timings).not.toHaveProperty("restoreUnjudged");
  });

  it("pays a levelled debt by the daemon's own put-back, read as the button's model and the level, naming the picker's own item", async () => {
    const h = harness({ putBackRetry: true, catalog: WITH_LEVEL, script: { sessions: [goodScript(), [retry("Low", "Low", "Low")]] } });
    h.store.oweSeatRestore(SITE, OWED, 1);
    expect(await h.runner.turn(taskAsk())).toMatchObject({ ok: true });
    await settle(h);
    expect(h.store.seatRestoreOwed(SITE)).toBeNull();
    expect(h.store.seatTurns()).toHaveLength(1);
    expect(putBackEvents(h)).toEqual([`${SITE}: the daemon's own put-back read the owed "${OWED}" (it read "${OWED}"); counted as no turn`]);
    const put = h.said().filter((m) => m.type === "user").map((m) => m.message!.content).find((c) => c.startsWith("You are putting a site's model choice back"))!;
    // The picker's own item and its second line, from the catalog, not the button's word "Flash-Lite" as an item.
    expect(put).toContain('in the model picker choose "Quick answers" (the item whose second line reads "3.5 Flash-Lite"), then set the effort to "Low" (stop 1 of 3');
  });

  it("does not pay it where the level read is another, or where no level was read", async () => {
    for (const [first, chosen, last] of [["Low", "Low", "Medium"], ["Low", "Medium", "Medium"], [null, null, null]] as const) {
      const h = harness({ putBackRetry: true, catalog: WITH_LEVEL, script: { sessions: [goodScript(), [retry(first, chosen, last)]] } });
      h.store.oweSeatRestore(SITE, OWED, 1);
      await h.runner.turn(taskAsk());
      await settle(h);
      expect(h.store.seatRestoreOwed(SITE), `${first} ${chosen} ${last}`).toMatchObject({ found: OWED, tries: 1 });
      expect(putBackEvents(h)[0]).toContain(`did not read the owed "${OWED}"`);
      // Judged by what was read, not for want of a reading.
      expect(putBackEvents(h)[0]).toContain("; 3 readings, ");
    }
  });

  it("knows a debt's effort values and a model's picker item from the catalog, only where one mode holds them", () => {
    const modes = modeKeysOf(WITH_LEVEL.modes);
    expect(owedEffortValues(modes, OWED, null)).toEqual(["Low", "Medium", "High"]);
    expect(owedEffortValues(modes, "Unknown Low", null)).toEqual(["Low", "Medium", "High"]);
    expect(owedEffortValues(modes, OWED, "task")).toBeNull();
    expect(owedEffortValues(modeKeysOf(CATALOG.modes), OWED, null)).toBeNull();
    expect(catalogItem("Flash-Lite", modes)).toBe("Quick answers\n3.5 Flash-Lite");
    expect(catalogItem("Flash", modes)).toBe("All-around help\n3.8 Flash");
    expect(catalogItem("Neon", modes)).toBeUndefined();
  });
});

describe("a site that is another node's to use (card V4)", () => {
  it("is refused before anything opens; and again, with nothing opened, when it goes while the turn waits for the browser", async () => {
    const away = harness({ elsewhere: () => true });
    expect(await away.runner.turn(ask())).toMatchObject({ ok: false, turnId: null, error: "unavailable", kind: "elsewhere", sent: false });
    expect(away.spawned).toEqual([]);
    let looks = 0;
    const late = harness({ elsewhere: () => ++looks > 1 });
    const answer = await late.runner.turn(ask());
    expect(answer).toMatchObject({ ok: false, error: "unavailable", kind: "elsewhere", sent: false });
    expect(answer).not.toHaveProperty("retry");
    expect(late.spawned).toEqual([]);
    expect(late.pasted).toEqual([]);
    expect(late.runner.busy).toBe(false);
  });

  it("card P1c: says `retry: true` (and `sent: false`) exactly when a live peer holds the site then", async () => {
    const held = harness({ elsewhere: () => true, peerHolds: () => true });
    const answer = await held.runner.turn(ask());
    expect(answer).toMatchObject({ ok: false, turnId: null, error: "unavailable", kind: "elsewhere", sent: false, retry: true });
    expect(held.spawned).toEqual([]);
    // The hold goes between the look and the page: still nothing sent, still retry.
    let looks = 0;
    const late = harness({ elsewhere: () => ++looks > 1, peerHolds: () => true });
    expect(await late.runner.turn(ask())).toMatchObject({ ok: false, kind: "elsewhere", sent: false, retry: true });
    // No live peer holds it (the hold has lapsed, or none is read): no retry.
    const none = harness({ elsewhere: () => true, peerHolds: () => false });
    const refused = await none.runner.turn(ask());
    expect(refused).toMatchObject({ ok: false, kind: "elsewhere", sent: false });
    expect(refused).not.toHaveProperty("retry");
  });

  it("goes on for a run by hand on this machine", async () => {
    const h = harness({ elsewhere: () => true });
    expect(await h.runner.turn(ask({ byHand: true }))).toMatchObject({ ok: true });
    await idle(h.runner);
  });
});

// Card SE1 (turns 391, 394, 399, 404, 407, 410: "the open picker's checked item named the model, its slider at 0 of 2 (stop 1 of 3)"): the numbers a refused stop leaves.
describe("what the open picker leaves on the record for a stop refused (card SE1)", () => {
  const five = ["Instant", "6.2 Sol Medium", "6.2 Sol High", "6.3 Astra Light", "6.3 Astra Medium"];
  const picked = { checked: ["Default\nRecommended set of models"], items: ["Model", "Older models"], slider: { now: 0, max: 2 }, line: "Instant, 1 of 3." };
  it("tells a 3-stop slider against the mode's 5 and the picker's own line naming the requested effort, and the gate stays closed", () => {
    expect(pickerNumbers(picked, "Instant", five)).toEqual({ pkChecked: 1, pkItems: 2, pkStops: 3, pkValues: 5, pkLine: 1, pkLineN: 1, pkLineM: 3 });
    // Card SE1b: where the counts differ, the stop counts as shown only by the picker's own line (the next test); with no line it is refused: never sent on a model that is not confirmed.
    expect(pickedShows({ ...picked, line: null }, "Default", null, "Instant", five)).toBe(false);
    expect(pickedShows({ ...picked, slider: { now: 0, max: 4 } }, "Default", null, "Instant", five)).toBe(true);
  });
  // Card SE1b: where the counts differ the page's own line says the stop; nothing else does.
  it("shows a stop of a slider whose count differs only by the picker's own line, whole and fitting the slider", () => {
    const say = (line: string | null | undefined, now = 0, max = 2) => pickedShows({ ...picked, slider: { now, max }, line }, "Default", null, "Instant", five);
    expect(say("Instant, 1 of 3.")).toBe(true);
    expect(say("instant , 1 of 3")).toBe(true);
    for (const line of [null, undefined, "", "High, 1 of 3.", "Instant, 2 of 3.", "Instant, 1 of 5.", "6.2 Sol Instant, 1 of 3.", "Instant, 1 of 3. Extra", "Insta"]) expect(say(line), String(line)).toBe(false);
    // The page's own line is the evidence either way: at the slider's third stop of 3 a line "Instant, 3 of 3." names that place as Instant.
    expect(say("Instant, 3 of 3.", 2)).toBe(true);
    expect(say("High, 3 of 3.", 2)).toBe(false);
    // The model is still the checked item: another model with the right line is not shown, nor an effort that is no value of the mode.
    expect(pickedShows({ ...picked, checked: ["GPT-6 Luna"], line: "Instant, 1 of 3." }, "Default", null, "Instant", five)).toBe(false);
    expect(pickedShows({ ...picked, line: "Quick, 1 of 3." }, "Default", null, "Quick", five)).toBe(false);
    // A bare "Medium" is not "6.2 Sol Medium" (the manager's rule 2): the effort whole, never its last word.
    const slider = { now: 1, max: 2 };
    expect(pickedShows({ ...picked, slider, line: "Medium, 2 of 3." }, "Default", null, "6.2 Sol Medium", five)).toBe(false);
    expect(pickedShows({ ...picked, slider, line: "6.2 Sol Medium, 2 of 3." }, "Default", null, "6.2 Sol Medium", five)).toBe(true);
    // A place asked as the effort is read as before.
    expect(pickedShows({ ...picked, line: "Instant, 1 of 3." }, "Default", null, "stop 1 of 3", five)).toBe(true);
    expect(lineSays("Instant, 1 of 3.", { now: 0, max: 2 }, "Instant")).toBe(true);
  });
  it("says another effort, no line and no slider as such, with nothing of the page's words", () => {
    expect(pickerNumbers({ ...picked, line: "High, 3 of 3." }, "Instant", five)).toMatchObject({ pkLine: 0, pkLineN: 3, pkLineM: 3 });
    expect(pickerNumbers({ checked: [], items: [], slider: null, line: null }, "Instant", null)).toEqual({ pkChecked: 0, pkItems: 0, pkStops: -1, pkValues: -1, pkLine: -1 });
    expect(JSON.stringify(pickerNumbers(picked, "Instant", five))).not.toMatch(/Default|Instant|Recommended/);
  });
});

// Card TF1b: the gates of the three groups below. A gate is made through `gateFile`, and every one still closed at the end of its test is opened by `afterEach`, so that a test that fails
// before it writes the gate does not leave the stand-in (`waitFile` in test/fixtures/seats/fake-seat-claude.mjs) polling for its two-minute limit. Registered after the file's own `afterEach`, so it runs before that removes `dir`.
const gateFiles: string[] = [];
const gateFile = (name: string): string => {
  const file = join(dir, name);
  gateFiles.push(file);
  return file;
};
afterEach(() => {
  for (const file of gateFiles.splice(0)) if (existsSync(dirname(file)) && !existsSync(file)) writeFileSync(file, "go");
});

// Card EA1 (contract §5.9, last bullet): a web seat's answer goes out as soon as it is read whole; the page is put back after, and the runner stays busy until that ends.
// Turn 413: the answer was read at ~05:47:00Z, `done` waited for the close (111 s) and the page cancelled at 05:48:09Z.
describe("an answer written before the page is put back (card EA1)", () => {
  const settle = async (ms: number) => void (await new Promise((done) => setTimeout(done, ms)));
  const gated = (file: string, over: object = {}) => goodScript({ five: { waitFile: file, lines: [...click(), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")], ...over } as { lines: string[] } });

  it("answers with the text, the links' counts and the record's `answered` before the close has run; the row, the restore and the event follow its end", async () => {
    const gate = gateFile("close-gate");
    const h = harness({ early: true, script: gated(gate) });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: true, response: { text: expect.stringContaining("SEAT-OK a1b2c3"), by: { chat: "temporary" } } });
    // Answered, and the page is not back: busy, putting back, no end written, no completion said.
    expect(h.runner.busy).toBe(true);
    expect(h.runner.puttingBack).toBe(true);
    // Card EA1b: the row is the answer's own at once: ok, its figures, `restored` unknown; the event follows the real end.
    expect(h.store.seatTurns()[0]).toMatchObject({ outcome: "ok", restored: null, replyChars: expect.any(Number) });
    expect(h.store.seatTurns()[0]!.finishedAt).not.toBeNull();
    expect(h.events.some((e) => e.type === "seat.completed")).toBe(false);
    writeFileSync(gate, "go");
    await h.runner.backDone();
    expect(h.runner.busy).toBe(false);
    expect(h.runner.puttingBack).toBe(false);
    const row = h.store.seatTurns()[0]!;
    expect(row).toMatchObject({ outcome: "ok", restored: true });
    expect(row.finishedAt).not.toBeNull();
    expect(row.timings).toMatchObject({ answered: expect.any(Number), restore: expect.any(Number) });
    // The answer came before the putting back ended: `answered` is under the whole run's time, and the gate held the close for at least 100 ms.
    expect(h.events.filter((e) => e.type === "seat.completed")).toHaveLength(1);
    expect(h.restores).toEqual([[SITE, null]]);
  }, 20_000);

  it("keeps the runner busy until the putting back ends, so a hand-over of the seat asked for meanwhile waits (the hold's `busy` hook is the runner's)", async () => {
    const gate = gateFile("close-gate");
    const h = harness({ early: true, script: gated(gate) });
    await h.runner.turn(ask());
    const seen: boolean[] = [];
    for (let i = 0; i < 4; i++) {
      await settle(40);
      seen.push(h.runner.busy);
    }
    expect(seen).toEqual([true, true, true, true]);
    writeFileSync(gate, "go");
    await h.runner.backDone();
    expect(h.runner.busy).toBe(false);
  }, 20_000);

  it("a second turn asked for during the putting back waits for it and then runs; it is never refused busy", async () => {
    const gate = gateFile("close-gate");
    const h = harness({ early: true, script: { sessions: [gated(gate), goodScript()] } });
    await h.runner.turn(ask({ requestId: "bw-1" }));
    let second: unknown = null;
    const next = h.runner.turn(ask({ requestId: "bw-2", fromBridge: true, deadlineMs: Date.now() + 900_000 })).then((a) => (second = a));
    await settle(150);
    expect(second, JSON.stringify(second)).toBeNull();
    writeFileSync(gate, "go");
    await next;
    expect(second).toMatchObject({ ok: true });
    await h.runner.backDone();
    expect(h.store.seatTurns().map((t) => t.outcome)).toEqual(["ok", "ok"]);
  }, 30_000);

  it("a cancel after the answer changes nothing: the page is still put back, restored, and nothing more is said of it", async () => {
    const gate = gateFile("close-gate");
    let cancelled = false;
    const statuses: string[] = [];
    const h = harness({ early: true, script: gated(gate) });
    const answer = await h.runner.turn(ask({ cancelled: () => cancelled, onStatus: (s) => statuses.push(s) }));
    expect(answer.ok).toBe(true);
    const before = statuses.length;
    cancelled = true;
    writeFileSync(gate, "go");
    await h.runner.backDone();
    expect(h.store.seatTurns()[0]).toMatchObject({ outcome: "ok", restored: true });
    // The close's own work (its selection back, its tab closed) says nothing more to the request's status list.
    expect(statuses.length).toBe(before);
    expect(h.said().filter((m) => m.type === "user").map((m) => m.message!.content).at(-1)).toContain("Now put the page back");
  }, 20_000);

  it("a cancel before the answer wins: the turn stops where it can and the answer is the cancelled one, never an ok", async () => {
    const h = harness({ early: true, script: goodScript() });
    const answer = await h.runner.turn(ask({ cancelled: () => true }));
    expect(answer).toMatchObject({ ok: false, error: "cancelled" });
    await h.runner.backDone();
    expect(h.runner.puttingBack).toBe(false);
  }, 20_000);

  it("a putting back that fails after the answer touches nothing of it: the restore row for the owner is raised and the row says not restored", async () => {
    const wrong = { lines: [...step("tabs_create_mcp", {}, "Created tab 2."), ...found("Flash", false), ...found("Flash", false), ...step("tabs_close_mcp", { tabId: 2 }, "Closed tab 2.")] };
    const gate = gateFile("close-gate");
    const h = harness({ early: true, script: [...gated(gate, { lines: [...found("Flash", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")] }), wrong] });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: true });
    expect(h.restores).toEqual([]);
    writeFileSync(gate, "go");
    await h.runner.backDone();
    expect(h.restores).toEqual([[SITE, { found: "Flash-Lite", left: "Flash" }]]);
    expect(h.store.seatTurns()[0]).toMatchObject({ outcome: "ok", restored: false });
  }, 20_000);

  it("a session that dies in the putting back still ends the turn: the row is written, the runner is freed and the failure is the owner's row", async () => {
    const gate = gateFile("close-gate");
    const h = harness({ early: true, script: gated(gate, { exit: true, lines: [] }) });
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: true });
    writeFileSync(gate, "go");
    await h.runner.backDone();
    expect(h.runner.busy).toBe(false);
    const row = h.store.seatTurns()[0]!;
    expect(row.finishedAt).not.toBeNull();
    expect(row.restored).not.toBe(true);
  }, 20_000);

  it("leaves a failure and a long start answered as they were: no early answer, the record at the answer", async () => {
    const empty = "Gemini said\n\n  ";
    const script = goodScript({ poll1: settled(empty), poll2: settled(empty), four: { lines: [...js(S.reply(0), { seat: "reply", offset: 0, len: empty.length, part: empty })] } });
    const h = harness({ early: true, script });
    const failed = await h.runner.turn(ask());
    expect(failed).toMatchObject({ ok: false });
    await h.runner.backDone();
    expect(h.store.seatTurns()[0]!.timings).not.toHaveProperty("answered");
  }, 20_000);
});

describe("a turn whose answer has gone out is not a failed turn (card EA1b)", () => {
  const settle = async (ms: number) => void (await new Promise((done) => setTimeout(done, ms)));
  const gated = (file: string, over: object = {}) => goodScript({ five: { waitFile: file, lines: [...click(), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")], ...over } as { lines: string[] } });

  it("stays ok, restored unknown, when the daemon stops in the putting back: the start-up sweep takes nothing that was answered", async () => {
    const gate = gateFile("close-gate");
    const h = harness({ early: true, script: gated(gate) });
    await h.runner.turn(ask());
    expect(h.store.failRunningSeatTurns()).toBe(0);
    expect(h.store.seatTurns()[0]).toMatchObject({ outcome: "ok", restored: null, error: null });
    writeFileSync(gate, "go");
    await h.runner.backDone();
  }, 20_000);

  it("stays ok, with its error saying the putting back did not finish, when the session dies in it; the event is `seat.completed`, never `seat.failed`", async () => {
    const gate = gateFile("close-gate");
    const h = harness({ early: true, script: gated(gate, { exit: true, lines: [] }) });
    await h.runner.turn(ask());
    writeFileSync(gate, "go");
    await h.runner.backDone();
    const row = h.store.seatTurns()[0]!;
    expect(row, JSON.stringify(row)).toMatchObject({ outcome: "ok", restored: null, error: expect.stringContaining("putting back") });
    expect(row.finishedAt).not.toBeNull();
    expect(h.events.filter((e) => e.type === "seat.failed")).toEqual([]);
    expect(h.events.filter((e) => e.type === "seat.completed")).toHaveLength(1);
    expect(h.events.find((e) => e.type === "seat.completed")!.msg).toContain("restored unknown");
  }, 20_000);

  it("a request for the whole turn (`whole`) is answered only when the page is put back, and its row says so at once", async () => {
    const gate = gateFile("close-gate");
    const h = harness({ early: true, script: gated(gate) });
    let answered = false;
    const turn = h.runner.turn(ask({ whole: true })).then((a) => ((answered = true), a));
    await settle(300);
    expect(answered).toBe(false);
    writeFileSync(gate, "go");
    expect(await turn).toMatchObject({ ok: true });
    expect(h.store.seatTurns()[0]).toMatchObject({ outcome: "ok", restored: true });
    expect(h.runner.puttingBack).toBe(false);
  }, 20_000);

  it("joins the real runner and the daily test: the test's turn comes back with the page put back, and `restored` read from the store at once is true", async () => {
    const gate = gateFile("close-gate");
    const h = harness({ early: true, script: gated(gate) });
    const choice = { mode: "chat", modelLabel: "All-around help", effort: null };
    const catalog = { modes: [{ id: "chat", models: [{ label: "All-around help", state: null, names: null }], effort: null }] } as unknown as SeatCatalog;
    const asked: unknown[] = [];
    let t = Date.parse("2026-12-24T09:00:00Z");
    // The test's own request goes to the real runner as it stands (its `whole` included); the runner's catalog is the harness's, so the site, the mode and the model are the harness's.
    const turn = async (request: { requestId?: string | null; whole?: true; input: { content: unknown }[] }) => {
      asked.push(request);
      setTimeout(() => writeFileSync(gate, "go"), 200);
      const a = await h.runner.turn(ask({ ...(request.whole ? { whole: true as const } : {}), requestId: request.requestId ?? "daily" }));
      if (!a.ok || !("response" in a)) return a;
      const nonce = /NONCE-([0-9a-f]+)/.exec(String(request.input[0]!.content))![1];
      return { ...a, response: { ...a.response, text: `${a.response.text}\nNONCE-${nonce}`, by: { ...a.response.by, modelLabel: "All-around help" } } };
    };
    const events: { level: string; type: string; msg: string }[] = [];
    const result = await dailyTest(
      {
        enabled: () => true,
        levels: () => ({ [SITE]: { 1: choice } }) as never,
        catalog: () => catalog,
        busy: () => false,
        turn: turn as never,
        restored: (id) => h.store.seatTurns(20).find((r) => r.id === id)?.restored ?? null,
        record: (e) => events.push(e),
        note: () => undefined,
        now: () => new Date(t),
        sleep: async (ms) => void (t += ms),
      },
      SITE,
      true,
    );
    expect(result, JSON.stringify(events)).toMatchObject({ result: "passed" });
    expect(asked).toHaveLength(1);
    expect((asked[0] as { whole?: true }).whole).toBe(true);
    await h.runner.backDone();
  }, 30_000);
});

describe("a request that comes while a page is only being put back (card EA1c)", () => {
  const settle = async (ms: number) => void (await new Promise((done) => setTimeout(done, ms)));
  const gated = (file: string, over: object = {}) => goodScript({ five: { waitFile: file, lines: [...click(), ...found("Flash-Lite", false), ...step("tabs_close_mcp", { tabId: 1 }, "Closed tab 1.")], ...over } as { lines: string[] } });
  const outcomes = (h: { store: Store }) => h.store.seatTurns().map((t) => [t.outcome, t.restored]);

  it("the owner's own route, which waits for no turn, waits for the page and is then answered", async () => {
    const gate = gateFile("close-gate");
    const h = harness({ early: true, script: { sessions: [gated(gate), goodScript()] } });
    await h.runner.turn(ask());
    let second: unknown = null;
    const next = h.runner.turn(ask()).then((a) => (second = a));
    await settle(150);
    expect(second, JSON.stringify(second)).toBeNull();
    writeFileSync(gate, "go");
    await next;
    expect(second).toMatchObject({ ok: true });
    await h.runner.backDone();
    expect(outcomes(h)).toEqual([["ok", true], ["ok", true]]);
  }, 30_000);

  it("is refused busy at once where the turn that holds the runner has not answered yet, and where its own deadline leaves no room", async () => {
    const gate = gateFile("close-gate");
    const h = harness({ early: true, script: gated(gate) });
    const first = h.runner.turn(ask({ whole: true }));
    await settle(50);
    // The daily test's turn is not answered before its page is back: the runner is busy with a turn.
    expect(h.runner.puttingBack).toBe(false);
    expect(await h.runner.turn(ask())).toMatchObject({ ok: false, error: "rate_limited", kind: "busy", sent: false });
    writeFileSync(gate, "go");
    await first;

    const gate2 = gateFile("close-gate-2");
    const g = harness({ early: true, script: gated(gate2) });
    await g.runner.turn(ask());
    expect(g.runner.puttingBack).toBe(true);
    expect(await g.runner.turn(ask({ deadlineMs: Date.now() + 1_000 }))).toMatchObject({ ok: false, error: "rate_limited", kind: "busy", sent: false });
    writeFileSync(gate2, "go");
    await g.runner.backDone();
  }, 30_000);

  it("is refused busy where a waiting client's turn starts first, once the page is back", async () => {
    const [gate, gate2] = [gateFile("close-gate"), gateFile("close-gate-2")];
    const h = harness({ early: true, script: { sessions: [gated(gate), gated(gate2)] } });
    await h.runner.turn(ask());
    const client = h.runner.turn(ask({ fromBridge: true, deadlineMs: Date.now() + 900_000, whole: true }));
    const route = h.runner.turn(ask());
    await settle(50);
    writeFileSync(gate, "go");
    expect(await route).toMatchObject({ ok: false, error: "rate_limited", kind: "busy", sent: false });
    writeFileSync(gate2, "go");
    expect(await client).toMatchObject({ ok: true });
  }, 30_000);

  it("the daily test's row says a putting back that did not finish, in the words of a client's", async () => {
    const gate = gateFile("close-gate");
    writeFileSync(gate, "go");
    const h = harness({ early: true, script: gated(gate, { exit: true, lines: [] }) });
    expect(await h.runner.turn(ask({ whole: true }))).toMatchObject({ ok: true });
    expect(h.store.seatTurns()[0]).toMatchObject({ outcome: "ok", restored: null, error: "the putting back did not finish" });
    expect(h.events.filter((e) => e.type === "seat.failed")).toEqual([]);
  }, 30_000);
});

// Card GL1 (turn 414, 24 December 2026): gemini's picker of 23 December ("Deeper analysis" over "Neon", no number). From 19 to 23 December the
// catalog had lost that row, so the page as found was kept as the button's "Neon" with no thinking level and owed so: no reading could match it
// (`levelBefore` and `levelAfter` -1, `restoreLevel` 0) and every turn renewed the debt.
describe("a thinking level that was never read, and the debt it leaves (card GL1)", () => {
  const VALUES = ["Low", "Medium", "High"];
  const EFFORT = { label: "Thinking level", kind: "effort", values: VALUES, positions: null, notes: {} };
  const row = (label: string, names: string | null) => ({ label, path: [], names, openrouter: null, state: null });
  const ROWS = [row("Auto", null), row("Everyday help", "4 Hydrogen"), row("Deeper analysis", "Neon"), row("Code & complex work", "4 Carbon")];
  const catalogOf = (models: typeof ROWS) => ({ ...CATALOG, modes: CATALOG.modes.map((m) => (m.id === "chat" ? { ...m, effort: EFFORT, models } : m)) }) as SeatCatalog;
  const DEC23 = catalogOf(ROWS);
  const LOST = catalogOf(ROWS.filter((m) => m.label !== "Deeper analysis"));
  const pk = (item: string, level: string | null) => [...click(), ...js(S.picked!, pickedRead(SITE, NAME, { mode: "chat", model: item, effort: level, ...(item === "Deeper analysis" ? { description: "Neon" } : {}) })), ...key("Escape")];
  /** The button as the page draws it: the model alone, or with the level's word behind it (a chat where one was set). */
  const button = (word: boolean, level: string | null) => (word && level ? `Neon ${level}` : "Neon");
  const deeper = (word: boolean, level: string | null, temporary = false) => [...found(button(word, level), temporary), ...pk("Deeper analysis", level)];
  const shut = (id = 1) => step("tabs_close_mcp", { tabId: id }, `Closed tab ${id}.`);
  const phase1 = (word: boolean, level: string | null) => ({ lines: [...opening(), ...deeper(word, level), ...click(), ...deeper(word, level, true), ...click(), ...click(), ...found("Neon", true)] });
  const confirm = { lines: [...pk("Deeper analysis", "Medium"), ...found("Neon", true)] };
  const typed = (model: string) => ({ lines: [...js(S.focus, { seat: "focus", ok: true }), ...key("cmd+v"), ...js(S.box, boxOf(TEXT)), ...found(model, true)] });
  /** The close: the turn's chat left, a new chat as it opens, the choice, the reading that is judged. */
  const close = (word: boolean, after: string) => ({ lines: [...deeper(word, "Medium", true), ...deeper(word, "Medium"), ...click(), ...deeper(word, after), ...shut()] });
  const level3 = () => ask({ modelLabel: "Deeper analysis", effort: "Medium" });
  const script = (word: boolean, asFound: string | null, after: string, ...more: { lines: string[] }[]) => [phase1(word, asFound), confirm, ...goodScript({ two: typed("Neon") }).slice(1, 8), close(word, after), ...more];
  const users = (h: ReturnType<typeof harness>) => h.said().filter((m) => m.type === "user").map((m) => m.message!.content);
  const of = (h: ReturnType<typeof harness>, type: string) => h.events.filter((e) => e.type === type).map((e) => e.msg);

  it("counts whether the picker as found had its level entry at all, apart from whether a level was read", async () => {
    // The new chat on "Auto", its picker with no "Thinking level" entry.
    const auto = [...found("Auto", false), ...click(), ...js(S.picked!, { seat: "picked", checked: ["Auto"], items: [], slider: null, line: null }), ...key("Escape")];
    const first = { lines: [...opening(), ...auto, ...click(), ...deeper(false, null, true), ...click(), ...click(), ...found("Neon", true)] };
    const h = harness({ catalog: DEC23, script: [first, confirm, ...goodScript({ two: typed("Neon") }).slice(1, 8), close(false, "Medium")] });
    expect(await h.runner.turn(level3())).toMatchObject({ ok: true });
    await idle(h.runner);
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ asLevelEntry: 0, asPkChecked: 1, pkLevelEntry: 1 });
  });

  for (const word of [false, true]) {
    const how = word ? "with the level's word on the button" : "with no level word on the button";

    it(`pays a debt that has no level with the level this turn found, ${how}`, async () => {
      const h = harness({ catalog: DEC23, script: script(word, "Low", "Low") });
      h.store.oweSeatRestore(SITE, "Neon", 1);
      const answer = await h.runner.turn(level3());
      expect(answer.ok ? "ok" : `${answer.error}: ${answer.detail}`).toBe("ok");
      expect(h.store.seatTurns()[0]).toMatchObject({ restored: true });
      expect(h.store.seatTurns()[0]!.timings).toMatchObject({ asFoundBy: 1, debtNoLevel: 1, restoreLevel: 1, levelBefore: 0, levelAfter: 1, restoreTry: 1, asLevelEntry: 1, pkLevelEntry: 1 });
      expect(h.store.seatRestoreOwed(SITE)).toBeNull();
      expect(of(h, "seat.put_back")).toEqual([`${SITE}: a turn's put-back read the owed "Neon" as "Neon Low" (its thinking level was never read; the one this turn found was put back); nothing is owed`]);
      expect(users(h).at(-1)).toContain('reads "Neon Low": in the model picker choose "Deeper analysis" (the item whose second line reads "Neon"), then set the effort to "Low" (stop 1 of 3');
    });

    it(`ends a debt that has no level where this turn could not read one either, and tries no more, ${how}`, async () => {
      const h = harness({ putBackRetry: true, catalog: DEC23, script: script(word, null, "Medium") });
      h.store.oweSeatRestore(SITE, "Neon", 1);
      expect(await h.runner.turn(level3())).toMatchObject({ ok: true });
      await idle(h.runner);
      expect(h.store.seatTurns()[0]).toMatchObject({ restored: false });
      expect(h.store.seatTurns()[0]!.timings).toMatchObject({ debtNoLevel: 1, restoreLevel: 0, levelBefore: -1, levelAfter: -1 });
      expect(h.store.seatRestoreOwed(SITE)).toBeNull();
      expect(of(h, "seat.put_back_ended")).toHaveLength(1);
      expect(of(h, "seat.put_back_ended")[0]).toContain('the owed "Neon"');
      expect(of(h, "seat.put_back_ended")[0]).toContain("is ended, not paid");
      // Said to the owner once, by the site's row; no second attempt and no put-back of the daemon's own, since nothing could pay it.
      expect(h.restores.at(-1)).toEqual([SITE, { found: "Neon; the thinking level not read", left: "Neon Medium" }]);
      expect(of(h, "seat.put_back")).toEqual([]);
      expect(h.spawned).toHaveLength(1);
      expect(users(h).some((u) => u.includes("The new chat still reads otherwise"))).toBe(false);
      // The level is not the driver's to guess.
      expect(users(h).at(-1)).toContain('choose so that the model button reads "Neon": in the model picker choose "Deeper analysis", and leave its "Thinking level" list as it is');
    });
  }

  it("makes no debt of a page as found whose level was not read", async () => {
    const h = harness({ catalog: DEC23, script: script(false, null, "Medium") });
    expect(await h.runner.turn(level3())).toMatchObject({ ok: true });
    expect(h.store.seatTurns()[0]).toMatchObject({ restored: false });
    expect(h.store.seatRestoreOwed(SITE)).toBeNull();
    expect(of(h, "seat.put_back_ended")).toEqual([]);
    expect(h.restores.at(-1)).toEqual([SITE, { found: "Neon; the thinking level not read", left: "Neon Medium" }]);
  });

  it("reads the level as found where the catalog does not hold the model (19 to 23 December), and puts it back", async () => {
    const one = { lines: [...opening(), ...deeper(false, "Low"), ...click(), ...deeper(false, "Low", true), ...click(), ...click(), ...found("Hydrogen", true)] };
    const shown = { lines: [...pk("Everyday help", "Medium"), ...found("Hydrogen", true)] };
    const end = { lines: [...found("Hydrogen", true), ...pk("Everyday help", "Medium"), ...found("Hydrogen", false), ...pk("Everyday help", "Medium"), ...click(), ...deeper(false, "Low"), ...shut()] };
    const h = harness({ catalog: LOST, script: [one, shown, ...goodScript({ two: typed("Hydrogen") }).slice(1, 8), end] });
    const answer = await h.runner.turn(ask({ modelLabel: "Everyday help", effort: "Medium" }));
    expect(answer.ok ? "ok" : `${answer.error}: ${answer.detail}`).toBe("ok");
    expect(h.store.seatTurns()[0]).toMatchObject({ restored: true });
    expect(h.store.seatTurns()[0]!.timings).toMatchObject({ asFoundBy: 1, restoreLevel: 1, levelBefore: 0, levelAfter: 1 });
    expect(h.store.seatRestoreOwed(SITE)).toBeNull();
  });

  it("gives the debt the level this turn read, where the put-back read wrong and where the session ended before it", async () => {
    const again = { lines: [...step("tabs_create_mcp", {}, "Created tab 2."), ...deeper(false, "High"), ...click(), ...deeper(false, "High"), ...shut(2)] };
    for (const steps of [script(false, "Low", "High", again), [phase1(false, "Low"), { exit: true }]]) {
      const h = harness({ catalog: DEC23, script: steps });
      h.store.oweSeatRestore(SITE, "Neon", 1);
      const since = h.store.seatRestoreOwed(SITE)!.owedSince;
      await h.runner.turn(level3());
      await idle(h.runner);
      expect(h.store.seatRestoreOwed(SITE)).toMatchObject({ found: "Neon Low", owedSince: since });
      expect(of(h, "seat.put_back_ended")).toEqual([]);
    }
  });

  it("the daemon's own put-back pays a debt with no level by its model, with or without the level's word on the button, and says so", async () => {
    for (const word of [false, true]) {
      const nav = step("navigate", { url: HOME, tabId: 1 }, `Navigated to ${HOME}` + tabs(HOME));
      const retry = { lines: [...opening(), ...js(S.boot!, { seat: "boot", again: false }), ...found("Hydrogen", false), ...click(), ...found(button(word, "Low"), false), ...nav, ...found(button(word, "Low"), false), ...shut()] };
      const h = harness({ putBackRetry: true, catalog: DEC23, script: { sessions: [goodScript(), [retry]] } });
      h.store.oweSeatRestore(SITE, "Neon", 1);
      await h.runner.turn(ask({ mode: "task", chat: "ordinary", acting: true, step: "respond" }));
      for (let i = 0; i < 200 && of(h, "seat.put_back").length === 0; i++) await new Promise((done) => setTimeout(done, 25));
      expect(of(h, "seat.put_back")).toEqual([`${SITE}: the daemon's own put-back read the owed "Neon" (it read "${button(word, "Low")}"); its thinking level was never read, so only the model is judged; counted as no turn`]);
      expect(h.store.seatRestoreOwed(SITE)).toBeNull();
    }
  }, 30_000);

  // The put-backs of 23 December 09:37Z and 24 December 14:20Z: "did not read the owed "Neon" (it read "Neon")", the reason dropped.
  it("the daemon's own put-back drops a blank reading before a drawn one, takes two right readings where nothing had to be chosen, and says why where it does not count", async () => {
    const nav = () => step("navigate", { url: HOME, tabId: 1 }, `Navigated to ${HOME}` + tabs(HOME));
    const read = (model: string) => found(model, false);
    const blank = () => js(S.found, { seat: "found", box: true, model: null, temporary: false, path: "/app", replies: 0 });
    const start = () => [...opening(), ...js(S.boot!, { seat: "boot", again: false })];
    const run = async (session: { lines: string[]; said?: string }) => {
      const h = harness({ putBackRetry: true, catalog: DEC23, script: { sessions: [goodScript(), [session]] } });
      h.store.oweSeatRestore(SITE, "Neon", 1);
      await h.runner.turn(ask({ mode: "task", chat: "ordinary", acting: true, step: "respond" }));
      for (let i = 0; i < 200 && of(h, "seat.put_back").length === 0; i++) await new Promise((done) => setTimeout(done, 25));
      return { owed: h.store.seatRestoreOwed(SITE)?.found ?? null, said: of(h, "seat.put_back")[0] ?? "" };
    };
    // A new chat not drawn at first, read once more, as the instruction asks.
    expect(await run({ lines: [...start(), ...read("Hydrogen"), ...click(), ...read("Neon"), ...nav(), ...blank(), ...read("Neon"), ...shut()] })).toMatchObject({ owed: null });
    // Already on the owed model, nothing chosen and no reading for it.
    expect(await run({ lines: [...start(), ...read("Neon"), ...nav(), ...read("Neon"), ...shut()] })).toMatchObject({ owed: null });
    // Two readings of which one is wrong, a page that is blank at the end, and a stop, do not count, and the reason is said.
    const two = await run({ lines: [...start(), ...read("Hydrogen"), ...click(), ...read("Neon"), ...shut()] });
    expect(two.owed).toBe("Neon");
    expect(two.said).toContain('(it read "Neon"; 2 readings, the one before the last "Hydrogen")');
    const last = await run({ lines: [...start(), ...read("Neon"), ...click(), ...read("Neon"), ...nav(), ...blank(), ...shut()] });
    expect(last.owed).toBe("Neon");
    expect(last.said).toContain('(it read "(no model button yet)"; 3 readings, the one before the last "Neon")');
    const stopped = await run({ lines: [...start(), ...read("Neon"), ...click(), ...read("Neon"), ...nav(), ...read("Neon"), ...shut()], said: "An upgrade prompt appeared" });
    expect(stopped.owed).toBe("Neon");
    expect(stopped.said).toContain("stopped: gemini.google.com showed a dialog the turn may not accept, 3 readings");
  }, 60_000);

  it("aims a debt with no level at the owed model with the level found; a debt that has one, or a mode without levels, stays as it is", () => {
    expect(debtAim("Neon", "Hydrogen Medium", VALUES)).toBe("Neon Medium");
    expect(debtAim("Neon", "Neon", VALUES)).toBe("Neon");
    expect(debtAim("Neon", null, VALUES)).toBe("Neon");
    expect(debtAim("Neon Low", "Neon High", VALUES)).toBe("Neon Low");
    expect(debtAim("Neon", "Neon Low", null)).toBe("Neon");
    expect(levelMissing("Neon", VALUES)).toBe(true);
    expect(levelMissing("Neon High", VALUES)).toBe(false);
    expect(levelMissing("Neon", null)).toBe(false);
  });
});
