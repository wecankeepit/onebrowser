/**
 * Chrome launch flags, onebrowser-plan.md section 8.
 *
 * Assembled in one function with the profile as input, so that per-profile
 * overrides and a future launcher swap stay local changes.
 *
 * There is no `--headless`, no `--enable-automation`, and no
 * `--disable-extensions`. The browser is exactly what it is: a headed Chrome
 * the owner could have opened themselves. That is also why Chrome is spawned
 * directly rather than through Playwright, whose own launcher adds the
 * automation flags.
 */

export const CHROME_BINARY = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

/**
 * Chrome's disk and media cache caps, 100 MB each (the Cowork disk hand-off, 30 October 2026): the profile caches are
 * what regrew, anon's alone to 964 MB. A soft cap — Chrome evicts towards it — but a ceiling per profile.
 */
export const DISK_CACHE_BYTES = 104_857_600;

export interface FlagOptions {
  userDataDir: string;
  /** The profile's disk cache (`--disk-cache-dir`), `profileCacheDir(id)`; absent, Chrome derives one. */
  cacheDir?: string;
  cdpPort: number;
  /**
   * Off in the daemon, and it stays off: a headed Chrome is the whole premise —
   * a browser the owner could have opened themselves, which is what makes
   * the live view a takeover rather than a puppet show, and what keeps the
   * fingerprint ordinary. The end-to-end suite turns it on because a dozen
   * windows appearing on the owner's desk while they are working is its own
   * kind of rude, and because that was one of the ways a stray keystroke got
   * into a password field.
   */
  headless?: boolean;
  /** Index of the profile, used to stagger windows so they do not stack. */
  windowIndex?: number;
  windowSize?: { width: number; height: number };
  /**
   * Where the window will be parked, when that is known before launch.
   *
   * Without it the first window opened at `offset,offset` on the **main
   * display** — the owner's — and M13's parker moved it to its own display
   * only once Chrome was up. On 29 September 2026 the store held 26 "starting
   * X took focus" rows against 669 starts, and every sleeping profile's saved
   * window sat on the main display while the running ones sat parked on the
   * second. Opening the window where it is going to live removes the moment it
   * spent on the owner's screen, whatever else turns out to raise it.
   */
  windowRect?: { left: number; top: number; width: number; height: number };
  /**
   * The anon read profile's only (plan 1742991): HTTPS-First's automatic modes off, so a public page served only over
   * plain http is read rather than refused at Chrome's interstitial. Chrome still tries https first and takes it
   * whenever it answers (HTTPS-Upgrades stays on); only the refusal when it does not is gone. Never the primary or a
   * signed-in profile, where a downgraded page could carry a session.
   */
  readsHttp?: boolean;
  /**
   * The name the window manager knows the window by (`--class`, Linux): what a desktop's window rule matches, so that the daemon's windows and the
   * owner's own Chrome can be told apart. It is the Wayland app_id, or X11's WM_CLASS; a page cannot read it.
   */
  windowClass?: string;
}

/**
 * HTTPS-First's automatic modes in Chrome 156 (plan 1742991): balanced mode turned on by default (154), on desktop,
 * for users who rarely meet an http page, and per site by engagement. Its explicit setting is not among them, and
 * neither is HTTPS-Upgrades, which tries https first and falls back without refusing.
 */
export const HTTPS_FIRST_AUTO_FEATURES = [
  "HttpsFirstBalancedModeAutoEnable",
  "HttpsFirstBalancedModeAutoEnableDesktop",
  "HttpsFirstModeV2ForTypicallySecureUsers",
  "HttpsFirstModeWithEngagementHeuristic",
] as const;

/** Whether a profile reads plain-http pages (plan 1742991): the anon class, which signs in nowhere. */
export const readsHttp = (profile: { class: string; login?: string | null }): boolean => profile.class === "anon" && !profile.login;

/** The cache flags every Chrome the daemon starts carries: where, and how much. */
export function cacheArgs(cacheDir?: string): string[] {
  return [...(cacheDir ? [`--disk-cache-dir=${cacheDir}`] : []), `--disk-cache-size=${DISK_CACHE_BYTES}`, `--media-cache-size=${DISK_CACHE_BYTES}`];
}

export function chromeArgs(options: FlagOptions): string[] {
  const size = options.windowSize ?? { width: 1280, height: 900 };
  const offset = (options.windowIndex ?? 0) * 40;
  return [
    `--user-data-dir=${options.userDataDir}`,
    ...cacheArgs(options.cacheDir),
    `--remote-debugging-port=${options.cdpPort}`,
    "--no-first-run",
    "--no-default-browser-check",
    ...(options.headless ? ["--headless=new"] : []),
    // Keeps the screencast in the live view and the daemon's own probes
    // responsive when the window is not in the foreground.
    "--disable-background-timer-throttling",
    /**
     * A tucked window is almost entirely off the bottom of the display, which
     * to Chrome looks exactly like a window nobody can see — and a window
     * nobody can see is one it stops rendering. These two flags are what make
     * tucking possible at all: without them the screencast freezes and a driven
     * page stops painting the moment the window slides off the corner.
     */
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    // Section 8: the daemon's .env is the only place a credential lives, and a
    // signed-in Chrome is one click from a class boundary. The preference seed
    // does the rest; this is the half Chrome still takes as a flag.
    "--disable-sync",
    ...(options.readsHttp ? [`--disable-features=${HTTPS_FIRST_AUTO_FEATURES.join(",")}`] : []),
    ...(options.windowRect
      ? [
          `--window-size=${options.windowRect.width},${options.windowRect.height}`,
          `--window-position=${options.windowRect.left},${options.windowRect.top}`,
        ]
      : [`--window-size=${size.width},${size.height}`, `--window-position=${offset},${offset}`]),
    /**
     * No window at launch, 4 October 2026: a headed Chrome raised itself about
     * 0.43 s after `open -g`, before CDP was up, every time — `-g` and `-j`
     * alike, and before the daemon had done anything to it. With
     * `--no-startup-window` it stayed in the background, and so did a window
     * then opened over CDP with `background: true`; the supervisor opens that
     * window itself (window.ts, `openFirstWindow`). A URL here would be
     * ignored, so none is given. Headless has no window to raise and keeps
     * about:blank.
     */
    ...(options.windowClass && !options.headless ? [`--class=${options.windowClass}`] : []),
    ...(options.headless ? ["about:blank"] : ["--no-startup-window"]),
  ];
}
