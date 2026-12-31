#!/usr/bin/env node
/**
 * The Mac's double click: "Install onebrowser.command", in a zip, made from the Terminal lines `pack.mjs` wrote (docs/download.md, "The double click").
 *
 *   node scripts/mac-starter.mjs --out <folder> <name>-darwin-arm64.install.txt [<name>-darwin-x64.install.txt]
 *
 *   node scripts/mac-starter.mjs --out <folder> --trial <name>-darwin-arm64.tar.gz
 *
 * `--trial`: for a try on one's own Mac before anything is published. The zip holds the download too, beside the double-click file, and nothing is fetched. Its
 * install.txt lies beside the archive, as `pack.mjs` leaves it. Not for handing on: an installation from the page is what other people get.
 *
 * It holds those lines and nothing else to run: it fetches the download with curl, which is unpacked only if it has the checksum written in the line. A person
 * still meets macOS's warning once, for this small file; nothing here removes a download mark or signs anything.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const STARTER = "Install onebrowser.command";
export const STARTER_ZIP = "onebrowser-mac.zip";
export const TRIAL_ZIP = "onebrowser-mac-trial.zip";

/** The one line in an install.txt, for one processor. One with no address yet, or not in the shape `installLine` gives it, is refused. */
export function lineFrom(file) {
  const line = readFileSync(file, "utf8").trim();
  const arch = /-darwin-(arm64|x64)\.install\.txt$/.exec(basename(file))?.[1];
  if (!arch) throw new Error(`${basename(file)} is not a Mac's install.txt`);
  if (line.includes("<the download's address>")) throw new Error(`${basename(file)} has no address: build it with --download <https address>`);
  if (line.includes("\n") || !new RegExp(`^\\(d="\\$\\(mktemp -d\\)" && .*curl -fsSLO https://\\S+-darwin-${arch}\\.tar\\.gz && echo "[0-9a-f]{64}  `).test(line)) throw new Error(`${basename(file)} doesn't hold the line pack.mjs writes`);
  return { arch, line };
}

/** The same line for a trial: the archive is copied from beside the double-click file where the published line would fetch it. The checksum stays. */
export function trialLine(archive) {
  const file = basename(archive);
  const arch = /-darwin-(arm64|x64)\.tar\.gz$/.exec(file)?.[1];
  if (!arch) throw new Error(`${file} is not a Mac's download`);
  const line = readFileSync(archive.replace(/\.tar\.gz$/, ".install.txt"), "utf8").trim();
  const [whole] = /curl -fsSLO (?:https:\/\/\S+|<the download's address>)\/(?=onebrowser-)\S+\.tar\.gz/.exec(line) ?? [];
  if (!whole || !whole.endsWith(`/${file}`) || !line.includes(`echo "${createHash("sha256").update(readFileSync(archive)).digest("hex")}  ${file}"`)) throw new Error(`the install.txt beside ${file} isn't the one made with it`);
  return { arch, line: line.replace(whole, `cp "$HERE/${file}" .`) };
}

export function starterText(lines) {
  const of = (arch) => lines.find((one) => one.arch === arch)?.line;
  const none = (kind) => `echo "This onebrowser isn't for a Mac with ${kind} processor. Nothing was installed." >&2; false`;
  return `#!/bin/bash
HERE="$(cd "$(dirname "$0")" && pwd)"
# Installs onebrowser for this account. It asks for no password and changes nothing outside this account's own folders.
clear
echo "Installing onebrowser. This takes a minute or two; then your browser opens."
echo
install() {
  # Asked of the processor itself: a Terminal run through Rosetta would say x86_64.
  if [ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = 1 ]; then
    ${of("arm64") ?? none("an Apple")}
  else
    ${of("x64") ?? none("an Intel")}
  fi
}
if install; then
  echo
  echo "onebrowser is installed. You can close this window."
else
  echo
  echo "onebrowser was not installed. The reason is above. Nothing needs undoing; you can open this file again to try once more."
fi
`;
}

export function makeStarter(files, out, { trial = false } = {}) {
  if (trial && files.length !== 1) throw new Error("a trial is for one Mac: give one archive");
  const lines = files.map(trial ? trialLine : lineFrom);
  if (lines.length === 0 || new Set(lines.map((one) => one.arch)).size !== lines.length) throw new Error("give one install.txt for each kind of Mac");
  mkdirSync(out, { recursive: true });
  const scratch = mkdtempSync(join(resolve(out), ".starter-"));
  const zip = join(resolve(out), trial ? TRIAL_ZIP : STARTER_ZIP);
  try {
    writeFileSync(join(scratch, STARTER), starterText(lines));
    chmodSync(join(scratch, STARTER), 0o755);
    if (trial) copyFileSync(files[0], join(scratch, basename(files[0])));
    rmSync(zip, { force: true });
    // -X: nothing about who made it.
    execFileSync("zip", ["-X", "-q", zip, STARTER, ...(trial ? [basename(files[0])] : [])], { cwd: scratch, stdio: ["ignore", "ignore", "inherit"] });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  return zip;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  try {
    if (args[0] !== "--out" || args.length < 3) throw new Error("usage: mac-starter.mjs --out <folder> <…-darwin-arm64.install.txt> [<…-darwin-x64.install.txt>]");
    const trial = args[2] === "--trial";
    process.stdout.write(`${makeStarter(args.slice(trial ? 3 : 2), args[1], { trial })}\n`);
  } catch (error) {
    process.stderr.write(`mac-starter: ${error.message}\n`);
    process.exit(1);
  }
}
