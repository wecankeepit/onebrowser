/**
 * Whether the owner's own Chrome is running (bloomwinnow's ask, contract 1f4df0b; plan 91a1c4e): read cheaply from
 * the process list, never by a browse call. The owner's Chrome is the main Google Chrome process that is not one of
 * the daemon's profiles (those carry `--user-data-dir=` under PROFILE_ROOT). While it is not running, no seat can run:
 * the heartbeat says drivable false for every site, and the request poll stops (commit 4).
 */
import { guardedExecFile as execFile } from "../../spawn-guard.ts";
import { PROFILE_ROOT } from "../../paths.ts";

// The main binary inside its own bundle: a helper's path also holds "/Contents/MacOS/Google Chrome" (followed by
// " Helper (Renderer)"), but inside "Google Chrome Helper (Renderer).app", never "Google Chrome.app".
const MAIN = "Google Chrome.app/Contents/MacOS/Google Chrome";

/**
 * Card P1: on Linux the main process is the browser's own executable (`/opt/google/chrome/chrome`, or the `google-chrome`/`google-chrome-stable`
 * launcher a shell wrapper passes on), and every helper (renderer, zygote, GPU, utility) carries `--type=`. The main process has none.
 */
const LINUX_MAIN = /^(?:\S*\/)?(?:google-chrome(?:-stable)?|chrome)(?: |$)/;

/** From `ps -axo args=` lines: is there a main Chrome process outside the daemon's profiles? `platform` absent: a Mac's, as before linuxbox. */
export function operatorChromeIn(lines: readonly string[], profileRoot = PROFILE_ROOT, platform: NodeJS.Platform = "darwin"): boolean {
  if (platform === "linux") {
    return lines.some((line) => {
      const trimmed = line.trim();
      if (!LINUX_MAIN.test(trimmed) || /(?:^| )--type=/.test(trimmed)) return false;
      const dir = /--user-data-dir=(\S+)/.exec(trimmed)?.[1] ?? null;
      return dir === null || !dir.startsWith(profileRoot);
    });
  }
  return lines.some((line) => {
    const at = line.indexOf(MAIN);
    if (at < 0) return false;
    // The main binary itself, not a helper ("Google Chrome Helper (Renderer)" and the like).
    const after = line.slice(at + MAIN.length);
    if (after.length > 0 && !after.startsWith(" ")) return false;
    const dir = /--user-data-dir=(\S+)/.exec(after)?.[1] ?? null;
    return dir === null || !dir.startsWith(profileRoot);
  });
}

/** The owner's Chrome running now, by one `ps`; false when ps cannot be read. Cached for `ms`. */
export function chromeWatcher(ms = 10_000, run: () => Promise<string> = psArgs, platform: NodeJS.Platform = "darwin"): () => Promise<boolean> {
  let held: { at: number; running: boolean } | null = null;
  return async () => {
    if (held && Date.now() - held.at < ms) return held.running;
    const running = operatorChromeIn((await run().catch(() => "")).split("\n"), PROFILE_ROOT, platform);
    held = { at: Date.now(), running };
    return running;
  };
}

function psArgs(): Promise<string> {
  return new Promise((done, fail) => execFile("/bin/ps", ["-axo", "args="], { maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => (error ? fail(error) : done(stdout))));
}
