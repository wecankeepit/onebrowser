#!/usr/bin/env node
// Reads a node's config the way the daemon does and says what the installers make of it (cards L3b and TM1). Used by scripts/install-systemd.sh and scripts/install.sh.
//   check-node-config.mjs <config file>   -> prints "mode=programs" or "mode=full" on stdout and exits 0; or prints every refusal, by section, on stderr
//                                            and exits 1 (a config the loader itself refuses prints its problems the same way).
//   check-node-config.mjs --start <config file>  -> asks only whether the daemon would start with it (card TM1; scripts/safe-restart.sh, before it stops
//                                            anything): prints "ok", or the loader's problems as above. What an installer refuses beyond that is not asked.
// Reads only the structure: it prints no value from the file.
import { readFileSync } from "node:fs";
import { ConfigError } from "../src/config/errors.ts";
import { parseConfig } from "../src/config/load.ts";
import { nodeCheck, onlyComputerWords } from "../src/systemd/guard.ts";

const start = process.argv[2] === "--start";
const file = process.argv[start ? 3 : 2];
if (!file) {
  process.stderr.write("usage: check-node-config.mjs [--start] <config file>\n");
  process.exit(2);
}
try {
  const config = parseConfig(readFileSync(file, "utf8"), file);
  if (start) {
    process.stdout.write("ok\n");
    process.exit(0);
  }
  const { mode, refusals } = nodeCheck(config);
  if (refusals.length > 0) {
    const alone = onlyComputerWords(config);
    if (alone) process.stderr.write(`  - only_computer: ${alone}\n`);
    for (const line of refusals) process.stderr.write(`  - ${line}\n`);
    process.exit(1);
  }
  process.stdout.write(`mode=${mode}\n`);
} catch (error) {
  if (error instanceof ConfigError) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
  throw error;
}
