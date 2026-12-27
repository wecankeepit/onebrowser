/**
 * One supervised headed Chrome per profile, plan section 8.
 *
 * launchd supervises the daemon and the daemon supervises Chrome, so this is
 * where a crashed profile is noticed, backed off, and eventually given up on.
 * The daemon also holds its own CDP connection to every profile, separate from
 * any consumer's session, because that connection is what later milestones use
 * to observe navigations, run keep-alive visits, and drive the live view.
 */
import { EventEmitter } from "node:events";
import { connect } from "node:net";
import { mkdirSync, readFileSync, realpathSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Browser } from "playwright-core";
import type { ResolvedProfile } from "../config/load.ts";
import type { Logger } from "../logging.ts";
import { isInsideProfileRoot, isTestProfileId, profileCacheDir, profileDataDir } from "../paths.ts";
import { seedProfilePreferences } from "./preferences.ts";
import { connectOverCdp, sleep, waitForCdp } from "./cdp.ts";
import { CdpClient } from "./cdp-client.ts";
import { findChrome } from "./binary.ts";
import { chromeArgs, readsHttp } from "./flags.ts";
import { checksDrawing, framesDrawn, notDrawing } from "./frames.ts";
import { CHROME_WINDOW_CLASS } from "./hyprland.ts";
import { launchChrome, findBrowserPid, type ChromeProcess, type ExitHow } from "./launch.ts";
import { openFirstWindow, parkProfileWindow, placementRect, readScreens } from "./window.ts";
import { isAlive, profileFootprintMb, profileMemoryMb } from "./stale.ts";

/** What the supervisor itself can be. `disabled` is a config state, not a
 * supervisor state: a disabled profile has no supervisor at all. */
export type ProfileState = "stopped" | "starting" | "running" | "crashed" | "resetting";

/** Backoff and give-up policy from section 8. */
export const BACKOFF_BASE_MS = 1000;
export const BACKOFF_CAP_MS = 5 * 60_000;
export const CRASH_LIMIT = 5;
export const CRASH_WINDOW_MS = 60 * 60_000;
export const MEMORY_SAMPLE_MS = 30_000;
/**
 * How often `phys_footprint` is sampled, M21.
 *
 * Far slower than RSS because it costs a process spawn per Chrome process —
 * about half a second per profile against 40 ms for one `ps` covering all of
 * them. Five minutes is often enough for a figure the owner reads when they
 * are worrying about this machine, and rare enough that measuring it is not
 * itself a load on it.
 */
export const FOOTPRINT_SAMPLE_MS = 5 * 60_000;
export const SHUTDOWN_GRACE_MS = 5000;
/** How long `stop()` waits for `Browser.close` to be sent, not answered. */
export const BROWSER_CLOSE_SEND_MS = 1000;
/** How long Chrome has, after the daemon's connection to it is lost, to be seen to have exited: a Chrome that is quitting closes the connection first. */
export const CDP_LOST_GRACE_MS = 3000;

/** What a deliberate stop found and did, for its `profile.stopped` event. */
export interface StopSteps {
  /** No live browser process when the stop began. */
  alreadyGone: boolean;
  /** `Browser.close` was sent over the CDP connection. */
  closeSent: boolean;
  /** SIGTERM had to be sent. */
  sigterm: boolean;
  /** SIGKILL had to be sent. */
  sigkill: boolean;
  elapsedMs: number;
}

/**
 * How Chrome went, as one phrase.
 *
 * Recorded because it was nowhere: on 3 October 2026 `pgcmls`'s Chrome began a
 * clean shutdown and ended within ~0.7 s without writing its exit record, two
 * restarts running, and the only account of the stop was a log line that had
 * gone to a deleted file. A store event survives that.
 */
/**
 * What Chrome wrote about its own exit, read after the process is gone:
 * `Normal` for a clean shutdown, `SessionEnded` for a signal, and still
 * `Crashed` — the value it holds while running — when it wrote nothing. Null
 * when the file cannot be read; this is a reading, never a reason to fail.
 */
export function readExitType(userDataDir: string): string | null {
  try {
    const prefs = JSON.parse(readFileSync(join(userDataDir, "Default", "Preferences"), "utf8")) as {
      profile?: { exit_type?: unknown };
    };
    return typeof prefs.profile?.exit_type === "string" ? prefs.profile.exit_type : null;
  } catch {
    return null;
  }
}

export function stopOutcome(steps: StopSteps): string {
  const ms = Math.round(steps.elapsedMs);
  if (steps.alreadyGone) return "already gone";
  if (steps.sigkill) return `SIGKILL after ${ms} ms`;
  if (steps.closeSent && steps.sigterm) return `Browser.close unanswered, SIGTERM after ${ms} ms`;
  if (steps.sigterm) return `no CDP connection, SIGTERM after ${ms} ms`;
  return `closed when asked in ${ms} ms`;
}

/**
 * How Chrome is spawned, and how it is started without taking the keyboard,
 * both live in launch.ts now. Re-exported because a child inherits this
 * process's environment and a test asserts no recipe secret is in it: the test
 * should keep covering the options actually used.
 */
export { CHROME_SPAWN_OPTIONS } from "./launch.ts";

/**
 * Card AR1 (second reading): the profile's data directory is removed once the main process is gone, but a helper process that is still writing can make the removal fail with "not
 * empty", and after a breaker trip nobody tries again before the weekly reset. So the removal is retried (5 times, 100 ms apart, growing), and it is the async form: measured on this
 * machine's Node, `rmSync` with these options did not retry at all (a locked file: ENOTEMPTY after 1 ms), whereas the async one retried without holding the event loop.
 */
export const REMOVE_RETRY = { maxRetries: 5, retryDelay: 100 } as const;
export async function removeDataDir(dir: string, remove: (path: string, options: { recursive: boolean; force: boolean; maxRetries: number; retryDelay: number }) => Promise<void> = rm): Promise<void> {
  await remove(dir, { recursive: true, force: true, ...REMOVE_RETRY });
}

export class ProfileDirectoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProfileDirectoryError";
  }
}

/** Whether something already listens on `127.0.0.1:<port>`: a connection taken is held, a refusal or no answer is not. */
export function portHeld(port: number, timeoutMs = 500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port });
    const done = (held: boolean) => {
      socket.destroy();
      resolve(held);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

/**
 * The mechanical enforcement of "never a class: primary". Chrome is never
 * launched without an explicit `--user-data-dir`, and never with one that
 * resolves outside the onebrowser profile root, so it can never be pointed at
 * the owner's own Chrome profile.
 */
export function assertProfileDataDir(dir: string | undefined | null): string {
  if (!dir || dir.trim() === "") {
    throw new ProfileDirectoryError(
      "refusing to launch Chrome without an explicit --user-data-dir",
    );
  }
  let candidate = resolve(dir);
  try {
    // Follow symlinks before checking, so a link out of the profile root cannot
    // smuggle Chrome into the owner's own profile.
    candidate = realpathSync(candidate);
  } catch {
    /* not created yet, which is normal on first launch */
  }
  if (!isInsideProfileRoot(candidate)) {
    throw new ProfileDirectoryError(
      `refusing to launch Chrome with --user-data-dir=${candidate}, which is outside the onebrowser profile root`,
    );
  }
  return candidate;
}

export interface SupervisorEvent {
  level: "info" | "warn" | "error";
  type: string;
  msg: string;
}

type Events = {
  state: [ProfileState];
  event: [SupervisorEvent];
};

export interface SupervisorOptions {
  profile: ResolvedProfile;
  logger: Logger;
  /** The profile's Chrome disk cache; absent, `profileCacheDir(profile.id)`. */
  cacheDir?: string;
  /** Staggers the window position so profiles do not stack on top of each other. */
  windowIndex?: number;
  /** How many windows share the parked display, so they can be tiled. */
  windowCount?: number;
  /** For tests; see `CDP_LOST_GRACE_MS`. */
  cdpLostGraceMs?: number;
  /** Where to point the idle tab, M13. Absent means leave it at about:blank. */
  idlePageUrl?: string;
  /** Told which tab holds the idle page, so enforcement can allow it there. */
  onIdleTarget?: (targetId: string | null) => void;
  /** True where the start's look for Chrome left by a previous daemon could not be made: the first launch then asks first whether the port is held. */
  leftoversUnread?: () => boolean;
  chromePath?: string;
  userDataDir?: string;
  /** For the test suite only; the daemon never sets it. See FlagOptions. */
  headless?: boolean;
  /** Overridable so a test does not have to wait real backoff. */
  backoffBaseMs?: number;
  memorySampleMs?: number;
  /** M21: how often to sum `phys_footprint`. Slow, because it spawns per process. */
  footprintSampleMs?: number;
}

/**
 * What the daemon actually knows about a Chrome that has gone, M25.
 *
 * Exported so it can be tested against the real thing. The first test of this
 * rebuilt the sentence in the test file and passed by agreeing with itself,
 * which is the failure this codebase keeps producing and which I had just spent
 * a night catching in other people's code.
 */
export function describeExit(
  code: number | null,
  signal: NodeJS.Signals | null,
  how: ExitHow = "reported",
): string {
  if (how === "vanished") {
    return (
      "chrome is no longer running; it was launched through `open` so the daemon polls for it " +
      "and cannot tell a crash from the owner quitting it or the OS reclaiming it"
    );
  }
  return `chrome exited with ${signal ? `signal ${signal}` : `code ${code}`}`;
}

export class ChromeSupervisor extends EventEmitter<Events> {
  readonly profile: ResolvedProfile;
  readonly userDataDir: string;

  #logger: Logger;
  #options: SupervisorOptions;
  #child: ChromeProcess | null = null;
  #browser: Browser | null = null;
  #cdp: CdpClient | null = null;
  #state: ProfileState = "stopped";
  #memMb: number | null = null;
  /** Summed `phys_footprint`, the figure the card shows. See M21. */
  #footprintMb: number | null = null;
  #crashes: number[] = [];
  /** How the previous Chrome ended, or null before there was one. See M21. */
  #lastExit: "stop" | "crash" | null = null;
  #restartTimer: NodeJS.Timeout | null = null;
  #memoryTimer: NodeJS.Timeout | null = null;
  #footprintTimer: NodeJS.Timeout | null = null;
  #stopping = false;
  #startedAt: number | null = null;
  #hasRun = false;

  constructor(options: SupervisorOptions) {
    super();
    this.#options = options;
    this.profile = options.profile;
    this.#logger = options.logger.child({ profile: options.profile.id });
    this.userDataDir = assertProfileDataDir(
      options.userDataDir ?? profileDataDir(options.profile.id),
    );
  }

  get state(): ProfileState {
    return this.#state;
  }

  /** Whether this profile's Chrome is started headless (cards L3a, L3b). */
  get headless(): boolean {
    return this.#options.headless ?? false;
  }

  get pid(): number | null {
    return this.#child?.pid ?? null;
  }

  get memMb(): number | null {
    return this.#memMb;
  }

  /**
   * Summed physical footprint in MB, or null before the first sample.
   *
   * The card's number. `memMb` stays for liveness — "is it resident at all" —
   * where being wrong by a factor of three does not matter.
   */
  get footprintMb(): number | null {
    return this.#footprintMb;
  }

  get browser(): Browser | null {
    return this.#browser;
  }

  /**
   * The daemon's raw CDP connection, separate from the Playwright one.
   * Enforcement needs flat sessions and `waitForDebuggerOnStart`, which
   * Playwright does not expose.
   */
  get cdp(): CdpClient | null {
    return this.#cdp?.connected ? this.#cdp : null;
  }

  /** True once the profile has crashed too often to keep retrying. */
  /** What this Chrome's start followed: a stop, a crash, or nothing yet. */
  get startedAfter(): "stop" | "crash" | "first start" {
    return this.#lastExit ?? "first start";
  }

  get crashLooped(): boolean {
    return this.#recentCrashes() >= CRASH_LIMIT;
  }

  get startedAt(): number | null {
    return this.#startedAt;
  }

  async start(): Promise<void> {
    if (this.#state === "running" || this.#state === "starting") return;
    /**
     * A test profile's port already held is someone else's Chrome (2 November 2026: a scratch run's keepalive and
     * via e2e files found jewishtimes and bizjournals on theirs, drove them to fixtures and closed them). It fails
     * here, before anything is launched, rather than connect to whatever answers.
     */
    if (isTestProfileId(this.profile.id) && (await portHeld(this.profile.cdp_port))) {
      const message = `cdp port ${this.profile.cdp_port} is already held by a process this did not start; not launching, and not connecting to it`;
      this.#emitEvent({ level: "error", type: "profile.start_failed", msg: message });
      throw new Error(message);
    }
    // Only until this daemon's own Chrome has run once: after that the port was free for it, so no leftover holds it.
    if (!this.#hasRun && this.#options.leftoversUnread?.() && (await portHeld(this.profile.cdp_port))) {
      const message = `${this.profile.id} isn't started: something already answers on its port ${this.profile.cdp_port}, and the list of running programs couldn't be read, so it may be a Chrome left from before. Quit that Chrome or restart the computer, then press Start`;
      this.#emitEvent({ level: "error", type: "profile.start_failed", msg: message });
      throw new Error(message);
    }
    this.#stopping = false;
    this.#setState("starting");

    const binary = findChrome(this.#options.chromePath);
    mkdirSync(this.userDataDir, { recursive: true });
    // Before Chrome starts, every time: Chrome rewrites Preferences from memory
    // when it exits, so a seed written while it was running would be gone.
    try {
      seedProfilePreferences(this.userDataDir);
    } catch (error) {
      // Worth saying, not worth refusing to launch over.
      this.#logger.warn({ err: error }, "could not seed the profile's preferences");
    }

    /**
     * The park rectangle, worked out before launch so the window opens there
     * rather than on the owner's display and moves afterwards. The same
     * rectangle is parked to once Chrome is up, which also covers a Chrome
     * that restored a window of its own somewhere else.
     */
    const parkAt = this.#options.headless
      ? null
      : placementRect(
          this.profile.window,
          await readScreens(),
          this.#options.windowIndex ?? 0,
          this.#options.windowCount ?? 1,
        );
    const args = chromeArgs({
      userDataDir: this.userDataDir,
      cacheDir: this.#options.cacheDir ?? profileCacheDir(this.profile.id),
      cdpPort: this.profile.cdp_port,
      windowIndex: this.#options.windowIndex ?? 0,
      headless: this.#options.headless ?? false,
      ...(parkAt ? { windowRect: parkAt } : {}),
      // Plain-http public pages, on the anon read profile only (plan 1742991).
      readsHttp: readsHttp(this.profile),
      ...(process.platform === "linux" ? { windowClass: CHROME_WINDOW_CLASS } : {}),
    });

    this.#logger.info({ binary, cdp_port: this.profile.cdp_port }, "launching chrome");
    // Not spawn(): on macOS that activates the application, and three profiles
    // starting at login is how the owner's first keystroke goes astray.
    // See launch.ts for what was measured.
    const child = launchChrome({
      binary,
      args,
      userDataDir: this.userDataDir,
      headless: this.#options.headless ?? false,
    });
    this.#child = child;
    child.stderr?.on("data", (chunk: Buffer) => {
      this.#logger.debug({ chrome: chunk.toString().trimEnd() }, "chrome stderr");
    });
    child.onExit((code, signal, how) => this.#onExit(code, signal, how));
    child.onError((error) => {
      this.#logger.error({ err: error }, "chrome failed to spawn");
      this.#onExit(null, null);
    });

    try {
      const version = await waitForCdp(this.profile.cdp_port);
      // Before "running": a profile whose pid is unknown is one the focus
      // guard cannot recognise as the daemon's. See launch.ts.
      await child.whenReady();
      if (version.webSocketDebuggerUrl) {
        const cdp = new CdpClient();
        cdp.once("close", () => void this.#onCdpLost(cdp));
        await cdp.connect(version.webSocketDebuggerUrl);
        this.#cdp = cdp;
      }
      // Launched with no window (flags.ts); open it in the background, at the
      // park rectangle, before anything goes looking for a page.
      if (this.#cdp && !this.#options.headless) {
        const opened = await openFirstWindow(this.#cdp, parkAt);
        if (!opened) this.#logger.warn("could not open the first window");
      }
      this.#browser = await connectOverCdp(this.profile.cdp_port);
      if (this.#cdp && !this.#cdp.connected) throw new Error("the daemon's connection to Chrome closed while it was starting");
      this.#startedAt = Date.now();
      this.#hasRun = true;
      this.#setState("running");
      this.#startMemorySampling();

      /**
       * Parked, not minimized: a fixed rectangle on the owner's chosen
       * display, where they can watch it work — which is what they asked for,
       * and what minimizing made impossible. Minimizing never stopped the
       * application taking the keyboard either; see launch.ts for the half of
       * M13 that does.
       *
       * Headless launches have no window and this finds nothing, which is why
       * it reports rather than throws.
       */
      if (this.#cdp && !this.#options.headless) {
        const parked = await parkProfileWindow(this.#cdp, parkAt);
        if (!parked) this.#logger.debug("no window to park");
        await this.#showIdlePage();
        void this.#checkDraws();
      }
      this.#emitEvent({
        level: "info",
        type: "profile.started",
        msg:
          `${version.Browser} on cdp port ${this.profile.cdp_port}, pid ${child.pid}` +
          (child.mode === "open" ? ", launched without activation" : ""),
      });
    } catch (error) {
      this.#logger.error({ err: error }, "chrome did not come up");
      this.#emitEvent({
        level: "error",
        type: "profile.start_failed",
        msg: (error as Error).message,
      });
      await this.stop();
      throw error;
    }
  }

  /**
   * Anon reset, plan section 8: stop, delete the user data directory, relaunch.
   *
   * The directory is re-checked against the profile root immediately before it
   * is removed, not only at construction, because this is an `rm -rf` and the
   * check that makes it safe should sit next to the call it protects.
   */
  async reset(): Promise<void> {
    const dir = assertProfileDataDir(this.userDataDir);
    await this.stop();
    this.#setState("resetting");
    this.#logger.warn({ dir }, "deleting the profile data directory");
    await removeDataDir(dir);
    await this.start();
  }

  /** Deliberate stop. Cancels any pending restart and does not count as a crash. */
  async stop(): Promise<void> {
    this.#stopping = true;
    this.#clearTimers();
    const began = Date.now();
    const steps = { alreadyGone: false, closeSent: false, sigterm: false, sigkill: false };
    // A sleeping or never-started profile has nothing to stop, and the daemon
    // stops every supervisor on its way out: eight "already gone" rows per
    // restart would bury the three that say something.
    const hadSomething = this.#child !== null || this.#cdp !== null || this.#browser !== null;

    /**
     * Ask Chrome to shut down, before signalling it.
     *
     * Chrome writes cookies to disk on a timer of about thirty seconds. A
     * `SIGTERM` ends it without that write, so a cookie set in the last half
     * minute — a sign-in, a site rotating its session — was gone on the next
     * start. Measured 29 September 2026: M21's own "keeps the profile's session
     * across a sleep and a wake" failed on Chrome 154 and passed with a
     * 31-second pause before the sleep. `Browser.close` is Chrome's own clean
     * shutdown and flushes first. Playwright's `browser.close()` below does not
     * do this: for a browser it connected to, it only disconnects.
     *
     * Not awaited for its answer — the socket closes as Chrome exits, so the
     * reply may never come — only for long enough to have been sent.
     */
    const closing = this.#cdp?.connected ? this.#cdp.send("Browser.close").catch(() => undefined) : null;
    steps.closeSent = closing !== null;
    if (closing) await Promise.race([closing, sleep(BROWSER_CLOSE_SEND_MS)]);

    this.#cdp?.close();
    this.#cdp = null;

    if (this.#browser) {
      try {
        await this.#browser.close();
      } catch {
        /* the socket may already be gone */
      }
      this.#browser = null;
    }

    const child = this.#child;
    /**
     * A launch that went through `open` may still be looking for its pid, and
     * a stop in that window would otherwise leave a browser running with no
     * one holding it. Ask the process table directly before giving up.
     */
    const pid = child?.pid ?? (await findBrowserPid(this.userDataDir).catch(() => null));
    if (!closing && !(pid && isAlive(pid))) steps.alreadyGone = true;
    if (closing && pid) {
      // The clean exit, given the same grace a SIGTERM gets.
      const deadline = Date.now() + SHUTDOWN_GRACE_MS;
      while (Date.now() < deadline && isAlive(pid)) await sleep(100);
    }
    if (pid && isAlive(pid)) {
      steps.sigterm = true;
      if (closing) this.#logger.warn({ pid }, "chrome did not close when asked, sending SIGTERM");
      if (child?.pid) child.kill("SIGTERM");
      else process.kill(pid, "SIGTERM");
      const deadline = Date.now() + SHUTDOWN_GRACE_MS;
      while (Date.now() < deadline && isAlive(pid)) await sleep(100);
      if (isAlive(pid)) {
        this.#logger.warn({ pid }, "chrome ignored SIGTERM, sending SIGKILL");
        steps.sigkill = true;
        if (child?.pid) child.kill("SIGKILL");
        else process.kill(pid, "SIGKILL");
      }
    }
    child?.release();

    this.#child = null;
    this.#memMb = null;
    this.#footprintMb = null;
    this.#startedAt = null;
    this.#setState("stopped");

    if (!hadSomething && steps.alreadyGone) return;
    const exitType = readExitType(this.userDataDir);
    this.#emitEvent({
      level: steps.sigkill ? "warn" : "info",
      type: "profile.stopped",
      msg: stopOutcome({ ...steps, elapsedMs: Date.now() - began }) + (exitType ? `; Chrome recorded exit_type ${exitType}` : ""),
    });
  }

  /**
   * Put the profile's name on its own window.
   *
   * Three windows titled about:blank tell the owner nothing, which is what
   * they found when they sat down at the mini. Never worth failing a launch
   * over: a window with an unhelpful title is untidy, a daemon that will not
   * start because it could not set one is worse.
   */
  async #showIdlePage(): Promise<void> {
    const url = this.#options.idlePageUrl;
    if (!url || !this.#cdp) return;
    try {
      const targets = (await this.#cdp.send("Target.getTargets", {})) as {
        targetInfos?: Array<{ targetId?: string; type?: string }>;
      };
      const page = targets.targetInfos?.find((t) => t.type === "page" && t.targetId);
      if (!page?.targetId) return;

      // Told before navigating, or enforcement refuses the daemon's own origin
      // in a tab it has not been told about — which is the whole point of it.
      this.#options.onIdleTarget?.(page.targetId);

      const attached = (await this.#cdp.send("Target.attachToTarget", {
        targetId: page.targetId,
        flatten: true,
      })) as { sessionId?: string };
      if (!attached.sessionId) return;
      await this.#cdp.send("Page.navigate", { url }, attached.sessionId);
      await this.#cdp
        .send("Target.detachFromTarget", { sessionId: attached.sessionId })
        .catch(() => undefined);
    } catch (error) {
      this.#logger.debug({ err: error }, "could not show the idle page");
    }
  }

  /** One look after each start (frames.ts), never waited for: a window that does not draw still reads pages. */
  async #checkDraws(): Promise<void> {
    const cdp = this.#cdp;
    const idle = this.#options.idlePageUrl;
    if (!cdp || !idle || !checksDrawing(process.platform, this.#options.headless ?? false)) return;
    await sleep(2_000);
    const msg = await notDrawing(() => (this.#cdp === cdp ? framesDrawn(cdp, idle) : Promise.resolve(null)), () => sleep(3_000));
    if (msg && this.#cdp === cdp) this.#emitEvent({ level: "warn", type: "profile.not_drawing", msg });
  }

  /**
   * The daemon's connection to a running Chrome is gone and Chrome is not: nothing is enforced on it any more (no new tab is held until
   * interception is on it), so it is ended, and its exit goes the way any exit nobody asked for does, crash count and restart included.
   */
  async #onCdpLost(cdp: CdpClient): Promise<void> {
    await sleep(this.#options.cdpLostGraceMs ?? CDP_LOST_GRACE_MS);
    const child = this.#child;
    // Its exit was seen, or this is our own stop.
    if (!child || this.#cdp !== cdp || this.#stopping || this.#state !== "running") return;
    this.#logger.error({ why: cdp.lost, pid: child.pid }, "the connection to chrome is gone and chrome is not; ending it");
    this.#emitEvent({ level: "warn", type: "profile.connection_lost", msg: "the daemon's connection to this Chrome was lost while it ran, so it is being ended" });
    child.kill("SIGTERM");
    const deadline = Date.now() + SHUTDOWN_GRACE_MS;
    while (Date.now() < deadline && this.#child === child) await sleep(100);
    // A stop of ours that began meanwhile gives it its own grace, and ends it itself.
    if (this.#child === child && !this.#stopping) child.kill("SIGKILL");
  }

  #onExit(code: number | null, signal: NodeJS.Signals | null, how: ExitHow = "reported"): void {
    this.#clearTimers();
    this.#child?.release();
    this.#cdp?.close();
    this.#cdp = null;
    this.#browser = null;
    this.#child = null;
    this.#memMb = null;
    this.#footprintMb = null;
    this.#startedAt = null;

    if (this.#stopping) {
      this.#lastExit = "stop";
      this.#setState("stopped");
      return;
    }

    this.#crashes.push(Date.now());
    // How this Chrome's life ended, so the next start can say what it followed.
    // A sleep-and-wake verification treats a crash and a stop the same, because
    // the physics is the same — the process died and took its session cookies
    // with it — but the event should say which, M21.
    this.#lastExit = "crash";
    this.#setState("crashed");
    /**
     * Say what is known, which for a headed profile is less than it looked.
     *
     * This read `chrome exited with code null` for every headed crash, because
     * Chrome is launched through `open` — so it is not this process's child and
     * its death is found by **polling its pid**, with no code and no signal to
     * report. "code null" reads as an exit status and is an absence, and on 16
     * September the manager reasonably took it as evidence of a signal and went
     * looking for a crash. What is actually known is that the process was there
     * and then was not: a crash, the owner quitting it, and the OS reclaiming
     * it under memory pressure are indistinguishable from here.
     *
     * The state stays `crashed` and the crash-loop accounting is unchanged — an
     * unexpected disappearance is what that counts, whatever caused it. Only
     * the sentence changes, from a claim to the truth.
     */
    this.#emitEvent({ level: "warn", type: "profile.crashed", msg: describeExit(code, signal, how) });

    const crashes = this.#recentCrashes();
    if (crashes >= CRASH_LIMIT) {
      this.#logger.error({ crashes }, "giving up on this profile");
      this.#emitEvent({
        level: "error",
        type: "profile.crash_looped",
        msg: `${crashes} crashes within an hour, not retrying until started by hand`,
      });
      return;
    }

    const base = this.#options.backoffBaseMs ?? BACKOFF_BASE_MS;
    const delay = Math.min(base * 2 ** (crashes - 1), BACKOFF_CAP_MS);
    this.#logger.warn({ crashes, delay }, "restarting after backoff");
    this.#restartTimer = setTimeout(() => {
      void this.start().catch(() => {
        /* start() has already logged and raised its event */
      });
    }, delay);
    this.#restartTimer.unref?.();
  }

  #recentCrashes(): number {
    const cutoff = Date.now() - CRASH_WINDOW_MS;
    this.#crashes = this.#crashes.filter((at) => at >= cutoff);
    return this.#crashes.length;
  }

  #startMemorySampling(): void {
    const every = this.#options.memorySampleMs ?? MEMORY_SAMPLE_MS;
    const sample = () => {
      void profileMemoryMb(this.userDataDir).then((mb) => {
        if (this.#state === "running") this.#memMb = mb;
      });
    };
    sample();
    this.#memoryTimer = setInterval(sample, every);

    // And the expensive, honest one, on its own slow clock. See M21 and
    // `profileFootprintMb` for why the card reads this and not RSS.
    const footprint = () => {
      void profileFootprintMb(this.userDataDir).then((mb) => {
        if (this.#state === "running") this.#footprintMb = mb;
      });
    };
    footprint();
    this.#footprintTimer = setInterval(
      footprint,
      this.#options.footprintSampleMs ?? FOOTPRINT_SAMPLE_MS,
    );
    this.#footprintTimer.unref?.();
    this.#memoryTimer.unref?.();
  }

  #clearTimers(): void {
    if (this.#restartTimer) clearTimeout(this.#restartTimer);
    if (this.#memoryTimer) clearInterval(this.#memoryTimer);
    if (this.#footprintTimer) clearInterval(this.#footprintTimer);
    this.#footprintTimer = null;
    this.#restartTimer = null;
    this.#memoryTimer = null;
  }

  #setState(state: ProfileState): void {
    if (this.#state === state) return;
    this.#state = state;
    this.emit("state", state);
  }

  #emitEvent(event: SupervisorEvent): void {
    this.emit("event", event);
  }
}
