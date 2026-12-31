/**
 * What counts as a person's own press (docs/press-here.md; the operator's yes of 26 December 2026). The one place that decides it.
 *
 * Either the owner's Tailscale login, as before, or this computer's own page, which means all of these:
 *
 * 1. The request came straight to 127.0.0.1 with the page's key, passed on by nothing.
 * 2. The browser says our own page sent it.
 * 3. Where the computer has other accounts, the browser's end of the connection belongs to this one (far-end.ts).
 * 4. For what can't be taken back: a yes in a window of the computer's own, outside the browser, within a minute. Then 1 to 3 are asked once more, of the
 *    same connection, right before the press counts.
 *
 * A program running as the same person can imitate 1 to 3; 4 is there for the one that has only a shell and the key, or only the browser. What can't be told
 * is a no, and so is every failure.
 */
import { isIP } from "node:net";
import type { FastifyRequest } from "fastify";
import { tokenMatches } from "./auth.ts";
import { heldByThisAccount, type FarEndDeps } from "./far-end.ts";
import { fromThePage, fromThisComputer } from "./sign-in.ts";

/** How long the window waits for the person. */
export const PRESS_WAIT_MS = 60_000;

/** What the window says. Written by the daemon from what it is about to do, never taken from a request. */
export interface Question {
  /** For the event alone, since that is kept: what it is about, with no account, code or name of a person's. */
  what: string;
  text: string;
  /** The word on the button that agrees. */
  yes: string;
  /** Where no window can be shown here at all, points 1 to 3 are enough: for what worked on every computer before there was a window. Never for keys. */
  orWithout?: true;
}

export interface PressWindow {
  /** Whether one can be shown here at all, asked without showing one. */
  able: () => Promise<boolean>;
  /** Shows it and takes it away when `signal` says so. True is the person's yes; anything else is a no. */
  ask: (question: Question, signal: AbortSignal) => Promise<boolean>;
}

export const PRESS_NO = {
  elsewhere: "this takes your own press: open this page on the computer itself, or by its Tailscale address, signed in to Tailscale as yourself",
  page: "this is pressed on onebrowser's own page",
  account: "it could not be told that this browser runs under your own account on this computer, so nothing was done",
  silent: `This ${process.platform === "darwin" ? "Mac" : "computer"} didn't answer just now. Try again in a minute.`,
  system: "on this system it can't be told yet who presses, so this needs Tailscale: open this page by the computer's Tailscale address, signed in to Tailscale as yourself",
  // On Linux the way out is a small program most desktops have and some don't, so it is named (press-window.ts looks for it at each press).
  window: `This computer can't show you a question of its own, so what needs your yes in a window can't be done here without Tailscale. Everything else works.${process.platform === "linux" ? " To show one, it needs the package zenity or kdialog from your Linux's own software, and you signed in at its screen. Once it's installed, reload this page." : ""}`,
  busy: "another question is open on this computer's screen; answer that one first",
  declined: "you didn't agree in the window on this computer's screen, so nothing was done",
  late: "nobody answered the window on this computer's screen within a minute, so nothing was done",
  gone: "the page was closed before the window was answered, so nothing was done",
  // docs/joining-ceremony.md, section 5: a program on a computer that joined this one must not be able to press here.
  joined: "this was pressed on a computer that works together with this one, or did, and a press from there doesn't count here. Press on this computer itself, or on your phone. For a computer that isn't one of them any more, \"My computers\" on this computer's own page can allow it again",
  whose: "it couldn't be told which of your devices this was pressed on, so nothing was done. Try again in a minute, or press on this computer itself",
} as const;
export type PressNo = keyof typeof PRESS_NO;
export type Press = { ok: true; by: "tailscale" | "here" } | { ok: false; why: PressNo };

export type PressRequest = Pick<FastifyRequest, "ip" | "headers"> & { raw: { socket?: { localPort?: number | undefined; remotePort?: number | undefined; destroyed?: boolean } | null } };

export interface PressDeps {
  token: string;
  /** The owner by their Tailscale login. A press takes this machine's own page as well (`fromOwnPage`): the rule there was before this one, unchanged. */
  owner: (request: PressRequest) => Promise<boolean>;
  window: PressWindow;
  /** Why a press with the owner's login counts for nothing from the device it came from; null: it counts. */
  barred?: (request: PressRequest) => Promise<"joined" | "whose" | null>;
  farEnd?: FarEndDeps;
  platform?: NodeJS.Platform;
  record?: (event: { level: "info"; type: string; msg: string }) => void;
  waitMs?: number;
}

/**
 * A name no one else can point at this machine: an address, `localhost`, or its Tailscale name. Any other name's owner could have it lead here
 * for a moment (DNS rebinding), and the browser would then call that owner's page this machine's own.
 */
function ownHost(host: unknown): boolean {
  if (typeof host !== "string") return false;
  let name: string;
  try {
    name = new URL(`http://${host}`).hostname;
  } catch {
    return false;
  }
  return isIP(name.replace(/^\[|\]$/g, "")) !== 0 || name === "localhost" || name.endsWith(".ts.net");
}

/** Whether the request comes from this machine's own page: a page elsewhere that the owner has open can make the owner's browser send one, with the owner's identity. */
export function fromOwnPage(headers: Record<string, unknown>): boolean {
  if (!ownHost(headers["host"])) return false;
  const site = headers["sec-fetch-site"];
  if (site !== undefined) return site === "same-origin";
  // Plain http by address: the browser sends no sec-fetch-site, and does send its origin with a POST and a DELETE.
  const origin = headers["origin"];
  if (typeof origin !== "string") return false;
  try {
    const host = new URL(origin).host;
    return host !== "" && host === headers["host"];
  } catch {
    return false;
  }
}

/** The one press rule as the routes take it: whose press this is, after the window where `question` asks for one. */
export type PressHere = (request: PressRequest, question: Question | (() => Promise<Question>) | null, gone?: AbortSignal) => Promise<Press>;
export const refusal = (why: PressNo) => ({ error: "forbidden", message: PRESS_NO[why], no: why });
/** Aborted when whoever sent the request is gone before the answer: a page that is closed takes its press with it. */
export function untilGone(raw: { once: (event: "close", listener: () => void) => unknown }): AbortSignal {
  const gone = new AbortController();
  raw.once("close", () => gone.abort());
  return gone.signal;
}

const no = (why: PressNo): Press => ({ ok: false, why });

export class Presses {
  readonly #deps: PressDeps;
  #open = false;

  constructor(deps: PressDeps) {
    this.#deps = deps;
  }

  /** Points 1 to 3. `reading`: the page asks whether it may press, with a GET, and a browser names no origin with one. */
  async #here(request: PressRequest, reading: boolean): Promise<Press> {
    const { headers } = request;
    const key = /^Bearer\s+(\S+)$/i.exec(headers.authorization ?? "")?.[1];
    if (!key || !tokenMatches(this.#deps.token, key) || !fromThisComputer(request)) return no("elsewhere");
    // The port as well: a page reached through a tunnel on another port is not this address.
    const port = request.raw.socket?.localPort;
    if (port === undefined || headers.host !== `127.0.0.1:${port}`) return no("page");
    // Some browsers may leave this header out at a plain http address. A page elsewhere always sends its own origin with what changes something, and can't
    // read the answer to what doesn't.
    const site = headers["sec-fetch-site"];
    if ((site !== undefined && site !== "same-origin") || (!reading && !fromThePage(headers))) return no("page");
    const held = await heldByThisAccount(request.raw.socket, this.#deps.farEnd).catch(() => "silent" as const);
    if (held === "yes") return { ok: true, by: "here" };
    // Windows is asked by nobody yet: there it is a no where the computer has other accounts.
    if ((this.#deps.platform ?? process.platform) === "win32") return no("system");
    return no(held === "silent" ? "silent" : "account");
  }

  async #byLogin(request: PressRequest): Promise<Press> {
    const why = (await this.#deps.barred?.(request).catch(() => "whose" as const)) ?? null;
    return why === null ? { ok: true, by: "tailscale" } : no(why);
  }

  /** Whether a press from where this request comes from could count, for the page to say so beforehand. Shows no window. */
  async may(request: PressRequest): Promise<Press> {
    if (await this.#deps.owner(request).catch(() => false)) return this.#byLogin(request);
    const here = await this.#here(request, true);
    if (!here.ok) return here;
    return (await this.#deps.window.able().catch(() => false)) ? here : no("window");
  }

  /**
   * The press itself. `question` is null for the few that need no window, and is made only where one will be shown. `gone` is aborted when the page that
   * pressed is closed.
   */
  async press(request: PressRequest, question: Question | (() => Promise<Question>) | null, gone?: AbortSignal): Promise<Press> {
    if (await this.#deps.owner(request).catch(() => false)) return fromOwnPage(request.headers) ? this.#byLogin(request) : no("page");
    const here = await this.#here(request, false);
    if (!here.ok || question === null) return here;
    // One at a time: a second window over the first could take the yes that was meant for it.
    if (this.#open) return no("busy");
    this.#open = true;
    try {
      const agreed = await this.#ask(typeof question === "function" ? await question() : question, gone);
      if (!agreed.ok) return agreed;
      const still = await this.#here(request, false);
      return gone?.aborted || request.raw.socket?.destroyed ? no("gone") : still;
    } finally {
      this.#open = false;
    }
  }

  async #ask(question: Question, gone: AbortSignal | undefined): Promise<Press> {
    if (gone?.aborted) return no("gone");
    if (!(await this.#deps.window.able().catch(() => false))) return question.orWithout ? { ok: true, by: "here" } : no("window");
    const over = new AbortController();
    let settle: (press: Press) => void = () => undefined;
    const first = new Promise<Press>((done) => (settle = done));
    const left = () => settle(no("gone"));
    const timer = setTimeout(() => settle(no("late")), this.#deps.waitMs ?? PRESS_WAIT_MS);
    gone?.addEventListener("abort", left, { once: true });
    if (gone?.aborted) left();
    else this.#deps.window.ask(question, over.signal).then((yes) => settle(yes === true ? { ok: true, by: "here" } : no("declined")), () => settle(no("window")));
    const press = await first;
    clearTimeout(timer);
    gone?.removeEventListener("abort", left);
    over.abort();
    this.#deps.record?.({ level: "info", type: "press.window", msg: `asked on this computer's screen about ${question.what}: ${press.ok ? "agreed" : `not agreed (${press.why})`}` });
    return press;
  }
}
