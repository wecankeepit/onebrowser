/**
 * Plan 5c7455f: assemble the public site's directory, hosting/tgif-dist (firebase.json's tgif target), from the
 * page's own files (hosting/tgif), the readers' filter shared with the mini's page (src/ui/bmoretgif-filter.js) and
 * a site-data directory the daemon writes (index.json, feed.xml, thumbs/, pages/, <YYYY-MM-DD>/issue.json and its
 * pages). Worker one's deploy runner calls it, and so does a deploy by hand:
 *
 *   node scripts/build-tgif.mjs --site-data <data>/bmoretgif/site --out <data>/bmoretgif/web-deploy/public
 *
 * Both are required, and the page's own files are read relative to this script, so it runs the same from the
 * shared tree or from run/current, the daemon's running snapshot. It writes only under --out, which may never be
 * inside this script's own checkout (the snapshot must never be written: a folder in it breaks the next safe
 * restart's snapshot and prune), nor hosting/tgif, nor the data, nor hold either of them (it is emptied first).
 *
 * The data's pdfs.json (each issue's PDF link as the public folder listed it: the daemon's record, never served,
 * as GET /api/bmoretgif/archive refuses it) is left out. The out directory is emptied first. A data file never replaces one of the page's (an index.html or tgif.js in the
 * data would be refused, and the build fails); a link, a dot-file and anything but a file or a folder are left out,
 * so nothing outside the data directory reaches the site. Nothing is written but under the out directory.
 */
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Is `path` the folder `dir` or inside it. */
const within = (path, dir) => path === dir || path.startsWith(`${dir}/`);

export function buildTgif(dataDir, outDir) {
  if (typeof dataDir !== "string" || !dataDir || typeof outDir !== "string" || !outDir) throw new Error("both the site-data directory and the out directory are required");
  const data = resolve(dataDir);
  const out = resolve(outDir);
  if (!existsSync(join(data, "index.json"))) throw new Error(`${data} has no index.json: not a site-data directory`);
  // Never inside this checkout (the shared tree or a running snapshot), never the data, never a folder holding either.
  if (within(out, root) || within(out, data) || within(root, out) || within(data, out)) throw new Error(`refusing to build into ${out}`);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const written = new Map();
  const put = (from, to, whose) => {
    const key = relative(out, to);
    if (written.has(key)) throw new Error(`${whose} would replace ${written.get(key)}'s ${key}`);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
    written.set(key, whose);
  };
  const tree = (from, to, whose, leave = []) => {
    for (const name of readdirSync(from)) {
      if (name.startsWith(".") || leave.includes(name)) continue;
      const at = join(from, name);
      const kind = lstatSync(at);
      if (kind.isDirectory()) tree(at, join(to, name), whose);
      else if (kind.isFile()) put(at, join(to, name), whose);
    }
  };
  tree(join(root, "hosting", "tgif"), out, "the page");
  put(join(root, "src", "ui", "bmoretgif-filter.js"), join(out, "bmoretgif-filter.js"), "the page");
  tree(data, out, "the data", ["pdfs.json"]);
  return [...written.keys()].sort();
}

/** `--site-data <dir> --out <dir>`, in either order; anything else is no call. */
export function argsOf(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const [flag, value] = [argv[i], argv[i + 1]];
    if ((flag !== "--site-data" && flag !== "--out") || !value || value.startsWith("--") || flag.slice(2) in args) return null;
    args[flag.slice(2)] = value;
  }
  return args["site-data"] && args.out ? { dataDir: args["site-data"], outDir: args.out } : null;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = argsOf(process.argv.slice(2));
  if (!args) {
    console.error("usage: node scripts/build-tgif.mjs --site-data <dir> --out <dir>");
    process.exit(2);
  }
  try {
    const files = buildTgif(args.dataDir, args.outDir);
    console.log(`${files.length} files in ${resolve(args.outDir)}`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
