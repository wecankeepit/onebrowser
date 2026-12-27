#!/usr/bin/env node
/**
 * Card NU5: run by `firebase deploy` itself before it publishes anything of the shared page (`predeploy` in firebase.home.json and
 * firebase.visits.json): stops it unless the project it is about to publish to is the one hosting-app/settings.json names.
 *
 * Without `--project` that command takes the project .firebaserc falls back to, which is another one with pages and database rules of its own.
 * The hosting parts would fail there by their target's name; database rules have no such name, so this is what keeps them apart.
 *
 * That project is refused by itself too, so that a slip in filling in the settings can't lead there either.
 *
 * It looks whenever it is started, with no question of how: to be imported there is `wrongProject`, in build-home-pages.mjs.
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readSettings, wrongProject } from "./build-home-pages.mjs";

const RC = fileURLToPath(new URL("../.firebaserc", import.meta.url));

let wrong;
try {
  // Where there is no such file, a command without a project has none to fall back to.
  const fallback = existsSync(RC) ? JSON.parse(readFileSync(RC, "utf8")).projects?.default : null;
  wrong = wrongProject(process.env.GCLOUD_PROJECT, readSettings(), fallback);
} catch (error) {
  wrong = `nothing was published: ${error.message}`;
}
if (wrong) {
  console.error(wrong);
  process.exit(1);
}
