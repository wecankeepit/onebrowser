#!/usr/bin/env node
/**
 * Card NU5: builds the page's two addresses into hosting-app/dist/front and hosting-app/dist/app, for firebase.home.json.
 *
 *   node scripts/build-home-pages.mjs [--settings <file>] [--out <dir>]
 *
 * The settings (hosting-app/settings.json, not in the source; hosting-app/settings.example.json beside it says what goes in) name the two
 * addresses and the publisher's own project. The first address is copied file by file and gets no part of the project's settings; the
 * second is bundled, with the sign-in and database code from our own packages; its half that signs in still fetches Google's helper for the sign-in window.
 */
import { copyFileSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PAGE = join(ROOT, "hosting-app");
const FRONT_FILES = ["front.js", "front-views.js", "recording.js", "visit.js", "draw.js", "screens.js", "app.css"];

const https = (value, name) => {
  const url = typeof value === "string" ? URL.parse(value) : null;
  if (url?.protocol !== "https:") throw new Error(`settings: "${name}" must be an https address`);
  return url;
};

/** The settings, checked. */
export function readSettings(file = join(PAGE, "settings.json")) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    throw new Error(`no settings at ${file}: copy hosting-app/settings.example.json there and fill it in`);
  }
  const settings = JSON.parse(text);
  // The page that explains may come later, or not at all: until then the shared page has no link to it.
  const front = settings.front ? https(settings.front, "front") : null;
  const app = https(settings.app, "app");
  if (front?.origin === app.origin) throw new Error('settings: "front" and "app" must be two addresses: one origin is no wall');
  const port = settings.localPort ?? 7700;
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('settings: "localPort" must be a port number');
  if (settings.visits !== undefined && typeof settings.visits !== "boolean") throw new Error('settings: "visits" must be true or false');
  for (const name of ["apiKey", "projectId", "appId"]) if (!settings.firebase?.[name]) throw new Error(`settings: "firebase.${name}" is missing`);
  return settings;
}

/**
 * Null when `project` is the shared page's own; else what is wrong, in words (home-project.mjs, before anything is published). `fallback` is the
 * project a command without `--project` takes (.firebaserc), which is never the shared page's, whatever the settings say.
 */
export function wrongProject(project, settings, fallback = null) {
  const own = settings.firebase.projectId;
  if (fallback && [project, own].includes(fallback)) return `nothing was published: "${fallback}" is the project .firebaserc falls back to, which holds other pages. The shared page needs one of its own, in hosting-app/settings.json and after --project`;
  return project === own ? null : `nothing was published: this is for the project "${own}", and the command was about to use "${project ?? ""}". Add --project ${own}`;
}

/** What both addresses may know: the addresses and where things are downloaded. Nothing of the project. */
const site = ({ front = "", app, source = "", localPort = 7700, packages = {}, visits = false }) =>
  [["SOURCE", source], ["FRONT", front], ["APP", app], ["LOCAL_PORT", localPort], ["PACKAGES", Object.fromEntries(Object.entries(packages).filter(([, address]) => address))], ["VISITS", visits === true]]
    .map(([name, value]) => `export const ${name} = ${JSON.stringify(value)};\n`)
    .join("");

/** The first address's page. Its own policy lets it talk to nobody; with visits switched on, to its own host and nobody else. */
function frontPage({ visits }) {
  const page = readFileSync(join(PAGE, "front.html"), "utf8");
  if (visits !== true) return page;
  const open = page.replace("style-src 'self';", "style-src 'self'; connect-src 'self';");
  if (open === page) throw new Error("front.html: its policy is not where the build looks for it");
  return open;
}

export function buildFront(settings, out) {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  for (const name of FRONT_FILES) copyFileSync(join(PAGE, name), join(out, name));
  writeFileSync(join(out, "index.html"), frontPage(settings));
  writeFileSync(join(out, "site.js"), site(settings));
}

/**
 * A trial's emulators, as sdk.js takes them, or null. Only for a made-up project (`demo-…`, which no cloud has) and only on this machine, so that
 * no page anybody publishes can be sent to them. The pages' policy forbids them all the same: a trial widens it in its own copy.
 */
function trialOf(settings, emulators) {
  if (!emulators) return null;
  const { auth, firestore } = emulators;
  if (!/^demo-/.test(settings.firebase.projectId)) throw new Error('a trial is for a made-up project: "firebase.projectId" must start with "demo-"');
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(auth) || firestore?.[0] !== "127.0.0.1" || !Number.isInteger(firestore[1])) throw new Error("a trial's emulators must be on 127.0.0.1");
  return { auth, firestore: [firestore[0], firestore[1]] };
}

/** `emulators` is for a trial alone (test/shared-page-run.test.ts); the command line has no word for it. */
export async function buildApp(settings, out, { emulators = null } = {}) {
  const trial = trialOf(settings, emulators);
  // Loaded here and no earlier: the bundler is this function's alone, and building the first address must not need it.
  const { build } = createRequire(import.meta.url)("esbuild");
  // Sign-in runs from the second address itself, so that the policy can keep to it ('self') and no other site shares its storage.
  const project = { ...settings.firebase, authDomain: new URL(settings.app).host };
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  await build({
    entryPoints: [join(PAGE, "app.js"), join(PAGE, "ask-app.js")],
    outdir: out,
    bundle: true,
    splitting: true,
    format: "esm",
    target: "es2022",
    minify: true,
    legalComments: "linked",
    plugins: [
      {
        name: "publisher",
        setup(on) {
          // The stand-in never ships: the page's entry is the one with the cloud.
          on.onResolve({ filter: /^\.\/boot\.js$/ }, () => ({ path: join(PAGE, "boot-cloud.js") }));
          on.onLoad({ filter: /hosting-app[\\/]site\.js$/ }, () => ({ contents: site(settings), loader: "js" }));
          on.onLoad({ filter: /hosting-app[\\/]config\.js$/ }, () => ({ contents: `export const FIREBASE = ${JSON.stringify(project)};\nexport const EMULATORS = ${JSON.stringify(trial)};\n`, loader: "js" }));
        },
      },
    ],
  });
  for (const name of ["index.html", "ask.html", "app.css"]) copyFileSync(join(PAGE, name), join(out, name));
}

// Through a link the path it was started by is not the file's own.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const given = (name, fallback) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : fallback);
  const settings = readSettings(given("--settings", undefined));
  const out = given("--out", join(PAGE, "dist"));
  // An older one is not left there to be published.
  if (settings.front) buildFront(settings, join(out, "front"));
  else rmSync(join(out, "front"), { recursive: true, force: true });
  await buildApp(settings, join(out, "app"));
  console.log(`built ${settings.front ? `${join(out, "front")} and ` : ""}${join(out, "app")}`);
}
