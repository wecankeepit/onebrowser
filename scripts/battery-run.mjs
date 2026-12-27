/**
 * One run of the hermes battery (card H8, contract program-seats §27) on one model, by hand: the same `runBattery` the daemon's scheduler calls,
 * through a ProgramService of its own on the daemon's hermes home (signed in to Nous), with a fresh store under <outdir>. It does not touch the
 * daemon, its store or its config. The ten turns are real plan credit.
 *
 *   node scripts/battery-run.mjs <outdir> --model vendor/model [--home PATH] [--rounds N]
 *
 * `--home` is hermes's home (default: the mini's own, on the mini only; any other machine must name one, a throwaway home); like program-turn.mjs it settles that home's gateway before and after, so
 * do not run it while the daemon is running a hermes turn. Prints each turn, then the §27 figures. `<outdir>` is outside the repository.
 */
import { mkdirSync, realpathSync, existsSync, statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { readFileSync } from "node:fs";
import { TRIAL_HOME_REFUSAL, trialHermesHome, trialOfConfigText } from "../src/paths.ts";
import { programsSchema } from "../src/config/schema.ts";
import { ProgramService } from "../src/programs/service.ts";
import { Store } from "../src/store/index.ts";
import { readHermesRates } from "../src/programs/hermes.ts";
import { BATTERY_ID } from "../src/programs/battery/items.ts";
import { batteryFetchFileTo, runBattery } from "../src/programs/battery/run.ts";

const args = process.argv.slice(2);
const flag = (name) => {
  const at = args.indexOf(`--${name}`);
  if (at < 0) return undefined;
  const value = args[at + 1];
  args.splice(at, 2);
  return value;
};
const model = flag("model");
// Card OS1: the default home is the one in the data folder the config's `trial` block names; without one, --home is required.
const configFile = join(homedir(), ".config", "onebrowser", "profiles.yaml");
const TRIAL = trialOfConfigText(existsSync(configFile) ? readFileSync(configFile, "utf8") : undefined);
const homeFlag = flag("home") ?? trialHermesHome(TRIAL);
const rounds = Number(flag("rounds") ?? 2);
const [out] = args;
if (!model || !out) {
  console.error("usage: node scripts/battery-run.mjs <outdir> --model vendor/model [--home PATH] [--rounds N]");
  process.exit(64);
}
const REPO = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
const wanted = resolve(out);
if (wanted === REPO || wanted.startsWith(REPO + sep)) {
  console.error(`refused: ${out} is inside the repository`);
  process.exit(65);
}
if (homeFlag === null) {
  console.error(TRIAL_HOME_REFUSAL);
  process.exit(64);
}
if (!(existsSync(homeFlag) && statSync(homeFlag).isDirectory())) {
  console.error(`refused: --home ${homeFlag} is not an existing directory`);
  process.exit(65);
}
mkdirSync(out, { recursive: true, mode: 0o700 });
const outDir = realpathSync(out);
const work = join(outDir, "work");
const sheets = join(outDir, "battery-work");
mkdirSync(work, { recursive: true, mode: 0o700 });
const rates = readHermesRates(homeFlag).get(model);
if (!rates) {
  console.error(`refused: no listed rates for ${model} in the home's cache`);
  process.exit(66);
}
const store = new Store(join(outDir, "battery.db"));
const events = [];
const config = programsSchema.parse({ enabled: true, surfaces: { hermes: { enabled: true, models: [{ id: model }] } } });
const service = new ProgramService({
  fetchFileTo: async (_id, claim, dest) => batteryFetchFileTo(sheets, claim, dest),
  config: () => config,
  store,
  root: work,
  hermesHome: resolve(homeFlag),
  env: () => process.env,
  home: homedir(),
  record: (event) => events.push({ level: event.level, type: event.type, msg: event.msg }),
});
const hold = setInterval(() => {}, 1_000);
const runId = store.startBatteryRun({ surface: "hermes", model, battery: BATTERY_ID, input: rates.input, output: rates.output, cacheRead: rates.cacheRead, ratesReadAt: rates.readAt });
const began = Date.now();
const result = await runBattery(model, rates, String(runId), {
  turn: (request) => service.turn(request),
  work: sheets,
  rounds,
  onTurn: (t) => {
    console.log(`${t.round} ${t.item.padEnd(15)} ${t.ended.padEnd(10)} ${String(t.seconds).padStart(6)} s  in ${t.usage?.inputTokens} (cached ${t.usage?.cachedInputTokens ?? 0}) out ${t.usage?.outputTokens}  $${t.costUsd?.toFixed(5)}  ${t.right}/${t.of}${t.missed.length ? ` missed ${t.missed.join(",")}` : ""}`);
    store.addBatteryTurn(runId, { round: t.round, item: t.item, size: t.size, requestId: t.requestId, complete: t.complete, ended: t.ended, seconds: t.seconds, inputTokens: t.usage?.inputTokens ?? null, cachedTokens: t.usage?.cachedInputTokens ?? null, outputTokens: t.usage?.outputTokens ?? null, costUsd: t.costUsd, right: t.right, of: t.of, missed: t.missed, endedAt: t.endedAt });
  },
});
const wallS = Math.round((Date.now() - began) / 1000);
clearInterval(hold);
await service.close();
store.finishBatteryRun(runId, { status: result.status, why: result.why, right: result.turns.reduce((n, t) => n + t.right, 0), of: result.turns.reduce((n, t) => n + t.of, 0), figures: result.figures });
const total = result.turns.reduce((n, t) => n + (t.costUsd ?? 0), 0);
const full = result.turns.filter((t) => t.size === "full");
console.log(JSON.stringify({ model, battery: BATTERY_ID, status: result.status, why: result.why, wallSeconds: wallS, turnSeconds: Math.round(result.turns.reduce((n, t) => n + t.seconds, 0) * 10) / 10, totalCostUsd: Math.round(total * 1e6) / 1e6, fullTurnsCostUsd: full.map((t) => Math.round((t.costUsd ?? 0) * 1e6) / 1e6), fullTurnsSeconds: full.map((t) => t.seconds), figures: result.figures, events: events.filter((e) => e.level !== "info").slice(0, 10) }, null, 2));
store.close();
process.exit(result.status === "complete" ? 0 : 1);
