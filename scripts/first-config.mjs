#!/usr/bin/env node
// Writes the first settings file of a computer that has none (card NU1; the text is src/config/first.ts's). Used by the installers.
//   first-config.mjs <file> [<name>]   -> writes it, mode 600, and says so; exit 1 with the reason where there is one already or the computer has had another.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { firstConfigText, lostConfig, nodeNameFrom, nodeNameRefused } from "../src/config/first.ts";
import { parseConfig } from "../src/config/load.ts";
import { isLaptop } from "../src/laptop.ts";
import { BRIDGE_AUTH_FILE, PROFILE_ROOT } from "../src/paths.ts";

const [file, name = nodeNameFrom()] = process.argv.slice(2);
if (!file) {
  process.stderr.write("usage: first-config.mjs <file> [<name>]\n");
  process.exit(2);
}
const refused = nodeNameRefused(name);
if (refused !== null) {
  process.stderr.write(`${refused}\n`);
  process.exit(2);
}
const lost = lostConfig({ bridgeFile: BRIDGE_AUTH_FILE, profileRoot: PROFILE_ROOT });
if (lost !== null) {
  process.stderr.write(`this isn't a new computer (${lost}), so its settings file is missing rather than not written yet: put the old one back\n`);
  process.exit(1);
}
const text = firstConfigText(name, await isLaptop());
parseConfig(text, file);
try {
  mkdirSync(dirname(resolve(file)), { recursive: true, mode: 0o700 });
  writeFileSync(file, text, { mode: 0o600, flag: "wx" });
} catch (error) {
  process.stderr.write(`${error.code === "EEXIST" ? "there is a settings file already" : `not written (${error.code ?? "error"})`}: ${file}\n`);
  process.exit(1);
}
process.stdout.write(`wrote the first settings: ${file}\n`);
