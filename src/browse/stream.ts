
import { claudeLimitWindows, FirstLine } from "../programs/claude-code.ts";
import type { ProgramLimitWindow } from "../programs/types.ts";

/**
 * Card D3c (step 5): where the plan's windows go that a daemon Claude Code stream states in its `rate_limit_event` lines (browse, search, a page
 * read, a seat's driver). The daemon sets it once at boot; a stream hands over the latest of each window when its call ends with a result. Numbers
 * and our own window names only. Unset, nothing is kept.
 */
export type RateLimitSink = (windows: readonly ProgramLimitWindow[], at: Date) => void;
let rateLimitSink: RateLimitSink | null = null;
export function setRateLimitSink(sink: RateLimitSink | null): void {
  rateLimitSink = sink;
}

const CHROME = "mcp__claude-in-chrome__";
/** The chrome tools that only look at or choose the browser; every other one acts in it. */
const CHOOSING = new Set(["list_connected_browsers", "select_browser"]);
/** A search call's tools: the two it is given, and the CLI's own answer tool for --json-schema. */
const SEARCHING = new Set(["WebSearch", "WebFetch", "StructuredOutput"]);
/** Claude in Chrome's tool for several actions in one use, refused (card t): its full name, for the runner's flag. */
export const BATCH = "mcp__claude-in-chrome__browser_batch";
/**
 * Card s1 (plan 3bc01a9): the page reads a seat driver never needs, disallowed on its spawn so the call fails and the
 * driver goes on with the runner's own code: the page's text and its accessibility tree (a 22:36Z probe's driver read
 * our own report so, unasked, on 17 November). `find` stays: the clicks go by it.
 */
export const PAGE_READS = ["mcp__claude-in-chrome__get_page_text", "mcp__claude-in-chrome__read_page"] as const;
/** The CLI's answer tool for --json-schema: a tool use, never a step against maxSteps (nor are CHOOSING's). */
const ANSWER = "StructuredOutput";

export interface BrowseRules {
  /** The owner's Chrome profiles on this computer, in preference order. */
  devices: readonly string[];
  /**
   * Card P1: the OS this daemon runs on, which decides what "on this computer" is by the extension's own `osPlatform`. Absent, a Mac, as this was before
   * linuxbox: the daemon's own runners pass `process.platform`, and a test that does not say is a Mac's.
   */
  platform?: NodeJS.Platform;
  hosts: readonly string[] | null;
  maxSteps: number;
  /**
   * A search call: no Chrome, only SEARCHING's tools. An answer call (card q1a): no tool at all, its only tool use the
   * structured answer (ANSWER); any other ends the call. Absent, a browse call.
   */
  mode?: "browse" | "search" | "answer";
  /**
   * A seat turn's scripts (card r1, plan 75fd8b2; the manager's addition 1): every javascript_tool use must run one of
   * these code strings, character for character, or the call ends (`snippet`); a result is handed to `onResult` only
   * under one of them. The page's text (a council's input, a seat's reply) is untrusted and the driving model reads it,
   * so a result counts only for code the runner wrote. Read at each use: the runner's set may change between phases.
   */
  snippets?: { allowed: () => ReadonlySet<string>; onResult: (code: string, text: string, failed: boolean) => void; named?: () => readonly (readonly [string, string])[] };
  /**
   * Keys that would send a message, while sending is not yet allowed (a seat turn before its gate): a computer `key`
   * action whose keys match ends the call (`send`). Read at each use; null allows any key.
   */
  forbidKeys?: () => RegExp | null;
  /**
   * Card u2 (plan 65e29de): the files a seat turn may set on a page's file input. With the rule, a file_upload whose
   * every path is not one of these, and any upload_image, ends the call (`tool`); without it, as before.
   */
  uploads?: () => readonly string[];
  /**
   * Card D2 (an account page read in the owner's Chrome): a page may show a key, and a model never sees one. With the
   * gate, the only Chrome tools the call may use are `tools`; the ones that hand back what the page holds (`reads`) are
   * refused until the call's own scan code has answered that the page is clean (`state` is `clear`); and once it answered
   * that it is not (`stop`), or gave no answer that could be read (`unreadable`), nothing but closing a tab is allowed. Each is a `tool` violation, so the call ends at the tool
   * use, before the extension acts. `onResult` sees every Chrome tool's result (its words, never kept here).
   */
  gate?: PageGate;
}

export interface PageGate {
  tools: readonly string[];
  reads: readonly string[];
  state: () => "scanning" | "clear" | "stop" | "unreadable";
  onResult?: (tool: string, text: string, failed: boolean) => void;
}

export interface BrowsePage {
  url: string;
  title: string | null;
  at: string;
}

export interface BrowseAction {
  at: string;
  tool: string;
  /** Host and path of the address it was given, when it was given one. */
  target: string | null;
  ok: boolean | null;
}

export type Violation =
  | { kind: "device_absent"; detail: string }
  | { kind: "wrong_device"; detail: string }
  | { kind: "before_device"; detail: string }
  | { kind: "steps"; detail: string }
  | { kind: "host"; detail: string }
  | { kind: "tool"; detail: string }
  | { kind: "batch"; detail: string }
  | { kind: "snippet"; detail: string }
  | { kind: "send"; detail: string };

/** How much of a denied call's own result is kept (card w3, plan a7d58bf). */
export const DENIAL_WORDS = 300;

/** A browser a list named, as the call's record keeps it. */
export interface ListedBrowser {
  deviceId: string;
  osPlatform: string | null;
}

export interface BrowseSummary {
  /** The allowlisted browser the call used, once one was chosen. */
  device: string | null;
  /** Every browser the call's list named. */
  listed: ListedBrowser[];
  model: string | null;
  version: string | null;
  /** The session's permission mode as its init line says (card w3, plan a7d58bf); null when it says none. */
  permissionMode: string | null;
  answer: unknown;
  pages: BrowsePage[];
  actions: BrowseAction[];
  steps: number;
  usage: Record<string, unknown> | null;
  /** The result line's modelUsage, per model: where a call's whole tokens and its web searches are counted. */
  modelUsage: Record<string, Record<string, unknown>> | null;
  /** Web searches it made, by modelUsage's webSearchRequests; null when the result line says nothing of them. */
  webSearches: number | null;
  durationMs: number | null;
  terminalReason: string | null;
  isError: boolean | null;
  /** The result line's permission_denials, each with `result`: its own tool result's words, cut to 300 characters (card w3). */
  permissionDenials: unknown[];
  /** Card s1: the driver's own screenshots and zooms, counted, not refused. */
  screens: number;
  /** Card u2 (plan d99a224): each file_upload the tool itself refused, its words cut to 200 characters. */
  uploadRefusals: string[];
  tabsOpened: number[];
  tabsLeftOpen: number[];
  violation: Violation | null;
  /** True once a `result` line arrived. */
  finished: boolean;
}

/** An address without its query or fragment: what a page is reported as. */
export function withoutQuery(url: string): string | null {
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) ? `${parsed.origin}${parsed.pathname}` : null;
  } catch {
    return null;
  }
}

/** Host and path, never a query. */
export function hostPath(url: string): string | null {
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) ? `${parsed.host}${parsed.pathname}` : null;
  } catch {
    return null;
  }
}

/**
 * Card NV1 (24 December: the Journal's renewal stopped at "host: navigate to an address, outside the hosts given" on an address the tool itself takes): the `navigate` tool takes "back" and
 * "forward" for the history, and an address without its scheme as https. Our rule had judged neither: `new URL("example.com")` throws, which the rule read as outside the hosts.
 * A scheme is what `^[a-z][a-z0-9+.-]*:` finds, except where the part before the colon is a host with a port (`example.com:8443/x`). Anything else that cannot be read (a leading slash, a space in
 * the host) stays unread, and refused.
 */
export function navigateAddress(url: string): string {
  const text = url.trim();
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(text) && !/^(?:[a-z0-9-]+\.)+[a-z0-9-]+:\d+(?:[/?#]|$)/i.test(text);
  return hasScheme || /^[/\\]/.test(text) ? text : `https://${text}`;
}

/** The history words the `navigate` tool takes: the landing is checked after it (`#left`), as for any navigation. */
const HISTORY = /^(?:back|forward)$/;

/**
 * What a refused address was, in words that carry no part of it: its host and path when it is a web page, else which kind (a scheme the browser does not take as a page, or no address at all).
 * Card NV1: the failure names the kind, so a refusal of `javascript:` is told from one of an address nobody could read.
 */
export function addressWords(url: string): string {
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) ? `${parsed.host}${parsed.pathname}` : `an address that is not a web page (${parsed.protocol})`;
  } catch {
    return "an address that cannot be read";
  }
}

/** Addresses a tab may hold that are no host's: an empty tab, a blank page, the new-tab page, a failed load's error page. */
const NO_HOST = /^(?:|about:blank|chrome:\/\/newtab\/?|chrome-error:\/\/.*)$/;

/**
 * Every tab address a chrome result reports (card v): its Tab Context lines ("• tabId N: "title" ("url")"), and the
 * availableTabs of a tabs_context_mcp answer (measured 10 November 2026: every result that acted on a tab carries the
 * group's tabs, new ones included). The address is read from the line's end, the last ("…") before it, whatever the
 * title holds (card w, plan cded70e): the title is the page's to choose, and a bare quote in it must not make the line
 * unread. Measured the same day, the extension escapes a title's quotes (`"He said \"hi\" today"`), but the read does
 * not lean on it. A line that begins as a tab line and gives no address is counted in `unread`, for the caller to end
 * the call on: a page's text can add lines, so it can end a call, never hide a tab.
 */
export function tabAddressesIn(text: string): { addresses: string[]; unread: number } {
  const addresses: string[] = [];
  let unread = 0;
  for (const line of text.split("\n")) {
    if (!/^\s*•\s*tabId \d+:/.test(line)) continue;
    const address = /\("([^"]*)"\)\s*$/.exec(line)?.[1];
    if (address === undefined) unread++;
    else addresses.push(address);
  }
  for (const match of text.matchAll(/\{"availableTabs":.*\}/g)) {
    try {
      const tabs = (JSON.parse(match[0]) as { availableTabs?: unknown }).availableTabs;
      if (Array.isArray(tabs)) for (const tab of tabs) if (typeof tab?.url === "string") addresses.push(tab.url);
    } catch {
      // Not the whole object on its line: its Tab Context lines still name the tabs.
    }
  }
  return { addresses, unread };
}

function hostAllowed(url: string, hosts: readonly string[]): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return hosts.some((allowed) => {
    const want = allowed.toLowerCase().replace(/^\*\./, "");
    return host === want || host.endsWith(`.${want}`);
  });
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (part && typeof part === "object" && (part as { type?: unknown }).type === "text" ? String((part as { text?: unknown }).text ?? "") : ""))
    .join("\n");
}

/** The browsers a list_connected_browsers result names: the JSON array it begins with. */
interface Browser {
  deviceId: string;
  osPlatform: string | null;
  isLocal: boolean;
  onThisComputer: boolean | null;
  inUse: boolean;
}

/**
 * Card P1: on this computer, by everything the extension says: the OS this daemon runs on (macOS: `mac…`; Linux: `linux…`, as the extension is to be
 * measured saying it on linuxbox), isLocal, and onThisComputer whenever it says that. Any other OS is never "here".
 */
export function onThisComputer(browser: Pick<Browser, "osPlatform" | "isLocal" | "onThisComputer">, platform: NodeJS.Platform = process.platform): boolean {
  const os = platform === "darwin" ? /^mac/i : platform === "linux" ? /^linux/i : null;
  return os !== null && os.test(browser.osPlatform ?? "") && browser.isLocal && browser.onThisComputer !== false;
}

/** On this Mac, by everything the extension says: macOS, isLocal, and onThisComputer whenever it says that. */
export function onThisMac(browser: Pick<Browser, "osPlatform" | "isLocal" | "onThisComputer">): boolean {
  return onThisComputer(browser, "darwin");
}

function browsersIn(text: string): Browser[] | null {
  const start = text.indexOf("[");
  if (start < 0) return null;
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === "[") depth++;
    else if (text[i] === "]" && --depth === 0) {
      try {
        const parsed = JSON.parse(text.slice(start, i + 1)) as Record<string, unknown>[];
        return parsed
          .filter((b) => typeof b["deviceId"] === "string")
          .map((b) => ({
            deviceId: b["deviceId"] as string,
            osPlatform: typeof b["osPlatform"] === "string" ? b["osPlatform"] : null,
            isLocal: b["isLocal"] === true,
            onThisComputer: typeof b["onThisComputer"] === "boolean" ? b["onThisComputer"] : null,
            inUse: b["inUse"] === true,
          }));
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** Every tab id a tab tool's answer names: "Tab ID: N", "tabId N", or an availableTabs entry. */
function tabIdsIn(text: string): number[] {
  const ids = new Set<number>();
  for (const match of text.matchAll(/\b(?:Tab ID:|tabId"?:?)\s*(\d{3,})/gi)) ids.add(Number(match[1]));
  return [...ids];
}

/** "• tabId N: "title" ("url")" lines: each tab's title as the extension last reported it. */
function titlesIn(text: string): Map<number, string> {
  const titles = new Map<number, string>();
  for (const match of text.matchAll(/tabId (\d+): "((?:[^"\\]|\\.)*)" \("([^"]*)"\)/g)) {
    const [, id, title, url] = match;
    if (title && title !== url) titles.set(Number(id), title);
  }
  return titles;
}

/** The only tools a closing message may use (card F2). */
const CLOSING_TOOLS = new Set(["tabs_context_mcp", "tabs_close_mcp"]);

/** Card G7: the Chrome tools about the session's own tab group, whose failures' words a turn's record keeps. */
const TAB_TOOLS = new Set(["tabs_context_mcp", "tabs_create_mcp", "tabs_close_mcp"]);

export class BrowseStream {
  readonly #rules: BrowseRules;
  readonly #now: () => Date;
  /** A search or answer call is held to the tools it was given from Claude Code's first line on, before any is used; a browse call has Chrome's many, held one by one. */
  readonly #first: FirstLine | null;
  readonly #uses = new Map<string, { tool: string; chrome: boolean; input: Record<string, unknown>; action: BrowseAction; snippet?: string }>();
  readonly #opened = new Set<number>();
  readonly #closed = new Set<number>();
  readonly #pageByTab = new Map<number, BrowsePage>();
  #deviceReady = false;
  /** Tool uses that answered (ANSWER) or chose the browser (CHOOSING), left out of the step cap. */
  #uncounted = 0;
  /** The code of a `snippet` violation, for the seat runner to measure (rejectedCode); never in the summary or a log. */
  #rejected: string | null = null;
  /** Steps granted after a violation, for a closing check under the rules (resume). */
  #granted = 0;
  /** The closing message's rules (card F2): only the tab tools, and its result never the call's answer. */
  #closing = false;
  /**
   * Card tb1 (24 November): each tab tool a closing message called, in order: whether it answered ok, and where it
   * failed the product's own words as the stream keeps them (cut to DENIAL_WORDS).
   */
  readonly closeLog: { tool: string; ok: boolean; words?: string }[] = [];
  /** Card G5: every Chrome tool the session called, answered ok or failed, by tool name: counts for a turn's record, never words. */
  readonly callCounts: Record<string, { ok: number; fail: number }> = {};
  /**
   * Card G7 (turn 381: three tabs_create_mcp and one tabs_context_mcp failed at a close, and no record said why): the product's own words
   * for each failed tab tool call, by tool, the same words counted once with how many times. Cut to DENIAL_WORDS, an address left out,
   * a notice the Claude app withheld output with kept as the one word "withheld" (never re-read another way). Tab tools only: their
   * errors are about the session's own tab group, not a page. For a turn's record, never an answer.
   */
  readonly failedCalls: { tool: string; words: string; n: number }[] = [];
  /** Card G5: how many distinct tab ids the session's results named, and how many of them it closed with a successful call. */
  get tabIdCounts(): { seen: number; closed: number } {
    return { seen: this.#opened.size, closed: [...this.#opened].filter((id) => this.#closed.has(id)).length };
  }
  /** The plan's windows the stream's `rate_limit_event` lines stated, the latest of each (card D3c); never in the summary or a log. */
  #limits: ProgramLimitWindow[] = [];
  /** Each failed tool result's words by tool_use_id, for the denials the result line names (card w3). */
  readonly #failedWords = new Map<string, string>();
  readonly summary: BrowseSummary = {
    device: null,
    listed: [],
    model: null,
    version: null,
    permissionMode: null,
    answer: null,
    pages: [],
    actions: [],
    steps: 0,
    usage: null,
    modelUsage: null,
    webSearches: null,
    durationMs: null,
    terminalReason: null,
    isError: null,
    permissionDenials: [],
    screens: 0,
    uploadRefusals: [],
    tabsOpened: [],
    tabsLeftOpen: [],
    violation: null,
    finished: false,
  };

  constructor(rules: BrowseRules, now: () => Date = () => new Date()) {
    this.#rules = rules;
    this.#now = now;
    this.#first = rules.mode === "search" ? new FirstLine(SEARCHING) : rules.mode === "answer" ? new FirstLine(new Set([ANSWER])) : null;
  }

  /** One line of the stream. Returns the violation it caused, if it caused one (the caller stops the call). */
  line(raw: string): Violation | null {
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return null;
    }
    if (this.summary.violation) return null;
    const against = this.#first?.against(event) ?? null;
    const type = event["type"];
    if (type === "system" && event["subtype"] === "init") {
      this.summary.model = typeof event["model"] === "string" ? event["model"] : null;
      this.summary.version = typeof event["claude_code_version"] === "string" ? event["claude_code_version"] : null;
      this.summary.permissionMode = typeof event["permissionMode"] === "string" ? event["permissionMode"] : null;
      if (against !== null) return this.#violate({ kind: "tool", detail: against });
    } else if (against !== null) {
      return this.#violate({ kind: "tool", detail: against });
    } else if (type === "rate_limit_event") {
      const info = event["rate_limit_info"] && typeof event["rate_limit_info"] === "object" ? (event["rate_limit_info"] as Record<string, unknown>) : event;
      for (const w of claudeLimitWindows(info)) this.#limits = [...this.#limits.filter((x) => x.window !== w.window), w];
    } else if (type === "assistant") {
      for (const block of contentOf(event)) {
        if (block["type"] === "tool_use") {
          const violation = this.#use(block);
          if (violation) return this.#violate(violation);
        }
      }
    } else if (type === "user") {
      const results = contentOf(event).filter((block) => block["type"] === "tool_result");
      // WebFetch's own record of the fetch (code, url ended at), beside the result when the message carries one.
      const fetched = results.length === 1 && event["tool_use_result"] && typeof event["tool_use_result"] === "object" ? (event["tool_use_result"] as Record<string, unknown>) : null;
      for (const block of results) {
        const violation = this.#result(block, fetched);
        if (violation) return this.#violate(violation);
      }
    } else if (type === "result" && this.#closing) {
      // The closing message's own end: the call's answer, usage and outcome stay those of its work.
    } else if (type === "result") {
      this.summary.finished = true;
      if (this.#limits.length && rateLimitSink) {
        try {
          rateLimitSink(this.#limits, this.#now());
        } catch {
          // Keeping a plan's windows never stops a call.
        }
      }
      this.summary.answer = event["structured_output"] ?? event["result"] ?? null;
      this.summary.usage = (event["usage"] as Record<string, unknown> | undefined) ?? null;
      this.summary.durationMs = typeof event["duration_ms"] === "number" ? event["duration_ms"] : null;
      this.summary.terminalReason = typeof event["terminal_reason"] === "string" ? event["terminal_reason"] : null;
      this.summary.isError = typeof event["is_error"] === "boolean" ? event["is_error"] : null;
      // Each denial with what the check said of it in its own tool result (card w3: 20:46Z's words were the model's alone).
      this.summary.permissionDenials = (Array.isArray(event["permission_denials"]) ? event["permission_denials"] : []).map((denial) => {
        const said = denial && typeof denial === "object" ? this.#failedWords.get(String((denial as Record<string, unknown>)["tool_use_id"] ?? "")) : undefined;
        return said === undefined ? denial : { ...(denial as Record<string, unknown>), result: said };
      });
      const used = event["modelUsage"];
      if (used && typeof used === "object") {
        this.summary.modelUsage = used as Record<string, Record<string, unknown>>;
        const searches = Object.values(this.summary.modelUsage).map((model) => model?.["webSearchRequests"]).filter((n): n is number => typeof n === "number");
        this.summary.webSearches = searches.length ? searches.reduce((a, b) => a + b, 0) : null;
        if (!this.summary.model) this.summary.model = Object.keys(used)[0] ?? null;
      }
    }
    this.summary.tabsOpened = [...this.#opened];
    this.summary.tabsLeftOpen = [...this.#opened].filter((id) => !this.#closed.has(id));
    return null;
  }

  /**
   * Steps allowed beyond maxSteps for work the caller bounds itself (card x6-fix4 (c): each poll of a seat turn is
   * granted its own, so polling is bounded by its count and the deadline, never by the step cap).
   */
  grant(steps: number): void {
    this.#granted += Math.max(0, steps);
  }

  /** Steps left before the cap, the uncounted and the granted reckoned in. */
  get stepsLeft(): number {
    return this.#rules.maxSteps + this.#granted - (this.summary.steps - this.#uncounted);
  }

  /** The tabs the call has open now (seen in its tool results, not closed by it), for its closing message (card F2). */
  get tabsOpen(): number[] {
    return [...this.#opened].filter((id) => !this.#closed.has(id));
  }

  /**
   * The rules for one closing message (card F2: eleven of our tab groups were left in the owner's Chrome): any
   * violation cleared, `steps` more allowed, and from here only tabs_context_mcp and tabs_close_mcp; a result read from
   * here does not replace the call's answer, and the summary keeps the call's violation if it had one.
   */
  closing(steps: number): void {
    const violation = this.summary.violation;
    this.summary.violation = null;
    this.#granted += Math.max(0, this.summary.steps - this.#uncounted - this.#rules.maxSteps - this.#granted) + steps;
    this.#closing = true;
    this.#kept = violation;
  }

  /** The call's own violation, kept through its closing message (card F2). */
  #kept: Violation | null = null;

  /** The violation that ended the call, if one did, whatever its closing message did after it. */
  get callViolation(): Violation | null {
    return this.#closing ? this.#kept : this.summary.violation;
  }

  /** The javascript_tool code a `snippet` violation refused, held here only: the summary is logged, this is not. */
  get rejectedCode(): string | null {
    return this.#rejected;
  }

  /**
   * The rules again after a violation, for one closing check (card x6-fix, the manager's ruling (b)): the violation is
   * cleared, the device, hosts, tabs and steps kept as they were, and `steps` more allowed. A line read while the call
   * stood violated was not counted or checked; one read from here is.
   */
  resume(steps: number): void {
    if (!this.summary.violation) return;
    this.summary.violation = null;
    this.#granted += Math.max(0, this.summary.steps - this.#uncounted - this.#rules.maxSteps - this.#granted) + steps;
  }

  #violate(violation: Violation): Violation {
    this.summary.violation = violation;
    return violation;
  }

  #use(block: Record<string, unknown>): Violation | null {
    const name = String(block["name"] ?? "");
    const chrome = name.startsWith(CHROME);
    const tool = chrome ? name.slice(CHROME.length) : name;
    const input = (block["input"] as Record<string, unknown> | undefined) ?? {};
    const url = typeof input["url"] === "string" ? input["url"] : null;
    // Card NV1: what `navigate` was asked for is judged as the tool reads it (a scheme-less address is https; "back" and "forward" are the history).
    const history = chrome && tool === "navigate" && url !== null && HISTORY.test(url.trim());
    const asked = url !== null && url !== "" && chrome && tool === "navigate" && !history ? navigateAddress(url) : url;
    const action: BrowseAction = { at: this.#now().toISOString(), tool, target: asked && !history ? hostPath(asked) : null, ok: null };
    this.summary.actions.push(action);
    this.#uses.set(String(block["id"] ?? ""), { tool, chrome, input, action });
    this.summary.steps++;
    if (name === ANSWER || (chrome && CHOOSING.has(tool))) this.#uncounted++;
    if (this.summary.steps - this.#uncounted > this.#rules.maxSteps + this.#granted) return { kind: "steps", detail: `more than ${this.#rules.maxSteps + this.#granted} steps` };
    if (this.#closing && !(chrome && CLOSING_TOOLS.has(tool))) return { kind: "tool", detail: `${tool || name} in a closing message, which may only close its tabs` };
    if (this.#rules.mode === "answer") return name === ANSWER ? null : { kind: "tool", detail: `${name} in an answer call` };
    if (this.#rules.mode === "search") {
      if (!SEARCHING.has(name)) return { kind: "tool", detail: `${name} in a search call` };
      if (name === "WebFetch" && url && this.#rules.hosts && !hostAllowed(url, this.#rules.hosts)) {
        return { kind: "host", detail: `WebFetch to ${addressWords(url)}, outside the hosts given` };
      }
      return null;
    }
    if (!chrome) return null;
    if (name === BATCH) {
      const actions = Array.isArray(input["actions"]) ? input["actions"].length : null;
      return { kind: "batch", detail: `browser_batch${actions === null ? "" : ` of ${actions} action(s)`}, whose actions cannot be checked one by one` };
    }
    if ((tool === "select_browser" || tool === "switch_browser") && (this.summary.device === null || input["deviceId"] !== this.summary.device)) {
      return { kind: "wrong_device", detail: `${tool} asked for a browser other than the owner's Chrome it listed` };
    }
    if (!CHOOSING.has(tool) && !this.#deviceReady) return { kind: "before_device", detail: `${tool} before the owner's Chrome was in use` };
    const gate = this.#rules.gate;
    if (gate && !CHOOSING.has(tool)) {
      if (!gate.tools.includes(tool)) return { kind: "tool", detail: `${tool} in a page read, which may use only ${gate.tools.join(", ")}` };
      const state = gate.state();
      // Two different stops, worded for what happened: the scan found a key, or the scan gave no answer that could be read (a page is not known to be clean either way).
      if (state === "stop" && !CLOSING_TOOLS.has(tool)) return { kind: "tool", detail: `${tool} after the page scan found a key on the page` };
      if (state === "unreadable" && !CLOSING_TOOLS.has(tool)) return { kind: "tool", detail: `${tool} after the page scan gave no readable answer, so the page is not known to be clean` };
      if (state !== "clear" && gate.reads.includes(tool)) return { kind: "tool", detail: `${tool} before the page scan found the page clean` };
    }
    if (tool === "computer" && (input["action"] === "screenshot" || input["action"] === "zoom")) this.summary.screens++;
    if (tool === "javascript_tool" && this.#rules.snippets) {
      const code = typeof input["text"] === "string" ? input["text"] : "";
      if (!this.#rules.snippets.allowed().has(code)) {
        this.#rejected = code;
        return { kind: "snippet", detail: "javascript_tool ran code that is not one of the runner's snippets" };
      }
      this.#uses.get(String(block["id"] ?? ""))!.snippet = code;
    }
    if (this.#rules.uploads && (tool === "file_upload" || tool === "upload_image")) {
      const given = this.#rules.uploads();
      const paths = Array.isArray(input["paths"]) ? (input["paths"] as unknown[]) : [];
      if (tool === "upload_image" || !paths.length || !paths.every((p) => typeof p === "string" && given.includes(p))) {
        return { kind: "tool", detail: `${tool} of a file this turn did not give` };
      }
    }
    const forbidden = this.#rules.forbidKeys?.() ?? null;
    if (tool === "computer" && input["action"] === "key" && forbidden && typeof input["text"] === "string" && forbidden.test(input["text"])) {
      return { kind: "send", detail: `the key "${input["text"]}" before sending was allowed` };
    }
    if (asked && !history && this.#rules.hosts && !hostAllowed(asked, this.#rules.hosts)) {
      return { kind: "host", detail: `${tool} to ${addressWords(asked)}, outside the hosts given` };
    }
    return null;
  }

  /** Card G7: one failed tab tool call's words into `failedCalls` (at most 8 distinct, so a loop cannot fill a record). */
  #noteFailure(tool: string, said: string): void {
    const words = /^\W{0,3}(?:blocked|withheld|redacted|filtered)\b/i.test(said.slice(0, 120)) ? "withheld" : said.replace(/\S*:\/\/\S*/g, "<address>").trim();
    const seen = this.failedCalls.find((f) => f.tool === tool && f.words === words);
    if (seen) seen.n++;
    else if (this.failedCalls.length < 8) this.failedCalls.push({ tool, words, n: 1 });
  }

  #result(block: Record<string, unknown>, fetched: Record<string, unknown> | null): Violation | null {
    const id = String(block["tool_use_id"] ?? "");
    const failed = block["is_error"] === true;
    if (failed) this.#failedWords.set(id, textOf(block["content"]).replace(/\s+/g, " ").trim().slice(0, DENIAL_WORDS));
    const use = this.#uses.get(id);
    if (!use) return null;
    use.action.ok = !failed;
    if (use.chrome) {
      const c = (this.callCounts[use.tool] ??= { ok: 0, fail: 0 });
      if (failed) c.fail++;
      else c.ok++;
      if (failed && TAB_TOOLS.has(use.tool)) this.#noteFailure(use.tool, this.#failedWords.get(id) ?? "");
    }
    if (this.#closing && use.chrome && CLOSING_TOOLS.has(use.tool)) this.closeLog.push({ tool: use.tool, ok: !failed, ...(failed ? { words: this.#failedWords.get(id) ?? "" } : {}) });
    if (this.#rules.mode === "search") {
      // Every address it fetched is a read of that site, answered or refused (a 403 still reached it).
      if (use.tool === "WebFetch") {
        const given = typeof use.input["url"] === "string" ? use.input["url"] : null;
        const ended = typeof fetched?.["url"] === "string" ? fetched["url"] : null;
        const page = withoutQuery(ended ?? given ?? "") ?? withoutQuery(given ?? "");
        if (page) this.summary.pages.push({ url: page, title: null, at: this.#now().toISOString() });
      }
      return null;
    }
    const text = textOf(block["content"]);
    if (!use.chrome) return null;
    if (use.snippet !== undefined && this.#rules.snippets) this.#rules.snippets.onResult(use.snippet, text, failed);
    this.#rules.gate?.onResult?.(use.tool, text, failed);
    if (use.tool === "file_upload" && failed) this.summary.uploadRefusals.push(text.replace(/\s+/g, " ").trim().slice(0, 200));
    if (use.tool === "list_connected_browsers" && !failed) {
      const browsers = browsersIn(text) ?? [];
      this.summary.listed = browsers.map((b) => ({ deviceId: b.deviceId, osPlatform: b.osPlatform }));
      // The first allowlisted one, in the owner's order, that is on this computer by everything the list says.
      const platform = this.#rules.platform ?? "darwin";
      const chosen = this.#rules.devices.map((id) => browsers.find((b) => b.deviceId === id)).find((b) => b !== undefined && onThisComputer(b, platform));
      if (!chosen) {
        // A browser here the allowlist does not know (a reinstall's new id): named for the owner to add, never used. A Mac says "this Mac", as it always did.
        const unknown = browsers.filter((b) => onThisComputer(b, platform) && !this.#rules.devices.includes(b.deviceId)).map((b) => b.deviceId);
        // Card P1: off a Mac the extension's own words for each browser are named as well, so the first live call on a new OS shows what it says (a Mac's detail is as it was).
        const seen = platform === "darwin" ? "" : `; the extension listed: ${browsers.length ? browsers.map((b) => `${b.deviceId} osPlatform=${JSON.stringify(b.osPlatform)} isLocal=${b.isLocal} onThisComputer=${b.onThisComputer}`).join("; ") : "no browser"}`;
        return { kind: "device_absent", detail: `the owner's Chrome is not open, or not connected${unknown.length ? `; a browser on ${platform === "darwin" ? "this Mac" : "this computer"} not in browse.devices: ${unknown.join(", ")}` : ""}${seen}` };
      }
      this.summary.device = chosen.deviceId;
      if (chosen.inUse) this.#deviceReady = true;
    } else if (use.tool === "select_browser") {
      if (failed) return { kind: "wrong_device", detail: "the owner's Chrome could not be selected" };
      this.#deviceReady = true;
    } else if (this.#deviceReady && !failed) {
      for (const id of tabIdsIn(text)) this.#opened.add(id);
      if (use.tool === "tabs_close_mcp" && typeof use.input["tabId"] === "number") this.#closed.add(use.input["tabId"]);
      if (use.tool === "navigate") {
        const landed = /Navigated to (\S+)/.exec(text)?.[1] ?? (typeof use.input["url"] === "string" ? use.input["url"] : null);
        const tab = typeof use.input["tabId"] === "number" ? use.input["tabId"] : null;
        if (landed && withoutQuery(landed)) {
          const page: BrowsePage = { url: withoutQuery(landed)!, title: null, at: this.#now().toISOString() };
          this.summary.pages.push(page);
          if (tab !== null) this.#pageByTab.set(tab, page);
        }
      }
      for (const [tab, title] of titlesIn(text)) {
        const page = this.#pageByTab.get(tab);
        if (page) page.title = title;
      }
    }
    return this.#rules.hosts ? this.#left(use.tool, text, this.#rules.hosts) : null;
  }

  /** With hosts given, the first address this step's result shows outside them: navigate's landing, then each tab's. */
  #left(tool: string, text: string, hosts: readonly string[]): Violation | null {
    const outside = (url: string) => !NO_HOST.test(url) && !hostAllowed(url, hosts);
    const where = (url: string) => hostPath(url) ?? "an address that is not a web page";
    const landed = tool === "navigate" ? (/Navigated to (\S+)/.exec(text)?.[1] ?? null) : null;
    if (landed && outside(landed)) return { kind: "host", detail: `navigate landed on ${where(landed)}, outside the hosts given` };
    const { addresses, unread } = tabAddressesIn(text);
    const tab = addresses.find(outside);
    if (tab !== undefined) return { kind: "host", detail: `${tool} left a tab at ${where(tab)}, outside the hosts given` };
    // Fail closed (card w): a tab whose address could not be read may be anywhere. No page text is named.
    return unread > 0 ? { kind: "host", detail: `${tool}'s result named ${unread} tab(s) without a readable address` } : null;
  }
}

function contentOf(event: Record<string, unknown>): Record<string, unknown>[] {
  const content = (event["message"] as { content?: unknown } | undefined)?.content;
  return Array.isArray(content) ? (content.filter((part) => part && typeof part === "object") as Record<string, unknown>[]) : [];
}

/**
 * Whether refused code parts from its snippet at a backslash escape written as the character it stands for (the
 * claude.ai turn of 11 November: `\u00a0` copied as a no-break space). The escape's length in the snippet, or null.
 */
export function escapeDecodedAt(code: string, snippet: string, at: number): number | null {
  if (snippet[at] !== "\\") return null;
  const unicode = /^\\u([0-9a-fA-F]{4})/.exec(snippet.slice(at));
  if (unicode) return code[at] === String.fromCharCode(parseInt(unicode[1]!, 16)) ? 6 : null;
  const plain: Record<string, string> = { n: "\n", r: "\r", t: "\t", '"': '"', "'": "'", "\\": "\\", "/": "/" };
  const meant = plain[snippet[at + 1] ?? ""];
  return meant !== undefined && code[at] === meant ? 2 : null;
}

export function nearestSnippet(code: string, named: readonly (readonly [string, string])[]): { name: string; at: number } | null {
  let best: { name: string; at: number; gap: number } | null = null;
  for (const [name, snippet] of named) {
    let at = 0;
    while (at < code.length && at < snippet.length && code[at] === snippet[at]) at++;
    const gap = Math.abs(code.length - snippet.length);
    if (!best || at > best.at || (at === best.at && gap < best.gap)) best = { name, at, gap };
  }
  return best ? { name: best.name, at: best.at } : null;
}

/** Refused code measured against the allowed codes, in words: its length, the nearest by name, where they part. */
export function refusedWords(code: string, named: readonly (readonly [string, string])[]): string {
  const near = nearestSnippet(code, named);
  const snippet = near ? named.find(([name, c]) => name === near.name && nearestSnippet(code, [[name, c]])!.at === near.at)?.[1] : undefined;
  const decoded = near && snippet !== undefined && escapeDecodedAt(code, snippet, near.at) !== null;
  return ` (${code.length} characters${near ? `; nearest the "${near.name}" snippet, parting at character ${near.at}` : ""}${decoded ? ", where an escape was written as the character it stands for" : ""})`;
}
