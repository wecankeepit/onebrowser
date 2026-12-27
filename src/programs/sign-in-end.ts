/**
 * The manager's card of 26 December 2026: onebrowser says beforehand when a program's sign-in ends. Claude Code's on the mini was to end within two days, and another
 * project was what told us.
 *
 * `claude auth status --json` says `loggedIn` and `loginExpiresAt` (seen in 2.1.358). Those two fields are read and nothing else of the answer is kept, logged or
 * passed on: it also names the account. No model is called. It is asked once a day, a minute after a start first (hourly while a warning stands, so that a new
 * sign-in takes it away the same hour). From seven days before the end: one row under Attention and a line under Accounts. One phone notice three days before and
 * one on the last day. A version without the field says nothing.
 *
 * Only Claude Code: codex's `login status` and opencode's `auth list` name no end, and the date hermes's `auth status` prints is its access token's, which renews
 * itself (hermes_cli/auth_commands.py).
 */
import { ownZone } from "../config/zone.ts";
import type { Notification } from "../notify/index.ts";

const HOUR = 3_600_000;
export const DAY_MS = 24 * HOUR;
/** The row and the line stand from this long before the end. */
export const SHOWN_MS = 7 * DAY_MS;
export const FIRST_NOTICE_MS = 3 * DAY_MS;
export const LAST_NOTICE_MS = DAY_MS;
export const SIGN_IN_COMMAND = "claude auth login";
const EVENT = "program.sign_in_ends";

/** A date as text, or a number of seconds or of milliseconds since 1970; NaN for anything else. */
function dateOf(value: unknown): number {
  if (typeof value === "string") return Date.parse(value);
  // Before this a number counts seconds: as milliseconds it would be in 2001.
  return typeof value === "number" && value > 0 ? (value < 1e12 ? value * 1000 : value) : Number.NaN;
}

/**
 * The two fields, or null where the answer says nothing (no answer, not JSON, no `loggedIn`). `endsAt` is null where there is no `loginExpiresAt`;
 * `unread` says there is one and it is no date we know.
 */
export function readSignInStatus(text: string | null): { loggedIn: boolean; endsAt: number | null; unread?: true } | null {
  try {
    const answer = JSON.parse(text ?? "") as { loggedIn?: unknown; loginExpiresAt?: unknown } | null;
    if (typeof answer?.loggedIn !== "boolean") return null;
    const given = answer.loginExpiresAt;
    const at = dateOf(given);
    if (Number.isFinite(at)) return { loggedIn: answer.loggedIn, endsAt: at };
    return { loggedIn: answer.loggedIn, endsAt: null, ...(given === undefined || given === null ? {} : { unread: true as const }) };
  } catch {
    return null;
  }
}

/** What the row, the line and the notice are made of. */
export interface SignInEndRow {
  program: "claude-code";
  computer: string;
  ends_at: string;
  words: string;
  command: string;
}

export interface SignInEndDeps {
  node: () => string;
  /** Whether this computer uses Claude Code at all; where not, it is not asked. */
  used: () => boolean;
  /** `claude auth status --json`'s output, or null where it could not be asked. */
  look: () => Promise<string | null>;
  store: {
    newestEvent: (type: string) => { msg: string } | null;
    noticesTold: () => ReadonlyMap<string, number>;
    noteNoticeTold: (subject: string, at: Date) => void;
  };
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  note: (row: SignInEndRow | null) => void;
  quiet: () => Promise<boolean>;
  send: (notice: Notification) => Promise<"sent" | "failed" | "suppressed">;
  url: () => string;
  log?: (line: string) => void;
  now?: () => number;
}

export class SignInEnd {
  readonly #deps: SignInEndDeps;
  #endsAt: number | null = null;
  #lookedAt: number | null = null;
  #ticking = false;
  #saidUnread = false;

  constructor(deps: SignInEndDeps) {
    this.#deps = deps;
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now();
  }

  /** The end last recorded: what is left to go by where the program says it is signed out and names no date. */
  #recorded(): number | null {
    const at = Date.parse(/ends (\S+Z)/.exec(this.#deps.store.newestEvent(EVENT)?.msg ?? "")?.[1] ?? "");
    return Number.isFinite(at) ? at : null;
  }

  async #look(now: number): Promise<void> {
    const status = readSignInStatus(await this.#deps.look().catch(() => null));
    // No answer is no news: what was known stays, and it is asked again in an hour.
    if (status === null) return;
    this.#lookedAt = now;
    if (status.unread && !this.#saidUnread) {
      // What it holds is not written: only that it couldn't be read.
      this.#saidUnread = true;
      this.#deps.log?.("claude-code: its sign-in status gives an end date in a form onebrowser doesn't read, so no warning of the end can be given");
    }
    if (status.endsAt !== null) {
      this.#endsAt = status.endsAt;
      if (this.#recorded() !== status.endsAt) this.#deps.record({ level: "info", type: EVENT, msg: `claude-code: the sign-in on ${this.#deps.node()} ends ${new Date(status.endsAt).toISOString()}` });
      return;
    }
    // Signed in with no date: a version that names none, or a sign-in that has none. Signed out with no date: only an end already passed is still said.
    const known = this.#recorded();
    this.#endsAt = !status.loggedIn && known !== null && known <= now ? known : null;
  }

  async tick(): Promise<void> {
    if (this.#ticking) return;
    this.#ticking = true;
    try {
      await this.#tick();
    } catch {
      // Never more than a missed look.
    } finally {
      this.#ticking = false;
    }
  }

  async #tick(): Promise<void> {
    const now = this.#now();
    if (!this.#deps.used()) {
      this.#endsAt = null;
      this.#lookedAt = null;
      return this.#deps.note(null);
    }
    const standing = this.#endsAt !== null && this.#endsAt - now <= SHOWN_MS;
    // A few minutes' grace: an hourly timer that fires a little early still makes the day's look.
    if (this.#lookedAt === null || standing || now - this.#lookedAt >= DAY_MS - 5 * 60_000) await this.#look(now);
    const endsAt = this.#endsAt;
    if (endsAt === null || endsAt - now > SHOWN_MS) return this.#deps.note(null);
    const left = endsAt - now;
    const node = this.#deps.node();
    const zone = ownZone();
    const day = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", timeZone: zone }).format(new Date(endsAt));
    const time = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: zone }).format(new Date(endsAt));
    const words = `Claude Code's sign-in on ${node} ${left > 0 ? "ends" : "ended"} on ${day} at ${time}. Sign in again in a terminal with ${SIGN_IN_COMMAND}.`;
    this.#deps.note({ program: "claude-code", computer: node, ends_at: new Date(endsAt).toISOString(), words, command: SIGN_IN_COMMAND });

    if (left <= 0 || left > FIRST_NOTICE_MS) return;
    // By the day, not the moment: an end that moves by minutes is not another notice.
    const subject = `program-sign-in:claude-code:${node}:${new Date(endsAt).toISOString().slice(0, 10)}:${left <= LAST_NOTICE_MS ? "last" : "three"}`;
    if (this.#deps.store.noticesTold().has(subject) || (await this.#deps.quiet())) return;
    const sent = await this.#deps.send({ title: `Claude Code's sign-in on ${node} ends on ${day}`, body: `It ends at ${time}. Sign in again there, in a terminal, with ${SIGN_IN_COMMAND}.`, url: this.#deps.url() });
    if (sent === "sent") this.#deps.store.noteNoticeTold(subject, new Date(now));
  }
}

/** The first look a minute after the start; then each hour it is asked whether the day's look is due and whether a notice is. */
export function startSignInEnd(deps: SignInEndDeps): { tick: () => Promise<void>; stop: () => void } {
  const watch = new SignInEnd(deps);
  const tick = (): Promise<void> => watch.tick();
  const first = setTimeout(() => void tick(), 60_000);
  const hourly = setInterval(() => void tick(), HOUR);
  first.unref();
  hourly.unref();
  return { tick, stop: () => (clearTimeout(first), clearInterval(hourly)) };
}
