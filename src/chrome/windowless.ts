/**
 * Card DH1 (25 December 2026): Chromes without windows though a desktop is there.
 *
 * Whether the daemon's Chromes have windows is decided once, at its start (`display.ts`). On a Linux machine with lingering the service starts at a boot
 * about two seconds before the desktop tells the user manager its display (seen on linuxbox, 22 December 2026); the unit waits for it
 * (`scripts/wait-display.sh`), at most a minute. A desktop that comes later still, or a unit from before the card, leaves every Chrome headless
 * until the next restart, and a signed-in site sees another browser than it knows. This says so: one warning event, and a row of `/api/this-machine`.
 *
 * It restarts nothing and changes no Chrome: the restart is `scripts/safe-restart.sh`'s, by hand. A config that says `chrome_headless` is meant.
 */
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Headless } from "./display.ts";

/** How often a daemon without windows looks for a desktop, ms. */
export const WINDOWLESS_LOOK_MS = 60_000;

/**
 * Whether this account's desktop is up: a compositor's socket (`wayland-<n>`) in its runtime folder, or an X server's of its own. Read from the file
 * system: no program is started for it. An X server of another account (a login screen) is not this one's.
 */
export function desktopThere(env: NodeJS.ProcessEnv = process.env, uid: number = process.getuid?.() ?? -1, x11 = "/tmp/.X11-unix"): boolean {
  const socketIn = (dir: string, name: RegExp): boolean => {
    try {
      return readdirSync(dir).some((entry) => {
        if (!name.test(entry)) return false;
        const file = statSync(join(dir, entry), { throwIfNoEntry: false });
        return file !== undefined && file.isSocket() && file.uid === uid;
      });
    } catch {
      return false;
    }
  };
  return socketIn(env["XDG_RUNTIME_DIR"] || `/run/user/${uid}`, /^wayland-\d+$/) || socketIn(x11, /^X\d+$/);
}

/** What the machine's own page says of it. `configured`: the config itself says headless or not. */
export interface WindowsLook {
  headless: boolean;
  configured: boolean;
  desktop: boolean;
  /** Since when a desktop has been seen beside Chromes without windows, or null. */
  since: string | null;
}

export interface WindowlessDeps {
  mode: Headless;
  /** Whether the config itself says `chrome_headless`. */
  configured: boolean;
  desktop: () => boolean;
  /** Whether any profile is on now: with none there is no Chrome to have windows, so nothing to say. Read at each look, since one may be switched on later. */
  profilesOn?: () => boolean;
  record: (event: { level: "warn"; type: string; msg: string }) => void;
  now?: () => Date;
}

export class WindowlessWatch {
  readonly #deps: WindowlessDeps;
  #since: string | null = null;
  #timer: NodeJS.Timeout | null = null;

  constructor(deps: WindowlessDeps) {
    this.#deps = deps;
  }

  /** Only a daemon that went without windows by itself has anything to look for. */
  start(everyMs = WINDOWLESS_LOOK_MS): void {
    if (this.#timer || !this.#deps.mode.headless || this.#deps.configured) return;
    this.look();
    if (this.#since !== null) return;
    this.#timer = setInterval(() => this.look(), everyMs);
    this.#timer.unref?.();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  /** For the machine's own page: looks, and says and writes nothing. */
  state(): WindowsLook {
    const nothing = !(this.#deps.profilesOn?.() ?? true);
    return { headless: this.#deps.mode.headless, configured: this.#deps.configured || nothing, desktop: this.#deps.desktop(), since: this.#since };
  }

  /** The timer's look: the first that finds a desktop beside Chromes without windows says so, once in a daemon's life. */
  look(): void {
    const { headless, configured, desktop } = this.state();
    if (headless && !configured && desktop && this.#since === null) {
      this.#since = (this.#deps.now?.() ?? new Date()).toISOString();
      this.stop();
      this.#deps.record({
        level: "warn",
        type: "chrome.no_windows",
        msg: "this daemon's Chromes run without windows though a desktop is there: it started before the desktop. A signed-in site may take it for another browser; one restart (scripts/safe-restart.sh) gives the windows back",
      });
    }
  }
}
