#!/usr/bin/env node
/**
 * One download for one system and processor (card NU3): the committed program, its production packages, a Node to run it, and RELEASE.json with the
 * version, the commit and a checksum of every file. Built for a person who has no git, Node, pnpm or terminal knowledge.
 *
 *   node scripts/pack.mjs --node <path to node> --out <folder> [--os darwin] [--arch arm64] [--rev HEAD] [--repo <path>]
 *                         [--store <pnpm store>] [--download <https address>] [--helpers] [--trial-node] [--node-version vX.Y.Z] [--word WORD]... [--allow-names]
 *
 * What goes in is a list of what is allowed (`allowed` below), applied twice: to the committed files before they are exported, and to the finished
 * folder before it is archived. Anything else fails the build. Nothing is downloaded: packages come from the pnpm store (`--offline`).
 *
 * The Node given must be self-contained (the official build from nodejs.org is). One that loads libraries from elsewhere on the machine is refused,
 * unless `--trial-node` says the archive is only for trying on this machine; RELEASE.json then says `portable: false`.
 *
 * A download is for other people, so a name from docs/pack-words.txt (or `--word`) in any of our own files ends the build. `--allow-names` builds it
 * all the same, for a trial, and RELEASE.json then says `publish: false`.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, renameSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const HELPERS = ["focus", "screens", "awareness", "pasteboard"];

/** The committed files a download carries, by their path in the repository. */
/** What publishing bmoreTGIF to the web reads besides `src/`. Not `.firebaserc`: it names the owner's own project and sites. */
const PUBLISHING = ["firebase.json", "scripts/build-tgif.mjs", "hosting/tgif/index.html", "hosting/tgif/issue.html", "hosting/tgif/issue.js", "hosting/tgif/tgif.css", "hosting/tgif/tgif.js"];

export function committedAllowed(path) {
  if (PUBLISHING.includes(path)) return true;
  if (["package.json", "pnpm-lock.yaml", "scripts/ocr", "scripts/ocr-vision.swift", "scripts/ocr_rapid.py", "scripts/ocr-setup-linux.sh", "scripts/ocr-linux-pins.txt", "scripts/setup.sh", "scripts/first-config.mjs", "scripts/open-page.mjs", "scripts/start-stop.mjs", "scripts/wait-display.sh", "systemd/onebrowser.service"].includes(path)) return true;
  // The extension, without its two trials (src/extension-folder.ts).
  if (/^extension\/[a-z0-9-]+\.(js|json|html|png)$/.test(path)) return !["look.js", "prompts.js"].some((name) => path.endsWith(`/${name}`));
  if (!path.startsWith("src/")) return false;
  return !path.split("/").some((part) => part.startsWith(".")) && !/\.(md|env|pem|key|sqlite|log)$/i.test(path);
}

/** Every file a finished download may hold, by its path inside the archive's top folder. */
export function allowed(path) {
  if (path === "RELEASE.json" || path === "setup.sh") return true;
  if (path === "runtime/bin/node" || path === "runtime/LICENSE" || /^runtime\/lib\/libnode\.[0-9.]+\.(dylib|so)$/.test(path) || /^runtime\/lib\/libnode\.so\.[0-9.]+$/.test(path)) return true;
  if (!path.startsWith("app/")) return false;
  const inner = path.slice("app/".length);
  if (inner === "BUILD") return true;
  if (HELPERS.some((name) => inner === `tools/${name}/${name}`)) return true;
  // Packages are whatever their authors publish, READMEs included; a secrets file never is.
  if (inner.startsWith("node_modules/")) return !/(^|\/)\.env(\.|$)/.test(inner);
  return committedAllowed(inner);
}

/** Every file and link under `root`, as paths relative to it. */
export function walk(root, under = "") {
  const out = [];
  for (const entry of readdirSync(join(root, under), { withFileTypes: true })) {
    const path = under ? `${under}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...walk(root, path));
    else out.push(path);
  }
  return out;
}

/** What in a finished folder is not allowed: a file off the list, or a link (nothing in a download may point outside itself). */
export function violations(root) {
  return walk(root).filter((path) => !allowed(path) || lstatSync(join(root, path)).isSymbolicLink());
}

/** The files that hold any of `words`, as bytes. */
export function filesNaming(root, words) {
  const needles = words.filter(Boolean).map((word) => Buffer.from(word));
  if (needles.length === 0) return [];
  return walk(root).filter((path) => {
    const bytes = readFileSync(join(root, path));
    return needles.some((needle) => bytes.includes(needle));
  });
}

/** The names a download must not carry, one a line in docs/pack-words.txt. A copy of the code without that file has none of its own. */
export function listedWords(file = new URL("../docs/pack-words.txt", import.meta.url)) {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
}

/** Our own files of a finished folder (not the Node, not other people's packages) that hold any of `words`, in any case, in their text or their path. */
export function filesWithNames(root, words) {
  const needles = words.map((word) => word.toLowerCase()).filter(Boolean);
  if (needles.length === 0) return [];
  return walk(root)
    .filter((path) => !path.startsWith("runtime/") && !path.startsWith("app/node_modules/"))
    .filter((path) => {
      const text = `${path}\n${readFileSync(join(root, path), "utf8")}`.toLowerCase();
      return needles.some((needle) => text.includes(needle));
    });
}

const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

/** The system and processor a program was built for, from its first bytes; null where it is neither a Mac nor a Linux program. */
export function builtFor(file) {
  const head = readFileSync(file).subarray(0, 20);
  if (head.length >= 8 && head.readUInt32LE(0) === 0xfeedfacf) {
    const cpu = head.readUInt32LE(4);
    return { os: "darwin", arch: cpu === 0x0100000c ? "arm64" : cpu === 0x01000007 ? "x64" : "other" };
  }
  if (head.length >= 20 && head.readUInt32BE(0) === 0x7f454c46) {
    const machine = head.readUInt16LE(18);
    return { os: "linux", arch: machine === 183 ? "arm64" : machine === 62 ? "x64" : "other" };
  }
  return null;
}

/** The libraries a Mac program loads that a bare Mac does not have. */
export function foreignLibraries(otoolOutput) {
  return otoolOutput.split("\n").slice(1).map((line) => line.trim().split(" (")[0]).filter((lib) => lib && !lib.startsWith("/usr/lib/") && !lib.startsWith("/System/"));
}

/** The libraries a 64-bit Linux program asks the system for (its DT_NEEDED entries), read from the file itself so that it can be asked on a Mac too. */
export function neededLibraries(file) {
  const bytes = readFileSync(file);
  if (bytes.length < 64 || bytes.readUInt32BE(0) !== 0x7f454c46 || bytes[4] !== 2 || bytes[5] !== 1) return [];
  const headers = [];
  const at = Number(bytes.readBigUInt64LE(32)), size = bytes.readUInt16LE(54), count = bytes.readUInt16LE(56);
  for (let i = 0; i < count && at + (i + 1) * size <= bytes.length; i += 1) {
    const h = at + i * size;
    headers.push({ type: bytes.readUInt32LE(h), offset: Number(bytes.readBigUInt64LE(h + 8)), address: Number(bytes.readBigUInt64LE(h + 16)), length: Number(bytes.readBigUInt64LE(h + 32)) });
  }
  const dynamic = headers.find((h) => h.type === 2);
  if (!dynamic) return [];
  const names = [];
  let strings = null;
  for (let e = dynamic.offset; e + 16 <= Math.min(bytes.length, dynamic.offset + dynamic.length); e += 16) {
    const tag = Number(bytes.readBigUInt64LE(e)), value = Number(bytes.readBigUInt64LE(e + 8));
    if (tag === 0) break;
    if (tag === 1) names.push(value);
    if (tag === 5) strings = value;
  }
  // The string table is named by the address it is loaded at; the loaded segment that holds it says where that is in the file.
  const load = headers.find((h) => h.type === 1 && strings !== null && strings >= h.address && strings < h.address + h.length);
  if (!load) return [];
  const table = strings - load.address + load.offset;
  return names.map((name) => bytes.toString("utf8", table + name, bytes.indexOf(0, table + name)));
}

/** What every Linux with a desktop has: the C and C++ run time. A Node that asks for more was built for its own distribution. */
const LINUX_HAS = /^(lib(c|m|dl|pthread|rt|util|atomic|gcc_s|stdc\+\+)\.so(\.\d+)*|ld-linux[-a-z0-9_]*\.so(\.\d+)*)$/;
export function foreignNeeded(names) {
  return names.filter((name) => !LINUX_HAS.test(name));
}

const run = (file, args, options = {}) => execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 26, ...options });

/** The committed, allowed files of `rev`, written under `dest`. Never the working tree. */
export function exportSource(repo, rev, dest) {
  const commit = run("git", ["-C", repo, "rev-parse", "--verify", `${rev}^{commit}`]).trim();
  const files = run("git", ["-C", repo, "ls-tree", "-r", "--name-only", commit]).split("\n").filter((path) => path && committedAllowed(path));
  if (!files.includes("package.json") || !files.includes("src/main.ts")) throw new Error(`${rev} is not a onebrowser commit`);
  mkdirSync(dest, { recursive: true });
  const tar = execFileSync("git", ["-C", repo, "archive", commit, "--", ...files], { maxBuffer: 1 << 28 });
  execFileSync("tar", ["-x", "-C", dest], { input: tar });
  writeFileSync(join(dest, "BUILD"), `${commit}\n`);
  return commit;
}

/**
 * Packages only the building of the shared page needs (scripts/build-home-pages.mjs). pnpm installs them for use too: firebase-admin's database part
 * takes `@firebase/app` along where a repository has it, and runs without it.
 */
export const PAGE_ONLY = ["@firebase/app", "idb"];

/** Takes them out of an installed folder of packages, unless something that stays there can't do without. */
export function withoutPageOnly(modules) {
  for (const name of PAGE_ONLY) rmSync(join(modules, name), { recursive: true, force: true });
  const names = readdirSync(modules).flatMap((entry) => (entry.startsWith("@") ? readdirSync(join(modules, entry)).map((inner) => `${entry}/${inner}`) : [entry]));
  for (const name of names) {
    const file = join(modules, name, "package.json");
    if (!existsSync(file)) continue;
    const needed = PAGE_ONLY.filter((other) => JSON.parse(readFileSync(file, "utf8")).dependencies?.[other]);
    if (needed.length > 0) throw new Error(`${name} needs ${needed.join(" and ")}, which the download leaves out (PAGE_ONLY in scripts/pack.mjs)`);
  }
}

/** Production packages for the exported lockfile, from the pnpm store only, as plain folders: no links, no shims, none of the packing machine's paths. */
export function installModules(appDir, scratch, { os, arch, store }) {
  mkdirSync(scratch, { recursive: true });
  for (const name of ["package.json", "pnpm-lock.yaml"]) copyFileSync(join(appDir, name), join(scratch, name));
  try {
    run("pnpm", [
      "install", "--prod", "--frozen-lockfile", "--offline", "--ignore-scripts", ...(store ? [`--store-dir=${store}`] : []),
      "--config.node-linker=hoisted", `--config.supported-architectures.os=${os}`, `--config.supported-architectures.cpu=${arch}`,
    ], { cwd: scratch, env: { ...process.env, CI: "true" } });
  } catch (error) {
    // pnpm says why on stdout; without it the failure names only the command.
    throw new Error(`pnpm could not install from its store (nothing is downloaded): ${String(error.stdout ?? error.message).split("\n").filter((line) => line.includes("ERR_")).join(" ") || error.message}`);
  }
  const modules = join(scratch, "node_modules");
  const strip = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.name === ".bin" || entry.name === ".modules.yaml" || entry.name.startsWith(".pnpm-workspace-state") || entry.name === ".pnpm") rmSync(path, { recursive: true, force: true });
      else if (entry.isDirectory()) strip(path);
    }
  };
  strip(modules);
  withoutPageOnly(modules);
  // The daemon compares this copy with pnpm-lock.yaml at each start (src/dependencies.ts).
  mkdirSync(join(modules, ".pnpm"));
  copyFileSync(join(appDir, "pnpm-lock.yaml"), join(modules, ".pnpm", "lock.yaml"));
  renameSync(modules, join(appDir, "node_modules"));
  rmSync(scratch, { recursive: true, force: true });
}

/** The store the repository's own packages were installed from: it holds every one of them. Undefined where that cannot be read. */
export function storeOf(repo) {
  try {
    const text = readFileSync(join(repo, "node_modules", ".modules.yaml"), "utf8");
    return /"?storeDir"?:\s*"?([^",\n]+)"?/.exec(text)?.[1]?.replace(/\/v\d+$/, "");
  } catch {
    return undefined;
  }
}

/** The Node program, checked against the system and processor asked for, copied to runtime/. */
export function placeNode(nodePath, root, { os, arch, trial, version }) {
  const real = realpathSync(nodePath);
  const target = builtFor(real);
  if (!target || target.os !== os || target.arch !== arch) throw new Error(`${nodePath} is not a Node for ${os} ${arch}`);
  let foreign = [];
  if (os === "darwin" && process.platform === "darwin") foreign = foreignLibraries(run("otool", ["-L", real]));
  if (os === "linux") foreign = foreignNeeded(neededLibraries(real));
  if (foreign.length > 0 && !trial) {
    throw new Error(`this Node loads ${foreign.length} libraries a bare ${os === "linux" ? "Linux" : "Mac"} does not have (${basename(foreign[0])} is one). Give the official build from nodejs.org, or --trial-node for a trial on this machine only.`);
  }
  mkdirSync(join(root, "runtime", "bin"), { recursive: true });
  copyFileSync(real, join(root, "runtime", "bin", "node"));
  chmodSync(join(root, "runtime", "bin", "node"), 0o755);
  const beside = join(dirname(dirname(real)), "lib");
  if (foreign.some((lib) => basename(lib).startsWith("libnode")) && existsSync(beside)) {
    mkdirSync(join(root, "runtime", "lib"), { recursive: true });
    for (const name of readdirSync(beside)) if (/^libnode\.[0-9.]+\.(dylib|so)$/.test(name)) copyFileSync(join(beside, name), join(root, "runtime", "lib", name));
  }
  const license = join(dirname(dirname(real)), "LICENSE");
  if (existsSync(license)) copyFileSync(license, join(root, "runtime", "LICENSE"));
  const stated = version ?? (os === process.platform && arch === process.arch ? run(join(root, "runtime", "bin", "node"), ["--version"]).trim() : null);
  if (!stated) throw new Error("--node-version is needed for a Node this machine cannot run");
  if (Number(/^v?(\d+)/.exec(stated)?.[1] ?? 0) < 24) throw new Error(`Node ${stated} is too old: 24 or newer`);
  return { version: stated, portable: foreign.length === 0, sha256: sha256(join(root, "runtime", "bin", "node")) };
}

/** The Swift helpers, built for the processor asked for. A bare Mac has no compiler, so they are built here or not at all. */
function buildHelpers(repo, rev, appDir, arch, scratch) {
  for (const name of HELPERS) {
    mkdirSync(join(scratch, name), { recursive: true });
    writeFileSync(join(scratch, name, `${name}.swift`), run("git", ["-C", repo, "show", `${rev}:tools/${name}/${name}.swift`]));
    mkdirSync(join(appDir, "tools", name), { recursive: true });
    run("swiftc", ["-O", "-target", `${arch === "x64" ? "x86_64" : "arm64"}-apple-macos13`, "-o", join(appDir, "tools", name, name), `${name}.swift`], { cwd: join(scratch, name) });
  }
  rmSync(scratch, { recursive: true, force: true });
}

/**
 * A download carries the public pages without anybody's newsletter group: a sign-up line that holds a group's address is left out (the address is to
 * come from settings, into an empty line, which stays), and nothing is built if a group's address is still in a page.
 */
export function withoutOwnLinks(app) {
  for (const page of PUBLISHING.filter((path) => path.endsWith(".html"))) {
    const file = join(app, page);
    if (!existsSync(file)) continue;
    const text = readFileSync(file, "utf8").replace(/^[ \t]*<p class="join" id="join-line"[^\n]*groups\.google\.com\/g\/[^\n]*<\/p>\r?\n/m, "");
    if (text.includes("groups.google.com/g/")) throw new Error(`${page} still holds a group's address`);
    writeFileSync(file, text);
  }
}

/**
 * What the line needs free, in MB, rounded up: the archive, the folder it unpacks to, setup's own copy of that folder, and 200 MB to spare
 * (docs/download.md, "Room on disk"). A file takes whole blocks of 4 KiB.
 */
export function roomNeeded(folder, archiveFile) {
  const onDisk = walk(folder).reduce((total, path) => total + Math.ceil(lstatSync(join(folder, path)).size / 4096) * 4096, 0);
  return Math.ceil((lstatSync(archiveFile).size + 2 * onDisk * 1.05 + 200e6) / 1e8) * 100;
}

export function writeRelease(root, facts) {
  const files = {};
  for (const path of walk(root).sort()) if (path !== "RELEASE.json") files[path] = sha256(join(root, path));
  writeFileSync(join(root, "RELEASE.json"), `${JSON.stringify({ ...facts, files }, null, 1)}\n`);
}

/** The archive, with no owner names, no extended attributes and no Mac resource files: a tar header must not say who built it. */
export function archive(out, name) {
  const target = join(out, `${name}.tar.gz`);
  const bsd = run("tar", ["--version"]).includes("bsdtar");
  const scrub = bsd ? ["--uid", "0", "--gid", "0", "--uname", "root", "--gname", "wheel", "--no-xattrs", "--no-mac-metadata"] : ["--owner=0", "--group=0", "--numeric-owner"];
  run("tar", [...scrub, "-czf", target, "-C", out, name], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
  writeFileSync(`${target}.sha256`, `${sha256(target)}  ${basename(target)}\n`);
  return target;
}

/**
 * The line a person pastes into Terminal, with the archive's own SHA-256 in it: what curl fetches carries no download mark, and nothing is unpacked
 * unless it matches. `base` is where the archive will be published; without one the line holds a place for it. With `needMb`, nothing is fetched where
 * less than that is free: only the line can look before the download. On many Linux computers the temporary folder is memory, so there the line works in
 * `/var/tmp`, which is on disk, and in the temporary folder only where that one can't be written to. It runs in a shell of its own, so the person stays where they
 * were. After a good setup it removes the folder it made, since setup has its own copy; after anything else the folder stays and is named.
 */
export function installLine({ base, name, sum, os, needMb }) {
  if (base !== undefined && !/^https:\/\/[A-Za-z0-9._~\/:-]+$/.test(base)) throw new Error(`--download must be a plain https address: ${base}`);
  const from = base === undefined ? "<the download's address>" : base.replace(/\/+$/, "");
  const check = os === "linux" ? "sha256sum" : "shasum -a 256";
  const file = `${name}.tar.gz`;
  const room = needMb === undefined ? "" : `{ have=$(df -Pk . | awk 'NR==2{print int($4*1024/1000000)}'); [ "\${have:-${needMb}}" -ge ${needMb} ] || { echo "onebrowser needs about ${needMb} MB of free disk to install, and this computer has $have MB" >&2; cd / && rmdir "$d"; false; }; } && `;
  const folder = os === "linux" ? "mktemp -d /var/tmp/onebrowser.XXXXXX 2>/dev/null || mktemp -d" : "mktemp -d";
  return `(d="$(${folder})" && cd "$d" && ${room}{ curl -fsSLO ${from}/${file} && echo "${sum}  ${file}" | ${check} -c - && tar -xzf ${file} && bash ${name}/setup.sh && cd / && rm -rf "$d" || { echo "What was downloaded is still in $d" >&2; false; }; })`;
}

export function pack(options) {
  const { repo, rev = "HEAD", out, node, os = "darwin", arch = "arm64", trial = false, nodeVersion, helpers = false, words = [], allowNames = false, install = installModules, store = storeOf(options.repo), download } = options;
  if (!node) throw new Error("--node <path to a Node program> is required");
  if (!out) throw new Error("--out <folder> is required");
  if (!["darwin", "linux"].includes(os) || !["arm64", "x64"].includes(arch)) throw new Error(`no download for ${os} ${arch}`);
  mkdirSync(out, { recursive: true });
  const scratch = mkdtempSync(join(resolve(out), ".pack-"));
  try {
    const staging = join(scratch, "root");
    const app = join(staging, "app");
    const commit = exportSource(repo, rev, app);
    withoutOwnLinks(app);
    install(app, join(scratch, "install"), { os, arch, store });
    if (helpers) {
      if (os !== "darwin") throw new Error("--helpers is for a Mac download");
      buildHelpers(repo, commit, app, arch, join(scratch, "swift"));
    }
    const runtime = placeNode(node, staging, { os, arch, trial, version: nodeVersion });
    const setup = join(app, "scripts", "setup.sh");
    if (existsSync(setup)) {
      copyFileSync(setup, join(staging, "setup.sh"));
      chmodSync(join(staging, "setup.sh"), 0o755);
    }
    const version = JSON.parse(readFileSync(join(app, "package.json"), "utf8")).version;
    // Looked for before RELEASE.json is written: it says whether the download is one to publish.
    const named = filesWithNames(staging, [...listedWords(), ...words]);
    if (named.length > 0 && !allowNames) {
      throw new Error(`${named.length} files hold a name from docs/pack-words.txt or --word: ${named.slice(0, 20).join(", ")}${named.length > 20 ? ` and ${named.length - 20} more` : ""}. For a trial that is not for publishing: --allow-names`);
    }
    writeRelease(staging, { product: "onebrowser", version, commit, os, arch, node: runtime, ...(allowNames ? { publish: false } : {}) });

    const extra = violations(staging);
    if (extra.length > 0) throw new Error(`not allowed in a download: ${extra.slice(0, 10).join(", ")}${extra.length > 10 ? ` and ${extra.length - 10} more` : ""}`);
    // The packing machine's own folders (the home folder's path holds the account name) must be nowhere in it.
    const own = [homedir(), resolve(repo), realpathSync(resolve(repo))];
    const leaked = filesNaming(staging, own);
    if (leaked.length > 0) throw new Error(`names this machine's folders or account: ${leaked.slice(0, 10).join(", ")}`);

    const name = `onebrowser-${version}-${commit.slice(0, 12)}-${os}-${arch}`;
    const final = join(out, name);
    rmSync(final, { recursive: true, force: true });
    renameSync(staging, final);
    const file = archive(out, name);
    writeFileSync(join(out, `${name}.install.txt`), `${installLine({ base: download, name, sum: sha256(file), os, needMb: roomNeeded(final, file) })}\n`);
    return { folder: final, archive: file, commit, version, node: runtime, named };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function parse(argv) {
  const out = { words: [], repo: resolve(dirname(fileURLToPath(import.meta.url)), "..") };
  const valued = { "--node": "node", "--out": "out", "--os": "os", "--arch": "arch", "--rev": "rev", "--repo": "repo", "--node-version": "nodeVersion", "--store": "store", "--download": "download" };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--trial-node") out.trial = true;
    else if (arg === "--helpers") out.helpers = true;
    else if (arg === "--allow-names") out.allowNames = true;
    else if (arg === "--word" && argv[i + 1] !== undefined) out.words.push(argv[++i]);
    else if (valued[arg] && argv[i + 1] !== undefined) out[valued[arg]] = argv[++i];
    else throw new Error(`unknown argument: ${arg}`);
  }
  return out;
}

// Through a link the path it was started by is not the file's own.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const made = pack(parse(process.argv.slice(2)));
    process.stdout.write(`${made.archive}\n`);
    process.stderr.write(`version ${made.version}, commit ${made.commit.slice(0, 12)}, node ${made.node.version}${made.node.portable ? "" : " (NOT portable: a trial on this machine only)"}\n`);
    if (made.named.length > 0) process.stderr.write(`NOT FOR PUBLISHING: ${made.named.length} files hold a listed name:\n  ${made.named.join("\n  ")}\n`);
  } catch (error) {
    process.stderr.write(`pack: ${error.message}\n`);
    process.exit(1);
  }
}
