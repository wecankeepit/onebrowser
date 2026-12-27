/**
 * One measured turn through the real program-seat path (plan 6 December 2026): `src/programs/turn.ts` with the allowlist
 * env, a fresh turn folder, the prompt on stdin, the adapter's argv and parser, and the store's record. It is not a bare
 * `claude` or `codex` call, and it does not touch Firestore, the live store or the daemon, and it does not need
 * `programs.enabled` in live config (it builds its own).
 *
 *   node scripts/program-turn.mjs <claude-code|codex|opencode|hermes|antigravity> <outdir> [--model M] [--effort E] [--permission P]
 *                                 [--tools a,b] [--default-model M] [--deadline-s N] [--prompt TEXT | --prompt-file PATH] [--file PATH ...] [--binary PATH]
 *                                 [--pressure N] [--home PATH] [--cloud-audio owner/name] [--documents]
 *
 * `--documents` (card FP1): lets pdf, docx and xlsx files into this run, whatever has been measured; `scripts/measure-documents.mjs` uses it.
 *
 * `--home PATH` (hermes only, card H2): run in the existing hermes home at PATH (HERMES_HOME), already signed in to Nous, instead of the
 * fresh, signed-out `<outdir>/hermes-home` this script would otherwise make. The turn writes the transcription pin into PATH/config.yaml
 * as a daemon turn does, and hermes's gateway for that home is settled (a stray one stopped) before and after the turn, as the daemon does;
 * so do not run it while the daemon is running a hermes turn of its own. The script never reads a file in PATH.
 *
 * `--cloud-audio owner/name` (codex only, card C1): turns on the Codex Cloud audio route for this run (the repository's `cloud_audio`), as live
 * config does for the daemon. It pushes the turn's audio to that repository's main, runs `codex exec --cloud`, and removes the files by a
 * follow-up commit; one measured turn is real allowance and a real push.
 *
 * `<outdir>` is outside the repository. It receives `<surface>.stream.jsonl` (the program's raw stdout, 0600),
 * `<surface>.stderr.txt` (0600), `<surface>.db` (the store this run wrote) and `work/` (the turn folders). The raw stream is
 * the evidence a parser is checked against and is never committed. The summary on stdout carries the answer text, the
 * parser's reading, the `program_turns` row, the events written, whether the turn folder was removed, and the wall time.
 *
 * This runs a real program on the owner's plan: one turn is real allowance. The pool's memory-pressure wait applies, as
 * in the daemon, and a turn it holds is refused `busy` at its deadline. `--pressure N` fixes the level the pool reads (1 is
 * normal) in place of the machine's own: the fixture test passes it so that a busy machine cannot hold its turn.
 */
import { createHash } from "node:crypto";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { programsSchema } from "../src/config/schema.ts";
import { scanClaudeNames } from "../src/programs/claude-names.ts";
import { execClaudeEfforts, ProgramService } from "../src/programs/service.ts";
import { guardedSpawn as spawn, lookForMacTools } from "../src/spawn-guard.ts";
import { Store } from "../src/store/index.ts";

const DEFAULT_PROMPT =
  "Reply with three lines: the absolute path of your current working directory; the word YES or NO for whether any environment variable NAME contains KEY or TOKEN (print no names and no values); and the word OK.";

const args = process.argv.slice(2);
const flag = (name) => {
  const at = args.indexOf(`--${name}`);
  if (at < 0) return undefined;
  const value = args[at + 1];
  args.splice(at, 2);
  return value;
};
const model = flag("model");
const effort = flag("effort");
const permission = flag("permission");
const tools = (flag("tools") ?? "").split(",").map((t) => t.trim()).filter(Boolean);
const deadlineS = Number(flag("deadline-s") ?? 180);
const fileArgs = [];
for (let at = args.indexOf("--file"); at >= 0; at = args.indexOf("--file")) fileArgs.push(args.splice(at, 2)[1]);
const promptFile = flag("prompt-file");
const prompt = promptFile ? readFileSync(promptFile, "utf8") : (flag("prompt") ?? DEFAULT_PROMPT);
const binary = flag("binary");
// A fixed memory-pressure level for the pool, for the fixture test; a real measured turn leaves it off and reads the machine's.
const pressureLevel = flag("pressure");
// opencode only: the config's `default_model`, listed as a model too (the turn names no model; the surface fills this one in).
const defaultModel = flag("default-model");
// hermes only: an existing home to run in (signed in), in place of the fresh one under <outdir>.
const homeFlag = flag("home");
const cloudAudio = flag("cloud-audio");
// Card FP1: the turn that measures whether a program reads documents has to be let in before it is known; only this run's own config says so.
const documentsAt = args.indexOf("--documents");
if (documentsAt >= 0) args.splice(documentsAt, 1);
const [surface, out] = args;
if (cloudAudio !== undefined && (surface !== "codex" || !/^[\w.-]+\/[\w.-]+$/.test(cloudAudio))) {
  console.error("usage: --cloud-audio owner/name is for the codex surface only");
  process.exit(64);
}
if (homeFlag !== undefined && surface !== "hermes") {
  console.error("usage: --home PATH is for the hermes surface only");
  process.exit(64);
}
if (homeFlag !== undefined && !(existsSync(homeFlag) && statSync(homeFlag).isDirectory())) {
  console.error(`refused: --home ${homeFlag} is not an existing directory; a missing home would be made fresh and signed out`);
  process.exit(65);
}
if (!["claude-code", "codex", "opencode", "hermes", "antigravity"].includes(surface) || !out) {
  console.error("usage: node scripts/program-turn.mjs <claude-code|codex|opencode|hermes|antigravity> <outdir> [--model M] [--effort E] [--permission P] [--tools a,b] [--default-model M] [--deadline-s N] [--prompt TEXT | --prompt-file PATH] [--file PATH ...] [--binary PATH] [--pressure N]");
  process.exit(64);
}
const REPO = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
// Before anything is made: a refused path leaves nothing behind.
const wanted = resolve(out);
if (wanted === REPO || wanted.startsWith(REPO + sep)) {
  console.error(`refused: ${out} is inside the repository; a raw stream stays outside it`);
  process.exit(65);
}
mkdirSync(out, { recursive: true, mode: 0o700 });
const outDir = realpathSync(out);
if (outDir === REPO || outDir.startsWith(REPO + sep)) {
  console.error(`refused: ${out} is inside the repository; a raw stream stays outside it`);
  process.exit(65);
}
const work = join(outDir, "work");
mkdirSync(work, { recursive: true, mode: 0o700 });
const streamFile = join(outDir, `${surface}.stream.jsonl`);
const errFile = join(outDir, `${surface}.stderr.txt`);
for (const file of [streamFile, errFile]) closeSync(openSync(file, "a", 0o600));

const store = new Store(join(outDir, `${surface}.db`));
const events = [];
// opencode, hermes and antigravity are on only by config (opencode and hermes list their models there; antigravity's are its own): the one named, with the effort asked for.
const own = surface === "opencode" || surface === "hermes" || surface === "antigravity";
const surfaceConfig = { ...(binary ? { binary } : {}), ...(cloudAudio ? { cloud_audio: { repo: cloudAudio } } : {}), ...(documentsAt >= 0 ? { documents: { reads: ["pdf", "docx", "xlsx"], pdf_pictures: false, measured_at: "1970-01-01T00:00:00Z" } } : {}), ...(own ? { enabled: true, ...(model ? { models: [{ id: model, ...(effort ? { efforts: [effort] } : {}) }] } : defaultModel ? { models: [{ id: defaultModel }] } : {}), ...(defaultModel ? { default_model: defaultModel } : {}) } : {}) };
const config = programsSchema.parse({ enabled: true, ...(Object.keys(surfaceConfig).length ? { surfaces: { [surface]: surfaceConfig } } : {}) });
// Files given with --file are the turn's claims, as bloomwinnow's outbox would hold them: read here, never fetched.
const MIMES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav", ".pdf": "application/pdf", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };
const claimed = fileArgs.map((file, i) => {
  const data = readFileSync(file);
  return { claim: { n: i + 1, name: basename(file), mime: MIMES[extname(file).toLowerCase()] ?? "application/octet-stream", bytes: data.length, sha256: createHash("sha256").update(data).digest("hex"), path: file }, data };
});
if (cloudAudio) await lookForMacTools(); // That route runs git.
const service = new ProgramService({
  fetchFile: async (_id, claim) => claimed.find((c) => c.claim.n === claim.n).data,
  config: () => config,
  store,
  root: work,
  // Card PU2: the names the claude binary holds, read as the daemon reads them, so a model the program runs but our table does not list passes the request check here too.
  claudeNames: scanClaudeNames,
  claudeEfforts: execClaudeEfforts,
  ...(homeFlag !== undefined ? { hermesHome: resolve(homeFlag) } : {}),
  env: () => process.env,
  home: homedir(),
  ...(pressureLevel !== undefined ? { pressure: () => Number(pressureLevel) } : {}),
  record: (event) => events.push({ level: event.level, type: event.type, msg: event.msg }),
  // The program's own stdout and stderr, tapped as it arrives; the turn reads the same bytes.
  spawn: (command, spawnArgs, options) => {
    const child = spawn(command, spawnArgs, options);
    child.stdout?.on("data", (chunk) => appendFileSync(streamFile, chunk));
    child.stderr?.on("data", (chunk) => appendFileSync(errFile, chunk));
    return child;
  },
});

const startedAt = Date.now();
// The pool's recheck timer is unref'd (the daemon has other work to keep it alive); a script has none, so a turn held by memory
// pressure would end the process with an unsettled await (exit 13) instead of waiting for its deadline and being refused busy.
const hold = setInterval(() => {}, 1_000);
const result = await service.turn({
  requestId: `measure_${startedAt}`,
  surface,
  ...(model ? { model } : {}),
  ...(effort ? { effort } : {}),
  ...(permission ? { permission } : {}),
  tools,
  input: [{ role: "user", content: prompt }],
  files: claimed.map((c) => c.claim),
  deadlineMs: startedAt + deadlineS * 1000,
});
clearInterval(hold);
// Card N3: the service's gateways (the audio API gateway and its key in the home's config; the program's own) are stopped before this exits.
const wallMs = Date.now() - startedAt;
await service.close();

const { cleanup, ...shown } = result.ok ? result : { ...result, cleanup: undefined };
const folderBefore = readdirSync(work).filter((name) => name.startsWith("turn_"));
if (result.ok) result.cleanup();
const folderAfter = readdirSync(work).filter((name) => name.startsWith("turn_"));
console.log(
  JSON.stringify(
    {
      surface,
      wallMs,
      result: shown,
      programTurns: store.programTurns(),
      surfaceState: store.programSurface(surface),
      events,
      turnFolders: { beforeCleanup: folderBefore.length, afterCleanup: folderAfter.length },
      files: { stream: streamFile, stderr: errFile, store: join(outDir, `${surface}.db`) },
    },
    null,
    2,
  ),
);
store.close();
process.exit(result.ok ? 0 : 1);
