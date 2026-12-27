/**
 * Notification, plan section 13.
 *
 * One interface with one implementation chosen in config. The point of the
 * interface is not that there will be many notifiers; it is that the daemon
 * should be able to say what it would have sent even when it cannot send it,
 * which is what `enabled: false` gives the owner before they have a topic.
 *
 * Every notification is also an event, so the dashboard shows what was sent —
 * or what was suppressed — even if the phone missed it.
 */
import { createHash } from "node:crypto";
import type { DaemonConfig } from "../config/schema.ts";

export interface Notification {
  title: string;
  body: string;
  /** Where tapping the notification should land. */
  url: string;
  /**
   * Buttons the app should offer. One obvious thing to tap beats a body full
   * of text an app may or may not decide to linkify.
   */
  actions?: Array<{ action: "view"; label: string; url: string }>;
}

export interface Notifier {
  readonly name: string;
  send(notification: Notification): Promise<void>;
}

export class NotifyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotifyError";
  }
}

/**
 * ntfy: a POST whose body is the message, with the title and the click URL in
 * headers. Free, has an iOS app, and supports a click URL, which is what lets
 * the phone go straight to the live view.
 */
export class NtfyNotifier implements Notifier {
  readonly name = "ntfy";
  #url: string;
  #timeoutMs: number;
  #retryAfterMs: number;

  constructor(url: string, options: { timeoutMs?: number; retryAfterMs?: number } = {}) {
    this.#url = url;
    this.#timeoutMs = options.timeoutMs ?? 5000;
    this.#retryAfterMs = options.retryAfterMs ?? 3000;
  }

  /**
   * One send, and a second a few seconds after a timeout (card w1, plan 10aedc0): on 11 November at 14:50Z bcpl's
   * "needs a hand" notice was aborted at the 5 s limit and told nobody, while ntfy.sh answered in 0.3 s a little later.
   * Only a timeout is tried again; a server that answers with an error has answered. It throws only when both fail.
   */
  async send(notification: Notification): Promise<void> {
    try {
      await this.#post(notification);
    } catch (error) {
      if (!isTimeout(error)) throw error;
      await new Promise((go) => setTimeout(go, this.#retryAfterMs));
      await this.#post(notification);
    }
  }

  async #post(notification: Notification): Promise<void> {
    const response = await fetch(this.#url, {
      method: "POST",
      headers: {
        title: notification.title,
        click: notification.url,
        priority: "high",
        tags: "warning",
        ...(notification.actions?.length
          ? {
              // "view, <label>, <url>" — ntfy's Actions header format.
              actions: notification.actions
                .map((a) => `${a.action}, ${a.label}, ${a.url}`)
                .join("; "),
            }
          : {}),
      },
      body: notification.body,
      signal: AbortSignal.timeout(this.#timeoutMs),
    });
    if (!response.ok) {
      throw new NotifyError(`${this.name} returned ${response.status}`);
    }
  }
}

/** The fetch gave up at its own time limit (AbortSignal.timeout's TimeoutError, or an abort that says so). */
function isTimeout(error: unknown): boolean {
  const name = (error as { name?: string } | null)?.name;
  return name === "TimeoutError" || (name === "AbortError" && /timeout/i.test(String((error as Error).message)));
}

/**
 * Why a send failed, for an event: our own sentence (`ntfy returned 503`), or the error's class and code. Never the error's text: a `fetch` given a bad
 * address quotes it, and the address is the topic (card LC2).
 */
export function sendFailure(error: unknown): string {
  if (error instanceof NotifyError) return error.message;
  const { name, code, cause } = (error ?? {}) as { name?: unknown; code?: unknown; cause?: { code?: unknown } | null };
  const said = [cause?.code, code].find((c): c is string => typeof c === "string" && /^[A-Z][A-Z0-9_]{2,40}$/.test(c));
  return `${typeof name === "string" && /^\w{1,40}$/.test(name) ? name : "Error"}${said ? ` (${said})` : ""}`;
}

/** Card LC2: a wall's notice that could not be sent is tried again this long after each failed send; the last wait repeats while the wall is open. */
export const NOTICE_WAITS_MS: readonly number[] = [2, 5, 15, 30, 60].map((minutes) => minutes * 60_000);

/** When a notice that has failed `tries` times (1 at least) may be tried again. */
export function nextNoticeAt(tries: number, now: number): Date {
  return new Date(now + NOTICE_WAITS_MS[Math.min(Math.max(tries, 1), NOTICE_WAITS_MS.length) - 1]!);
}

/** Reports what it was asked to send, and sends nothing. */
export class DisabledNotifier implements Notifier {
  readonly name = "disabled";
  readonly suppressed: Notification[] = [];

  async send(notification: Notification): Promise<void> {
    this.suppressed.push(notification);
  }
}

/**
 * Card NT1: a notifier whose address is not written in the config but held on this machine (`daemon.notify.url: env:NOTIFY_URL`, received from the
 * Keys page like a key). It is read at each send, so an address that arrives later takes effect with no restart. Without it, nothing is sent, nothing
 * throws, and one warning says so (again only when the reason changes); the notification is kept as a suppressed one, as a disabled notifier keeps it.
 * The address is never in a log line, an event or an error: only the name that stands for it.
 */
export class HeldAddressNotifier implements Notifier {
  /** "disabled" after a send it could not make, as a disabled notifier says it, so the registry records the notice as suppressed. */
  get name(): string {
    return this.#kept ? "disabled" : "ntfy";
  }
  #kept = false;
  readonly suppressed: Notification[] = [];
  readonly #ref: string;
  readonly #resolve: (ref: string) => Promise<string>;
  readonly #warn: (message: string) => void;
  readonly #options: { timeoutMs?: number; retryAfterMs?: number };
  #said: string | null = null;

  constructor(ref: string, resolve: (ref: string) => Promise<string>, warn: (message: string) => void, options: { timeoutMs?: number; retryAfterMs?: number } = {}) {
    this.#ref = ref;
    this.#resolve = resolve;
    this.#warn = warn;
    this.#options = options;
  }

  async send(notification: Notification): Promise<void> {
    let url: string;
    try {
      url = (await this.#resolve(this.#ref)).trim();
      if (!/^https?:\/\/\S+$/.test(url)) throw new Error("not an address");
    } catch (error) {
      const name = this.#ref.replace(/^env:/, "");
      const why = (error as Error).message === "not an address" ? `${name} does not hold an address` : `${name} is not held on this machine`;
      if (this.#said !== why) {
        this.#said = why;
        this.#warn(`notices to the phone are off here: ${why} (send it from the Keys page of the machine that has it)`);
      }
      this.suppressed.push(notification);
      this.#kept = true;
      return;
    }
    this.#said = null;
    this.#kept = false;
    await new NtfyNotifier(url, this.#options).send(notification);
  }
}

/** Card NT2: a failed notice is tried again this long after, this many times at most. */
export const ADDRESS_NOTICE_RETRY_MS = 600_000;
export const ADDRESS_NOTICE_RETRIES = 3;

export interface AddressNoticeDeps {
  node: string;
  daemon: () => Pick<DaemonConfig, "notify" | "dashboard_url">;
  notifier: () => Notifier;
  /** The daemon's resolver: `env:NOTIFY_URL` answers from `.env`, else from what the Keys page put here. */
  resolve: (ref: string) => Promise<string>;
  /** The hash a notice was last sent for (beside the held keys), and its keeping. */
  remembered: () => string | null;
  remember: (hash: string) => void;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  /** A timer, as `setTimeout`; injected in tests. */
  after?: (ms: number, run: () => void) => void;
}

/**
 * Card NT2: a machine whose notifier takes its address from a held key (`notify.url: env:NAME`), and which has never sent a notice with that
 * address, sends one by itself: "Notices from <node> reach this phone", so the owner sees at once that the press worked, whether it was made
 * before the daemon had this code or after, and nobody needs a test script (which prints the topic). Checked at start, at a config reload and when
 * a key arrives; remembered beside the held keys by a hash of the address (a new address: once again; the address itself is never kept or said).
 * A failed send is one warning (the error's class only) and is tried again after 10 minutes, three times at most. Not on a machine whose config
 * writes the address out, nor where notices are off.
 */
export class AddressNotice {
  readonly #deps: AddressNoticeDeps;
  /** The address (by its hash) the failures below are of. */
  #hash: string | null = null;
  #failures = 0;
  #busy = false;
  /** A check asked for while one was under way: it is made when that one ends. */
  #again: { fresh: boolean } | null = null;
  #waiting = false;

  constructor(deps: AddressNoticeDeps) {
    this.#deps = deps;
  }

  /** `fresh`: a key has just arrived, so what failed before is tried afresh. Never throws. */
  async check(fresh = false): Promise<void> {
    if (this.#busy) {
      this.#again = { fresh: fresh || (this.#again?.fresh ?? false) };
      return;
    }
    this.#busy = true;
    try {
      const daemon = this.#deps.daemon();
      if (!daemon.notify.enabled || !daemon.notify.url.startsWith("env:")) return;
      let address: string;
      try {
        address = (await this.#deps.resolve(daemon.notify.url)).trim();
      } catch {
        return;
      }
      if (!/^https?:\/\/\S+$/.test(address)) return;
      const hash = createHash("sha256").update(`notify-address:${address}`).digest("hex").slice(0, 32);
      if (this.#deps.remembered() === hash) return;
      if (hash !== this.#hash || fresh) {
        this.#hash = hash;
        this.#failures = 0;
      } else if (this.#failures > ADDRESS_NOTICE_RETRIES) return;
      await this.#send(hash, daemon);
    } finally {
      this.#busy = false;
      const again = this.#again;
      this.#again = null;
      if (again) void this.check(again.fresh);
    }
  }

  async #send(hash: string, daemon: Pick<DaemonConfig, "dashboard_url">): Promise<void> {
    const { node, record } = this.#deps;
    const notifier = this.#deps.notifier();
    try {
      await notifier.send({
        title: `Notices from ${node} reach this phone.`,
        body: `${node} now sends notices to this phone, from the address it was given on the Keys page.`,
        url: daemon.dashboard_url,
      });
      // A notifier that kept it back says so itself (once); nothing was sent and nothing is remembered.
      if (notifier.name === "disabled") return;
      try {
        this.#deps.remember(hash);
      } catch {
        // The index cannot be written: the notice went, and may go again at the next start.
      }
      record({ level: "info", type: "notify.address_notice", msg: `notices from ${node} reach the phone: one notice was sent with the address held here` });
    } catch (error) {
      this.#failures += 1;
      if (this.#failures === 1) {
        record({
          level: "warn",
          type: "notify.address_notice",
          msg: `the first notice with the address held here was not sent (${(error as Error).name}); it is tried again in ${ADDRESS_NOTICE_RETRY_MS / 60_000} minutes, ${ADDRESS_NOTICE_RETRIES} times at most`,
        });
      }
      if (this.#failures <= ADDRESS_NOTICE_RETRIES && !this.#waiting) {
        this.#waiting = true;
        (this.#deps.after ?? ((ms, run) => void setTimeout(run, ms).unref()))(ADDRESS_NOTICE_RETRY_MS, () => {
          this.#waiting = false;
          void this.check();
        });
      }
    }
  }
}

export interface NotifierContext {
  /** The daemon's secret resolver, for a notifier whose address is a reference. */
  resolve?: (ref: string) => Promise<string>;
  /** Told once per reason when such a notifier cannot send. */
  warn?: (message: string) => void;
}

export function createNotifier(daemon: DaemonConfig, context: NotifierContext = {}): Notifier {
  if (!daemon.notify.enabled) return new DisabledNotifier();
  if (daemon.notify.url.startsWith("env:")) {
    return new HeldAddressNotifier(
      daemon.notify.url,
      context.resolve ?? (async () => Promise.reject(new Error("no resolver"))),
      context.warn ?? (() => undefined),
    );
  }
  return new NtfyNotifier(daemon.notify.url);
}
