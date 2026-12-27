/**
 * Whether the daemon's Chrome starts headless (cards L3a and L3b). One rule, read once at start:
 *
 *   - `chrome_headless: true` or `false` in the config says it, on any platform;
 *   - absent: a Mac is headed (as ever); elsewhere headed when the daemon was started with a display in its environment
 *     (`WAYLAND_DISPLAY` or `DISPLAY`), else headless, since a headed Chrome with no display cannot start at all.
 *
 * A service the user manager runs gets its display from `scripts/install-systemd.sh`'s unit (it reads the manager's environment when the service
 * starts); a node that wants a headed Chrome later logs in to a graphical session and restarts the service. `--headless=new` is a flag
 * `chromeArgs` already carried; nothing is added.
 */
export interface Headless {
  headless: boolean;
  /** Why, in a few words, for the log and the profile list. */
  why: string;
}

export function resolveHeadless(configured: boolean | null, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): Headless {
  if (configured !== null) return { headless: configured, why: `chrome_headless: ${configured} in the config` };
  if (platform === "darwin") return { headless: false, why: "a Mac's Chrome is headed" };
  const display = [env["WAYLAND_DISPLAY"], env["DISPLAY"]].some((value) => typeof value === "string" && value.trim() !== "");
  return display ? { headless: false, why: "a display is in the daemon's environment" } : { headless: true, why: "no WAYLAND_DISPLAY or DISPLAY in the daemon's environment" };
}
