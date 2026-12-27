import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify } from "yaml";

/** A minimal valid document: one anon profile and one subs profile. */
export function baseConfig(): Record<string, unknown> {
  return {
    version: 1,
    daemon: {
      bind: "tailscale",
      port: 7700,
      home_ip_check: "https://api.ipify.org",
      notify: { kind: "ntfy", enabled: false, url: "https://ntfy.sh/private-topic" },
      dashboard_url: "http://100.101.102.103:7700/ui/",
    },
    defaults: {
      on_challenge: "notify",
      google_sso: { enabled: true, clear_session_after_takeover: false },
      pacing: {
        min_interval_ms: 0,
        jitter_ms: 0,
        max_per_hour: 600,
        max_per_day: 5000,
        per_domain: { min_interval_ms: 2000, max_per_hour: 60, max_per_day: 400 },
      },
      breaker: { trip_after: 3, within_minutes: 30, cooldown_minutes: 180 },
    },
    profiles: [
      { id: "anon", class: "anon", cdp_port: 7710, reachable_by_consumers: true, reset: { every: "7d", on_breaker_trip: true } },
      {
        id: "nytimes",
        class: "subs",
        cdp_port: 7711,
        domains: ["nytimes.com"],
        keepalive: { every: "3d", url: "https://www.nytimes.com/account" },
      },
    ],
  };
}

export function yaml(doc: unknown): string {
  return stringify(doc);
}

/** Build YAML from the base document after applying `mutate`. */
export function configYaml(mutate: (doc: any) => void = () => {}): string {
  const doc = baseConfig();
  mutate(doc);
  return yaml(doc);
}

import { rm } from "node:fs/promises";
import { PROFILE_ROOT, QUIET_FILE } from "../src/paths.ts";

/**
 * Delete a profile directory a test created, and refuse to delete anything
 * else.
 *
 * This exists because it once deleted the wrong one. A test that named its
 * profile `anon` had its `beforeAll` fail, and its `afterAll` still ran and
 * removed the data directory belonging to the daemon the owner had running.
 * Test profile ids start with `e2e` and nothing else is removable, whatever a
 * test asks for.
 */
export async function removeTestProfileDir(dir: string): Promise<void> {
  const prefix = `${PROFILE_ROOT}/e2e`;
  if (!dir.startsWith(prefix)) {
    throw new Error(
      `refusing to delete ${dir}: test profile directories must start with ${prefix}`,
    );
  }
  await rm(dir, { recursive: true, force: true });
}

/**
 * The end-to-end suite runs headless unless asked not to.
 *
 * A dozen Chrome windows appearing on the owner's desk while they are using
 * the machine is its own kind of rude, and it is how a stray keystroke got into
 * a password field on 6 September 2026. Set ONEBROWSER_HEADED=1 to watch, or
 * for anything where the headed fingerprint is the thing under test.
 *
 * The daemon's own launch is unaffected and stays headed.
 */
export const TEST_HEADLESS = process.env["ONEBROWSER_HEADED"] !== "1";

/**
 * Refuse to launch Chrome while the owner has asked for quiet.
 *
 * Quiet mode exists because these are headed windows on someone's desk. A test
 * suite that ignored it would be the loudest thing on the machine, and it would
 * be ignoring a rule this project wrote for itself. Called from the e2e suites
 * before they start a browser.
 *
 * It exits rather than skipping: a skipped suite reads as a pass, and this is
 * not a pass — it is work that has not been done yet.
 */
/**
 * Where a test's Registry writes its quiet timestamp.
 *
 * Not the owner's file. A test that wrote the real one would put their
 * machine into quiet mode — which happened once, and then the end-to-end suites
 * refused to run, because the guard below was working exactly as intended.
 */
export const TEST_QUIET_FILE = join(tmpdir(), "onebrowser-test-quiet-until");

export function refuseIfQuiet(file = QUIET_FILE): void {
  let until: string;
  try {
    until = readFileSync(file, "utf8").trim();
  } catch {
    return;
  }
  const ends = new Date(until).getTime();
  if (!Number.isFinite(ends) || ends <= Date.now()) return;

  const minutes = Math.ceil((ends - Date.now()) / 60_000);
  process.stderr.write(
    `\nonebrowser is in quiet mode until ${until} (${minutes} more minute(s)).\n` +
      "These suites launch headed browsers on the owner's desk, so they are not going to run.\n" +
      "Wait, or end quiet with: curl -X DELETE -H \"Authorization: Bearer $(cat ~/.config/onebrowser/token)\" http://127.0.0.1:7700/api/quiet\n\n",
  );
  process.exit(1);
}

/**
 * How long a Chrome teardown gets, M21.
 *
 * `afterAll` takes vitest's default 10s unless it is given one, and stopping a
 * Chrome plus removing its profile directory does not reliably fit in ten
 * seconds on a machine under load. Five e2e files were running on the default
 * and `linkedin-selectors` failed its teardown — twelve passing tests, one red
 * file — on a mini at load 12 with sixty Chromes on it. The four files that
 * already had 30s had presumably met the same thing.
 *
 * A teardown timeout is not a deadline anybody wants enforced: it exists to
 * stop a hung suite, not to assert how fast a machine is. Generous is correct.
 *
 * Raising it is not the whole fix, though, and on its own it is barely a fix at
 * all: given 60 seconds that teardown used all 60. It was **hung**, not slow —
 * `server.close()` waits for every open connection, and Chrome's keep-alive
 * sockets outlive the Chrome that opened them. `closeServer` from the daemon's
 * own `src/api/server.ts` calls `closeAllConnections()` and has said why since
 * it was written; the tests were closing servers by hand instead.
 */
export const TEARDOWN_MS = 60_000;

/** A PDF of `pages` blank Letter pages, as small as poppler reads. */
export function blankPdf(pages: number): Buffer {
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, i) => `${3 + i} 0 R`).join(" ")}] /Count ${pages} >>`];
  for (let i = 0; i < pages; i++) objs.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>");
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out);
}
