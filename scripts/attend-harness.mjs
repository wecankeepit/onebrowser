/**
 * The mechanism test: attend the e2e harness's Chromes the way the daemon
 * attends its own, and see whether the violations go away.
 *
 * Every violation in the acceptance runs was a profile the e2e suite had built,
 * never one the daemon runs — and the suite constructs supervisors directly,
 * with no registry and so no focus monitor. That is a clean explanation and an
 * untested one. If attending those Chromes takes e2edrive's hundred-odd samples
 * to zero, the monitor is the difference. If it does not, the difference is
 * something about the harness and the explanation was wrong.
 *
 * This runs the daemon's own FocusMonitor against a pid list scanned from the
 * process table, so it is the same code making the same decision — not a
 * re-implementation that could pass for its own reasons.
 *
 *   node scripts/attend-harness.mjs &      then run the acceptance
 */
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { FocusMonitor } from "../src/policy/focus-monitor.ts";
import { activatePid } from "../src/policy/focus.ts";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const profileRoot = join(homedir(), "Library", "Application Support", "onebrowser", "profiles");

/** Every Chrome running out of the onebrowser profile root, live and test alike. */
const CHROME_BINARY = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

function chromePids() {
  const ps = execFileSync("/bin/ps", ["ax", "-o", "pid=,command="], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  const pids = [];
  for (const line of ps.split("\n")) {
    /**
     * The command has to *be* Chrome, not merely mention it.
     *
     * Matching on substrings picked up this script's own shell, whose command
     * line quotes the very strings being searched for, and put its pid and a
     * chunk of shell source into the report — which then would not parse as
     * JSON. A process list is data about other processes; a matcher loose
     * enough to match the matcher is not a matcher.
     */
    if (!line.includes(CHROME_BINARY)) continue;
    if (!line.includes("--user-data-dir=")) continue;
    if (!line.includes(profileRoot)) continue;
    const pid = Number(line.trim().split(/\s+/)[0]);
    if (Number.isFinite(pid)) pids.push(pid);
  }
  return pids;
}

let cached = chromePids();
setInterval(() => { cached = chromePids(); }, 1000).unref?.();

const monitor = new FocusMonitor({
  helper: join(repo, "tools", "focus", "focus"),
  onError: (error) => console.error("attendant:", error.message),
});
monitor.attend({
  daemonPids: () => cached,
  handoffInProgress: () => false,
  activate: (pid) => activatePid(pid, join(repo, "tools", "focus", "focus")),
  emit: (event) => console.log(`  attendant: ${event.msg}`),
});
monitor.start();
console.log(`attending ${cached.length} chrome(s) under the onebrowser profile root`);

process.on("SIGTERM", () => { monitor.stop(); process.exit(0); });
process.on("SIGINT", () => { monitor.stop(); process.exit(0); });
setInterval(() => {}, 1 << 30);
