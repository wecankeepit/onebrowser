/**
 * Writes `docs/ledger.md` from the live config and the registries.
 *
 *   pnpm ledger                 reads ~/.config/onebrowser/profiles.yaml
 *   pnpm ledger --config <path> reads another config (a fixture, a copy)
 *
 * Everything it does is in `src/ledger.ts`, where the typecheck and the tests
 * can see it; this file only gathers the inputs and writes the output. It never
 * reads `.env`. It refuses to write when a value it read looks like a secret.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { loadConfigFile } from "../src/config/load.ts";
import { engineFor, engineIds, loadEngines } from "../src/engines/index.ts";
import { CONFIG_FILE, DAEMON_PORT, TOKEN_FILE } from "../src/paths.ts";
import { loadRecipes, recipeFor, recipeNames } from "../src/recipes/index.ts";
import { LEDGER_INTRO, renderLedger } from "../src/ledger.ts";

const flag = process.argv.indexOf("--config");
const configFile = flag >= 0 ? process.argv[flag + 1]! : CONFIG_FILE;

const { config } = await loadConfigFile(configFile);
await loadEngines();
await loadRecipes();

/**
 * Presence comes from the running daemon, which is the only thing that opens
 * `.env`. The token is read to ask it; the answer is names and booleans.
 */
async function presenceFromDaemon(): Promise<Record<string, boolean> | null> {
  try {
    const token = readFileSync(TOKEN_FILE, "utf8").trim();
    const response = await fetch(`http://127.0.0.1:${DAEMON_PORT}/api/secrets/presence`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return null;
    const document = (await response.json()) as { keys?: { name: string; present: boolean }[] };
    return Object.fromEntries((document.keys ?? []).map((k) => [k.name, k.present === true]));
  } catch {
    return null;
  }
}

const markdown = renderLedger({
  presence: await presenceFromDaemon(),
  intro: LEDGER_INTRO,
  profiles: config.profiles,
  frontPage: config.front_page,
  pages: config.pages,
  browse: config.browse,
  engines: engineIds().map((id) => engineFor(id)!),
  recipes: recipeNames().map((name) => recipeFor(name)!),
  source: flag >= 0 ? configFile : "~/.config/onebrowser/profiles.yaml",
});
writeFileSync("docs/ledger.md", markdown);
console.log(`wrote docs/ledger.md: ${config.profiles.length} profiles, ${engineIds().length} engines`);
