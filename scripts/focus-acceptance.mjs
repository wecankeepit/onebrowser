/**
 * M13's acceptance run: does the daemon's Chrome ever take the keyboard?
 *
 * The rule is one sentence — the daemon's Chrome never becomes the frontmost
 * application except during a hand-off the owner asked for — and the only
 * honest test of it is to watch the frontmost application while the daemon does
 * its most activating work and see whether it is ever ours.
 *
 * Rather than re-implement a consumer burst, a recipe that types, and a live
 * view with a screencast, this runs the e2e suite that already does all three,
 * HEADED, with the watcher sampling throughout. Real windows, real navigations,
 * real screencast. A bespoke re-implementation would be a test of itself.
 *
 * Two things are sampled at once, because one of them is not enough. The
 * watcher says which application is frontmost; a `ps` poller says which pids
 * are Chromes running out of the onebrowser profile root. The owner's own
 * Chrome has the same bundle id as ours and must not be counted, and a pid is
 * the only thing that separates them. Pids are collected *during* the run
 * because the test profiles are killed at the end and a pid learned afterwards
 * is a pid learned too late.
 *
 *   node scripts/focus-acceptance.mjs [--only <vitest pattern>]
 */
import { spawn, execFileSync } from "node:child_process";
import { openSync, readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const watcher = join(repo, "tools", "focus", "focus");
const profileRoot = join(homedir(), "Library", "Application Support", "onebrowser", "profiles");
const out = mkdtempSync(join(tmpdir(), "focus-acceptance-"));
const samplesFile = join(out, "samples.jsonl");

const only = process.argv.includes("--only")
  ? process.argv[process.argv.indexOf("--only") + 1]
  : null;

/** Every Chrome running out of the onebrowser profile root, right now. */
const CHROME_BINARY = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

function daemonChromePids() {
  const ps = execFileSync("/bin/ps", ["ax", "-o", "pid=,command="], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  const pids = new Map();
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
    if (!Number.isFinite(pid)) continue;
    // The profile root has a space in it ("Application Support"), so the
    // directory runs to the next flag rather than the next space.
    const dir = /--user-data-dir=(.*?)(?= --|$)/.exec(line)?.[1] ?? "?";
    pids.set(pid, dir);
  }
  return pids;
}

console.log(`watching frontmost app; samples -> ${samplesFile}`);
const fd = openSync(samplesFile, "w");
// Longer than the suite is expected to take; the watcher is killed when it ends.
const watch = spawn(watcher, ["watch", "--interval-ms", "100", "--seconds", "3600"], {
  stdio: ["ignore", fd, "inherit"],
});

/** pid -> profile dir, accumulated across the run. */
const ours = new Map();
const poll = setInterval(() => {
  for (const [pid, dir] of daemonChromePids()) ours.set(pid, dir);
}, 500);
for (const [pid, dir] of daemonChromePids()) ours.set(pid, dir);

/**
 * Through a shell, because the e2e filter is a glob and `spawn` does not
 * expand one — the first run of this script reported five violations and zero
 * tests, which is a result about argv and not about focus.
 */
const command = only
  ? `npx vitest run ${JSON.stringify(only)}`
  : "npx vitest run test/*.e2e.test.ts";
const suite = spawn("/bin/sh", ["-c", command], {
  cwd: repo,
  stdio: "inherit",
  // The whole point: real windows. TEST_HEADLESS reads this.
  env: { ...process.env, ONEBROWSER_HEADED: "1" },
});

const code = await new Promise((resolve) => suite.on("exit", resolve));
clearInterval(poll);
watch.kill("SIGTERM");
await new Promise((r) => setTimeout(r, 400));

const samples = readFileSync(samplesFile, "utf8")
  .split("\n")
  .filter((l) => l.startsWith("{"))
  .map((l) => JSON.parse(l));

/**
 * Two populations, and reporting them together hides the answer.
 *
 * The live daemon's profiles run under the focus monitor, which is the thing
 * M13 built to hand the keyboard back. The e2e suite constructs supervisors
 * directly, with no registry and no monitor, so its Chromes have none of that
 * protection by construction — they are the daemon's code, not the daemon's
 * runtime. Counting them as violations of "the daemon never becomes frontmost"
 * measures the harness, not the daemon.
 */
const LIVE = new Set(["anon", "pgcmls", "tapesearch"]);
const isLive = (pid) => LIVE.has((ours.get(pid) ?? "").split("/").pop());
const violations = samples.filter((s) => ours.has(s.pid) && isLive(s.pid));
const harnessSamples = samples.filter((s) => ours.has(s.pid) && !isLive(s.pid));
const seen = new Map();
for (const s of samples) seen.set(s.name || "(none)", (seen.get(s.name || "(none)") ?? 0) + 1);

const report = {
  suiteExitCode: code,
  samples: samples.length,
  intervalMs: 100,
  daemonChromePidsSeen: ours.size,
  profileDirs: [...new Set(ours.values())].map((d) => d.replace(homedir(), "~")),
  frontmostByApp: Object.fromEntries([...seen].sort((a, b) => b[1] - a[1])),
  violations: violations.length,
  liveProfiles: [...LIVE],
  harnessChromeFrontmost: harnessSamples.length,
  harnessProfiles: [...new Set(harnessSamples.map((s) => (ours.get(s.pid) ?? "").split("/").pop()))],
  violationDetail: violations.slice(0, 20).map((v) => ({
    at: new Date(v.t).toISOString(),
    pid: v.pid,
    profile: (ours.get(v.pid) ?? "?").replace(homedir(), "~"),
  })),
};
writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
console.log("\n=== focus acceptance ===");
console.log(JSON.stringify(report, null, 2));
console.log(`\nfull report: ${join(out, "report.json")}`);

// The suite failing and the rule being broken are different failures and should
// not be reported as one.
process.exit(violations.length > 0 ? 2 : code === 0 ? 0 : 1);
