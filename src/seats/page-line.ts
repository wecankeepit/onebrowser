/**
 * The daemon's line to onebrowser's own extension, for a turn worked by the page driver (src/seats/page-turn.ts) and no AI model.
 *
 * The daemon decides and the extension carries out: a turn is a row of orders from a short fixed list (`PageOrder`), each handed out once and answered
 * once. That is what makes "nothing was sent" a fact and not a guess: Send is one of the orders, so until it has been handed out nothing can have been
 * sent, and after that it is never handed out again.
 *
 * How a turn reaches the extension. Its service worker asks (`look`) every half minute, since Chrome puts a worker to sleep and nothing on this computer
 * can wake it. A turn that waits is named to it by a reference of 128 random bits, once; the worker then posts each answer with the reference and gets the
 * next order back. The page never sees the reference (a file's hand-over, src/seats/handoff.ts, is told to the page's own window, which any script there
 * could do), and no page can begin a turn: only the daemon does.
 *
 * Every request is admitted as the hand-over's is: from this computer itself, with the extension's own Origin, which a page or another extension's page
 * can't write; and all but the look need the reference of the turn that is running. The file's route takes a reference its caller already holds; here the
 * look gives one out, and a program can write any Origin, so while a turn waits the look is answered with it only where the system says that the
 * connection is this account's own (src/api/far-end.ts). A refusal says nothing about why. Nothing here is ever logged.
 */
import { randomBytes } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { heldByThisAccount, type FarEndDeps } from "../api/far-end.ts";
import { fromThisComputer } from "../api/sign-in.ts";
import { HANDOFF_ORIGIN, HANDOFF_REF, isLocal } from "./handoff.ts";

export const PAGE_PATH = "/api/seat-page";
/** The most a post may carry: a reply of any length a site gives, as JSON. */
export const PAGE_BODY_BYTES = 4 * 1024 * 1024;
/** Minutes between the worker's looks: half a minute is the least Chrome's alarms allow; while no site has the page driver, five. */
export const LOOK_ON_MIN = 0.5;
export const LOOK_OFF_MIN = 5;
/** What is allowed over a missed look before the extension counts as gone. */
const LATE_MS = 15_000;
/** How long a post is held for the next order; under the 30 s after which Chrome ends a worker's request. */
export const HOLD_MS = 20_000;
/** How long the extension has to say that it closed its tab. */
export const CLOSE_WAIT_MS = 10_000;

/** What the extension is told of a site's page: selectors and words, never code. Built in page-turn.ts from the site's measured recipe. */
export interface PageRecipe {
  /** The new chat's path; a conversation's begins with it and a slash. */
  home: string;
  box: string;
  send: string;
  stop: string;
  reply: string;
  /** What stands in a reply once it is finished; null where the site shows nothing of the kind that is known. */
  bar: string | null;
  /** The product switch of a site with more than one product: its button, and the name its label ends with where the chat is on. */
  product?: { button: string; wanted: string } | null;
  modelButton: string;
  /** The temporary chat's control, by its label or tooltip, and the words that show one is on. */
  temporary: string;
  temporaryOn: string;
  /** The same words as the page may also write them, and the words in the page's own address that say it, where the site says it there. */
  temporaryMore?: readonly string[];
  temporaryQuery?: string | null;
  /** The beginnings of the labels of the controls the box's form is known to hold. */
  known: readonly string[];
  /** The mode switch's own words that are not the turn's mode. */
  otherModes: readonly string[];
  /** Left out of the reply's text: the citation chips and the site's own interface in it. */
  chips: string | null;
  clutter: string | null;
  pictures: string | null;
  /** The site answers with a picture alone in no reply's place (sites.ts, `barePictures`): large pictures after the last reply count too. */
  barePictures?: boolean;
  documents: string | null;
  /** Where in the site's tools menu the one switch a turn may set stands: the button's label, the submenus' in order, the row's, and those of the rows that may stand on. */
  menu?: { button: readonly string[]; path: readonly string[]; row: string; mayBeOn: readonly string[] } | null;
  /** Where the page shows which account it is signed in to: the controls to look in, and whether a name there will do where no address is shown. */
  account: { controls: string; names: boolean };
  /** On the reply's own element while it is being written, where the site marks it. */
  writing?: string | null;
  /** A usage limit's words, looked for in alerts and dialogs only. */
  limit: string;
}

export type PageOrder =
  | { do: "open"; url: string }
  | { do: "read" | "temporary" | "box" | "send" | "halt" | "reply"; page: PageRecipe }
  /** Which account the page is signed in to, as a mark made in the page with `key` (src/seats/chrome-accounts.ts). */
  | { do: "who"; page: PageRecipe; key: string }
  | { do: "put"; page: PageRecipe; text: string }
  /** The one switch in a site's tools menu that a turn needs off (claude.ai's own browser control): the menu opened, entered, the switch read or set, closed. */
  | { do: "menu"; page: PageRecipe; what: "open" | "enter" | "row" | "off" | "on" | "close"; at?: number }
  /** The one look at a history page (src/seats/prompt-look.ts). */
  | { do: "history"; what: "look" | "survey" | "open" | "scroll" }
  /** The owner's own prompts on a history page (src/seats/prompt-reads.ts). */
  | { do: "openPrompts"; url: string }
  | { do: "prompts"; what: "entries" | "list" | "chat" }
  | { do: "prompts"; what: "open"; id: string }
  /** One of the owner's account pages (src/payments/page-code.ts): whether it stands still, or its key scan and, behind a clean one, its text. */
  | { do: "account"; what: "look" | "text" }
  /** A text read aloud on Google AI Studio's speech page (src/seats/speech.ts). */
  | { do: "speech"; what: "look" | "start" }
  | { do: "speech"; what: "put" | "run"; text: string }
  | { do: "speech"; what: "audio"; from: "made" | "played"; at: number }
  | { do: "wait" | "close" };

/** What came back, as the extension wrote it: read field by field, never trusted for its shape. */
export type PageSaid = Record<string, unknown>;
/** An order's end: its answer, or none in time, and then whether the extension had been given the order at all. */
export type PageAnswer = { said: PageSaid } | { said: null; handed: boolean };

/** The lane of every use that already waits its turn at the owner's Chrome (`BrowseRunner.exclusive`). */
export const SHARED = "";

/** A Chrome with the extension, as it names itself: a random name of its own, told to nobody but this daemon, and the extension's version. */
export interface ChromeName {
  id: string;
  version: string;
}

export interface LineWatch {
  /** A Chrome asked for work: what is offered for it now goes into this very answer. */
  looks?: (chrome: ChromeName) => void;
  /** Whether that Chrome may take what is in a lane: not where it is signed out of the site, or in to another account. */
  takes?: (id: string, lane: string) => boolean;
}

/** One turn's orders and answers. */
export class PageTab {
  readonly ref: string;
  /** What it is one at a time with: a site, or `SHARED` for whatever waits its turn at Claude's driver anyway. */
  readonly lane: string;
  /** The Chrome it is for, where it is for one alone. */
  readonly only: string | null;
  /** The Chrome that took it; null for an extension from before 0.7.0, which gives no name. */
  chrome: string | null = null;
  taken = false;
  over = false;
  #n = 0;
  #order: (PageOrder & { n: number }) | null = null;
  #answer: { n: number; done: (said: PageSaid) => void } | null = null;
  #give: ((order: PageOrder & { n: number }) => void) | null = null;

  constructor(ref: string, lane: string = SHARED, only: string | null = null) {
    this.ref = ref;
    this.lane = lane;
    this.only = only;
  }

  /** An order, and its answer within `ms`. One the extension didn't fetch in that time is withdrawn, so it can't be carried out later. */
  ask(order: PageOrder, ms: number): Promise<PageAnswer> {
    if (this.over) return Promise.resolve({ said: null, handed: false });
    const n = ++this.#n;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const handed = this.#order?.n !== n;
        if (!handed) this.#order = null;
        this.#answer = null;
        resolve({ said: null, handed });
      }, ms);
      this.#answer = { n, done: (said) => (clearTimeout(timer), resolve({ said })) };
      const give = this.#give;
      this.#give = null;
      if (give) give({ n, ...order });
      else this.#order = { n, ...order };
    });
  }

  /** Nothing more is asked or answered; a post still held is let go. */
  finish(): void {
    this.over = true;
    this.#order = null;
    this.#give?.({ n: 0, do: "close" });
    this.#give = null;
  }

  /** The extension's post: the answer to order `n`, for the next order. Null for a second post while one is held. */
  next(n: number, said: PageSaid): Promise<PageOrder & { n: number }> | null {
    if (this.#give) return null;
    const answer = this.#answer;
    if (answer && answer.n === n) {
      this.#answer = null;
      answer.done(said);
    }
    const order = this.#order;
    this.#order = null;
    if (order) return Promise.resolve(order);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#give = null;
        resolve({ n: 0, do: "wait" });
      }, HOLD_MS);
      this.#give = (next) => (clearTimeout(timer), resolve(next));
    });
  }
}

export class PageLine {
  readonly #on: () => boolean;
  readonly #now: () => number;
  readonly #makeRef: () => string;
  readonly #tabs = new Map<string, PageTab>();
  /** When a Chrome counts as gone: each by its name, and those without one together. */
  readonly #chromes = new Map<string, number>();
  #due = 0;
  watch: LineWatch = {};

  constructor(on: () => boolean, now: () => number = Date.now, makeRef: () => string = () => randomBytes(16).toString("hex")) {
    this.#on = on;
    this.#now = now;
    this.#makeRef = makeRef;
  }

  #heard(everyMin: number, chrome: string | null): void {
    const due = this.#now() + 2 * everyMin * 60_000 + LATE_MS;
    if (chrome === null) this.#due = due;
    else this.#chromes.set(chrome, due);
  }

  /** The Chromes that name themselves and asked lately enough to be there. */
  get chromes(): string[] {
    return [...this.#chromes].filter(([, due]) => this.#now() < due).map(([id]) => id);
  }

  /** Whether the extension has asked lately enough to be there. */
  get present(): boolean {
    return this.unnamed || this.chromes.length > 0;
  }

  /** An extension from before 0.7.0 is there: it works one turn at a time and can't say which Chrome it is. */
  get unnamed(): boolean {
    return this.#now() < this.#due;
  }

  /** Several turns can run at once, each on its own site: only where every extension there can. */
  get lanes(): boolean {
    return !this.unnamed && this.chromes.length > 0;
  }

  knows(id: string): boolean {
    return this.#chromes.has(id);
  }

  /** A turn for the extension's next look. One at a time in a lane, as the runner's turns are. */
  offer(lane: string = SHARED, only: string | null = null): PageTab {
    this.#tabs.get(lane)?.finish();
    const tab = new PageTab(this.#makeRef(), lane, only);
    this.#tabs.set(lane, tab);
    return tab;
  }

  /** The turn is over: the tab closed where one was opened (whether the extension said so), and the reference ended. */
  async end(tab: PageTab, ms = CLOSE_WAIT_MS): Promise<boolean> {
    const closed = tab.taken ? await tab.ask({ do: "close" }, ms) : null;
    tab.finish();
    if (this.#tabs.get(tab.lane) === tab) this.#tabs.delete(tab.lane);
    return closed === null || closed.said?.["closed"] === true;
  }

  /** A turn stands offered that no look has taken yet. */
  get waiting(): boolean {
    return [...this.#tabs.values()].some((tab) => !tab.taken);
  }

  /** The pace alone, for a caller not proven to be this account's: it takes no turn and doesn't count as the extension's being there. */
  pace(): { every: number } {
    return { every: this.#on() ? LOOK_ON_MIN : LOOK_OFF_MIN };
  }

  /** What waits: all that a Chrome with a name may take, as `refs`; one turn alone, as `ref`, for an extension from before 0.7.0. */
  look(chrome: ChromeName | null = null): { every: number; ref?: string; refs?: string[] } {
    const { every } = this.pace();
    this.#heard(every, chrome?.id ?? null);
    if (chrome) this.watch.looks?.(chrome);
    // A look names its Chrome, and goes there whatever stands against it: that is how the owner's account is seen to be back.
    const free = [...this.#tabs.values()].filter((tab) => !tab.taken && (tab.only !== null ? tab.only === chrome?.id : !chrome || this.watch.takes?.(chrome.id, tab.lane) !== false));
    const given = chrome ? free : free.slice(0, 1);
    for (const tab of given) Object.assign(tab, { taken: true, chrome: chrome?.id ?? null });
    if (given.length === 0) return { every };
    return chrome ? { every, refs: given.map((tab) => tab.ref) } : { every, ref: given[0]!.ref };
  }

  next(ref: string, n: number, said: PageSaid): Promise<PageOrder & { n: number }> | null {
    const tab = [...this.#tabs.values()].find((one) => one.ref === ref);
    if (!tab || !tab.taken || tab.over) return null;
    this.#heard(LOOK_ON_MIN, tab.chrome);
    return tab.next(n, said);
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The route; it proves its caller itself (it is on the daemon's list of paths that do), as the hand-over's does. */
export function registerPageRoute(
  app: { post: (path: string, options: { bodyLimit: number }, handler: (request: FastifyRequest, reply: FastifyReply) => unknown) => unknown },
  line: PageLine,
  farEnd?: FarEndDeps,
  code?: () => string,
  /** The version the extension here should be (`offered`, src/extension-folder.ts); null where that isn't known. */
  placed: () => string | null = () => null,
): void {
  app.post(PAGE_PATH, { bodyLimit: PAGE_BODY_BYTES }, async (request, reply) => {
    void reply.header("cache-control", "no-store");
    if (!isLocal(request) || request.headers.origin !== HANDOFF_ORIGIN) return reply.code(403).send({ error: "forbidden" });
    const body = isObject(request.body) ? request.body : {};
    if (body["look"] === true) {
      const { id, v } = body;
      const chrome = typeof id === "string" && HANDOFF_REF.test(id) && typeof v === "string" && /^\d{1,4}(\.\d{1,4}){1,3}$/.test(v) ? { id, version: v } : null;
      // Asked only while a turn waits or a Chrome names itself for the first time, since the answer may cost a program's run. No answer in time counts as a no: the turn then goes to the other driver.
      const own = (!line.waiting && (chrome === null || line.knows(chrome.id))) || (await heldByThisAccount(request.raw.socket, farEnd).catch(() => "silent" as const)) === "yes";
      const version = own ? placed() : null;
      return reply.send({ ...(own ? line.look(chrome) : line.pace()), ...(version === null ? {} : { version }) });
    }
    // The owner pressed the toolbar button. The page opens signed in where nothing says that the program that asks is another account's: the trust a press on this computer has (press.ts), so a boxed program of this account's, or a system service on a computer that is one person's, is let in as well. The same code the setup gets (api/sign-in.ts).
    if (body["page"] === true) {
      const own = code !== undefined && fromThisComputer(request) && (await heldByThisAccount(request.raw.socket, farEnd).catch(() => "silent" as const)) === "yes";
      return reply.send(own ? { code: code() } : {});
    }
    const { ref, n, said } = body;
    const next = typeof ref === "string" && HANDOFF_REF.test(ref) && Number.isSafeInteger(n) && isObject(said) ? line.next(ref, n as number, said) : null;
    if (!next) return reply.code(404).send({ error: "no_such_turn" });
    return reply.send(await next);
  });
}
