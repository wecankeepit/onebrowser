/**
 * The page driver: a seat turn worked by plain code, with no AI model, for the plainest request only (the chat of gemini.google.com, chatgpt.com and claude.ai, the model as found or a
 * named one the page's button already shows, text in and text out). It exists because the other driver (src/seats/turn.ts's session) has Claude Code click through the page, so the Gemini app's own
 * allowance could be used only by spending Claude's.
 *
 * All the judging is here; onebrowser's extension (extension/worker.js, page.js) only carries out one order at a time in a tab of its own
 * (src/seats/page-line.ts). What a turn does: open the site's new chat in the background, see that the page is what the recipe says, turn the
 * temporary chat on where the request runs in one, paste the prompt, read the box back and compare it as the other driver does, press Send once, wait
 * for the reply's end, read it as markdown, close the tab.
 *
 * A page that isn't recognized ends the turn by name. Before Send was handed out that is `passOn`: nothing was sent, so the same request may go to the
 * other driver. After it the turn is over, whatever is not known: it is never sent again. A check stops the site as it does there, and is never passed
 * on. What looks like a sign-in page never stops the site from here: it may be a page still loading, or another Chrome profile with the same extension,
 * so before Send the other driver judges it, and after Send the next turn does.
 *
 * The record keeps counts and times only (`page…` in the turn's timings), never a word of the prompt, the reply or the page.
 */
import { CLOSE_WAIT_MS, type PageLine, type PageAnswer, type PageOrder, type PageRecipe, type PageSaid, type PageTab } from "./page-line.ts";
import type { SeatSite } from "./catalog.ts";
import { OTHER_ACCOUNT, readWho, type Look } from "./chrome-accounts.ts";
import type { SeatSelection } from "./resolve.ts";
import { canon, compose, fnv1a, gateForm, stripWrapper } from "./snippets.ts";
import { SITE_DRIVERS, type SiteDriver } from "./sites.ts";
import { buttonReads, LIMIT_WORDS, shows, siteErrorIn, stripStepLines, wordsOf, type SeatError, type SeatStatus, type SeatTurnRequest, type SessionOutcome, type Sibling } from "./turn.ts";

/** The sites this driver knows; config (`seats.page_driver`) switches each on. */
export const PAGE_SITES = ["gemini.google.com", "chatgpt.com", "claude.ai"] as const satisfies readonly SeatSite[];
export const PAGE_MODES = ["chat"] as const;
/**
 * The sites whose turns by code run beside Claude's driver on other sites, each in a line of its own (contract chrome-accounts §2). Not claude.ai: a turn there
 * sets a switch of the whole account first, which has to be put back by Claude's driver where that fails.
 */
export const LANE_SITES: readonly SeatSite[] = ["gemini.google.com", "chatgpt.com"];
/** Whether a site's button names its model, so that a request naming one can be judged by it. ChatGPT's shows the effort alone. */
export const NAMES_ITS_MODEL: Readonly<Record<SeatSite, boolean>> = { "gemini.google.com": true, "chatgpt.com": false, "claude.ai": true };

/** The worker looks every half minute, so a turn it hasn't taken after this long won't be taken. */
export const TAKE_MS = 45_000;
export const READY_MS = 40_000;
export const TEMPORARY_MS = 10_000;
export const PUT_MS = 15_000;
/** One step in the tools menu: a menu or a submenu shown, or the switch read as it was set. */
export const MENU_MS = 4_000;
/** After the site's stop control was pressed: how long its reply has to be seen ended. */
export const HALT_MS = 8_000;
/** One order's answer; the page is asked nothing that takes longer. */
export const ORDER_MS = 15_000;
/** Between two looks at the page: before the send, and while the reply is written. */
export const READ_EVERY_MS = 1_000;
export const LOOK_EVERY_MS = 2_000;
/** The reply is finished when it stands unchanged over this many looks, its bar shown and the stop control gone. */
export const STILL_LOOKS = 3;
/** Looks with no sign of a reply after which a dialog, or an input still in the box, ends the turn. */
export const NO_SIGN_LOOKS = 5;
/** Where the site marks nothing on a finished reply: this many still looks once its stop control was seen and is gone, and many more where it never was. */
export const STILL_LOOKS_STOPPED = 5;
export const STILL_LOOKS_UNMARKED = 15;

/** The words that show a temporary chat is on; the site's own rule (`temporary.on`) is page code, which an extension may not run from a string. A test holds the two together. */
export const TEMPORARY_ON = "Just stopping by?";
/** What gemini's form holds beside the model button and Send (sites.ts, card G3: three buttons with the box empty). Any other control there may be a tool that is on. */
export const KNOWN_CONTROLS = ["Open input menu", "Dictate"] as const;

/**
 * What this driver needs of a page beyond the site's recipe (sites.ts). Gemini's was measured. On the other two, `known` is the interface's usual labels, not
 * yet seen from here: a control under any other name ends the try before anything is typed, and its label is said in the event, for this list.
 */
const PAGE_OF: Readonly<Record<SeatSite, Pick<PageRecipe, "account" | "bar" | "writing" | "temporaryOn" | "temporaryMore" | "temporaryQuery" | "menu"> & { known: readonly string[] }>> = {
  // The site's `streaming` rule asks for this same bar, which is also what its `clutter` leaves out of the text.
  // Google's own bar names the account by its address, on every page. The other two are guesses until seen: a profile button that shows a name.
  "gemini.google.com": { account: { controls: 'a[href*="accounts.google.com"][aria-label*="@"],[aria-label^="Google Account"]', names: false }, bar: SITE_DRIVERS["gemini.google.com"].clutter, writing: null, temporaryOn: TEMPORARY_ON, known: KNOWN_CONTROLS },
  "chatgpt.com": { account: { controls: '[data-testid="accounts-profile-button"],[data-testid="profile-button"]', names: true }, bar: null, writing: null, temporaryOn: "Temporary chat", temporaryQuery: "temporary-chat=true", known: ["Add files", "Add photos", "Attach", "Dictate", "Start dictation", "Start voice", "Use voice", "Voice"] },
  "claude.ai": {
    account: { controls: '[data-testid="user-menu-button"]', names: true },
    bar: null,
    writing: '[data-is-streaming="true"]',
    temporaryOn: "You’re incognito",
    temporaryMore: ["You're incognito"],
    known: ["Add files", "Toggle menu", "Open menu", "Dictate", "Voice", "Use voice"],
    // sites.ts, card C1/C2: the row stands in "Plugins" > "Connectors".
    menu: { button: ["Add files", "Toggle menu", "Open menu"], path: ["Plugins", "Connectors"], row: "Claude in Chrome", mayBeOn: [...(SITE_DRIVERS["claude.ai"].tools.tolerated ?? []), "Memory"] },
  },
};

export function recipeOf(d: SiteDriver): PageRecipe {
  const of = PAGE_OF[d.site];
  return {
    home: new URL(d.home).pathname,
    account: of.account,
    box: d.box,
    send: d.send,
    stop: d.stop,
    reply: d.reply,
    bar: of.bar,
    writing: of.writing ?? null,
    product: d.product ? { button: d.product.button, wanted: d.product.wanted } : null,
    menu: of.menu ?? null,
    modelButton: d.modelButton,
    temporary: d.temporary.label,
    temporaryOn: of.temporaryOn,
    temporaryMore: of.temporaryMore ?? [],
    temporaryQuery: of.temporaryQuery ?? null,
    known: [...of.known, ...d.chatModes.map((m) => m.label), ...d.otherModes.map((m) => m.label)],
    otherModes: d.otherModes.map((m) => m.label),
    chips: d.citations,
    clutter: d.clutter,
    pictures: d.pictures,
    barePictures: d.barePictures,
    documents: d.documents,
    limit: LIMIT_WORDS.source,
  };
}

/**
 * Why this driver can't do the whole of a request, on one of the `sites` config names (`seats.page_driver`), or null where it can; every other one goes to the other driver as before. One paste is as
 * long as the site's own paste limit, over which the site makes a file of the text. A named model is taken here and judged on the page, by its button.
 */
export function pageWhyNot(request: SeatTurnRequest, sites: readonly string[]): string | null {
  const named = (v: unknown) => v !== undefined && v !== null;
  if (request.check) return "it can't check a long run";
  if (!sites.includes(request.site)) return "it is not switched on for this site on this computer";
  if (!(PAGE_MODES as readonly string[]).includes(request.mode)) return `it works the ${PAGE_MODES.join(", ")} mode only`;
  if (named(request.level)) return "it takes no level";
  if (!NAMES_ITS_MODEL[request.site as SeatSite] && (named(request.model) || named(request.modelLabel))) return `${request.site}'s button doesn't name its model, so a named one can't be confirmed`;
  if (named(request.effort) && !named(request.model) && !named(request.modelLabel)) return "it takes an effort only with a model";
  if (request.tools?.length) return "it turns on no tools";
  if (request.files?.length) return "it takes no files";
  if (request.links || request.long || request.acting) return "it reads no links, starts no long run and never acts";
  try {
    const limit = SITE_DRIVERS[request.site as SeatSite].pasteLimit;
    return compose(request.input).length <= limit ? null : `the input is over the ${limit} characters it can paste at once`;
  } catch {
    return "the input holds no text";
  }
}

export function pageTakes(request: SeatTurnRequest, sites: readonly string[]): boolean {
  return pageWhyNot(request, sites) === null;
}

export interface PageJob {
  line: PageLine;
  driver: SiteDriver;
  selection: SeatSelection;
  text: string;
  /** For a named model, as the other driver judges its button: the mode's effort values and its other models. */
  values?: readonly string[] | null;
  siblings?: readonly Sibling[];
  /** Where the site has a switch of the whole account that a turn needs off (sites.ts, `actingOffForAccount`): its mark kept before it is clicked, and cleared once it reads on again. */
  ownSwitch?: { mark: () => Promise<void>; clear: () => void };
  /** Which account the page is in to, looked at before anything is typed: the key for its mark, whether one was read there before, and what is said of it (src/seats/chrome-accounts.ts). */
  accounts?: { key: string; reads: (chrome: string | null) => boolean; saw: (chrome: string | null, look: Look) => "out" | "other" | null };
  /** The request's chat is an ordinary one; else a temporary one is turned on. */
  ordinary: boolean;
  deadline: number;
  cancelled: () => boolean;
  onStatus: (status: SeatStatus, at: string) => void;
  now?: () => number;
  /** A test's: every wait and limit divided by this. */
  hurry?: number;
}

const flag = (said: PageSaid, name: string): boolean => said[name] === true;
const count = (said: PageSaid, name: string): number => (typeof said[name] === "number" && Number.isFinite(said[name]) ? (said[name] as number) : 0);
const words = (said: PageSaid, name: string): string => (typeof said[name] === "string" ? (said[name] as string) : "");
/** The model button's text. */
const button = (said: PageSaid): string => words(said, "model").trim().slice(0, 80);

/**
 * Whether the model button stands on the named model, and its effort where one is named, for certain. The other driver's own reading of its button decides; and
 * since nothing here can look in the picker, an effort the button doesn't show, a text that would do for another of the mode's models too, and one with a word
 * that is none of the model's or an effort's all count as no.
 */
function standsOn(site: SeatSite, text: string, want: { modelLabel: string; names: string | null; effort: string | null }, values: readonly string[], siblings: readonly Sibling[]): boolean {
  const { shown, effortUnseen, router } = buttonReads(site, text, want, values, siblings);
  if (!shown || effortUnseen || router) return false;
  const itself = { label: want.modelLabel, names: want.names };
  if (siblings.some((o) => shows(text, o.label, o.names, null, [itself, ...siblings.filter((s) => s !== o)]))) return false;
  const known = new Set([want.modelLabel, want.names, ...values].flatMap(wordsOf));
  return wordsOf(text).every((w) => known.has(w));
}

/** Why a turn stopped: thrown inside, answered outside. `passOn`: nothing was sent and the other driver may try. */
class Stop extends Error {
  readonly error: SeatError;
  readonly passOn: boolean;
  constructor(error: SeatError, detail: string, passOn: boolean) {
    super(detail);
    this.error = error;
    this.passOn = passOn;
  }
}

/** The counts of the reply's elements, as the extension names them: short plain names and whole numbers, whatever it sent. */
function countsOf(said: PageSaid): Record<string, number> {
  const found = said["counts"];
  if (typeof found !== "object" || found === null) return {};
  return Object.fromEntries(Object.entries(found).filter(([name, n]) => /^[a-zA-Z]{1,16}$/.test(name) && Number.isSafeInteger(n)).slice(0, 24).map(([name, n]) => [`pageMd${name[0]!.toUpperCase()}${name.slice(1)}`, n as number]));
}

/** The reply without the site's own heading ("Gemini said"), which reads as a heading or a bold line where the page draws it as one. */
export function withoutLead(d: SiteDriver, text: string): string {
  const [first = "", ...rest] = text.split("\n");
  const plain = first.replace(/^#{1,6}\s+/, "").replaceAll("**", "").trim();
  if (plain && d.wrappers.some((w) => [plain, `${plain}\n`].some((line) => line.replace(w, "") === ""))) return rest.join("\n").trim();
  return stripWrapper(d, text);
}

export async function pageTurn(job: PageJob): Promise<{ outcome: SessionOutcome; passOn: boolean; unknown?: string[] }> {
  const { driver: d, line, text } = job;
  const page = recipeOf(d);
  const now = job.now ?? Date.now;
  const quick = (ms: number) => Math.max(1, ms / (job.hurry ?? 1));
  const wait = (ms: number) => new Promise((done) => setTimeout(done, quick(ms)));
  const counts: Record<string, number> = { pageDriver: 1 };
  /** The labels of controls beside the box that the recipe doesn't know, for the event and nothing else. */
  let unknown: string[] = [];
  let label: string | null = null;
  let gate: "passed" | "failed" | null = null;
  let rawDiffers: boolean | null = null;
  // Send has been handed out: the message may have been sent, and nothing may send it again.
  let sent = false;
  let tab: PageTab | null = null;
  let finished = false;

  const status = (s: SeatStatus) => job.onStatus(s, new Date(now()).toISOString());
  const by = () => ({ ...job.selection.by, chat: job.ordinary ? "ordinary" : "temporary", memory: null, memorySaved: null, label });
  /** Before the send, what isn't recognized is the other driver's to try; after it, the turn's end. */
  const stop = (error: SeatError, detail: string, passOn = true): Stop => new Stop(error, sent ? detail : `${detail}; nothing was sent`, passOn && !sent);
  const guard = () => {
    if (job.cancelled()) throw stop("cancelled", "the request was cancelled or expired; the turn stopped there", false);
    if (now() >= job.deadline) throw stop("timeout", "the reply had not finished by the deadline", false);
  };
  const ask = async (order: PageOrder, ms = ORDER_MS): Promise<PageAnswer> => {
    const answer = await tab!.ask(order, quick(ms));
    if (answer.said?.["broke"] !== undefined) counts["pageBroke"] = (counts["pageBroke"] ?? 0) + 1;
    return answer;
  };
  /** The walls that stop the site, as the other driver names them. */
  const walls = (said: PageSaid) => {
    if (flag(said, "chk")) throw stop("challenge", `${d.site} showed a verification check`, false);
  };

  /** The page read until `good` says so, or null at the end of `ms`. What stands in the way is thrown by name. */
  const read = async (ms: number, good: (said: PageSaid) => boolean): Promise<PageSaid | null> => {
    const until = now() + quick(ms);
    let away = 0;
    let asks = 0;
    let last: PageSaid | null = null;
    do {
      guard();
      const { said } = await ask({ do: "read", page });
      if (!said) throw stop("failed", "the extension stopped answering");
      if (said["gone"] === "closed") throw stop("failed", "the tab opened for the turn was closed");
      away = said["gone"] === "away" ? away + 1 : 0;
      // The page loaded and is not the site's: a sign-in page, a check or an error page, which the extension may not look at. The other driver can say which.
      if (away >= STILL_LOOKS) throw stop("failed", `the tab opened for the turn was not on ${d.site}'s page`);
      if (said["gone"] === undefined && said["broke"] === undefined) {
        walls(said);
        asks = flag(said, "ask") && !flag(said, "box") ? asks + 1 : 0;
        if (asks >= STILL_LOOKS) {
          counts["pageSignIn"] = 1;
          throw stop("failed", `${d.site}'s page showed a sign-in control and no prompt box`);
        }
        last = said;
        if (good(said)) return said;
      }
      await wait(READ_EVERY_MS);
    } while (now() < until);
    if (last) counts["pageLastBox"] = flag(last, "box") ? 1 : 0;
    return null;
  };

  /** A new, empty chat with nothing on it that this driver doesn't know. */
  const asExpected = (said: PageSaid) => {
    counts["pageForm"] = flag(said, "form") ? 1 : 0;
    counts["pageOtherControls"] = count(said, "other");
    counts["pageHidden"] = flag(said, "hidden") ? 1 : 0;
    counts["pageAtHome"] = flag(said, "home") ? 1 : 0;
    const others = said["others"];
    if (Array.isArray(others)) unknown = others.filter((o): o is string => typeof o === "string" && /^[\p{L}\p{N} ,.'&+()/:-]{1,40}$/u.test(o)).slice(0, 8);
    if (said["product"] === false) throw stop("failed", `${d.site} opened in another product than its chat`);
    // As in the other driver, a sign-in control beside the prompt box is no sign-in page; that driver judges it.
    if (flag(said, "ask")) throw stop("failed", `${d.site}'s page shows a sign-in control beside its prompt box`);
    if (flag(said, "dlg")) throw stop("failed", `${d.site} showed a dialog the turn may not accept`);
    if (count(said, "replies") > 0 || flag(said, "talk") || flag(said, "stop")) throw stop("failed", `${d.site} did not open on a new chat`);
    if (count(said, "boxLen") > 0) throw stop("failed", `${d.site}'s prompt box was not empty`);
    if (flag(said, "otherMode")) throw stop("failed", `${d.site} opened in another mode than its chat`);
    // Whether the model button stands in the box's form was measured on gemini alone.
    if ((!flag(said, "form") && d.site === "gemini.google.com") || count(said, "other") > 0) throw stop("failed", `the controls beside ${d.site}'s prompt box are not the ones onebrowser knows, so whether one of its tools is on is not known`);
  };

  /** Signed in to another account than the owner's own, the page is left before anything is typed. What can't be read stops nothing. */
  const itsAccount = async () => {
    const { accounts } = job;
    // An extension from before 0.7.0 doesn't know the order, and its Chrome has no name.
    if (!accounts || tab!.chrome === null) return;
    for (let looks = accounts.reads(tab!.chrome) ? STILL_LOOKS : 1; looks > 0; looks--) {
      const who = readWho((await ask({ do: "who", page, key: accounts.key })).said, accounts.key);
      counts["pageAccount"] = who.mark ? 1 : 0;
      if (who.mark || looks === 1) {
        if (accounts.saw(tab!.chrome, { is: "in", ...who }) !== "other") return;
        counts["pageOtherAccount"] = 1;
        throw stop("auth_required", `the owner's Chrome here is signed in to ${OTHER_ACCOUNT} on ${d.site}`, false);
      }
      await wait(READ_EVERY_MS);
    }
  };

  /** The account's own switch: read in the tools menu, set where it isn't as wanted, read again, the menu closed. What it was, or null where it couldn't be told or set. */
  let switched = false;
  /** Another tool or connector seen on in that menu which may not be: what it would let the answer reach isn't known, so the other driver judges it. */
  let toolsOn = 0;
  const setSwitch = async (want: "on" | "off"): Promise<"on" | "off" | null> => {
    const step = async (what: "open" | "enter" | "row" | "off" | "on" | "close", at?: number) => (await ask({ do: "menu", page, what, ...(at === undefined ? {} : { at }) })).said;
    const until = async (what: "open" | "enter" | "row", at: number | undefined, good: (said: PageSaid) => boolean): Promise<PageSaid | null> => {
      const end = now() + quick(MENU_MS);
      for (;;) {
        const said = await step(what, at);
        if (said) toolsOn = Math.max(toolsOn, count(said, "others"));
        if (said && good(said)) return said;
        if (now() >= end) return null;
        await wait(READ_EVERY_MS / 2);
      }
    };
    const found = (said: PageSaid) => flag(said, "found");
    const walk = async (): Promise<PageSaid | null> => {
      if (!(await until("open", undefined, found))) return null;
      for (let at = 0; at < page.menu!.path.length; at++) if (!(await until("enter", at, found))) return null;
      return until("row", undefined, found);
    };
    let was: "on" | "off" | null = null;
    try {
      const row = await walk();
      if (!row) return null;
      const stood = flag(row, "on") ? "on" : "off";
      if (want === "off" && toolsOn > 0) return null;
      if (stood !== want) {
        if (want === "off") {
          await job.ownSwitch!.mark();
          switched = true;
        }
        await step(want);
        const set = (said: PageSaid | null) => said !== null && found(said) && flag(said, "on") === (want === "on");
        // Some menus stay open as a row is clicked and some close: then it is opened again to read the row.
        const after = await until("row", undefined, (said) => set(said) || count(said, "items") === 0);
        if (!after || (!set(after) && !set(await walk()))) return null;
      }
      was = stood;
    } finally {
      const end = now() + quick(MENU_MS);
      let open = true;
      // Escape closes the innermost list; each is asked for until none stands.
      while (open && now() < end) {
        await step("close");
        await wait(READ_EVERY_MS / 4);
        const said = await step("row");
        open = said === null || count(said, "items") > 0;
      }
      if (open) was = null;
    }
    return was;
  };

  const run = async (): Promise<{ reply: string; images: number; documents: number }> => {
    let started = now();
    const lap = (name: string) => {
      counts[name] = Math.round(now() - started);
      started = now();
    };
    if (!line.present) throw stop("unavailable", "the owner's Chrome is not open, or onebrowser's extension is not loaded in it");
    tab = line.offer(d.site);
    const opened = await ask({ do: "open", url: d.home }, TAKE_MS);
    if (!opened.said) throw stop("unavailable", "the owner's Chrome is not open, or onebrowser's extension there did not take the turn");
    if (!flag(opened.said, "opened")) throw stop("unavailable", "the owner's Chrome is not open with a window a tab could be opened in");
    lap("pageTake");

    // The box and the model button; the button's text is what the answer says ran.
    let said = await read(READY_MS, (r) => flag(r, "box") && button(r) !== "");
    if (!said) throw stop("failed", `${d.site}'s page did not show its prompt box and its model button`);
    asExpected(said);
    await itsAccount();
    status("opened");
    lap("pageReady");
    if (!job.ordinary && !flag(said, "temp")) {
      const { said: clicked } = await ask({ do: "temporary", page });
      counts["pageTemporary"] = clicked ? count(clicked, "found") : -1;
      counts["pageButtons"] = clicked ? count(clicked, "buttons") : -1;
      counts["pageUnnamed"] = clicked ? count(clicked, "unnamed") : -1;
      if (!clicked || !flag(clicked, "clicked")) throw stop("failed", `${d.site}'s temporary chat control was not found`);
      said = await read(TEMPORARY_MS, (r) => flag(r, "temp") && flag(r, "box") && button(r) !== "");
      if (!said) throw stop("failed", "the temporary chat did not show as on");
      asExpected(said);
      lap("pageTemporaryMs");
    } else if (job.ordinary && flag(said, "temp")) throw stop("failed", "the chat opened as a temporary chat, and the request asks for an ordinary one");
    label = button(said);
    // A named model is worked only where the button already stands on it: nothing is chosen on the page.
    const { modelLabel, names, effort } = job.selection.by;
    if (modelLabel) {
      const sure = standsOn(d.site, label, { modelLabel, names, effort }, job.values ?? [], job.siblings ?? []);
      counts["pageNamed"] = sure ? 1 : 0;
      if (!sure) throw stop("unavailable", `${d.site}'s model button does not show for certain the model${effort ? " and effort" : ""} the request names`);
    }
    status("selected");

    // Claude on claude.ai can drive this very Chrome while its switch is on, so the switch is off for a turn, as with the other driver.
    if (job.ownSwitch) {
      const was = await setSwitch("off");
      counts["switched"] = switched ? 1 : 0;
      counts["pageToolsOn"] = toolsOn;
      if (toolsOn > 0) throw stop("failed", `${d.site}'s tools menu has another tool or connector on`);
      if (was === null) throw stop("failed", `the switch of ${d.site}'s own browser control could not be read or set in its tools menu`);
      lap("pageSwitchMs");
    }

    // The prompt in, and read back in the gate's one form, as the other driver judges its paste.
    guard();
    const want = gateForm(text);
    const { said: put } = await ask({ do: "put", page, text });
    if (!put || !flag(put, "put")) throw stop("failed", `${d.site}'s prompt box could not be filled`);
    counts["pagePasteTaken"] = flag(put, "taken") ? 1 : 0;
    const until = now() + quick(PUT_MS);
    for (;;) {
      guard();
      const { said: box } = await ask({ do: "box", page });
      if (!box || box["gone"] !== undefined) throw stop("failed", "the tab opened for the turn was lost");
      const raw = words(box, "text");
      const held = gateForm(raw);
      if (held === want) {
        rawDiffers = raw !== canon(raw);
        counts["reformatted"] = canon(raw) === canon(text) ? 0 : 1;
        if (flag(box, "send")) break;
      }
      if (now() >= until) {
        gate = "failed";
        if (held === want) throw stop("failed", `${d.site} showed no send control once the input was in`);
        throw stop("input_mismatch", `the box did not hold the input (${[...held].length} of ${[...want].length} characters${held.length === want.length ? ", another checksum" : ""})`);
      }
      await wait(READ_EVERY_MS / 2);
    }
    gate = "passed";
    lap("pageInput");

    // Send, once. Handed out, it counts as sent, whatever comes back, but for the extension's own word that it pressed nothing.
    guard();
    const pressed = await ask({ do: "send", page });
    sent = pressed.said ? pressed.said["pressed"] !== false : pressed.handed;
    if (!sent) {
      gate = "failed";
      counts["pageNotPressed"] = 1;
      throw stop("failed", `${d.site}'s page changed as Send was about to be pressed`);
    }
    if (!pressed.said) throw stop("failed", "the extension stopped answering as Send was pressed, so whether the message was sent is not known");
    status("sent");

    // The reply's end (or a picture's alone, on a site that answers so): the stop control gone, the reply's bar shown, and the text the same over a few looks.
    let still = 0;
    let held = "";
    let missed = 0;
    let begun = false;
    for (let looks = 1; ; looks++) {
      await wait(LOOK_EVERY_MS);
      if (job.cancelled()) guard();
      if (now() >= job.deadline) throw stop("timeout", "the reply had not finished by the deadline", false);
      const { said: at } = await ask({ do: "read", page });
      if (!at || at["gone"] !== undefined || at["broke"] !== undefined) {
        if (at?.["gone"] === "closed") throw stop("failed", "the tab was closed before the reply had finished");
        if (++missed >= STILL_LOOKS) throw stop("failed", "the page stopped answering before the reply had finished");
        continue;
      }
      missed = 0;
      walls(at);
      if (!flag(at, "pressed")) throw stop("failed", "the page was loaded anew before the reply had finished");
      if (flag(at, "ask") && !flag(at, "box")) {
        counts["pageSignIn"] = 1;
        throw stop("failed", `${d.site}'s page showed a sign-in control and no prompt box before the reply had finished`);
      }
      const replies = count(at, "replies");
      const len = count(at, "len");
      counts["pageLooks"] = looks;
      if (flag(at, "stop")) counts["pageStopLast"] = looks;
      if (flag(at, "bar") && counts["pageBarFirst"] === undefined) Object.assign(counts, { pageBarFirst: looks, pageBarLen: len });
      Object.assign(counts, { pageLen: len, pageLastStop: flag(at, "stop") ? 1 : 0, pageLastBar: flag(at, "bar") ? 1 : 0, pageLastReplies: replies, pageLastDialog: flag(at, "dlg") ? 1 : 0 });
      const pics = count(at, "pics");
      if (!begun && (replies > 0 || pics > 0 || flag(at, "stop"))) {
        begun = true;
        status("generating");
      }
      if (!begun) {
        if (flag(at, "limit")) throw stop("rate_limited", `${d.site} showed a usage limit`, false);
        if (looks >= NO_SIGN_LOOKS && flag(at, "dlg")) throw stop("failed", `${d.site} showed a dialog the turn may not accept`);
        if (looks >= NO_SIGN_LOOKS && count(at, "boxLen") > 0) throw stop("failed", "the box still held the input after Send was pressed, with no reply or stop control; Send was not pressed again");
      }
      const sum = `${replies}:${len}:${count(at, "sum")}:${pics}`;
      const ended = page.bar !== null ? flag(at, "bar") : !flag(at, "writing");
      still = ((replies > 0 && len > 0) || pics > 0) && ended && !flag(at, "stop") ? (sum === held ? still + 1 : 1) : 0;
      held = sum;
      const enough = page.bar !== null || page.writing ? STILL_LOOKS : counts["pageStopLast"] !== undefined ? STILL_LOOKS_STOPPED : STILL_LOOKS_UNMARKED;
      if (still < enough) continue;
      lap("pageReply");
      const { said: got } = await ask({ do: "reply", page });
      if (!got || typeof got["text"] !== "string") throw stop("failed", "the reply could not be read whole");
      // The reply moved on while it was read: looked at again from there.
      if (count(got, "len") !== len || count(got, "sum") !== count(at, "sum")) {
        still = 0;
        continue;
      }
      status("finished");
      finished = true;
      Object.assign(counts, countsOf(got));
      // The model's name as the page shows it beside the finished reply. Where the button is gone by then, the name it showed just before Send stands: the reply is
      // whole and can't be asked for again, and that name is the one the message went to.
      const last = button(got);
      if (last) label = last;
      else counts["pageLabelAtSend"] = 1;
      const whole = withoutLead(d, got["text"]);
      // As the other driver: the site's step lines ahead of the answer are left out; a reply of nothing else stays whole.
      const stepped = stripStepLines(whole, d.stepLines ?? []);
      if (stepped.dropped) counts["stepLines"] = stepped.dropped;
      return { reply: stepped.text ?? whole, images: count(got, "images"), documents: count(got, "documents") };
    }
  };

  const zero = { input: 0, output: 0, cacheRead: 0, cacheCreated: 0 };
  let outcome: SessionOutcome;
  let passOn = false;
  try {
    const { reply, images, documents } = await run();
    const measured = { gate: "passed" as const, rawDiffers, replyChars: reply.length, replyFnv: fnv1a(reply) };
    if (siteErrorIn(reply, d.errors, d.wrappers)) throw Object.assign(stop("site_error", `${d.site} showed its error where the reply goes; nothing was answered`), { measured });
    if (d.waiting.some((w) => w.test(reply.trim()))) throw Object.assign(stop("site_error", `${d.site}'s own tool stopped to ask the owner, and nothing answered it; the conversation waits in the owner's history`), { measured });
    if (reply === "" && images === 0) throw Object.assign(stop("failed", "the reply was empty"), { measured });
    outcome = {
      ok: true,
      page: true,
      text: reply,
      label,
      // A picture the site made unasked is counted, as the contract has it, and said not to have been brought back.
      media: { images, downloads: 0, documents, ...(images ? { notTaken: Array.from({ length: images }, (_, i) => ({ of: "image" as const, n: i + 1, reason: "noWay" as const })) } : {}) },
      error: "failed",
      detail: "",
      end: { outcome: "ok", error: null, by: by(), ...measured, timings: counts, steps: null, tokens: zero, restored: true },
      restore: null,
    };
  } catch (thrown) {
    const s = thrown instanceof Stop ? thrown : stop("failed", `the runner broke: ${(thrown as Error).message}`, false);
    passOn = s.passOn;
    const measured = (s as { measured?: object }).measured ?? {};
    outcome = {
      ok: false,
      page: true,
      placed: sent,
      text: "",
      label: null,
      error: s.error,
      detail: s.message,
      end: { outcome: "failed", error: s.message, by: label === null ? null : by(), gate, rawDiffers, replyChars: null, replyFnv: null, timings: counts, steps: null, tokens: zero, restored: null, ...measured },
      restore: null,
    };
  }
  /** A reply still being written could use what is switched on now: it is stopped first, and seen ended. */
  const ended = async (): Promise<boolean> => {
    if (!sent || finished) return true;
    const until = now() + quick(HALT_MS);
    do {
      const { said } = await ask({ do: "read", page });
      if (said && said["gone"] === undefined && said["broke"] === undefined && flag(said, "pressed") && !flag(said, "stop") && !flag(said, "writing")) return true;
      if (said && flag(said, "stop")) await ask({ do: "halt", page });
      await wait(READ_EVERY_MS);
    } while (now() < until);
    return false;
  };
  if (switched && tab) {
    const back = (await ended().catch(() => false)) ? await setSwitch("on").catch(() => null) : null;
    counts["switchedBack"] = back === null ? 0 : 1;
    if (back !== null) job.ownSwitch!.clear();
    // The mark stands: the next turn puts the switch back first, and this request is nobody else's until then.
    else passOn = false;
  }
  // Whatever happened, the reference ends here and the tab is closed; a close the extension didn't confirm raises the row for tabs left open.
  if (tab && !(await line.end(tab, quick(CLOSE_WAIT_MS)))) Object.assign(outcome, { tabsLeft: 1, tabsWhy: "the extension did not say that it closed the page driver's tab" });
  return { outcome, passOn, ...(unknown.length ? { unknown } : {}) };
}
