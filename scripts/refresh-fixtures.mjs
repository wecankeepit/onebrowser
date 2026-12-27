/**
 * Refetch each engine's saved page and check the parser still reads it.
 *
 * The parse suite asserts that every `web-*.html` fixture parses — which means
 * it would have caught Google dropping result destinations on 8 September 2026
 * the moment anybody refreshed a fixture. Nothing refreshed them, and
 * `google/search` answered `ok` with zero results for four days. A test that
 * only works when somebody happens to do the thing it depends on is not a test
 * on a schedule; this is the thing that does it.
 *
 * **A page that fails does not replace the fixture.** Overwriting on failure
 * would destroy the last page known to parse and leave the suite failing with
 * no baseline to compare against. So a fresh page is parsed *before* it is
 * written: it replaces the fixture only if it parses, and otherwise it is saved
 * beside it as `regression-<date>-<engine>.html` — the evidence kept, the
 * baseline intact, and a non-zero exit.
 *
 * Five navigations. Against four days of silence that is nothing.
 *
 *   node scripts/refresh-fixtures.mjs            # check, write nothing
 *   node scripts/refresh-fixtures.mjs --write    # replace what parses
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { chromium } from "playwright-core";
import { engineFor, engineIds, loadEngines } from "../src/engines/index.ts";
import { parseConfig } from "../src/config/load.ts";
import { readFileSync } from "node:fs";
import { CONFIG_FILE, DATABASE_FILE } from "../src/paths.ts";
import { Store } from "../src/store/index.ts";
import { registrableOf } from "../src/policy/resolve.ts";
import { isSearchProfile } from "../src/policy/google-domains.ts";

const WRITE = process.argv.includes("--write");
const DIR = "test/fixtures";

/**
 * Where each engine's page is saved. The *query* is not here: it comes from
 * `recipe.probe`, the same one the daemon's weekly probe asks, so adding an
 * engine adds its own question rather than adding it to a second list that will
 * disagree with the first.
 */
const FILES = {
  google: "google/web-tailscale-mac-mini.html",
  google_videos: "google/videos-history-of-the-semicolon.html",
  ia_scholar: "ia-scholar/search-semicolon-punctuation-history.html",
  quodb: "quodb/search-rain-in-spain.html",
  tapesearch: "tapesearch/search-bach.html",
};

const config = parseConfig(readFileSync(CONFIG_FILE, "utf8"));
await loadEngines();

/**
 * A site with an open challenge on it is not refetched.
 *
 * This connects over CDP and would otherwise walk straight into a wall the
 * daemon has already decided to back off from — the one thing the whole
 * walled-domain gate exists to stop, done by the script that is supposed to be
 * careful. A fixture is not worth re-entering a check for; the page will still
 * be there next week.
 */
const store = new Store(DATABASE_FILE);
function walledBy(profileId, url) {
  const wanted = registrableOf(url);
  for (const challenge of store.openChallenges(profileId)) {
    const site = registrableOf(challenge.url ?? "");
    if (!site || site === wanted) return challenge;
  }
  return null;
}

const failures = [];
const today = new Date().toISOString().slice(0, 10);

for (const id of engineIds()) {
  const recipe = engineFor(id);
  const file = FILES[id];
  if (!file || !recipe.probe) {
    console.log(`  ${id.padEnd(14)} no saved page or no probe query; skipped`);
    continue;
  }

  const profile = config.profiles.find((p) => p.id === recipe.profile);
  if (!profile) {
    console.log(`  ${id.padEnd(14)} profile ${recipe.profile} is not configured; skipped`);
    continue;
  }
  // Card G2e (rv19, low): never from the Google search profile; this output goes into the repo's fixtures.
  if (isSearchProfile(profile)) {
    console.log(`  ${id.padEnd(14)} runs on the Google search profile, whose pages never become fixtures; skipped`);
    continue;
  }

  const request = { q: recipe.probe, page: 1, gl: null, hl: null, params: {} };

  const walled = walledBy(recipe.profile, recipe.url(request));
  if (walled) {
    console.log(`  ${id.padEnd(14)} skipped; ${walled.kind} is open on ${registrableOf(walled.url) ?? recipe.profile}`);
    continue;
  }

  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${profile.cdp_port}`);
  const context = browser.contexts()[0] ?? (await browser.newContext());
  const page = await context.newPage();
  try {
    await page.goto(recipe.url(request), { waitUntil: "domcontentloaded", timeout: 20_000 });
    if (recipe.waitFor) {
      await page.locator(recipe.waitFor).first().waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
    }
    // A moment for anything client-rendered, then parse what the daemon parses.
    await page.waitForTimeout(3_000);
    const parsed = await page.evaluate(recipe.parser);
    const html = await page.content();

    const reads = parsed.sawContainer && !((parsed.candidates ?? 0) > 0 && parsed.results.length === 0);
    const where = join(DIR, file);
    const detail = `container=${parsed.sawContainer} candidates=${parsed.candidates ?? "?"} results=${parsed.results.length}`;

    if (reads) {
      console.log(`  ${id.padEnd(14)} reads  ${detail}`);
      if (WRITE) writeFileSync(where, html);
    } else {
      const kept = join(dirname(join(DIR, file)), `regression-${today}-${id}.html`);
      console.log(`  ${id.padEnd(14)} FAILS  ${detail}`);
      console.log(`                 the saved page at ${where} is left alone; it is the last one that parsed`);
      if (WRITE) {
        writeFileSync(kept, html);
        console.log(`                 today's page saved as ${kept}`);
      }
      failures.push({ id, detail });
    }
  } catch (error) {
    console.log(`  ${id.padEnd(14)} ERROR  ${error.message}`);
    failures.push({ id, detail: error.message });
  } finally {
    await page.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

if (failures.length > 0) {
  console.log("");
  console.log(`${failures.length} engine(s) can no longer read their own page:`);
  for (const f of failures) console.log(`  ${f.id}: ${f.detail}`);
  console.log("A page that used to parse and no longer does is a site that changed.");
  process.exit(1);
}
console.log("");
console.log(WRITE ? "every engine reads its page; fixtures refreshed" : "every engine reads its page");
