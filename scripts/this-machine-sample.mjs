#!/usr/bin/env node
// Card TH1: the rows of "This machine lists what is missing", rendered offline from a COPY of the store and the config, by the route's own code (src/this-machine/look.ts), for the owner's mockup.
//   this-machine-sample.mjs --config <profiles.yaml> --store <copy of onebrowser.sqlite> [--now <ISO time>] [--holds <file>] [--pages-without-node <unknown|own>]
//     --holds FILE    the JSON of this node's `GET /api/holds`; only `identities.<name>.holder` (and `holdUntil`, to leave out a hold that has run out) is read. Without it, who has a sign-in is read from the config's
//                     `holds.prefer`, which names only where an identity prefers to live, not who holds it now; the answer's `sample.held_basis` says which (`holds_file` or `config_prefer`).
//     --pages-without-node  a Payments page visit made before batch 12 has no node name: `unknown` (the default) takes it for nobody's own, so those accounts read `unknown`; `own` takes it for this machine's. The answer's
//                     `sample.pages_without_node` says which.
// Two things the sample cannot have, and says so in `sample`: a program's time of look is in the daemon's memory, so the store's time of its last change stands (`programs_looked_at: "store_change"`); what the other nodes govern is from their
// heartbeats, so the rows "only <node> can run this" are left out (`peers_govern: "left_out"`; the holds file is this node's own and does not say).
// Prints the answer as JSON, names and states only. It asks nothing of any site, peer, key store, Chrome or daemon, and writes nothing but the copy's own SQLite housekeeping (WAL, a migration).
// What a running daemon knows only in memory is not known here and shows as `unknown`, never `missing`: the names it holds in its key store, the sign-in watch, the pairing, Chrome, the extension, the
// attention rows and failing items. Whatever it prints goes through the privacy filter of the test (`privacyLeaks`: no address, login, port, IP or path); one hit and it prints nothing.
// Make the copy with: sqlite3 <live store> ".backup <copy>". A file with a -wal or -shm beside it looks live and is refused.
import { existsSync, readFileSync } from "node:fs";
import { ConfigError } from "../src/config/errors.ts";
import { parseConfig } from "../src/config/load.ts";
import { PROGRAM_SURFACES } from "../src/programs/ids.ts";
import { hasWebSeats } from "../src/seats/bridge/index.ts";
import { SEAT_SITES } from "../src/seats/catalog.ts";
import { Store } from "../src/store/index.ts";
import { lookAtMachine, privacyLeaks } from "../src/this-machine/look.ts";
import { loadEngines } from "../src/engines/index.ts";
import { profileFacts, programProofAt, routeProfiles } from "../src/this-machine/own.ts";

const args = process.argv.slice(2);
const arg = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const configFile = arg("--config");
const storeFile = arg("--store");
if (!configFile || !storeFile) {
  process.stderr.write("usage: this-machine-sample.mjs --config <profiles.yaml> --store <copy of the store> [--now <ISO time>]\n");
  process.exit(2);
}
if (existsSync(`${storeFile}-wal`) || existsSync(`${storeFile}-shm`)) {
  process.stderr.write("refused: the store has a -wal or -shm beside it, so it looks live; make a copy with sqlite3 <store> \".backup <copy>\" and give that.\n");
  process.exit(2);
}
if (!existsSync(storeFile)) {
  process.stderr.write("refused: no such store copy.\n");
  process.exit(2);
}
const holdsFile = arg("--holds");
const pagesWithoutNode = arg("--pages-without-node") ?? "unknown";
if (pagesWithoutNode !== "unknown" && pagesWithoutNode !== "own") {
  process.stderr.write("refused: --pages-without-node is `unknown` or `own`.\n");
  process.exit(2);
}
const now = arg("--now") ? Date.parse(arg("--now")) : Date.now();
if (Number.isNaN(now)) {
  process.stderr.write("refused: --now is not a time.\n");
  process.exit(2);
}

let config;
try {
  config = parseConfig(readFileSync(configFile, "utf8"), configFile);
} catch (error) {
  if (error instanceof ConfigError) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
  throw error;
}

const store = new Store(storeFile);
try {
  // A pass's keep-alive row is the other node's word too (the hold document's good renewal is written into it): it counts as this machine's own only where an own run's event follows it; the store's own events say.
  const profiles = profileFacts(
    config,
    config.profiles.map((profile) => {
      const state = store.keepalive(profile.id);
      return { id: profile.id, auth: state.last_result === "ok" ? "signed_in" : state.last_result === "login_required" ? "login_required" : "unknown", auth_checked_at: state.last_at ?? null };
    }),
    store,
  );
  await loadEngines();
  const programs = PROGRAM_SURFACES.map((surface) => ({ surface, state: store.programSurface(surface) }))
    .filter((row) => row.state !== null)
    .map((row) => ({ surface: row.surface, found: true, signedOut: row.state.signedOut === true, lookedAt: row.state.updatedAt ?? null, since: row.state.signedOut ? (row.state.updatedAt ?? null) : null, proofAt: programProofAt(store, row.surface) }));
  const seats = SEAT_SITES.map((site) => {
    const kept = store.seatCatalog(site);
    return { site, signedOut: false, since: null, lastAt: null, readAt: kept?.readAt ?? null, refused: kept?.refused != null };
  });
  const pages = store.paygPageStates().map((row) => ({ pageId: row.pageId, lastAt: row.lastAt, code: row.code, node: row.node ?? (pagesWithoutNode === "own" ? config.node : null) }));
  // Who has what now. A holds file (the JSON of `GET /api/holds`) names the holder of each identity: a profile, `seat-<site>`, `job-payments`. With none, the config's `prefer` is all there is.
  let heldBy;
  let heldBasis;
  if (holdsFile) {
    const holds = JSON.parse(readFileSync(holdsFile, "utf8"));
    heldBy = {};
    for (const [name, one] of Object.entries(holds?.identities ?? {})) {
      const holder = one?.holder;
      const until = one?.holdUntil ? Date.parse(one.holdUntil) : null;
      if (typeof holder === "string" && holder !== "" && holder !== config.node && (until === null || Number.isNaN(until) || until > now)) heldBy[name] = holder;
    }
    heldBasis = "holds_file";
  } else {
    heldBy = Object.fromEntries(Object.entries(config.holds?.prefer ?? {}).filter(([, node]) => node !== config.node));
    heldBasis = "config_prefer";
  }
  const answer = lookAtMachine({
    now,
    config,
    keys: null,
    gogClient: null,
    profiles,
    programs,
    webSeats: hasWebSeats(config.node, config.seats),
    seats,
    pages,
    accounts: [],
    paired: null,
    chromeFound: null,
    windows: null,
    extension: { reachedAt: seats.map((s) => s.readAt).filter((at) => at !== null).sort().at(-1) ?? null, lostAt: null, lostSince: null },
    routeProfiles: routeProfiles(),
    heldBy,
    heldBasis,
    attention: [],
    failing: [],
  });
  const text = JSON.stringify({ ...answer, sample: { held_basis: heldBasis, pages_without_node: pagesWithoutNode, programs_looked_at: "store_change", peers_govern: "left_out" } }, null, 2);
  const leaks = privacyLeaks(text);
  if (leaks.length > 0) {
    process.stderr.write(`refused: the answer would carry ${leaks.join(", ")}; nothing printed.\n`);
    process.exit(1);
  }
  process.stdout.write(`${text}\n`);
} finally {
  store.close();
}
