/**
 * The environment a test gives a script it runs (card L0a). An allow-list, never a copy of `process.env` with a few names removed.
 *
 * Why: on 21 December 2026 one `pnpm run check:fast` on the Linux node switched that machine's LIVE `run/current` to a fixture snapshot.
 * `test/safe-restart.test.ts` copied the whole real environment and replaced only HOME; on a machine whose shell exports `XDG_CONFIG_HOME` and
 * `XDG_DATA_HOME`, `scripts/safe-restart.sh` resolved the live systemd unit from them, read the live `ONEBROWSER_DATA_DIR` out of it, and took the
 * snapshot into the live data directory. On the mini none of it showed, because there is no XDG and the plist follows the fake HOME.
 *
 * What passes from the real shell: PATH (or the test's stand-in), the locale and the time zone, and TMPDIR so `mktemp` and `os.tmpdir()` agree.
 * What never does: HOME (a fake one is always given), every `XDG_*`, every `ONEBROWSER_*` (`ONEBROWSER_DATA_DIR`, `ONEBROWSER_RUN_DIR`, the agent's
 * unit or plist, the tree, the port: a test names the ones it means, in `extra`), `GIT_*`, and anything else, secrets and display or bus
 * variables included. A test that needs one says so, by name, in `extra`.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** What a node a test starts gets so that it loads the network guard (card SG2): for a test that builds a short environment of its own. */
export const GUARD_NODE_OPTIONS = `--import ${pathToFileURL(join(import.meta.dirname, "network-guard.ts")).href}`;

/** The only names copied from the real environment. */
export const PASSED_FROM_THE_REAL_ENVIRONMENT = ["PATH", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE", "TZ"] as const;

let sharedHome: string | null = null;
/** One fake home for the process, under the temporary folder, for a test that did not make its own. Empty; nothing is read from it but git's absent config. */
function fakeHome(): string {
  sharedHome ??= mkdtempSync(join(tmpdir(), "script-env-home-"));
  return sharedHome;
}

/**
 * The child's environment: the passed names above, a fake HOME (`extra.HOME`, else one shared empty folder), then `extra`, which wins. An
 * `undefined` value in `extra` leaves that name out. `options.path` is a stand-in PATH when `extra` does not carry one.
 */
export function scriptEnv(extra: Record<string, string | undefined> = {}, options: { path?: string } = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of PASSED_FROM_THE_REAL_ENVIRONMENT) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  if (options.path !== undefined) env["PATH"] = options.path;
  env["HOME"] = fakeHome();
  // The scripts' own test mode (scripts/snapshot.sh, scripts/safe-restart.sh): they touch only paths inside the temporary folder while it is set.
  env["ONEBROWSER_UNDER_TEST"] = "1";
  // Card SG2: a node the test starts (a daemon, a script) loads the network guard too, as a test file's own worker does: no connection to a host that is not loopback.
  env["NODE_OPTIONS"] = GUARD_NODE_OPTIONS;
  for (const [name, value] of Object.entries(extra)) {
    if (value === undefined) delete env[name];
    else env[name] = value;
  }
  return env;
}
