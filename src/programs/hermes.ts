/**
 * The `hermes` surface (program seats, contract §10): Hermes Agent, `hermes chat -q … --format stream-json`, on the owner's
 * Nous Portal plan.
 *
 * READ FROM `--help` AND THE PROGRAM'S OWN SOURCE (v0.23.5, 6 December 2026); NO TURN HAS RUN. Unverified until one is armed:
 * the stream-json lines as the source writes them, the wording at a limit, whether `--source tool` and `--ignore-user-config`
 * leave the Nous login usable, and what a toolset list leaves out.
 *
 * Plan only (the manager's ruling). A window plan's account setting "Keep going on credits" is off by default: at a full
 * gauge the gateway refuses (402) and the program prints "You've hit your <daily|weekly|monthly|large-model> limit · resets
 * …": that is `allowance`. A line saying it is "now using credits" would be top-up spend: the child is stopped and the turn
 * answers `allowance`. The turn always names `--provider nous` and a model, and runs with `--ignore-user-config`. And it runs in
 * a home of its own (HERMES_HOME=<data>/hermes-home, made 0700 by the daemon, the manager's ruling): the owner's own
 * ~/.hermes, with its other providers' pool entries, its `.env`, its fallbacks and its chat platforms, is never in a turn. The
 * owner signs Nous in to the turn home once (`hermesSignIn`); the daemon never reads a file of hermes's.
 */
import { chmodSync, existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isMap, parseDocument, type Document } from "yaml";
import { brief } from "./redact.ts";
import { TRACE_CAP, type Adapter, type LineParser, type Parsed, type TraceItem, type TurnSettings } from "./types.ts";

/** Approvals in a `-q` run are not asked: `guarded` blocks a flagged command (the program's default), `yolo` bypasses them all. */
export const HERMES_PERMISSIONS = ["guarded", "yolo"] as const;
export const HERMES_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"] as const;

/**
 * What a request may switch, by catalog label, and the toolsets each stands for (`-t`). `default: false` is a tool that
 * reaches past the turn: the open web, a real browser or the desktop, work scheduled for later, a shared board, notes and
 * skills the program writes for later turns, the owner's past conversations, a paid image service.
 */
export const HERMES_TOOLS = [
  { label: "shell", does: "runs shell commands", sets: ["terminal"], default: true },
  { label: "files", does: "reads, writes and searches files", sets: ["file"], default: true },
  { label: "code execution", does: "runs Python that can start programs and read and write files, so naming it gives the turn a shell in effect even where shell and files are not named", sets: ["code_execution"], default: true },
  { label: "subagents", does: "starts subagents inside the turn: a subagent has only the tools named beside this one (read from hermes's source: children never gain a tool the parent lacks and never get delegation), so named alone it gives none", sets: ["delegation"], default: true },
  { label: "vision", does: "reads images", sets: ["vision"], default: true },
  { label: "todo", does: "keeps a task list for the turn", sets: ["todo"], default: true },
  // Card TN1 (contract program-seats §29, the manager's decision of 24 December): hermes's own defaults, less what costs outside the plan, takes the shared desktop or could touch a browser that is not the turn's own.
  { label: "web", does: "searches the web and extracts pages, through hermes's own web backend: no search key is set here, so Nous's managed gateway on the plan's credit where the plan has it, else a keyless search", sets: ["web"], default: true },
  { label: "browser", does: "drives a real browser over CDP; off by default: not measured yet (its own Chromium is not shown to be installed and to start)", sets: ["browser"], default: false },
  { label: "computer use", does: "controls the desktop; off by default: it would act on the owner's own desktop (it needs its driver, cua-driver, where that is installed)", sets: ["computer_use"], default: false },
  { label: "scheduled jobs", does: "schedules runs that happen after the turn; off by default: nothing on this machine would ever run them", sets: ["cronjob"], default: false },
  { label: "board", does: "reads and writes the shared task board", sets: ["kanban"], default: false },
  { label: "memory", does: "writes notes that later turns read; kept on this machine only, in this machine's hermes home, and shared by every request that runs here", sets: ["memory"], default: true },
  { label: "skills", does: "reads and writes skills that later turns use; kept on this machine only, in this machine's hermes home", sets: ["skills"], default: true },
  { label: "past sessions", does: "searches earlier turns in this machine's hermes home; off by default: our own turns run as source \"tool\", which this tool hides, so it finds little (and little where our clean-up removes a turn's session)", sets: ["session_search"], default: false },
  { label: "image generation", does: "makes images through a paid service; off by default: not measured yet (whether it draws on plan credit, and what one picture costs)", sets: ["image_gen"], default: false },
] as const;

/**
 * The tools a measuring run names (the battery, the concurrency ramp): the six hermes's defaults were before card TN1. A turn that names none now has more (web, memory, skills),
 * and memory or skills could carry something from one item to the next, and the figures would no longer compare with the old ones. A test holds the list.
 */
export const HERMES_MEASURING_TOOLS = ["shell", "files", "code execution", "subagents", "vision", "todo"] as const;

/** What the owner runs once to sign Nous in to the turn home (the program's own sign-in; the daemon never types it). */
export function hermesSignIn(homeDir: string): string {
  return `HERMES_HOME=${homeDir} ${hermesBinary()} auth add nous --type oauth`;
}

/**
 * Card H2 (contract program-seats §21): what a turn of ours has measured hermes taking as files, and which of those kinds came back as
 * spoken words. Card N3 (16 December 2026): audio is measured (a 6 s m4a on google/gemini-3.8-flash through the API route, plan 91f3c714,
 * the transcript exact, 0 tool calls) and heard; a kind is added here only after a measured turn carried it, and to `hears` once a reply
 * carried the words spoken in it. Empty, the catalog publishes no `takes` for hermes and no media cap applies.
 * An object so a test can flip it and put it back.
 */
export const HERMES_TAKES: { measured: ("image" | "video" | "audio")[]; hears: ("image" | "video" | "audio")[] } = { measured: ["audio", "image", "video"], hears: ["audio"] };

/**
 * Card H5 (17 December 2026, plan 0174c9d9 and 2fc327b1): the listed hermes models a turn of ours measured seeing a picture (the pixels reached the
 * model itself: hermes's native envelope in the stream) and the one measured not to: z-ai/glm-5.3, whose picture hermes hands its auxiliary
 * describer, so the model saw words. A model on neither list is unmeasured and its `images` stays absent.
 */
export const HERMES_SEES: readonly string[] = [
  "google/gemini-3.8-flash",
  "deepseek/deepseek-v4.1-flash",
  "moonshotai/kimi-k3",
  "google/gemini-4-neon",
  // Card H7 (plan 3c92f549, 17 December 2026): eleven more, one turn each on a new contact sheet; every one answered right with hermes's native envelope in its stream.
  "deepseek/deepseek-v4.1-flash-1214",
  "qwen/qwen4-35b-a3b",
  "qwen/qwen4-max",
  "moonshotai/kimi-k3.1-pro",
  "z-ai/glm-5.4",
  "mistralai/mistral-large-4-0",
  "x-ai/grok-4.7",
  "meta/muse-ember-1.1",
  "minimax/minimax-m3.1-flash",
  "xiaomi/mimo-v2.6-flash",
  "nvidia/nemotron-3.5-super-vl",
];
export const HERMES_BLIND: readonly string[] = ["z-ai/glm-5.3"];

/** Card H6: a model's price per million tokens, as Nous's model list (cached by hermes itself) gives it. */
export interface HermesPrice {
  inputPerM: number;
  outputPerM: number;
  currency: "USD";
  readAt: string;
}

/** Card H6b: Nous's inference base, which hermes keys its cached model list by (the key may carry a ` [sha256:…]` suffix). */
export const NOUS_INFERENCE_BASE = "https://inference-api.nousresearch.com/v1";

/**
 * Card H6 (contract program-seats §26): the prices in `<hermes home>/cache/endpoint_model_metadata.json`, which hermes fetches and caches.
 * Card H6b (17 December 2026): the entry read is the one whose key, less any ` [sha256:…]` suffix and a trailing slash, is Nous's inference base
 * (hermes held a plain and a hashed key at first, then only the hashed one); where several match, the one with the latest `at`. From it only
 * `at` (epoch seconds) and each `models[id].pricing.prompt`, `.completion` and `.cache_read` (USD per token, as strings). A missing, oversized or
 * malformed file, entry or field leaves a model out of the map: nothing is fetched or guessed. `cache_read` is optional.
 */
export interface HermesRates {
  /** USD per token. */
  input: number;
  output: number;
  /** Absent where the listing has no cache rate. */
  cacheRead: number | null;
  readAt: string;
}
export function readHermesRates(home: string): Map<string, HermesRates> {
  const out = new Map<string, HermesRates>();
  try {
    const file = join(home, "cache", "endpoint_model_metadata.json");
    if (!existsSync(file) || statSync(file).size > 50_000_000) return out;
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    let entry: { at: number; models: object } | null = null;
    for (const [key, value] of Object.entries(parsed)) {
      if (key.replace(/ \[sha256:[^\]]*\]$/, "").replace(/\/+$/, "") !== NOUS_INFERENCE_BASE) continue;
      const e = value as { at?: unknown; models?: unknown } | null;
      if (!e || typeof e.at !== "number" || !Number.isFinite(e.at) || !e.models || typeof e.models !== "object") continue;
      if (!entry || e.at > entry.at) entry = { at: e.at, models: e.models };
    }
    if (!entry) return out;
    const readAt = new Date(entry.at * 1000).toISOString();
    const rate = (value: unknown) => {
      const n = typeof value === "string" || typeof value === "number" ? Number(value) : NaN;
      return Number.isFinite(n) && n >= 0 ? n : null;
    };
    for (const [id, m] of Object.entries(entry.models as Record<string, unknown>)) {
      const pricing = (m as { pricing?: { prompt?: unknown; completion?: unknown; cache_read?: unknown } } | null)?.pricing;
      const input = rate(pricing?.prompt);
      const output = rate(pricing?.completion);
      if (input !== null && output !== null) out.set(id, { input, output, cacheRead: rate(pricing?.cache_read), readAt });
    }
  } catch {
    return new Map();
  }
  return out;
}

/** §26's `price`: the rates times one million, rounded to three decimals. */
export function priceOf(rates: HermesRates): HermesPrice {
  const perM = (n: number) => Math.round(n * 1e6 * 1000) / 1000;
  return { inputPerM: perM(rates.input), outputPerM: perM(rates.output), currency: "USD", readAt: rates.readAt };
}

export function readHermesPrices(home: string): Map<string, HermesPrice> {
  return new Map([...readHermesRates(home)].map(([id, rates]) => [id, priceOf(rates)]));
}

/** The pin the daemon writes in its own hermes home: transcription goes through Nous's managed gateway, on the plan, never a key. */
export const HERMES_STT_PROVIDER = "nous";

/**
 * Edits `<home>/config.yaml` as a YAML document, merging into what is there: other keys, comments and order stay, and a file the edit
 * leaves as it was is not rewritten. `edit` returns whether it changed anything. A new file is made 0600; an existing one keeps its own
 * mode unless `mode` asks for another. The file is read for its YAML structure only; nothing of it is returned, logged or put in an
 * error. A file that is not a YAML mapping, or does not parse, is left untouched and the edit refuses: `why` names what could not be done.
 */
export function editHermesConfig(dir: string, why: string, edit: (doc: Document) => boolean, mode?: number): void {
  const file = join(dir, "config.yaml");
  const present = existsSync(file);
  const doc = parseDocument(present ? readFileSync(file, "utf8") : "", { prettyErrors: false });
  if (doc.errors.length) throw new Error(`hermes-home/config.yaml does not parse as YAML, so ${why}; it was left as it is`);
  if (doc.contents !== null && !isMap(doc.contents)) throw new Error(`hermes-home/config.yaml is not a YAML mapping, so ${why}; it was left as it is`);
  const changed = edit(doc);
  const current = present ? statSync(file).mode & 0o777 : 0o600;
  const wanted = mode ?? current;
  if (!changed) {
    if (present && wanted !== current) chmodSync(file, wanted);
    return;
  }
  const temp = `${file}.tmp-${process.pid}`;
  writeFileSync(temp, doc.toString(), { mode: wanted });
  chmodSync(temp, wanted);
  renameSync(temp, file);
}

/** Removes `platforms.api_server` and `platform_toolsets.api_server` (card N1's own block); true where either was there. */
export function dropApiServerBlock(doc: Document): boolean {
  let changed = false;
  for (const [parent, child] of [["platforms", "api_server"], ["platform_toolsets", "api_server"]] as const) {
    if (!doc.hasIn([parent, child])) continue;
    doc.deleteIn([parent, child]);
    changed = true;
    const left = doc.get(parent);
    if (isMap(left) && left.items.length === 0) doc.delete(parent);
  }
  return changed;
}

/**
 * Card H2: sets `stt.provider: nous` in `<home>/config.yaml`, merging into what is there. The pin must hold or the turn must not run, so a
 * file that cannot be merged refuses the turn. Card N1: a leftover api_server block (a stopped daemon's audio gateway) is removed here, so
 * a chat turn's own gateway never reads it and opens a listener.
 */
export function hermesPrepareHome(dir: string): void {
  editHermesConfig(dir, "the transcription pin cannot be merged into it", (doc) => {
    let changed = dropApiServerBlock(doc);
    if (doc.getIn(["stt", "provider"]) !== HERMES_STT_PROVIDER) {
      // A scalar or list where `stt` should be a mapping is replaced by one holding the pin: nothing there was a transcription setting.
      const stt = doc.get("stt");
      if (stt !== undefined && !isMap(stt)) doc.set("stt", doc.createNode({}));
      doc.setIn(["stt", "provider"], HERMES_STT_PROVIDER);
      changed = true;
    }
    return changed;
  });
}

export function hermesBinary(): string {
  return `${process.env["HOME"] ?? ""}/.local/bin/hermes`;
}

/**
 * Nous Portal takes a model as `vendor/model` (hermes's own list for it, `models_catalog_static`: "google/gemini-3.8-flash",
 * "moonshotai/kimi-k3", "deepseek/deepseek-v4.1-flash"); the portal answers a bare "gemini-3.8-flash" with 404 "not available on Nous
 * Portal" (worker one's turn, 15 December 2026). The bare names in hermes's source belong to other providers' lists (opencode-zen's).
 */
const NOUS_MODEL = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._:-]*$/i;

/** The vendor prefix hermes's own Nous list gives a bare model name's family, for the refusal's words and for mapping. */
const NOUS_VENDORS: readonly (readonly [RegExp, string])[] = [
  [/^gemini/i, "google"], [/^claude/i, "anthropic"], [/^gpt/i, "openai"], [/^kimi/i, "moonshotai"], [/^deepseek/i, "deepseek"], [/^qwen/i, "qwen"],
  [/^glm/i, "z-ai"], [/^grok/i, "x-ai"], [/^minimax/i, "minimax"], [/^muse/i, "meta"], [/^mimo/i, "xiaomi"], [/^nemotron/i, "nvidia"],
  [/^hy\d/i, "tencent"], [/^step/i, "stepfun"], [/^solar/i, "upstage"],
];

/** Why a model id is not one the portal takes, or null: it must be `vendor/model`. Named, with the prefix hermes's own list would give. */
export function hermesModelProblem(model: string): string | null {
  if (NOUS_MODEL.test(model)) return null;
  const vendor = model.includes("/") ? null : NOUS_VENDORS.find(([pattern]) => pattern.test(model))?.[1];
  return `hermes takes Nous Portal model ids as vendor/model, as its own list gives them (google/gemini-3.8-flash); "${model}" is not one${vendor ? `, and the portal answers a bare name 404: it would be "${vendor}/${model}"` : ""}`;
}

/**
 * A bare name a request gives, as the one listed model it stands for (`gemini-3.8-flash` for `google/gemini-3.8-flash`): the listed id
 * whose part after the vendor is that name, if exactly one. Anything else is returned as given, for the catalog check to refuse by name.
 */
export function hermesModelListed(model: string, listed: readonly string[]): string {
  if (model.includes("/")) return model;
  const hits = listed.filter((id) => id.slice(id.indexOf("/") + 1).toLowerCase() === model.toLowerCase());
  return hits.length === 1 ? hits[0]! : model;
}

/**
 * The toolsets a turn has: the defaults where no tool is named; where any tool is named (card TN1, contract program-seats §29), exactly those named, as on the other
 * surfaces. A name that is no tool of the catalog (an `mcp:` name) names none.
 */
export function hermesToolsets(named: readonly string[]): string[] {
  const exact = named.some((t) => HERMES_TOOLS.some((c) => c.label === t));
  return [...new Set(HERMES_TOOLS.filter((t) => (exact ? named.includes(t.label) : t.default || named.includes(t.label))).flatMap((t) => t.sets))];
}

export function hermesArgs(settings: TurnSettings): string[] {
  const args = ["chat", "--query-file", "-", "--format", "stream-json", "--provider", "nous", "--source", "tool", "--ignore-user-config", "--ignore-rules", "--in", settings.folder, "-t", hermesToolsets(settings.tools).join(",")];
  if (settings.model) args.push("-m", settings.model);
  if (settings.effort) args.push("--reasoning", settings.effort);
  if (settings.permission === "yolo") args.push("--yolo");
  return args;
}

export const LIMIT_WORDS = /you['’]ve hit your .{0,40}limit|nous portal credits are exhausted|billing or credits exhausted|no (?:usable|active) (?:paid )?credits|has no active subscription/i;
export const CREDITS_WORDS = /now using credits|large models now use credits/i;
export const AUTH_WORDS = /not logged in|not logged into nous|not connected to any ai provider|nous_auth_missing|log in to nous portal|run `?hermes (?:model|auth|login|portal)|invalid[_ ]grant|re-?authenticate|unauthori[sz]ed|401/i;

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const obj = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

/** "resets 15:56" (a clock time in the mini's zone, the next one), or "resets in 3h 20m", as an ISO time; undefined if neither. */
export function hermesUntil(message: string, now: number): string | undefined {
  const within = /resets in ((?:\d+\s*[dhms]\s*)+)/i.exec(message);
  if (within) {
    let ms = 0;
    for (const [, n, unit] of within[1]!.matchAll(/(\d+)\s*([dhms])/gi)) ms += Number(n) * { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1_000 }[unit!.toLowerCase() as "d"]!;
    return ms > 0 ? new Date(now + ms).toISOString() : undefined;
  }
  const clock = /resets (?:at )?(\d{1,2}):(\d{2})(?:\s*([AP])M)?/i.exec(message);
  if (!clock) return undefined;
  let hour = Number(clock[1]);
  if (clock[3]) hour = (hour % 12) + (clock[3].toUpperCase() === "P" ? 12 : 0);
  if (hour > 23 || Number(clock[2]) > 59) return undefined;
  const at = new Date(now);
  at.setHours(hour, Number(clock[2]), 0, 0);
  if (at.getTime() <= now) at.setDate(at.getDate() + 1);
  return at.toISOString();
}

function summarize(input: Record<string, unknown> | null): string | undefined {
  if (!input) return undefined;
  for (const key of ["command", "path", "file_path", "pattern", "url", "query"]) {
    if (typeof input[key] === "string" && input[key]) return brief(`${key}: ${input[key] as string}`, 160);
  }
  const keys = Object.keys(input);
  return keys.length ? brief(`(${keys.join(", ")})`, 80) : undefined;
}

export function hermesParser(clock: () => number = Date.now): LineParser {
  const parsed: Parsed = { text: "", model: null, usage: {}, trace: [], allowance: null, authRequired: false, failure: null, done: false, stop: null };
  let n = 0;
  let streamed = "";
  const add = (item: Omit<TraceItem, "n">) => {
    n++;
    if (parsed.trace.length < TRACE_CAP) parsed.trace.push({ n, ...item });
  };
  return {
    feed(line: string) {
      let event: Record<string, unknown> | null;
      try {
        event = obj(JSON.parse(line));
      } catch {
        return;
      }
      if (!event) return;
      const type = text(event["type"]);
      if (type === "system") {
        if (event["subtype"] === "init") {
          parsed.model = text(event["model"]) || parsed.model;
          add({ kind: "status", name: "init", summary: brief(`model ${text(event["model"])}`) });
        } else if (CREDITS_WORDS.test(JSON.stringify(event))) {
          parsed.allowance = {};
          parsed.stop = "overage";
        }
      } else if (type === "text") {
        streamed += text(event["text"]);
      } else if (type === "tool_use") {
        const name = text(event["name"]);
        add({ kind: "tool_use", name, ...(summarize(obj(event["input"])) ? { summary: summarize(obj(event["input"]))! } : {}) });
      } else if (type === "tool_result") {
        add({ kind: "tool_result", name: text(event["name"]), bytes: Buffer.byteLength(text(event["output"])), ok: event["is_error"] !== true });
      } else if (type === "result") {
        parsed.done = true;
        const words = text(event["text"]);
        const error = text(event["error"]);
        const tokens = obj(event["tokens"]);
        parsed.usage = {
          ...(num(tokens?.["input"]) !== undefined ? { inputTokens: num(tokens?.["input"])! } : {}),
          ...(num(tokens?.["output"]) !== undefined ? { outputTokens: num(tokens?.["output"])! } : {}),
          ...(num(tokens?.["cache_read"]) !== undefined ? { cachedInputTokens: num(tokens?.["cache_read"])! } : {}),
          ...(num(tokens?.["cache_write"]) !== undefined ? { cacheWrite: num(tokens?.["cache_write"])! } : {}),
        };
        const failed = (num(event["exit_code"]) ?? 0) !== 0 || error !== "";
        if (!failed) parsed.text = words || streamed;
        else {
          // The program's own failure words; never the model's answer text on a success.
          const said = `${error} ${words}`.trim();
          if (CREDITS_WORDS.test(said)) {
            parsed.allowance = {};
            parsed.stop = "overage";
          } else if (LIMIT_WORDS.test(said)) {
            const until = hermesUntil(said, clock());
            parsed.allowance = until ? { until } : {};
          } else if (AUTH_WORDS.test(said)) parsed.authRequired = true;
          parsed.failure = brief(said, 300) || "the program failed";
        }
      }
    },
    state: () => parsed,
  };
}

/**
 * The id Hermes gives a conversation begun by its command line (`gateway_chat.py`, read from source, commit 3158e0779a): of one length, and always whole here. `hermes sessions delete` takes
 * the start of an id for the id, so a shorter one could remove another conversation.
 */
const SESSION_ID = /^local-[0-9a-f]{64}$/;
/** `Session: <id>`, printed as soon as the conversation is made and before the model says a word: a turn stopped in the middle has said it too. The first one, since later lines could be a tool's. */
const SESSION_SAID = /^Session: (\S+)[ \t]*\r?$/m;

export const hermesAdapter: Adapter = {
  surface: "hermes",
  provider: "nous",
  get defaultBinary() {
    return hermesBinary();
  },
  configDirNames: [],
  ownHomeEnv: "HERMES_HOME",
  prepareHome: hermesPrepareHome,
  permissions: HERMES_PERMISSIONS,
  efforts: HERMES_EFFORTS,
  requiresModel: true,
  checkModel: hermesModelProblem,
  canonicalModel: hermesModelListed,
  argv: hermesArgs,
  parser: () => hermesParser(),
  // Contract §37. What stays was read from Hermes's source: its delete leaves the last answer's text in a record for a repeated request, which a later prune takes after a week at the
  // soonest, and touches no log. A note its memory or skills tool wrote is what it was asked to remember and isn't named here (§37, "Not covered").
  leaves: {
    name: "Hermes",
    session: (stderr) => {
      const id = SESSION_SAID.exec(stderr)?.[1];
      return id !== undefined && SESSION_ID.test(id) ? id : null;
    },
    remove: (id) => (SESSION_ID.test(id) ? ["sessions", "delete", id, "--yes"] : null),
    outlives: true,
    unsaid: { what: "Hermes's own copy of the conversation, if it made one", why: "it didn't say which of its conversations this was" },
    stays: [
      { what: "the text of the answer, if there was one, in Hermes's own records", why: "Hermes keeps it for a week or longer in case the same request comes again, and has no command to remove it sooner" },
      { what: "Hermes's log and working files", why: "they can hold parts of what its tools did, and don't belong to one turn" },
    ],
  },
};
