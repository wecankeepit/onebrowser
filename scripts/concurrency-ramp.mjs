/**
 * The concurrency ramp (card K1, contract program-seats §28): how many tiny program turns each surface runs at once before one fails or
 * the machine's memory pressure leaves normal, and then how many across the surfaces. The rules are src/programs/ramp.ts; this is the
 * process that runs them through the real program-turn path.
 *
 *   node scripts/concurrency-ramp.mjs <outdir> [--surfaces a,b] [--model surface=id ...] [--home PATH] [--turn-s N] [--gap-s N]
 *                                     [--quiet-s N] [--budget N] [--config PATH] [--daemon-db PATH]
 *   node scripts/concurrency-ramp.mjs --dry-run [--surfaces a,b]       prints the turns it would take, runs none, writes nothing
 *
 * What it does. One process with a ProgramService of its own (the same ProgramService, turn path, allowlist environment and store record as the
 * daemon's), on a store of its own under <outdir>, whose pool it sizes to each step: the daemon's limits, config and store are never touched.
 * Per surface it starts k = 2, 3, 4 identical tiny turns together (opencode: 2, 3), each "Reply with the single word OK." with no files, no
 * tools and no effort, on the surface's default model; a step holds when every turn ends ok with an answer and memory pressure stays normal;
 * a surface stops at its first step that does not. Then mixed steps of 4, 5, 6 turns at once across the surfaces, each within its own figure.
 * Every step records each turn's outcome, error kind and wall time, the pool's wait, macOS memory pressure and swap every second (peak, and any
 * sample above normal), and how many of the daemon's own program turns were running at the same time (program_turns rows with outcome running,
 * read only, in the daemon's store opened read-only). The summary on stdout and <outdir>/ramp.json carry the figures and the config the manager
 * would write; this script never writes live config.
 *
 * Models. claude-code, codex and antigravity run their own default. opencode runs live config's `default_model`, hermes the cheapest of its listed models by
 * the rates in its home's cache (only `programs.surfaces.*` of the config is read; nothing else, and no secret). `--model surface=id` names one.
 *
 * hermes. Every hermes turn runs in one gateway per host (hermes-gateway.ts) and writes its pin into the daemon's own hermes home, so this runs in
 * the daemon's home (`--home`, default <data>/hermes-home, signed in to Nous, plan credit only) and never beside the daemon's own hermes: a hermes
 * step waits (up to --quiet-s) while a daemon hermes turn or a battery run is in flight; the daemon's gateway for that home is stopped by the
 * service's own before/after settle only when no daemon hermes turn is running, as program-turn.mjs does; and a step during which the daemon's
 * hermes turned out to be running anyway is marked `disturbed` and proves nothing. If hermes cannot be made quiet it is not run, and the summary says so.
 *
 * Budget: at most 60 turns (--budget), on plan allowance only. <outdir> is outside the repository, and under the config's `trial.out_dir` where it
 * names one, else outside the daemon's data folder (src/paths.ts; <data> above is that folder, or `trial.data_dir`).
 * `--fixture` (for the test) lifts that, reads no live config and no daemon store, and needs --surfaces and either --pressure N or --proc-root DIR
 * (the Linux reader, src/programs/pressure.ts, reading DIR/pressure/memory and DIR/meminfo in place of /proc).
 *
 * Memory pressure (card RP1). Read by `measuredPressure` (src/programs/pressure.ts), the service's own reader: the Mac's own pressure call, /proc on Linux.
 * One that cannot be read is never taken for normal: a wait for quiet ends `not_run`, and a step that sampled it is `unmeasured`, never `held`.
 */
import { mkdirSync, realpathSync, existsSync, statSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { parseYamlSafely } from "../src/config/safe-parse.ts";
import { programsSchema } from "../src/config/schema.ts";
import { DATA_DIR, rampOutRefusal, TRIAL_HOME_REFUSAL, trialHermesHome, trialOfConfigText } from "../src/paths.ts";
import { linuxPressure, measuredPressure } from "../src/programs/pressure.ts";
import { ProgramService } from "../src/programs/service.ts";
import { Store } from "../src/store/index.ts";
import { HERMES_MEASURING_TOOLS, readHermesRates } from "../src/programs/hermes.ts";
import { MIXED_STEPS, plannedTurns, RAMP_SURFACES, runRamp, TURN_BUDGET } from "../src/programs/ramp.ts";

const PROMPT = "Reply with the single word OK.";

const args = process.argv.slice(2);
const flag = (name) => {
  const at = args.indexOf(`--${name}`);
  if (at < 0) return undefined;
  const value = args[at + 1];
  args.splice(at, 2);
  return value;
};
const bool = (name) => {
  const at = args.indexOf(`--${name}`);
  if (at < 0) return false;
  args.splice(at, 1);
  return true;
};
const many = (name) => {
  const out = [];
  for (let at = args.indexOf(`--${name}`); at >= 0; at = args.indexOf(`--${name}`)) out.push(args.splice(at, 2)[1]);
  return out;
};
const dry = bool("dry-run");
const fixture = bool("fixture");
const configPath = flag("config") ?? join(homedir(), ".config", "onebrowser", "profiles.yaml");
// Card OS1: this machine's folders are the config's `trial` block's where it has one.
const TRIAL = trialOfConfigText(existsSync(configPath) ? readFileSync(configPath, "utf8") : undefined);
const DATA = TRIAL.dataDir ?? DATA_DIR;
const surfacesFlag = flag("surfaces");
const modelFlags = many("model");
const binaryFlags = many("binary");
const daemonDb = flag("daemon-db") ?? join(DATA, "onebrowser.sqlite");
const homeFlag = flag("home") ?? trialHermesHome(TRIAL);
const turnS = Number(flag("turn-s") ?? 180);
const gapS = Number(flag("gap-s") ?? 15);
const quietS = Number(flag("quiet-s") ?? 600);
const budget = Number(flag("budget") ?? TURN_BUDGET);
const sampleMs = Number(flag("sample-ms") ?? 1000);
const pressureLevel = flag("pressure");
const procRoot = flag("proc-root");
const [out] = args;
const usage = "usage: node scripts/concurrency-ramp.mjs <outdir> [--surfaces a,b] [--model surface=id ...] [--home PATH] [--turn-s N] [--gap-s N] [--quiet-s N] [--budget N]\n       node scripts/concurrency-ramp.mjs --dry-run [--surfaces a,b]";
const pairs = (list, what) =>
  Object.fromEntries(
    list.map((item) => {
      const at = item.indexOf("=");
      if (at < 1 || at === item.length - 1) {
        console.error(`usage: --${what} surface=value (got "${item}")`);
        process.exit(64);
      }
      return [item.slice(0, at), item.slice(at + 1)];
    }),
  );
const models = pairs(modelFlags, "model");
const binaries = pairs(binaryFlags, "binary");

// Live config: only programs.surfaces.* is read (which surfaces are on, opencode's default model, hermes's listed models); never a secret.
function liveSurfaces() {
  if (fixture) return {};
  try {
    // Card YM1: no warning and no error text of the file (a frame of its lines) can come out of this read.
    const doc = parseYamlSafely(readFileSync(configPath, "utf8"));
    const programs = doc && typeof doc === "object" ? doc.programs : null;
    return programs && typeof programs === "object" && programs.surfaces && typeof programs.surfaces === "object" ? { enabled: programs.enabled === true, surfaces: programs.surfaces } : {};
  } catch {
    return {};
  }
}
const live = liveSurfaces();
const onIn = (s) => {
  const v = live.surfaces?.[s]?.enabled;
  return s === "claude-code" || s === "codex" ? v !== false : v === true;
};
const surfaces = surfacesFlag ? surfacesFlag.split(",").map((s) => s.trim()).filter(Boolean) : RAMP_SURFACES.filter(onIn);
for (const s of surfaces) {
  if (!RAMP_SURFACES.includes(s)) {
    console.error(`${usage}\nunknown surface ${s} (one of ${RAMP_SURFACES.join(", ")})`);
    process.exit(64);
  }
}
if (!surfaces.length) {
  console.error(`${usage}\nno surface to run: name them with --surfaces`);
  process.exit(64);
}
if (fixture && (!surfacesFlag || (pressureLevel === undefined && procRoot === undefined))) {
  console.error("--fixture needs --surfaces and --pressure N or --proc-root DIR");
  process.exit(64);
}
if (procRoot !== undefined && (!fixture || pressureLevel !== undefined)) {
  console.error("--proc-root is for --fixture only, and does not go with --pressure");
  process.exit(64);
}
// The fixture's Linux reader: the two /proc files are read from under --proc-root instead.
const procRead = procRoot === undefined ? undefined : (file) => readFile(join(procRoot, file.replace(/^\/proc\//, "")), "utf8").catch(() => null);

const plan = plannedTurns(surfaces);
const planLine = `planned: at most ${plan.total} turns (${Object.entries(plan.perSurface).map(([s, p]) => `${s} k=${p.steps.join(",")}: ${p.turns}`).join("; ")}; mixed totals ${MIXED_STEPS.join(",")}: ${plan.mixed.turns}); a surface that fails early takes fewer; budget ${budget}`;
if (dry) {
  console.log(planLine);
  console.log(JSON.stringify({ dryRun: true, surfaces, plan, budget }, null, 2));
  process.exit(plan.total <= budget ? 0 : 1);
}
if (!out) {
  console.error(usage);
  process.exit(64);
}
if (plan.total > budget) console.error(`note: the plan's ${plan.total} turns is over the budget of ${budget}; a step that would pass it is not run`);

const REPO = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
const refusal = rampOutRefusal({ out, repo: REPO, dataDir: DATA, fixture, outDir: TRIAL.outDir });
if (refusal) {
  console.error(refusal);
  process.exit(65);
}
if (surfaces.includes("hermes") && homeFlag === null) {
  console.error(TRIAL_HOME_REFUSAL);
  process.exit(64);
}
if (surfaces.includes("hermes") && !(existsSync(homeFlag) && statSync(homeFlag).isDirectory())) {
  console.error(`refused: --home ${homeFlag} is not an existing directory; a missing home would be made fresh and signed out`);
  process.exit(65);
}
mkdirSync(out, { recursive: true, mode: 0o700 });
const outDir = realpathSync(out);
const work = join(outDir, "work");
mkdirSync(work, { recursive: true, mode: 0o700 });

// The model each surface runs.
const chosen = { ...models };
if (!chosen["opencode"] && surfaces.includes("opencode")) chosen["opencode"] = live.surfaces?.opencode?.default_model;
if (!chosen["hermes"] && surfaces.includes("hermes")) {
  const rates = readHermesRates(homeFlag);
  const listed = (live.surfaces?.hermes?.models ?? []).map((m) => m?.id).filter((id) => typeof id === "string" && rates.has(id));
  listed.sort((a, b) => rates.get(a).input - rates.get(b).input || rates.get(a).output - rates.get(b).output);
  chosen["hermes"] = listed[0];
}
for (const s of ["opencode", "hermes"]) {
  if (surfaces.includes(s) && !chosen[s]) {
    console.error(`refused: no model for ${s}; name one with --model ${s}=vendor/model`);
    process.exit(66);
  }
}

// The ramp's own ProgramService, its limits sized to each step by mutating this config, which the pool asks at every look (card K1).
const surfaceConfig = Object.fromEntries(
  surfaces.map((s) => [
    s,
    { ...(binaries[s] ? { binary: binaries[s] } : {}), ...(s === "opencode" || s === "hermes" ? { enabled: true, models: [{ id: chosen[s] }], ...(s === "opencode" ? { default_model: chosen[s] } : {}) } : {}), ...(s === "antigravity" ? { enabled: true } : {}), parallel: 1 },
  ]),
);
const config = programsSchema.parse({ enabled: true, parallel: 1, parallel_total: 1, surfaces: surfaceConfig });
const store = new Store(join(outDir, "ramp.db"));
const events = [];
const service = new ProgramService({
  fetchFile: async () => Buffer.alloc(0),
  config: () => config,
  store,
  root: work,
  ...(surfaces.includes("hermes") ? { hermesHome: resolve(homeFlag) } : {}),
  env: () => process.env,
  home: homedir(),
  ...(pressureLevel !== undefined ? { pressure: () => Number(pressureLevel) } : procRead ? { pressure: () => linuxPressure(procRead) } : {}),
  record: (event) => events.push({ at: new Date().toISOString(), level: event.level, type: event.type, msg: event.msg }),
});

// The daemon's own program turns in flight and its hermes battery runs, read only from its store. A row 'running' for hours is a crash's, not a turn.
let daemonHandle = null;
function daemonDbOpen() {
  if (fixture || daemonHandle !== null) return daemonHandle;
  try {
    daemonHandle = existsSync(daemonDb) ? new DatabaseSync(daemonDb, { readOnly: true }) : false;
  } catch {
    daemonHandle = false;
  }
  return daemonHandle;
}
const daemonSeen = { readable: null };
function daemon() {
  const db = daemonDbOpen();
  if (!db) {
    daemonSeen.readable = daemonSeen.readable ?? false;
    return { turns: {}, battery: 0 };
  }
  try {
    const since = new Date(Date.now() - 3 * 3_600_000).toISOString();
    const turns = {};
    for (const row of db.prepare("SELECT surface, COUNT(*) AS n FROM program_turns WHERE outcome = 'running' AND started_at > ? GROUP BY surface").all(since)) turns[row.surface] = Number(row.n);
    let battery = 0;
    try {
      battery = Number(db.prepare("SELECT COUNT(*) AS n FROM program_battery_runs WHERE status = 'running'").get().n);
    } catch {
      battery = 0;
    }
    daemonSeen.readable = true;
    return { turns, battery };
  } catch {
    daemonSeen.readable = false;
    return { turns: {}, battery: 0 };
  }
}

const rampDeps = {
  async turn(surface, requestId, deadlineMs) {
    const began = Date.now();
    const result = await service.turn({ requestId, surface, ...(chosen[surface] ? { model: chosen[surface] } : {}), tools: surface === "hermes" ? [...HERMES_MEASURING_TOOLS] : [], input: [{ role: "user", content: PROMPT }], files: [], deadlineMs });
    const seconds = Math.round(((Date.now() - began) / 1000) * 10) / 10;
    const row = store.programTurns(500).find((r) => r.requestId === requestId);
    const waitedMs = row?.waitedMs ?? undefined;
    if (result.ok) {
      const text = String(result.text ?? "");
      result.cleanup();
      return text.trim() ? { surface, ok: true, seconds, replyChars: text.length, ...(waitedMs !== undefined ? { waitedMs } : {}) } : { surface, ok: false, error: "empty", detail: "the turn ended ok with no answer", seconds, replyChars: 0, ...(waitedMs !== undefined ? { waitedMs } : {}) };
    }
    return { surface, ok: false, error: result.error === "unavailable" ? result.kind : result.error, detail: String(result.detail ?? "").slice(0, 200), seconds, replyChars: 0, ...(waitedMs !== undefined ? { waitedMs } : {}) };
  },
  setLimits(per, total) {
    const most = Math.max(...Object.values(per));
    config.parallel = most;
    config.parallel_total = total;
    for (const s of surfaces) config.surfaces[s].parallel = per[s] ?? 1;
  },
  async pressure() {
    if (pressureLevel !== undefined) return { level: Number(pressureLevel) };
    // The service's own reader; a level it cannot read is PRESSURE_UNKNOWN (never 1) and a swap figure it cannot read is absent (never 0).
    return procRead ? measuredPressure("linux", { read: procRead }) : measuredPressure();
  },
  daemon,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
  say: (line) => console.log(line),
};

console.log(planLine);
console.log(`models: ${surfaces.map((s) => `${s} ${chosen[s] ?? "(its default)"}`).join("; ")}; output ${outDir}`);
// The pool's recheck timer is unref'd and a script has no other work: hold the process open until the ramp ends.
const hold = setInterval(() => {}, 1_000);
const result = await runRamp(rampDeps, { surfaces, sampleMs, gapMs: gapS * 1000, turnMs: turnS * 1000, quietMs: quietS * 1000, budget });
clearInterval(hold);
await service.close();
const summary = {
  ...result,
  daemonStoreReadable: fixture ? "fixture" : daemonSeen.readable,
  models: Object.fromEntries(surfaces.map((s) => [s, chosen[s] ?? null])),
  events: events.filter((e) => e.level !== "info").slice(0, 40),
  note: "proposed is for the manager to write into live config; nothing here changed it",
};
writeFileSync(join(outDir, "ramp.json"), JSON.stringify(summary, null, 2), { mode: 0o600 });
const brief = {
  turnsRun: result.turnsRun,
  surfaces: result.surfaces.map((s) => ({ surface: s.surface, parallel: s.parallel, stoppedAt: s.stoppedAt, stoppedBecause: s.stoppedBecause, steps: s.steps.map((r) => ({ label: r.label, status: r.status, why: r.why, meanSeconds: r.meanSeconds, maxSeconds: r.maxSeconds, peakPressure: r.peakPressure, daemonMax: r.daemonMax })) })),
  mixed: { stoppedBecause: result.mixed.stoppedBecause, steps: result.mixed.steps.map((r) => ({ label: r.label, status: r.status, why: r.why, meanSeconds: r.meanSeconds, maxSeconds: r.maxSeconds, peakPressure: r.peakPressure, daemonMax: r.daemonMax })) },
  programTotal: result.programTotal,
  proposed: result.proposed,
  daemonStoreReadable: summary.daemonStoreReadable,
  file: join(outDir, "ramp.json"),
};
console.log(JSON.stringify(brief, null, 2));
store.close();
process.exit(0);
