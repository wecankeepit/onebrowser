/**
 * Host conventions from onebrowser-plan.md section 4. Every path and port the
 * daemon uses is named here so that nothing collides with the other services
 * that share this machine. Change the plan before changing these.
 */
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep, win32 } from "node:path";
import { readFileSync, realpathSync } from "node:fs";
import { parseYamlSafely } from "./config/safe-parse.ts";

const home = homedir();

/** `~/.config/onebrowser/` */
export const CONFIG_DIR = join(home, ".config", "onebrowser");

/** `~/.config/onebrowser/profiles.yaml` */
export const CONFIG_FILE = join(CONFIG_DIR, "profiles.yaml");

/** `~/.config/onebrowser/token`, generated on first run, mode 0600. */
export const TOKEN_FILE = join(CONFIG_DIR, "token");

/**
 * The bloomwinnow bridge's identity (card t1, plan 03558d3): the anonymous account's uid, its refresh token and the
 * pairing, beside the token and as private as it: owner-only, never in a repo, a log line, an event or an answer.
 */
export const BRIDGE_AUTH_FILE = join(CONFIG_DIR, "bridge-auth.json");

/**
 * When quiet mode ends, as a plain ISO timestamp in a file.
 *
 * The store is the daemon's own record; this is for everything else that might
 * put a browser window on the owner's screen — the test suite included,
 * which honours it before launching Chrome. A file because the things that need
 * to read it are not all running, and some of them are shell scripts.
 */
export const QUIET_FILE = join(CONFIG_DIR, "quiet-until");

/**
 * The interception shell's reserved path prefix, M28.
 *
 * **A secret in the token's class** — it is what stops a publisher being able
 * to serve a path that reaches the daemon's own routes — so it lives beside the
 * token, is written `0600`, and never appears in a log or in an error the
 * tablet can see.
 */
export const READING_PREFIX_FILE = join(CONFIG_DIR, "reading-prefix");

/**
 * A directory named by an environment variable, else the default: read once, when this module loads, so the daemon's
 * paths are fixed for its life. An empty or relative value is not a directory and is ignored (the default is used).
 */
export function dirFromEnv(name: string, fallback: string, env: NodeJS.ProcessEnv = process.env): string {
  const value = env[name]?.trim();
  return value && isAbsolute(value) ? resolve(value) : fallback;
}

/**
 * Card N3 (Linux, program-only nodes): the three default directories by platform. macOS's are what they always were (pinned by
 * test/linux-paths-n3.test.ts); any other platform follows the XDG base directories, an XDG variable counting only when it is absolute.
 */
export function defaultDirs(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, homeDir: string): { data: string; cache: string; log: string } {
  if (platform === "darwin") {
    return {
      data: join(homeDir, "Library", "Application Support", "onebrowser"),
      cache: join(homeDir, "Library", "Caches", "onebrowser"),
      log: join(homeDir, "Library", "Logs", "onebrowser"),
    };
  }
  if (platform === "win32") {
    // Card NU7: what belongs to this computer alone, not the part of the profile a company's network copies about.
    const local = env["LOCALAPPDATA"]?.trim();
    const root = win32.join(local && win32.isAbsolute(local) ? local : win32.join(homeDir, "AppData", "Local"), "onebrowser");
    return { data: root, cache: win32.join(root, "Cache"), log: win32.join(root, "Logs") };
  }
  const xdg = (name: string, fallback: string[]): string => {
    const value = env[name]?.trim();
    return join(value && value.startsWith("/") ? value : join(homeDir, ...fallback), "onebrowser");
  };
  return { data: xdg("XDG_DATA_HOME", [".local", "share"]), cache: xdg("XDG_CACHE_HOME", [".cache"]), log: join(xdg("XDG_STATE_HOME", [".local", "state"]), "logs") };
}

/** gog's default binary (card P5): Homebrew's on the Mac; elsewhere the user's own `~/.local/bin/gog`. Config `bmoretgif.google.gog_bin` overrides. */
export function defaultGogBin(platform: NodeJS.Platform, homeDir: string): string {
  return platform === "darwin" ? "/opt/homebrew/bin/gog" : join(homeDir, ".local", "bin", "gog");
}

/** gog's default config folder, where its `credentials.json` is (card P5). Config `bmoretgif.google.config_dir` overrides. */
export function defaultGogConfigDir(platform: NodeJS.Platform, homeDir: string): string {
  return platform === "darwin" ? join(homeDir, "Library", "Application Support", "gogcli") : join(homeDir, ".local", "share", "gogcli");
}

/** A path with its symbolic links followed as far as it exists; the part not yet made is kept as written. */
function realish(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const up = dirname(path);
    return up === path ? path : join(realish(up), basename(path));
  }
}

const within = (path: string, root: string): boolean => path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);

/** Card OS1: what a config's `trial` block says about this machine's folders, for the trial scripts run from a shell (which have none of the daemon's environment). */
export interface TrialFolders {
  /** The daemon's data folder, where it is not the one this shell would work out. */
  dataDir?: string | undefined;
  /** A folder the ramp's output must go under. */
  outDir?: string | undefined;
}

/** The `trial` block of a config's text; nothing where there is none, or the text cannot be read. */
export function trialOfConfigText(text: string | undefined): TrialFolders {
  if (text === undefined) return {};
  try {
    const trial = (parseYamlSafely(text) as { trial?: { data_dir?: unknown; out_dir?: unknown } } | null)?.trial;
    const said = (value: unknown) => (typeof value === "string" && isAbsolute(value) ? value : undefined);
    return { dataDir: said(trial?.data_dir), outDir: said(trial?.out_dir) };
  } catch {
    return {};
  }
}

/**
 * Why `scripts/concurrency-ramp.mjs` may not write its output to `out`, or null (card P5). The repository is refused everywhere. Then,
 * unless `fixture`: under `outDir` where the config names one, else any folder outside the daemon's data folder. Links followed.
 */
export function rampOutRefusal(o: { out: string; repo: string; dataDir: string; fixture: boolean; outDir?: string | undefined }): string | null {
  const wanted = realish(resolve(o.out));
  if (within(wanted, o.repo)) return `refused: ${o.out} is inside the repository`;
  if (o.fixture) return null;
  if (o.outDir) return within(wanted, realish(resolve(o.outDir))) ? null : `refused: ${o.out} is not under ${o.outDir} (the ramp's output goes there)`;
  return within(wanted, realish(resolve(o.dataDir))) ? `refused: ${o.out} is inside the daemon's data folder ${o.dataDir}` : null;
}

/**
 * Card TM2b: the hermes home a trial script (the battery, the concurrency ramp) uses where `--home` is not given: the one in the data folder the config
 * names. Without that there is none: this machine's real home is signed in to a plan, a trial must run on a throwaway one, and the script asks for `--home` and stops.
 */
export function trialHermesHome(trial: TrialFolders): string | null {
  return trial.dataDir ? join(trial.dataDir, "hermes-home") : null;
}

/** The refusal's words, shared by the trial scripts. */
export const TRIAL_HOME_REFUSAL = "refused: --home PATH is required where the config names no `trial.data_dir`: the trial runs on a throwaway hermes home, never on this machine's real one by default";

const defaults = defaultDirs(process.platform, process.env, home);

/**
 * `~/Library/Application Support/onebrowser/`, or `ONEBROWSER_DATA_DIR` (30 October 2026: the relocation to
 * /Volumes/APFS1TB, set in the launchd plist). Everything below it moves with it: profiles, the store, run/.
 */
export const DATA_DIR = dirFromEnv("ONEBROWSER_DATA_DIR", defaults.data);

/**
 * `~/Library/Caches/onebrowser/`, or `ONEBROWSER_CACHE_DIR`: each profile's Chrome disk cache, under `profiles/<id>`.
 * Chrome put it there by itself while the profiles lived under Application Support; it is passed as
 * `--disk-cache-dir` now, so it follows this rather than the profile directory.
 */
export const CACHE_DIR = dirFromEnv("ONEBROWSER_CACHE_DIR", defaults.cache);

/**
 * Where the daily copy of the store goes: `ONEBROWSER_BACKUP_DIR`, else the config's `backup_dir` (a second drive, say), else `backups` in the
 * data folder. Null where the config says `off`. Used only while its parent folder exists, so an unmounted drive is skipped, never recreated.
 */
export const storeBackupDir = (configured?: string): string | null => (configured === "off" ? null : dirFromEnv("ONEBROWSER_BACKUP_DIR", configured ?? join(DATA_DIR, "backups")));

/** Every profile's `--user-data-dir` must resolve inside this root. */
export const PROFILE_ROOT = join(DATA_DIR, "profiles");

/** `~/Library/Application Support/onebrowser/onebrowser.sqlite` */
export const DATABASE_FILE = join(DATA_DIR, "onebrowser.sqlite");

/** Left by a daemon that ended itself standing still (src/standstill.ts), and taken away by the next start. */
export const STOOD_STILL_FILE = join(DATA_DIR, "stood-still.json");

/**
 * `~/Library/Application Support/onebrowser/drift/`, mode 0700: the pages an
 * engine's parser could not read, one per engine per day, kept seven days. See
 * src/consumers/googlong/drift.ts.
 */
export const DRIFT_DIR = join(DATA_DIR, "drift");

/**
 * `~/Library/Application Support/onebrowser/front-page/`, mode 0700: each
 * front-page source's capture and the model's output, per day, kept as long
 * as the block's `retention_days`. A capture is a logged-in page and carries
 * the owner; it is never committed. See src/front-page/files.ts.
 */
export const FRONT_PAGE_DIR = join(DATA_DIR, "front-page");

/** `~/Library/Logs/onebrowser/`, or `ONEBROWSER_LOG_DIR` (card N3; on Linux `$XDG_STATE_HOME/onebrowser/logs`). */
export const LOG_DIR = dirFromEnv("ONEBROWSER_LOG_DIR", defaults.log);

/** `~/Library/Logs/onebrowser/daemon.log` */
export const DAEMON_LOG = join(LOG_DIR, "daemon.log");
/** What the daemon says on standard error where it is started with files for its output: a start that failed, mostly. */
export const DAEMON_ERROR_LOG = join(LOG_DIR, "daemon.err.log");

export function chromeLogFile(profileId: string): string {
  return join(LOG_DIR, `chrome-${profileId}.log`);
}

export function profileDataDir(profileId: string): string {
  return join(PROFILE_ROOT, profileId);
}

/** A profile's Chrome disk cache: `<CACHE_DIR>/profiles/<id>`, where Chrome's own `Default/Cache` goes. */
export function profileCacheDir(profileId: string): string {
  return join(CACHE_DIR, "profiles", profileId);
}

/** The launchd label where the config names none. */
export const DEFAULT_LAUNCHD_LABEL = "local.onebrowser";

/**
 * Card OS1: the LaunchAgent's label: the config's top-level `launchd_label:` line, else the default. Read as a line, as
 * `scripts/install.sh`, `uninstall.sh` and `safe-restart.sh` read it (test/launchd-label-os1.test.ts holds them to one answer).
 */
export function launchdLabel(homeDir: string = home): string {
  let text = "";
  try {
    text = readFileSync(join(homeDir, ".config", "onebrowser", "profiles.yaml"), "utf8");
  } catch {
    return DEFAULT_LAUNCHD_LABEL;
  }
  return /^launchd_label:[ \t]*["']?([A-Za-z0-9._-]+)["']?[ \t]*(?:#.*)?$/m.exec(text)?.[1] ?? DEFAULT_LAUNCHD_LABEL;
}

/** Daemon HTTP and WebSocket port. */
export const DAEMON_PORT = 7700;

/**
 * Inclusive range reserved for per-profile Chrome CDP ports. 9222 is
 * deliberately unused.
 *
 * The top was 7749 and the band filled on 15 September 2026: six live profiles
 * at 7710-7716 and fourteen end-to-end files clustered above 7735, with the
 * next file to want a port finding out by failing the config schema. Widened to
 * 7759.
 *
 * This does not weaken anything. What keeps a test off a profile the owner
 * is running is the *floor* — tests start at 7717, above every live profile —
 * and the explicit live-port exclusion in `e2e-ports.test.ts`. Raising the
 * ceiling extends the car park; it does not move the fence. (Since 2 November
 * 2026 the tests have their own band, E2E_PORT_MIN-E2E_PORT_MAX, below.)
 *
 * Widened again to 7769 on 5 October 2026, and it is the e2e band's ceiling
 * too (`e2e-ports.test.ts` takes this constant). The band's ceiling had been
 * raised to 7769 alone that day, and a test file given 7760 failed this schema:
 * two numbers for one limit, which is how they drifted.
 *
 * Widened to 7779 on 29 October 2026, when the password-form recipe's e2e took
 * 7764, the band's last free port; nothing on this machine listened between 7739
 * and 7779 (checked with lsof that day).
 */
export const CDP_PORT_MIN = 7710;
export const CDP_PORT_MAX = 7779;

/**
 * The end-to-end suite's own band, apart from every profile's (the manager's ruling, 2 November 2026). Until then the
 * tests sat above the live profiles in the same band, and the floor was read from the example config: the live config
 * had since given jewishtimes 7738 and bizjournals 7737, and a scratch run's keepalive and via e2e files connected to
 * those two Chromes, drove them to fixture pages and closed them. A port here is refused to any profile whose id is not
 * a test's (isTestProfileId), and a test profile launched on one already held fails rather than connect to it.
 */
export const E2E_PORT_MIN = 7900;
export const E2E_PORT_MAX = 7999;

export const inE2eBand = (port: number): boolean => port >= E2E_PORT_MIN && port <= E2E_PORT_MAX;

/** A profile the test suite owns: its id starts "e2e", as stale.ts's isTestProfile reads a launched one's directory. */
export const isTestProfileId = (id: string): boolean => id.startsWith("e2e");

/**
 * True when `dir` resolves to the profile root itself or somewhere beneath it.
 * The daemon refuses to launch Chrome anywhere else; this is the mechanical
 * enforcement of "never a class: primary".
 */
export function isInsideProfileRoot(dir: string): boolean {
  const root = resolve(PROFILE_ROOT);
  const target = resolve(dir);
  return target === root || target.startsWith(root + sep);
}
