#!/usr/bin/env node
/**
 * Card TF1 (24 December 2026): clears the folders our test suites left in the temporary folder, in steps, and only the ones that are certainly theirs. A DRY RUN unless `--apply` is given.
 *
 * What it takes: an entry directly in the base folder (default: the system's temporary folder) whose name is exactly **a prefix some `mkdtemp` call in `test/` uses, plus six characters**
 * (what `mkdtemp` adds), which is a real directory (not a link), owned by this user, **older than 24 hours** (`--min-age-hours`), with **no process holding an open file or its working
 * directory in it**. A prefix that `src/` or `scripts/` also uses as a string (a folder the daemon or a script makes for itself) is **left out whole**, and so is a call whose prefix it cannot read (a
 * variable). A template with a variable middle (`hb3-${name}-`) is the kind `hb3-*-`; a helper whose prefix is its argument (`makeFake("fake-claude")`) is read at its call sites. The per-run parent of test/global-setup.ts (`obt-` plus six) is one of the kinds.
 *
 * node scripts/clean-test-temp.mjs [--dir <base>] [--apply] [--min-age-hours 24] [--batch 200] [--pause-ms 500] [--max <n>] [--no-sizes] [--json]
 *
 * Dry run (default): counts, and bytes (disk blocks, unless `--no-sizes`) per kind, what was left (too new, not ours, busy), the prefixes left out and why. Nothing is touched.
 * `--apply`: removes in batches of `--batch`, `--pause-ms` apart so the machine is not loaded, at most `--max` entries in all (so it can be run in steps), re-checking each entry just before
 * it is removed. Where the open files cannot be listed (`lsof` on the Mac, /proc on Linux) it refuses to remove anything (exit 3). Exit: 0 done, 2 usage, 3 cannot tell what is open.
 */
import { execFileSync } from "node:child_process";
import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
export const REPO = resolve(HERE, "..");
export const RUN_PREFIX = "obt-";
const TAIL = "[A-Za-z0-9]{6}";

function files(dir, ext, into = []) {
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return into;
  }
  for (const e of entries) {
    if (e.name === "node_modules" || e.name === ".git") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) files(p, ext, into);
    else if (ext.some((x) => e.name.endsWith(x))) into.push(p);
  }
  return into;
}

/** Test helpers that make their folder from a name given at each call (`mkdtempSync(join(tmpdir(), `${name}-`))`): the names come from their call sites. */
const HELPERS = [
  { file: "programs-fake.ts", fn: "makeFake", fallback: "fake-program" },
  { file: "programs-fake-acp.ts", fn: "makeFakeAcp", fallback: "fake-agy" },
];

const STAR = "*";
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The exact shape of a kind: its text, `*` for a variable middle (one to forty ordinary characters), and the six characters `mkdtemp` adds. */
export const shapeOf = (kind) => new RegExp(`^${kind.split(STAR).map(escape).join("[A-Za-z0-9._-]{1,40}")}${TAIL}$`);
/** What a kind starts with, before any variable middle: the string `src/` and `scripts/` are asked about. */
export const headOf = (kind) => kind.split(STAR)[0];

/**
 * The prefixes the tests give `mkdtemp`/`mkdtempSync`, read from the source: `mkdtempSync(join(tmpdir(), "prefix-"))`, `mkdtemp(join(base, "prefix-"))`, `mkdtempSync("/x/prefix-")`, and a template
 * with a variable middle (`hb3-${name}-` is the kind `hb3-*-`). A helper whose prefix is its argument (`makeFake("fake-claude")`) is read at its call sites. A call whose prefix is anything
 * else (a variable; fewer than three characters before the first variable) is counted in `unreadable`, not guessed.
 */
export function prefixesOfTests(repo = REPO) {
  const found = new Map(); // kind -> number of calls
  let unreadable = 0;
  const testFiles = files(join(repo, "test"), [".ts", ".mjs"]);
  const texts = testFiles.map((f) => [f, readFileSync(f, "utf8")]);
  for (const [file, text] of texts) {
    const helper = HELPERS.find((h) => file.endsWith(`/${h.file}`));
    for (const m of text.matchAll(/mkdtemp(?:Sync)?\(/g)) {
      const call = text.slice(m.index + m[0].length, m.index + m[0].length + 240);
      const direct = /^\s*(["'`])([^"'`\\\n]+)\1\s*[,)]/.exec(call);
      const joined = /^\s*(?:node:)?(?:path\.)?join\(\s*[^,()]*(?:\([^()]*\))?[^,()]*,\s*(["'`])([^"'`\\\n]+)\1\s*\)/.exec(call);
      const literal = direct ?? joined;
      if (!literal) {
        unreadable += 1;
        continue;
      }
      let name = literal[2].split("/").pop();
      if (literal[1] === "`") name = name.replace(/\$\{[^{}`]*\}/g, STAR).replace(/\*+/g, STAR);
      else if (name.includes("$")) {
        unreadable += 1;
        continue;
      }
      if (helper && name.startsWith(STAR)) {
        // `${name}-`: the names are the helper's arguments.
        const tail = name.slice(1);
        const names = new Set([helper.fallback]);
        for (const [, other] of texts) {
          for (const c of other.matchAll(new RegExp(`${helper.fn}\\(\\s*(["'])([^"']+)\\1`, "g"))) names.add(c[2]);
          // A template argument (`makeFake(`fake-h4-${surface}`)`) is the kind `fake-h4-*`: read like a template given to mkdtemp, and left alone where it starts with a variable.
          for (const c of other.matchAll(new RegExp(`${helper.fn}\\(\\s*\`([^\`\\\\\\n]+)\`\\s*[,)]`, "g"))) {
            const name = c[1].replace(/\$\{[^{}`]*\}/g, STAR).replace(/\*+/g, STAR);
            if (headOf(name).length >= 3 && !name.includes("$")) names.add(name);
          }
        }
        for (const n of names) found.set(`${n}${tail}`, (found.get(`${n}${tail}`) ?? 0) + 1);
        continue;
      }
      if (headOf(name).length < 3) {
        unreadable += 1;
        continue;
      }
      found.set(name, (found.get(name) ?? 0) + 1);
    }
  }
  return { prefixes: found, unreadable };
}

/** Prefixes that `src/` or `scripts/` also use as the start of a string: left out. Returns the prefix and one place that uses it. */
export function usedElsewhere(prefixes, repo = REPO) {
  const used = new Map();
  const sources = [...files(join(repo, "src"), [".ts", ".mjs", ".js"]), ...files(join(repo, "scripts"), [".ts", ".mjs", ".js", ".sh"]).filter((f) => !f.endsWith("clean-test-temp.mjs"))];
  const texts = sources.map((f) => [f, readFileSync(f, "utf8")]);
  for (const kind of prefixes) {
    const head = headOf(kind);
    for (const [f, text] of texts) {
      if (text.includes(`"${head}`) || text.includes(`'${head}`) || text.includes(`\`${head}`) || text.includes(`/${head}`)) {
        used.set(kind, f.slice(repo.length + 1));
        break;
      }
    }
  }
  return used;
}

/** The first path component under `base` of every path in lsof's `-F n` output (lines `n/path`): the names of busy entries. Pure, so a test can feed it text. */
export function namesFromLsof(out, base) {
  const names = new Set();
  for (const line of String(out).split("\n")) {
    if (line.startsWith("n") && line.startsWith(`${base}/`, 1)) names.add(line.slice(base.length + 2).split("/")[0]);
  }
  return names;
}

/** The same from /proc (Linux): the working directory, program and open files of every process. `procRoot` is a parameter so a test can point it at a folder it made. */
export function namesFromProc(base, procRoot = "/proc") {
  const names = new Set();
  const add = (p) => {
    if (typeof p === "string" && p.startsWith(`${base}/`)) names.add(p.slice(base.length + 1).split("/")[0]);
  };
  for (const pid of readdirSync(procRoot).filter((n) => /^\d+$/.test(n))) {
    for (const link of ["cwd", "exe"]) {
      try {
        add(readlinkSync(`${procRoot}/${pid}/${link}`));
      } catch {
        // Gone, or not readable.
      }
    }
    try {
      for (const fd of readdirSync(`${procRoot}/${pid}/fd`)) {
        try {
          add(readlinkSync(`${procRoot}/${pid}/fd/${fd}`));
        } catch {
          // Gone.
        }
      }
    } catch {
      // Not ours to read: a process of another user cannot hold what is ours in a way that matters here.
    }
  }
  return names;
}

/** What `lsof` says is open (the Mac). A read-only system tool; only the script's own run calls it, no test does. Returns the text, or null where it cannot be had. */
function runLsof() {
  try {
    return execFileSync("lsof", ["-n", "-P", "-w", "-F", "n"], { encoding: "utf8", maxBuffer: 1 << 30, timeout: 120_000, stdio: ["ignore", "pipe", "ignore"] });
  } catch (error) {
    // lsof exits 1 with output when some files could not be read; the output is still the list.
    return typeof error?.stdout === "string" && error.stdout ? error.stdout : null;
  }
}

/** The names under `base` something has open, or `null` where that cannot be listed. */
export function openNames(base, platform = process.platform) {
  try {
    if (platform === "linux") return namesFromProc(base);
    const out = runLsof();
    return out === null ? null : namesFromLsof(out, base);
  } catch {
    return null;
  }
}

/** Disk blocks of a folder and everything in it, links not followed. */
export function diskBytes(path) {
  let total = 0;
  const stack = [path];
  while (stack.length) {
    const p = stack.pop();
    let st;
    try {
      st = lstatSync(p);
    } catch {
      continue;
    }
    total += (st.blocks ?? 0) * 512;
    if (st.isDirectory() && !st.isSymbolicLink()) {
      try {
        for (const n of readdirSync(p)) stack.push(join(p, n));
      } catch {
        // Unreadable: counted as far as it goes.
      }
    }
  }
  return total;
}

/** Which prefixes may be cleared: the tests' prefixes less the ones `src/` or `scripts/` use, plus the per-run parent's. */
export function kindsToClear(repo = REPO) {
  const { prefixes, unreadable } = prefixesOfTests(repo);
  const elsewhere = usedElsewhere([...prefixes.keys()], repo);
  const kinds = [...prefixes.keys()].filter((p) => !elsewhere.has(p));
  if (!kinds.includes(RUN_PREFIX)) kinds.push(RUN_PREFIX);
  // A kind whose prefix starts with another kind's is still exact: the tail is six characters, so `prog-` never takes `prog-work-xxxxxx`.
  return { kinds: kinds.sort(), elsewhere, unreadable, calls: prefixes };
}

/**
 * What would be cleared in `base`. `busy` is a set of entry names (or null: unknown), `now` and `minAgeMs` give "older than", `uid` "owned by this user". Reads only.
 * Returns `{ kinds: { prefix: { entries: [name], tooNew, notOurs, busy, notFolder } }, other: n }`.
 */
export function plan(base, { kinds, busy, now = Date.now(), minAgeMs = 24 * 3600_000, uid = process.getuid?.() }) {
  const shapes = kinds.map((kind) => [kind, shapeOf(kind)]);
  const result = Object.fromEntries(kinds.map((k) => [k, { entries: [], tooNew: 0, notOurs: 0, busy: 0, notFolder: 0 }]));
  let other = 0;
  for (const name of readdirSync(base)) {
    const hit = shapes.find(([, re]) => re.test(name));
    if (!hit) {
      other += 1;
      continue;
    }
    const bucket = result[hit[0]];
    let st;
    try {
      st = lstatSync(join(base, name));
    } catch {
      continue;
    }
    if (!st.isDirectory() || st.isSymbolicLink()) bucket.notFolder += 1;
    else if (uid !== undefined && st.uid !== uid) bucket.notOurs += 1;
    else if (now - st.mtimeMs < minAgeMs) bucket.tooNew += 1;
    else if (busy && busy.has(name)) bucket.busy += 1;
    else bucket.entries.push(name);
  }
  return { kinds: result, other };
}

const sleep = (ms) => (ms > 0 ? new Promise((done) => setTimeout(done, ms)) : Promise.resolve());

/** Removes what `plan` chose, in batches, re-checking each entry just before. Returns counts and bytes per kind. */
export async function apply(base, chosen, { batch = 200, pauseMs = 500, max = Infinity, uid = process.getuid?.(), now = Date.now(), minAgeMs = 24 * 3600_000, sizes = true, log = () => {} }) {
  const done = {};
  let removed = 0;
  let inBatch = 0;
  for (const [prefix, bucket] of Object.entries(chosen.kinds)) {
    done[prefix] = { removed: 0, bytes: 0, skippedAtTheLastLook: 0 };
    const re = shapeOf(prefix);
    for (const name of bucket.entries) {
      if (removed >= max) return done;
      const path = join(base, name);
      let st;
      try {
        st = lstatSync(path);
      } catch {
        continue;
      }
      // Again, just before: the shape, a real folder, ours, still old enough.
      if (!re.test(name) || !st.isDirectory() || st.isSymbolicLink() || (uid !== undefined && st.uid !== uid) || now - st.mtimeMs < minAgeMs) {
        done[prefix].skippedAtTheLastLook += 1;
        continue;
      }
      const bytes = sizes ? diskBytes(path) : 0;
      rmSync(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      done[prefix].removed += 1;
      done[prefix].bytes += bytes;
      removed += 1;
      inBatch += 1;
      if (inBatch >= batch) {
        inBatch = 0;
        log(`removed ${removed} so far`);
        await sleep(pauseMs);
      }
    }
  }
  return done;
}

const gib = (n) => `${(n / 1024 ** 3).toFixed(2)} GB`;

function usage(message) {
  if (message) console.error(`clean-test-temp: ${message}`);
  console.error("usage: node scripts/clean-test-temp.mjs [--dir <base>] [--apply] [--min-age-hours 24] [--batch 200] [--pause-ms 500] [--max <n>] [--no-sizes] [--json]");
  process.exit(2);
}

async function main(argv) {
  const opts = { dir: null, apply: false, hours: 24, batch: 200, pauseMs: 500, max: Infinity, sizes: true, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const num = (name) => {
      const v = Number(argv[++i]);
      if (!Number.isFinite(v) || v < 0) usage(`${name} needs a number`);
      return v;
    };
    if (a === "--dir") opts.dir = argv[++i] ?? usage("--dir needs a folder");
    else if (a === "--apply") opts.apply = true;
    else if (a === "--min-age-hours") opts.hours = num(a);
    else if (a === "--batch") opts.batch = Math.max(1, num(a));
    else if (a === "--pause-ms") opts.pauseMs = num(a);
    else if (a === "--max") opts.max = num(a);
    else if (a === "--no-sizes") opts.sizes = false;
    else if (a === "--json") opts.json = true;
    else usage(`unknown argument ${a}`);
  }
  const base = realpathSync(opts.dir ? resolve(opts.dir) : tmpdir());
  if (base === "/" || base === homedir() || base === realpathSync(homedir())) usage(`refusing ${base} as the base folder`);
  const { kinds, elsewhere, unreadable } = kindsToClear();
  const busy = openNames(base);
  const chosen = plan(base, { kinds, busy, minAgeMs: opts.hours * 3600_000 });
  const out = { base, mode: opts.apply ? "apply" : "dry-run", openFilesKnown: busy !== null, kinds: {}, leftOut: Object.fromEntries(elsewhere), calls_with_unreadable_prefix: unreadable, other_entries_not_touched: chosen.other };
  let total = 0;
  for (const [prefix, b] of Object.entries(chosen.kinds)) {
    if (b.entries.length + b.tooNew + b.notOurs + b.busy + b.notFolder === 0) continue;
    const bytes = opts.sizes && !opts.apply ? b.entries.reduce((n, name) => n + diskBytes(join(base, name)), 0) : null;
    out.kinds[prefix] = { would_remove: b.entries.length, bytes, too_new: b.tooNew, not_ours: b.notOurs, busy: b.busy, not_a_folder: b.notFolder };
    total += b.entries.length;
  }
  if (!opts.apply) {
    if (opts.json) console.log(JSON.stringify({ ...out, total }, null, 2));
    else {
      console.log(`clean-test-temp: DRY RUN in ${base}: ${total} folders would be removed${busy === null ? " (the open files could not be listed: --apply would refuse)" : ""}`);
      for (const [prefix, k] of Object.entries(out.kinds).sort((a, b) => b[1].would_remove - a[1].would_remove)) {
        console.log(`  ${prefix.padEnd(28)} ${String(k.would_remove).padStart(8)} to remove${k.bytes === null ? "" : ` (${gib(k.bytes)})`}; left: ${k.too_new} too new, ${k.not_ours} not ours, ${k.busy} in use, ${k.not_a_folder} not folders`);
      }
      for (const [prefix, where] of elsewhere) console.log(`  left out: ${prefix} (also used by ${where})`);
      if (unreadable) console.log(`  ${unreadable} mkdtemp calls in test/ have a prefix that is not a plain string: their folders are left alone`);
      console.log(`  ${chosen.other} other entries in the folder are not of these shapes and are not touched`);
    }
    return 0;
  }
  if (busy === null) {
    console.error("clean-test-temp: the open files could not be listed (lsof or /proc), so nothing is removed.");
    return 3;
  }
  const done = await apply(base, chosen, { batch: opts.batch, pauseMs: opts.pauseMs, max: opts.max, minAgeMs: opts.hours * 3600_000, sizes: opts.sizes, log: (m) => !opts.json && console.error(`  ${m}`) });
  if (opts.json) console.log(JSON.stringify({ ...out, done }, null, 2));
  else {
    console.log(`clean-test-temp: removed in ${base}:`);
    for (const [prefix, d] of Object.entries(done)) if (d.removed || d.skippedAtTheLastLook) console.log(`  ${prefix.padEnd(28)} ${String(d.removed).padStart(8)} removed${opts.sizes ? ` (${gib(d.bytes)})` : ""}${d.skippedAtTheLastLook ? `; ${d.skippedAtTheLastLook} no longer fitted at the last look` : ""}`);
  }
  return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (error) => {
    console.error(`clean-test-temp: ${error?.message ?? error}`);
    process.exit(1);
  });
}
