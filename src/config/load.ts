/**
 * Parse, validate, and resolve `profiles.yaml`.
 *
 * `parseConfig` is pure: text in, either a resolved config or a ConfigError
 * listing every problem. Everything that touches the filesystem is in
 * `loadConfigFile` and in the store, so the rules are testable without a file.
 */
import { peerNodes } from "../holds/peers.ts";
import { closedHereDomain } from "../policy/closed-here.ts";
import { pagesOn } from "../payments/pages-config.ts";
import { readFile } from "node:fs/promises";
import { bmoretgifSourceProblems } from "../bmoretgif/sources.ts";
import { unwritten } from "./left-out.ts";
import { yamlProblem } from "./safe-parse.ts";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { GEMINI_HOST, GOOGLE_ACCOUNT_HOSTS, GOOGLE_SEARCH_HOST, isGoogleAccountHost, isGoogleCookieDomain, isGoogleDomain } from "../policy/google-domains.ts";
import { placeIds } from "../places/shape.ts";
import { parseDuration } from "./duration.ts";
import { FIRST_PROFILE } from "./first.ts";
import { E2E_PORT_MAX, E2E_PORT_MIN, inE2eBand, isTestProfileId } from "../paths.ts";
import type { WindowPlacement } from "../chrome/window.ts";
import { ConfigError, formatPath, type ConfigProblem } from "./errors.ts";
import {
  configSchema,
  type AnonProfileConfig,
  type Breaker,
  type DaemonConfig,
  type GoogleSso,
  type Pacing,
  type ProfileConfig,
  type RawConfig,
  type ConsumersConfig,
  type FrontPageConfig,
  type FrontPageSource,
  type PageConfig,
  type BitsinConfig,
  type BmoretgifConfig,
  type BrowseConfig,
  type SeatsConfig,
  type AskConfig, type HomeConfig,
  type ProgramsConfig,
  type PaymentsConfig,
  type SubsProfileConfig,
} from "./schema.ts";

/** Card G2 step three: the sign-in recipe of the Google search profile alone (src/recipes/google-search-sign-in.ts). */
const GOOGLE_SEARCH_SIGN_IN = "google-search-sign-in";

/** A profile with the defaults already folded in, which is what runtime code wants. */
export type ResolvedProfile = {
  id: string;
  cdp_port: number;
  pacing: Pacing;
  breaker: Breaker;
  google_sso: GoogleSso;
  /** Section 5: `enabled: false` means configured but not launched. */
  enabled: boolean;
  /** M17: may a consuming project name this profile? Default false. */
  reachable_by_consumers: boolean;
  /** M19: may a caller be granted a CDP session on this profile? Default true. */
  grant_sessions: boolean;
  /** Card CS1: the sites (registrable domains, subdomains too) this machine does not open through this profile; absent where none. */
  sites_closed_here?: readonly string[];
  sleep: "auto" | "never";
  /** M21: idle time before the daemon sleeps it. Absent means never. */
  idle_after?: string;
  /** Which challenge handler this profile uses; set per profile or defaulted. */
  on_challenge: string;
  /** Where this profile's window is parked, M13. Undefined means the default. */
  window: WindowPlacement | undefined;
} & (
  | {
      class: "anon";
      domains: readonly string[];
      reset: { every: string; every_ms: number; on_breaker_trip: boolean } | null;
      keepalive: null;
      login_urls: readonly string[];
    }
  | {
      class: "subs";
      /** Section 5: `google` means the sign-in hands off to Google. */
      login: "site" | "google";
      /** M33: the one Google product this profile may use, or absent. */
      google_product?: "gemini" | "search";
      /** Card G2: the `google_product: search` profile that `defaults.google_search_profile` names; absent elsewhere. */
      google_search?: true;
      /** A place added from the page, known by the shape of its entry (src/places/shape.ts). */
      place?: true;
      domains: readonly string[];
      reset: null;
      keepalive: {
        every: string;
        every_ms: number;
        url: string;
        /** Wait for this before judging the page; null on a server-rendered site. */
        wait_for: string | null;
        /** What being signed in looks like; null when nobody has captured it. */
        signed_in_when: string | null;
        /** What being signed OUT looks like, on a site whose public page is otherwise the same (M32). */
        signed_out_when: string | null;
        /** False between configuring a profile and signing into it once. */
        calibrated: boolean;
      } | null;
      /** Section 13: a recipe that re-earns an entitlement on a schedule. */
      refresh: {
        recipe: string;
        margin: string;
        margin_ms: number;
        /** Used when a successful run reports no expiry. */
        fallback_every: string;
        fallback_every_ms: number;
        params: Readonly<Record<string, string>>;
        /** Card JS1b: false: this machine makes no renewal of this pass (see `refreshSchema`). */
        renews_here: boolean;
      } | null;
      /**
       * M20: a recipe that signs this profile back in when its session lapses.
       * Triggered by the `login` challenge, never by the scheduler.
       */
      sign_in: {
        recipe: string;
        params: Readonly<Record<string, string>>;
      } | null;
      /** Secret name to reference; the values are read at run time. */
      secrets: Readonly<Record<string, string>>;
      login_urls: readonly string[];
      /** Card BB1: where the Sign in button goes, when the sign-in is no page of its own. */
      signin_url?: string;
      /**
       * Sites sharing this profile's session, M22. Empty for every profile that
       * signs into one site, which is all of them until a `google` profile
       * exists.
       */
      sites: readonly ResolvedSite[];
      /**
       * The public feeds this profile's publisher offers, M23.
       *
       * `every_ms` is parsed here so that nothing downstream parses a duration
       * twice, the same treatment `keepalive.every` gets. The rest is carried
       * through as written, including `source` — a guessed URL that works today
       * is not a declared one, and that fact must survive into runtime where an
       * owner can be told which kind a quiet row is.
       */
      feeds: readonly ResolvedFeed[];
    }
);

/** One public feed of a subscription profile, M23. */
export type ResolvedFeed = {
  url: string;
  source: "declared" | "guessed";
  every: string;
  every_ms: number;
  /** MEASURED, in hours; absent means nobody has sampled this feed. */
  backlog_window_hours?: number;
  /** A transformation the daemon performs, never a property of the feed. */
  image_query_append?: string;
};

/**
 * One site inside a shared-session profile, M22.
 *
 * Deliberately not a `ResolvedProfile`. A site has no Chrome, no port, no
 * breaker and no sleep verdict, and typing it as a profile would let every
 * place that takes one accept a site and then ask it for a browser. What it
 * shares with a profile is the three questions a keep-alive asks, and those are
 * the same type because they are the same questions.
 */
export interface ResolvedSite {
  id: string;
  /** The profile whose Chrome and whose session this site uses. */
  profile: string;
  domains: readonly string[];
  login_urls: readonly string[];
  keepalive: {
    every: string;
    every_ms: number;
    url: string;
    wait_for: string | null;
    signed_in_when: string | null;
    signed_out_when: string | null;
    calibrated: boolean;
  } | null;
  /**
   * Politeness, which is already per site without anything being added: the
   * per-domain pacer is keyed on registrable domain, so two sites in one
   * profile are paced apart by the domains they use rather than by the Chrome
   * they share. This override is here for a site that needs to be slower than
   * its profile's default, not to make per-site pacing work.
   */
  pacing: Pacing["per_domain"] | null;
}

/**
 * Every domain this profile claims: its own, plus every site's, M22.
 *
 * One question with one answer. A site's domains are claimed by its profile in
 * exactly the sense the profile's own are — the enforcement watch, the
 * resolver, the TLS front, the DNS responder and the fetch guard all ask "who
 * claims this host", and a site whose domains lived in a second list would be a
 * second answer to it. The M19 lesson in `ProfileFacts.enabled` is the same
 * shape: one fact assembled by hand in several places drifts, and the drift
 * shows up as a permission that silently is not there.
 */
/**
 * **The one answer to "what does this profile claim".**
 *
 * Structural rather than typed to `ResolvedProfile` so that the CA's name
 * constraints can ask it too. **There were three implementations of this before
 * M28 asked the question**: this one, an inline union in
 * `tls/ca.ts:permittedDomains`, and — worst — the shell's gate reading
 * `profile.domains` alone, which silently omitted every domain a *site* claims.
 * A gate that does not recognise `myaccount.google.com` as claimed refuses a
 * name the CA vouches for, and nothing would have said so.
 *
 * *A fact assembled in two places drifts, and the drift shows up as a
 * permission that silently is not there* — the M19 lesson, arriving for the
 * third time, at three copies rather than two.
 *
 * **Not filtered by `enabled`, deliberately.** See `claimedDomains`.
 */
export function domainsClaimedBy(profile: {
  domains?: readonly string[];
  sites?: readonly { domains: readonly string[] }[];
}): readonly string[] {
  const sites = (profile.sites ?? []).flatMap((site) => site.domains);
  return sites.length === 0 ? (profile.domains ?? []) : [...(profile.domains ?? []), ...sites];
}

/**
 * The domains this profile claims.
 *
 * **`enabled` is not consulted, and that is a decision rather than an
 * oversight.** A disabled profile still *claims* its domains — claiming is a
 * statement about the configuration, and being enabled is a statement about
 * right now.
 *
 * It matters because the CA's name constraints are built from this. **Filtering
 * on `enabled` would mean enabling a profile later requires a new root and a
 * reinstall on every device the owner owns** — an expensive, manual,
 * remembered step, to buy a certificate that vouches for a handful fewer names
 * on a network of one mini and one tablet.
 *
 * So the certificate is the wide, stable thing and **the gate is where
 * "disabled" is answered — in words, to a reader who typed an address**, which
 * is better than a name that silently is not there.
 */
export function claimedDomains(profile: ResolvedProfile): readonly string[] {
  if (profile.class !== "subs") return profile.domains;
  return domainsClaimedBy(profile);
}

export interface ResolvedConfig {
  version: 1;
  /** Card N1 (contract multi-node §10.1): this daemon's node name, default `mini`; read at start. */
  node: string;
  /** Card TM2: whether the config says its `node:` line. False: the name is `mini` only by default (a machine alone, as before), and the installers and the start's check judge it as a machine that is not the mini. */
  nodeNamed?: boolean;
  /** Card OS1: settings with a new default that the file does not write (`config/left-out.ts`). */
  unwritten?: string[];
  /** The person's computers, this one among them (src/computers/turns.ts); empty where the settings have no such line. */
  computers: string[];
  /** Card NU2: no other computer runs onebrowser with these accounts (`only_computer: true`); absent, not said. */
  only_computer?: true;
  /** The settings say `only_computer: true` and name another computer or a shared record, by these paths: the line doesn't count. */
  onlyComputerIgnored?: string[];
  /** Card N2: `programs` for a program-only start (src/main-programs.ts); null for the whole daemon. */
  role: "programs" | null;
  /** Card L1: the Chrome binary's full path; null (the mini's) is the platform's default. Read when a profile's browser is created. */
  chrome_binary: string | null;
  /** Cards L3a and L3b: true or false as the config says; null (absent, the mini's) lets the daemon decide at start (src/chrome/display.ts). */
  chrome_headless: boolean | null;
  /** One link at the foot of the start page; null for none. */
  footer_link: { text: string; url: string } | null;
  /** Card OS1: the store's daily copy goes here; null, `backups` in the data folder. */
  backup_dir: string | null;
  /** How many go-live copies of the store stay; null, all. */
  release_copies: number | null;
  /** Card P7: the Hyprland workspace for the daemon's own Chrome windows; null leaves them where they open. */
  chrome_workspace: number | string | null;
  /** Card L3b: the daemon's upkeep; `engine_probes` false makes no weekly engine probe. */
  maintenance: { engine_probes: boolean };
  /** Card R1 (contract multi-node §11): one holder per paced identity; off by default, and then nothing runs. */
  holds: { enabled: boolean; identities: string[]; main_google_account_profiles: string[]; prefer: Record<string, string>; peers: string[] | Record<string, string[]>; groups_shared: boolean; jobs_state: boolean };
  /** Card NK1 (contract proposals/node-keys.md): names asked of the peers beside those the other blocks refer to; empty by default. */
  node_keys: { names: string[]; files: string[] };
  /** Card H1 (contract proposals/home-fetch.md §9): the archive.org work; null when the file has no block. */
  home_archive: { quiet: string; primary_hosts: string[]; ocr_page_seconds: number | null; archive_not_before?: string; job: { child: string; heap_mb: number; env: string[]; max_run_minutes: number; claim_timeout_minutes: number } | null } | null;
  daemon: DaemonConfig;
  /** Consuming projects the daemon serves, plan section 14. */
  consumers: ConsumersConfig;
  /** The front page, M30; null when the file has no block. */
  front_page: FrontPageConfig | null;
  /** Further pages beside it, plan 6ad784c; each takes the front page's settings (front-page/pages.ts). */
  pages: readonly PageConfig[];
  /** Tailnet logins that may read without the token, M37; empty grants nothing. */
  readers: readonly string[];
  /** The bitsin open mode, M38; null when the file has no block. */
  bitsin: BitsinConfig | null;
  /** bmoreTGIF, M40; null when the file has no block. */
  bmoretgif: BmoretgifConfig | null;
  /** Agentic browsing through the owner's Chrome (30 October 2026); null when the file has no block. */
  browse: BrowseConfig | null;
  /** Subscription seats (card r1); null when the file has no block. */
  seats: SeatsConfig | null;
  /** Program seats (plan 09565ab); null when the file has no block. */
  programs: ProgramsConfig | null;
  /** Card NU1: the question box; not there when the file has no block. */
  ask?: AskConfig;
  /** Card NU5: the shared page; not there when the file has no block. */
  home?: HomeConfig;
  /** The owner's AI payments (card P2); null when the file has no block. */
  payments: PaymentsConfig | null;
  profiles: ResolvedProfile[];
  /** Card G2: the profile Google searching runs on, `anon` or the one `google_product: search` profile. */
  google_search_profile: string;
  /** The document as written, for the dashboard's read-only config panel. */
  raw: RawConfig;
}

/**
 * Card NU2: what in the settings says there is another computer, by its paths. A first settings file carries `only_computer: true`, so a second computer's does too; from the moment one
 * of them names the other or a record they share, the line doesn't count there and the holds decide, or both would do the unshared work.
 */
function namesAnother(config: RawConfig): string[] {
  const peers = Object.entries(config.programs?.surfaces ?? {}).filter(([, settings]) => Object.keys(settings?.parallel_peers ?? {}).length > 0);
  return [
    ...(["enabled", "groups_shared", "jobs_state"] as const).filter((key) => config.holds[key]).map((key) => `holds.${key}`),
    ...(peerNodes(config.holds.peers).length > 0 ? ["holds.peers"] : []),
    ...(["names", "files"] as const).filter((key) => config.node_keys[key].length > 0).map((key) => `node_keys.${key}`),
    ...(config.role === "programs" ? ["role"] : []),
    // The first in the list does the work that is done once for all of them.
    ...(config.computers && config.computers[0] !== config.node ? ["computers"] : []),
    ...peers.map(([surface]) => `programs.surfaces.${surface}.parallel_peers`),
  ];
}

/**
 * Cross-field rules from onebrowser-plan.md section 5. The zod schema cannot
 * express these because they span profiles.
 */
function checkRules(config: RawConfig): ConfigProblem[] {
  const problems: ConfigProblem[] = [];

  // Card TM1: a daemon that shares anything with another machine says which one it is. Without the line it would write the mini's documents and run the mini's work.
  if (config.node === undefined && (config.holds.enabled || config.seats?.bridge)) {
    problems.push({ path: "node", message: `the line \`node: <this machine's name>\` is missing: with ${config.holds.enabled ? "holds.enabled" : "seats.bridge"} on, this machine works beside others and must say which one it is (the Mac mini is \`node: mini\`)` });
  }

  if (config.computers) {
    if (config.node === undefined || !config.computers.includes(config.node)) problems.push({ path: "computers", message: "this computer's own name, the line `node`, must be in the list" });
    // The document the turns are divided in lies there; without it this computer would run none for ever.
    if (!config.home?.page) problems.push({ path: "computers", message: "needs home.page: your computers divide their turns through your shared page" });
    if (config.role === "programs") problems.push({ path: "computers", message: "a computer with role: programs has no place on the shared page; write its shares by hand (parallel_peers)" });
  }

  // Card R1d: a node's identities listed in `holds.peers` as a map must be ones this node governs, or the entry would never match anything.
  if (!Array.isArray(config.holds.peers)) {
    for (const [node, identities] of Object.entries(config.holds.peers)) {
      for (const identity of identities) {
        if (!config.holds.identities.includes(identity)) problems.push({ path: `holds.peers.${node}`, message: `${identity} is not in holds.identities` });
      }
    }
  }

  // Card P3: naming a main-Google-account profile for a second node means nothing without a hold that says where it lives.
  for (const id of config.holds.main_google_account_profiles) {
    if (!config.holds.identities.includes(id) || config.holds.prefer[id] === undefined) {
      problems.push({ path: "holds.main_google_account_profiles", message: `${id} must also be in holds.identities and holds.prefer` });
    }
  }

  // Card G2: the group rows are on bloomwinnow's Firestore, through the bridge's pairing; with no bridge there is nothing to read them from.
  if (config.holds.groups_shared && !config.seats?.bridge) problems.push({ path: "holds.groups_shared", message: "needs seats.bridge: a placement group's rows are kept in the cloud store the bridge is paired with, and a node with no bridge could not read them" });

  // Card J1d: the job states are on bloomwinnow's Firestore, through the bridge's pairing.
  if (config.holds.jobs_state && !config.seats?.bridge) problems.push({ path: "holds.jobs_state", message: "needs seats.bridge: a job's control state is kept in the cloud store the bridge is paired with, and a node with no bridge could not read or write it" });

  // Card H1: `home_job` listed where the daemon cannot run it would answer not_found for ever; say so at load.
  if (config.consumers["googlong"]?.routes?.includes("home_job") && !config.home_archive?.job) {
    problems.push({ path: "consumers.googlong.routes", message: 'home_job is listed but home_archive.job is not configured: there is no worker build to run' });
  }

  const anonIndexes = config.profiles
    .map((p, i) => (p.class === "anon" ? i : -1))
    .filter((i) => i >= 0);

  if (config.role === "programs") {
    // Card N2: a program-only start runs no browser, so no profile is needed and none may claim a role it cannot play.
    if (config.profiles.length > 0) problems.push({ path: "profiles", message: "role: programs runs no browser; leave profiles out" });
    // `mini` is the mini's own name (and its per-node documents); a second node under it would overwrite them.
    if (config.node === undefined ? !config.seats?.bridge : config.node === "mini") problems.push({ path: "node", message: "role: programs needs its own node name; `mini` is the whole daemon's" });
    if (!config.programs?.enabled) problems.push({ path: "programs", message: "role: programs needs programs.enabled: true" });
    if (!config.seats?.bridge) problems.push({ path: "seats.bridge", message: "role: programs needs seats.bridge (it is published through the bridge)" });
    for (const [name, present] of [["front_page", config.front_page], ["bmoretgif", config.bmoretgif], ["bitsin", config.bitsin], ["browse", config.browse]] as const) {
      if (present) problems.push({ path: name, message: `role: programs does not run ${name}; leave it out` });
    }
    // Only `program_limits` of payments means anything here (the plan windows, read from the store and the program); the rest is the mini's.
    for (const key of ["publish", "pages", "seal", "spend"] as const) {
      if (key === "pages" ? pagesOn(config.payments?.pages) : config.payments?.[key]) problems.push({ path: `payments.${key}`, message: `role: programs does not run payments.${key}; leave it off` });
    }
    if (config.payments && (config.payments.subscriptions.length > 0 || config.payments.seal_only)) problems.push({ path: "payments", message: "role: programs keeps no subscriptions or sealed keys; only payments.program_limits applies" });
    if (config.pages.length > 0) problems.push({ path: "pages", message: "role: programs does not run pages; leave them out" });
    if (Object.keys(config.consumers).length > 0) problems.push({ path: "consumers", message: "role: programs serves no consumers; leave them out" });
    if (config.programs?.surfaces.hermes?.enabled) {
      problems.push({ path: "programs.surfaces.hermes", message: "hermes runs only on plan credit, whose verdict a program-only node does not read; leave hermes off with role: programs" });
    }
    return problems;
  }
  // As the schema's own min(1) answered before role existed: this alone, nothing after it.
  if (config.profiles.length === 0) return [{ path: "profiles", message: "at least one profile is required" }];

  if (anonIndexes.length === 0) {
    problems.push({
      path: "profiles",
      message: "exactly one profile of class anon is required, found none",
    });
  } else if (anonIndexes.length > 1) {
    problems.push({
      path: "profiles",
      message: `exactly one profile of class anon is allowed, found ${anonIndexes.length} (${anonIndexes
        .map((i) => config.profiles[i]!.id)
        .join(", ")})`,
    });
  }

  // Card v3: a queue's profile list names profiles of this config, said at load and on every reload.
  const profileIds = new Set(config.profiles.map((p) => p.id));
  for (const [name, settings] of Object.entries(config.consumers ?? {})) {
    (settings.profiles ?? []).forEach((id, index) => {
      if (!profileIds.has(id)) {
        problems.push({ path: `consumers.${name}.profiles[${index}]`, message: `"${id}" is no profile of this config` });
      }
    });
  }

  const seenIds = new Map<string, number>();
  const seenPorts = new Map<number, number>();
  const seenDomains = new Map<string, { profile: string; index: number }>();

  config.profiles.forEach((profile, index) => {
    const firstId = seenIds.get(profile.id);
    if (firstId !== undefined) {
      problems.push({
        path: `profiles[${index}].id`,
        message: `duplicate profile id "${profile.id}", already used by profiles[${firstId}]`,
      });
    } else {
      seenIds.set(profile.id, index);
    }

    const firstPort = seenPorts.get(profile.cdp_port);
    if (firstPort !== undefined) {
      problems.push({
        path: `profiles[${index}].cdp_port`,
        message: `cdp_port ${profile.cdp_port} is already used by profile "${config.profiles[firstPort]!.id}"`,
      });
    } else {
      seenPorts.set(profile.cdp_port, index);
    }

    if (inE2eBand(profile.cdp_port) && !isTestProfileId(profile.id)) {
      problems.push({
        path: `profiles[${index}].cdp_port`,
        message: `cdp_port ${profile.cdp_port} is in the e2e band ${E2E_PORT_MIN}-${E2E_PORT_MAX}, which only a test profile (an id starting "e2e") may take`,
      });
    }

    if (profile.cdp_port === config.daemon.port) {
      problems.push({
        path: `profiles[${index}].cdp_port`,
        message: `cdp_port ${profile.cdp_port} collides with daemon.port`,
      });
    }

    if (profile.class !== "subs") return;

    /**
     * A profile that holds a Google session gives a consumer pages, never the
     * browser, M22 as narrowed on 3 October 2026.
     *
     * M22's first rule was blanket: a `login: google` profile was never
     * `reachable_by_consumers`. The owner withdrew it — one profile per site
     * whoever asks, and sites signed in through their Google account usable by
     * node2bio — so it is replaced by the two narrower rails that keep what it
     * protected. This is the first: such a profile may be reachable only with
     * `grant_sessions: false`. A fetch reads one named page under the rules; a
     * CDP session is the whole browser, signed in to the owner's primary
     * identity. The second rail is in the fetch route: a consumer fetch never
     * lands on a Google sign-in or account host, on any profile
     * (`fetch-page.ts`, `refusedGoogleHost`).
     */
    if (
      (profile as SubsProfileConfig).login === "google" &&
      (profile as SubsProfileConfig).reachable_by_consumers &&
      (profile as SubsProfileConfig).grant_sessions !== false
    ) {
      problems.push({
        path: `profiles[${index}].grant_sessions`,
        message:
          `"${profile.id}" signs in with Google and is reachable by consumers, so it must also say ` +
          "grant_sessions: false. A consumer fetch reads one named page; a CDP session is the whole " +
          "browser, signed in to the owner's primary identity.",
      });
    }

    /**
     * A `login: google` profile is authenticated by its Google session, so
     * wiping Google cookies when the live view closes does not tidy up after a
     * takeover — it signs the profile out of the thing that keeps it working.
     * The two settings mean opposite things on the same profile.
     */
    const subsProfile = profile as SubsProfileConfig;
    const clears =
      subsProfile.google_sso?.clear_session_after_takeover ??
      config.defaults.google_sso.clear_session_after_takeover;
    if (subsProfile.login === "google" && clears) {
      problems.push({
        path: `profiles[${index}].google_sso.clear_session_after_takeover`,
        message:
          `"${profile.id}" signs in with Google, so clearing its Google session after a ` +
          "takeover would sign it out of what authenticates it. Set it false on this profile, " +
          'or set login: site.',
      });
    }

    /**
     * Card CS1: a pass whose own site is closed here must say it is not renewed here. Without `refresh.renews_here: false` its renewal would start on this machine, use up
     * the library's code, and only then be stopped by the navigation watch. The line is new, so no config of today is affected.
     */
    const closedHere = (profile as { sites_closed_here?: readonly string[] }).sites_closed_here;
    const refresh = (profile as { refresh?: { renews_here?: boolean } }).refresh;
    if (closedHere && closedHere.length > 0 && refresh && refresh.renews_here !== false) {
      const closedClaim = domainsClaimedBy(profile as { domains?: readonly string[]; sites?: readonly { domains: readonly string[] }[] }).find(
        (claim) => closedHereDomain(closedHere, `https://${claim.replace(/^\*\./, "")}/`) !== null,
      );
      if (closedClaim !== undefined) {
        problems.push({
          path: `profiles[${index}].refresh.renews_here`,
          message:
            `"${profile.id}" renews a pass, and claims ${closedClaim}, which sites_closed_here closes on this machine: its renewal would start here, use up the library's code, and be stopped only after. ` +
            "Set refresh.renews_here: false on this profile (the other machine's config renews it), or take the site out of sites_closed_here.",
        });
      }
    }

    /**
     * Gemini, the one Google product a profile may use as the owner, M33.
     *
     * Accepted only in the one shape the owner ruled: that host alone, a
     * profile signed in through Google, and nothing a consumer can reach. Each
     * condition is checked here, at load, so an exception that drifted would
     * fail to load rather than quietly widen.
     */
    const geminiProfile = (profile as SubsProfileConfig).google_product === "gemini";
    if (geminiProfile) {
      const at = `profiles[${index}]`;
      if (profile.domains.length !== 1 || profile.domains[0] !== GEMINI_HOST) {
        problems.push({
          path: `${at}.domains`,
          message: `a google_product: gemini profile claims ${GEMINI_HOST} and nothing else`,
        });
      }
      if ((profile as SubsProfileConfig).login !== "google") {
        problems.push({ path: `${at}.login`, message: "a google_product: gemini profile signs in with Google: login: google" });
      }
      if ((profile as SubsProfileConfig).reachable_by_consumers) {
        problems.push({
          path: `${at}.reachable_by_consumers`,
          message: "a google_product: gemini profile is the owner's alone; no consumer reaches it",
        });
      }
      if (((profile as SubsProfileConfig).sites ?? []).length > 0) {
        problems.push({ path: `${at}.sites`, message: "a google_product: gemini profile has no other sites" });
      }
    }

    /**
     * Card G2: Google's results host for the Google recipes, on a separate account of the owner's, in the one
     * shape ruled, as gemini's: that host alone, signed in through Google, no sites, nothing a consumer reaches.
     */
    const searchProfile = (profile as SubsProfileConfig).google_product === "search";
    if (searchProfile) {
      const at = `profiles[${index}]`;
      if (profile.domains.length !== 1 || profile.domains[0] !== GOOGLE_SEARCH_HOST) {
        problems.push({ path: `${at}.domains`, message: `a google_product: search profile claims ${GOOGLE_SEARCH_HOST} and nothing else` });
      }
      if ((profile as SubsProfileConfig).login !== "google") {
        problems.push({ path: `${at}.login`, message: "a google_product: search profile signs in with Google: login: google" });
      }
      if ((profile as SubsProfileConfig).reachable_by_consumers) {
        problems.push({ path: `${at}.reachable_by_consumers`, message: "a google_product: search profile serves the Google recipes alone; no consumer names it" });
      }
      // Card G2e (rv19, low): it reads no feeds; its one job is the Google recipes.
      if (((profile as SubsProfileConfig).feeds ?? []).length > 0) {
        problems.push({ path: `${at}.feeds`, message: "a google_product: search profile reads no feeds" });
      }
      // Card G2d: no CDP session on it; a session is full control of a browser signed in to Google.
      if ((profile as SubsProfileConfig).grant_sessions !== false) {
        problems.push({ path: `${at}.grant_sessions`, message: "a google_product: search profile grants no sessions: grant_sessions: false" });
      }
      // Card G2b (c): it signs in through Google's own sign-in hosts, which only google_sso opens.
      if (((profile as SubsProfileConfig).google_sso?.enabled ?? config.defaults.google_sso.enabled) === false) {
        problems.push({ path: `${at}.google_sso.enabled`, message: "a google_product: search profile signs in on Google's sign-in hosts, so google_sso stays enabled" });
      }
      if (((profile as SubsProfileConfig).sites ?? []).length > 0) {
        problems.push({ path: `${at}.sites`, message: "a google_product: search profile has no other sites" });
      }
      if ((profile as SubsProfileConfig).refresh) {
        problems.push({ path: `${at}.refresh`, message: "a google_product: search profile has no refresh recipe; its one recipe is its sign-in" });
      }
      const recipe = (profile as SubsProfileConfig).sign_in?.recipe;
      if (recipe !== undefined && recipe !== GOOGLE_SEARCH_SIGN_IN) {
        problems.push({ path: `${at}.sign_in.recipe`, message: `a google_product: search profile signs in only by ${GOOGLE_SEARCH_SIGN_IN}, or by hand` });
      }
    }
    // Card G2 step three: the Google search profile's sign-in types that account's credentials on Google's own sign-in
    // host; no other profile may name it.
    if (!searchProfile && profile.class === "subs" && (profile as SubsProfileConfig).sign_in?.recipe === GOOGLE_SEARCH_SIGN_IN) {
      problems.push({ path: `profiles[${index}].sign_in.recipe`, message: `${GOOGLE_SEARCH_SIGN_IN} signs in the google_product: search profile alone` });
    }

    profile.domains.forEach((domain, d) => {
      // The M33 and G2 exceptions above, checked there; the rules below are for every other Google host.
      if ((geminiProfile && domain === GEMINI_HOST) || (searchProfile && domain === GOOGLE_SEARCH_HOST)) {
        const first = seenDomains.get(domain);
        if (first) {
          problems.push({ path: `profiles[${index}].domains[${d}]`, message: `"${domain}" is already claimed by profile "${first.profile}"` });
        } else {
          seenDomains.set(domain, { profile: profile.id, index });
        }
        return;
      }
      /**
       * A `login: google` profile may claim its own account page, M22.
       *
       * Amendment to the plan's "only anon serves Google", recorded by the
       * manager. That rule exists so Google's consumer surfaces — search and
       * YouTube above all — are only ever reached by a browser signed in to
       * nothing. A `login: google` profile is a browser signed in to Google by
       * definition, and the reason does not reach its own account page.
       *
       * Narrowed twice. An **allowlist** of account hosts, not a pattern, so
       * `accounts.google.com` stays anon's — it is a host a profile passes
       * through during SSO, not one it sits on. And a consumer fetch never lands
       * on either kind of host, whatever profile it runs on (see the rule above,
       * and `refusedGoogleHost` in the fetch route).
       */
      const accountPage = subsProfile.login === "google" && isGoogleAccountHost(domain);
      if (isGoogleDomain(domain) && !accountPage) {
        problems.push({
          path: `profiles[${index}].domains[${d}]`,
          message: `"${domain}" is a Google domain; only the anon profile may serve Google. A subs profile reaches Google auth hosts through defaults.google_sso, never through domains.`,
        });
      } else if (isGoogleCookieDomain(domain) && !accountPage) {
        /**
         * A Google *host* that is not a registrable Google domain.
         *
         * `isGoogleDomain` matches registrable domains, which is what a
         * `domains:` entry usually is — so `google.com` was caught and
         * `myaccount.google.com` was not, on any profile. That was harmless
         * while every Google host resolved to `anon` regardless: the entry was
         * dead config. It stopped being harmless the moment an account host
         * could route to its claimant, so both the branch above and this one
         * exist, and the message says which rule applies.
         */
        problems.push({
          path: `profiles[${index}].domains[${d}]`,
          message:
            subsProfile.login === "google"
              ? `"${domain}" is a Google host, and a login: google profile may claim only its own ` +
                `account page (${GOOGLE_ACCOUNT_HOSTS.join(", ")}). Every other Google host is ` +
                "the anon profile's, including the auth hosts, which this profile passes through " +
                "rather than sits on."
              : `"${domain}" is a Google host; only the anon profile may serve Google, and only a ` +
                "login: google profile may claim its own account page.",
        });
      }
      const first = seenDomains.get(domain);
      if (first) {
        problems.push({
          path: `profiles[${index}].domains[${d}]`,
          message: `"${domain}" is already claimed by profile "${first.profile}"`,
        });
      } else {
        seenDomains.set(domain, { profile: profile.id, index });
      }
    });

    /**
     * And every site's domains, in the same map, M22.
     *
     * A site's domains are claimed by its profile exactly as the profile's own
     * are — the resolver asks one question, "who claims this domain", and a
     * site that lived in a second map would be a second answer to it. Two sites
     * inside one profile may not claim the same registrable domain either, for
     * the reason the profile-level rule exists: a domain that two things claim
     * is a domain whose keep-alive, marker and attention rows are decided by
     * whichever one the code happens to look at first.
     */
    const sites = (profile as SubsProfileConfig).sites ?? [];
    const seenSiteIds = new Map<string, number>();
    sites.forEach((site, siteIndex) => {
      const firstSite = seenSiteIds.get(site.id);
      if (firstSite !== undefined) {
        problems.push({
          path: `profiles[${index}].sites[${siteIndex}].id`,
          message: `duplicate site id "${site.id}" in profile "${profile.id}"`,
        });
      } else {
        seenSiteIds.set(site.id, siteIndex);
      }

      if (site.id === profile.id) {
        problems.push({
          path: `profiles[${index}].sites[${siteIndex}].id`,
          message:
            `site "${site.id}" has the same id as its profile, and every event, card row and ` +
            "attention line would then be ambiguous about which it names",
        });
      }

      site.domains.forEach((domain, d) => {
        const where = `profiles[${index}].sites[${siteIndex}].domains[${d}]`;
        if (isGoogleDomain(domain)) {
          problems.push({
            path: where,
            message:
              `"${domain}" is a Google domain; a site reaches Google auth hosts through ` +
              "defaults.google_sso, never by claiming one",
          });
          return;
        }
        const first = seenDomains.get(domain);
        if (first) {
          problems.push({
            path: where,
            message:
              first.profile === profile.id
                ? `"${domain}" is already claimed elsewhere in profile "${profile.id}"`
                : `"${domain}" is already claimed by profile "${first.profile}"`,
          });
        } else {
          seenDomains.set(domain, { profile: profile.id, index });
        }
      });
    });
  });

  problems.push(...frontPageProblems(config));
  // M40: what bmoreTGIF's sources ask of the profiles (worker two's rules).
  if (config.bmoretgif) {
    problems.push(
      ...bmoretgifSourceProblems(config.bmoretgif.sources, config.profiles).map((message) => ({ path: "bmoretgif.sources", message })),
    );
  }
  /**
   * Card G2: at most one `google_product: search` profile, and the defaults line names `anon`'s profile or that one;
   * any other value would leave the Google recipes on a profile the rules never shaped.
   */
  const searchProfiles = config.profiles.filter((p) => p.class === "subs" && (p as SubsProfileConfig).google_product === "search");
  if (searchProfiles.length > 1) {
    problems.push({ path: "profiles", message: `at most one google_product: search profile, found ${searchProfiles.length} (${searchProfiles.map((p) => p.id).join(", ")})` });
  }
  const named = config.defaults.google_search_profile;
  const anonId = config.profiles.find((p) => p.class === "anon")?.id;
  if (named !== undefined && named !== anonId && !searchProfiles.some((p) => p.id === named)) {
    problems.push({ path: "defaults.google_search_profile", message: `"${named}" is neither the anon profile nor a google_product: search profile` });
  }
  return problems;
}

/**
 * The front page's cross-field rules, M30: each source reads its publication
 * as a subscription profile that claims it, or as anon (M32), ids are unique, and the model's
 * key is a reference to `.env`, never a literal in this file. The further pages
 * (plan 6ad784c) take the front page's settings, so they need its block; their
 * ids and paths are unique, and a source id is unique across every page, since
 * the store keeps a source's runs and index by its id alone.
 */
function frontPageProblems(config: RawConfig): ConfigProblem[] {
  const block = config.front_page;
  const pages = config.pages ?? [];
  if (!block) {
    return pages.length > 0 ? [{ path: "pages", message: "a page takes its model, key and schedule from front_page, and there is no front_page block" }] : [];
  }
  const problems: ConfigProblem[] = [];
  if (block.api_key?.startsWith("value:")) {
    problems.push({
      path: "front_page.api_key",
      message: "the model's key is a secret, so it may not be written as value:<literal>. Put it in .env and refer to it as env:<NAME>.",
    });
  }
  if (block.publish?.key_file.startsWith("value:")) {
    problems.push({
      path: "front_page.publish.key_file",
      message: "the mirror's key file is named through .env, so it may not be written as value:<literal>. Put its path in .env and refer to it as env:<NAME>.",
    });
  }
  const seen = new Map<string, string>();
  problems.push(...sourceProblems(config, block.sources, "front_page.sources", "the front page", seen));
  const ids = new Set<string>();
  const paths = new Set<string>(["/frontpage"]);
  pages.forEach((page, index) => {
    const at = `pages.${index}`;
    if (ids.has(page.id)) problems.push({ path: `${at}.id`, message: `"${page.id}" is listed twice` });
    ids.add(page.id);
    if (paths.has(page.path)) {
      problems.push({ path: `${at}.path`, message: page.path === "/frontpage" ? "/frontpage is the front page's" : `${page.path} is another page's` });
    }
    paths.add(page.path);
    // The hosted page's id is its path's (plan 6ad784c): /localnews is localnews.
    if (page.path !== `/${page.id}`) problems.push({ path: `${at}.path`, message: `page ${page.id} is served at /${page.id}, so its path is /${page.id}` });
    problems.push(...sourceProblems(config, page.sources, `${at}.sources`, `page ${page.id}`, seen));
  });
  return problems;
}

/** One page's sources: ids unique across every page (`seen`, id to page), each profile known and the url its. */
function sourceProblems(config: RawConfig, sources: readonly FrontPageSource[], path: string, page: string, seen: Map<string, string>): ConfigProblem[] {
  const problems: ConfigProblem[] = [];
  sources.forEach((source, index) => {
    const at = `${path}.${index}`;
    const before = seen.get(source.id);
    if (before !== undefined) problems.push({ path: `${at}.id`, message: before === page ? `"${source.id}" is listed twice` : `"${source.id}" is already a source of ${before}` });
    else seen.set(source.id, page);
    const profile = config.profiles.find((p) => p.id === source.profile);
    if (!profile) {
      problems.push({ path: `${at}.profile`, message: `there is no profile "${source.profile}"` });
      return;
    }
    // Card G2b (a): the Google search profile serves the Google recipes alone; no front-page source reads on it.
    if (profile.class === "subs" && (profile as SubsProfileConfig).google_product === "search") {
      problems.push({ path: `${at}.profile`, message: `"${source.profile}" is the Google search profile, which serves the Google recipes alone; no front-page source reads on it` });
      return;
    }
    if (source.read === "latest-pdf" && (source.also?.length || source.links || source.google_surface)) {
      problems.push({ path: `${at}.read`, message: "a latest-pdf source reads one landing page for its newest PDF: no also, links or google_surface" });
    }
    /**
     * M32: the owner's YouTube home page, the one Google consumer surface a
     * signed-in profile may open, and only here: on a front-page source whose
     * profile signs in through Google, at YouTube's home page and nothing else.
     * youtube.com stays out of the profile's domains, so no other path reaches
     * it; the reader's single tab is let through by the flag (fetch-page.ts).
     */
    if (source.google_surface) {
      let home = false;
      try {
        const url = new URL(source.url);
        home = url.protocol === "https:" && url.hostname === "www.youtube.com" && url.pathname === "/" && !url.search;
      } catch {
        home = false;
      }
      if (profile.class !== "subs" || (profile as SubsProfileConfig).login !== "google") {
        problems.push({
          path: `${at}.google_surface`,
          message:
            `Google's consumer surfaces are reached only by anon, signed in to nothing; the one exception is the front page reading YouTube's home page ` +
            `on a profile with login: google, and "${source.profile}" is not one`,
        });
      } else if (!home) {
        problems.push({ path: `${at}.url`, message: "a google_surface source reads https://www.youtube.com/ and nothing else" });
      } else if (source.also?.length || source.links) {
        problems.push({ path: `${at}.google_surface`, message: "a google_surface source reads one page, its own way: no also, no links" });
      }
      return;
    }
    // M32: a page with no sign-in is read signed in to nothing, on anon, which claims no domains.
    if (profile.class === "anon") return;
    // The profile's own domains and its sites' (M32: New Scientist is a site of the google profile).
    const domains = domainsClaimedBy(profile as SubsProfileConfig);
    [source.url, ...(source.also ?? [])].forEach((url, i) => {
      let host = "";
      try {
        host = new URL(url).hostname.toLowerCase();
      } catch {
        return;
      }
      if (!domains.some((domain) => host === domain.toLowerCase() || host.endsWith(`.${domain.toLowerCase()}`))) {
        problems.push({ path: i === 0 ? `${at}.url` : `${at}.also.${i - 1}`, message: `${host} is not one of ${source.profile}'s domains (${domains.join(", ") || "none"})` });
      }
    });
  });
  return problems;
}

function resolveProfile(
  profile: ProfileConfig,
  config: RawConfig,
): ResolvedProfile {
  // Overrides are partial and merge over defaults, so a profile that names one
  // field keeps the defaults for the rest.
  /**
   * `per_domain` merges one level deeper than the rest: a profile that names
   * only `max_per_day` inside it keeps the default gap and hourly cap, rather
   * than losing them to a half-filled object.
   */
  const pacing: Pacing = {
    ...config.defaults.pacing,
    ...definedOnly(profile.pacing),
    per_domain: {
      ...config.defaults.pacing.per_domain,
      ...definedOnly(profile.pacing?.per_domain),
    },
    /**
     * `fetch` merges the same way but stays absent when neither level names it,
     * because absent means "the route's own cadence" and an empty object would
     * mean the same thing in a shape that has to be checked for.
     */
    ...(() => {
      const merged = {
        ...definedOnly(config.defaults.pacing.fetch ?? {}),
        ...definedOnly(profile.pacing?.fetch ?? {}),
      };
      return Object.keys(merged).length > 0 ? { fetch: merged } : {};
    })(),
  };
  const breaker: Breaker = { ...config.defaults.breaker, ...definedOnly(profile.breaker) };
  const common = {
    id: profile.id,
    cdp_port: profile.cdp_port,
    pacing,
    breaker,
    google_sso: config.defaults.google_sso,
    enabled: profile.enabled,
    reachable_by_consumers: profile.reachable_by_consumers,
    grant_sessions: profile.grant_sessions,
    ...(profile.sites_closed_here && profile.sites_closed_here.length > 0 ? { sites_closed_here: profile.sites_closed_here } : {}),
    sleep: profile.sleep,
    ...(profile.idle_after === undefined ? {} : { idle_after: profile.idle_after }),
    on_challenge: profile.on_challenge ?? config.defaults.on_challenge,
    window: profile.window,
    login_urls: [] as readonly string[],
  };

  if (profile.class === "anon") {
    const anon = profile as AnonProfileConfig;
    return {
      ...common,
      class: "anon",
      domains: [],
      keepalive: null,
      reset: anon.reset
        ? {
            every: anon.reset.every,
            every_ms: parseDuration(anon.reset.every),
            on_breaker_trip: anon.reset.on_breaker_trip,
          }
        : null,
    };
  }

  const subs = profile as SubsProfileConfig;
  return {
    ...common,
    class: "subs",
    login: subs.login,
    ...(subs.google_product ? { google_product: subs.google_product } : {}),
    // Card G2: the search profile the defaults line names serves Google's results; no other profile reaches them.
    ...(subs.google_product === "search" && config.defaults.google_search_profile === profile.id ? { google_search: true as const } : {}),
    refresh: subs.refresh
      ? {
          recipe: subs.refresh.recipe,
          margin: subs.refresh.margin,
          margin_ms: parseDuration(subs.refresh.margin),
          fallback_every: subs.refresh.fallback_every,
          fallback_every_ms: parseDuration(subs.refresh.fallback_every),
          params: subs.refresh.params,
          renews_here: subs.refresh.renews_here,
        }
      : null,
    sign_in: subs.sign_in ? { recipe: subs.sign_in.recipe, params: subs.sign_in.params } : null,
    secrets: subs.secrets ?? {},
    google_sso: { ...config.defaults.google_sso, ...definedOnly(subs.google_sso) },
    domains: subs.domains,
    feeds: (subs.feeds ?? []).map((feed) => ({
      url: feed.url,
      source: feed.source,
      every: feed.every,
      every_ms: parseDuration(feed.every),
      ...(feed.backlog_window_hours === undefined
        ? {}
        : { backlog_window_hours: feed.backlog_window_hours }),
      ...(feed.image_query_append === undefined
        ? {}
        : { image_query_append: feed.image_query_append }),
    })),
    login_urls: subs.login_urls ?? [],
    ...(subs.signin_url === undefined ? {} : { signin_url: subs.signin_url }),
    reset: null,
    keepalive: subs.keepalive
      ? {
          every: subs.keepalive.every,
          every_ms: parseDuration(subs.keepalive.every),
          url: subs.keepalive.url,
          wait_for: subs.keepalive.wait_for ?? null,
          signed_in_when: subs.keepalive.signed_in_when ?? null,
          signed_out_when: subs.keepalive.signed_out_when ?? null,
          calibrated: subs.keepalive.calibrated,
        }
      : null,
    /**
     * The sites this profile's session covers, M22. Empty rather than absent,
     * so every reader can iterate without asking whether there are any.
     */
    sites: (subs.sites ?? []).map((site) => ({
      id: site.id,
      profile: subs.id,
      domains: site.domains,
      login_urls: site.login_urls ?? [],
      keepalive: site.keepalive
        ? {
            every: site.keepalive.every,
            every_ms: parseDuration(site.keepalive.every),
            url: site.keepalive.url,
            wait_for: site.keepalive.wait_for ?? null,
            signed_in_when: site.keepalive.signed_in_when ?? null,
            signed_out_when: site.keepalive.signed_out_when ?? null,
            calibrated: site.keepalive.calibrated,
          }
        : null,
      // Merged over the profile's own per-domain numbers, which are themselves
      // merged over the defaults — so a site that names one field keeps the
      // rest rather than losing them to a half-filled object.
      pacing: site.pacing
        ? { ...pacing.per_domain, ...definedOnly(site.pacing) }
        : null,
    })),
  };
}

/**
 * Drop keys whose value is undefined, so that spreading an override never
 * replaces a default with undefined.
 */
function definedOnly<T extends object>(override: T | undefined): Partial<T> {
  if (!override) return {};
  return Object.fromEntries(
    Object.entries(override).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}

/** Parse and validate YAML text. Throws ConfigError with every problem found. */
export function parseConfig(text: string, file?: string): ResolvedConfig {
  let document: unknown;
  try {
    // Card YM1: `logLevel: "error"` keeps the library's warnings (a frame of the file) from process.emitWarning; a failure says its code and place, never the text of the file.
    document = parseYaml(text, { logLevel: "error" });
  } catch (error) {
    throw new ConfigError([{ path: "", message: yamlProblem(error) }], file);
  }

  if (document === null || document === undefined) {
    throw new ConfigError([{ path: "", message: "the file is empty" }], file);
  }

  // Card NU1: no `profiles:` line at all is a computer that has only the first one, off. `profiles: []` is somebody's own words and is answered as before.
  if (typeof document === "object" && !Array.isArray(document) && !Object.hasOwn(document, "profiles") && (document as { role?: unknown }).role === undefined) {
    document = { ...document, profiles: [{ ...FIRST_PROFILE }] };
  }

  const result = configSchema.safeParse(document);
  if (!result.success) {
    throw new ConfigError(
      result.error.issues.map((issue: z.core.$ZodIssue) => ({
        path: formatPath(issue.path),
        message: issue.message,
      })),
      file,
    );
  }

  const problems = checkRules(result.data);
  if (problems.length > 0) throw new ConfigError(problems, file);
  const another = namesAnother(result.data);
  // From the file's own words, before anything is filled in.
  const places = placeIds(document);

  return {
    version: result.data.version,
    daemon: { ...result.data.daemon, dashboard_url: result.data.daemon.dashboard_url ?? ownDashboard(result.data.daemon) },
    consumers: result.data.consumers,
    front_page: result.data.front_page ? { ...result.data.front_page, sources: closedSources(result.data.front_page.sources, result.data.profiles) } : null,
    pages: result.data.pages.map((page) => ({ ...page, sources: closedSources(page.sources, result.data.profiles) })),
    readers: result.data.readers,
    bitsin: result.data.bitsin ?? null,
    bmoretgif: result.data.bmoretgif ?? null,
    browse: result.data.browse ?? null,
    node: result.data.node ?? "mini",
    nodeNamed: result.data.node !== undefined,
    computers: [...(result.data.computers ?? [])],
    unwritten: unwritten(document),
    ...(!result.data.only_computer ? {} : another.length === 0 ? { only_computer: true as const } : { onlyComputerIgnored: another }),
    role: result.data.role ?? null,
    chrome_binary: result.data.chrome_binary ?? null,
    chrome_headless: result.data.chrome_headless ?? null,
    footer_link: result.data.footer_link ? { ...result.data.footer_link } : null,
    backup_dir: result.data.backup_dir ?? null,
    release_copies: result.data.release_copies ?? null,
    chrome_workspace: result.data.chrome_workspace ?? null,
    maintenance: { engine_probes: result.data.maintenance.engine_probes },
    holds: { enabled: result.data.holds.enabled, groups_shared: result.data.holds.groups_shared, jobs_state: result.data.holds.jobs_state, identities: [...result.data.holds.identities], main_google_account_profiles: [...result.data.holds.main_google_account_profiles], prefer: { ...result.data.holds.prefer }, peers: Array.isArray(result.data.holds.peers) ? (result.data.holds.peers.length === 0 && result.data.computers && result.data.seats?.bridge ? Object.fromEntries(result.data.computers.filter((name) => name !== result.data.node).map((name) => [name, []])) : [...result.data.holds.peers]) : Object.fromEntries(Object.entries(result.data.holds.peers).map(([node, ids]) => [node, [...ids]])) },
    node_keys: { names: [...result.data.node_keys.names], files: [...result.data.node_keys.files] },
    home_archive: result.data.home_archive ? { quiet: result.data.home_archive.quiet, primary_hosts: [...result.data.home_archive.primary_hosts], ocr_page_seconds: result.data.home_archive.ocr_page_seconds ?? null, ...(result.data.home_archive.archive_not_before ? { archive_not_before: result.data.home_archive.archive_not_before } : {}), job: result.data.home_archive.job ? { ...result.data.home_archive.job, env: [...result.data.home_archive.job.env] } : null } : null,
    seats: result.data.seats ?? null,
    programs: result.data.programs ?? null,
    ...(result.data.ask ? { ask: result.data.ask } : {}),
    ...(result.data.home ? { home: result.data.home } : {}),
    payments: result.data.payments ?? null,
    profiles: result.data.profiles.map((p) => {
      const resolved = resolveProfile(p, result.data);
      return resolved.class === "subs" && places.has(resolved.id) ? { ...resolved, place: true as const } : resolved;
    }),
    google_search_profile: result.data.defaults.google_search_profile ?? result.data.profiles.find((p) => p.class === "anon")?.id ?? "",
    raw: result.data,
  };
}

/** Card NU1: the dashboard's address where the config names none. `tailscale` is resolved at start only, and the loopback address answers on every bind. */
const ownDashboard = (daemon: { bind: string; port: number }): string =>
  `http://${daemon.bind === "tailscale" ? "127.0.0.1" : daemon.bind.includes(":") ? `[${daemon.bind}]` : daemon.bind}:${daemon.port}/ui/`;

/**
 * Card CS1: a front-page source whose address is on a site its profile does not open here (`sites_closed_here`) is `refuses_here`, as if the line were written on the source (card NR1);
 * every reader of `refuses_here` then follows. A source that says it already is left as it is.
 */
function closedSources<S extends { profile: string; url: string; refuses_here?: boolean | undefined }>(sources: readonly S[], profiles: readonly { id: string; sites_closed_here?: readonly string[] | undefined }[]): S[] {
  return sources.map((source) => {
    const closed = profiles.find((p) => p.id === source.profile)?.sites_closed_here;
    return source.refuses_here === true || closedHereDomain(closed, source.url) === null ? source : { ...source, refuses_here: true };
  });
}

/**
 * Read and validate the config file. The raw text is returned for the dashboard. `missing` (card NU1, a daemon's first load only) gives the text a computer
 * without a file runs on, or null where a missing file is a fault.
 */
export async function loadConfigFile(
  file: string,
  missing: () => string | null = () => null,
): Promise<{ config: ResolvedConfig; text: string; written: boolean }> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const first = code === "ENOENT" ? missing() : null;
    if (first !== null) return { config: parseConfig(first, file), text: first, written: false };
    const message =
      code === "ENOENT"
        ? "no config file at this path. Copy config/profiles.example.yaml there to start."
        : `could not be read: ${(error as Error).message}`;
    throw new ConfigError([{ path: "", message }], file);
  }
  return { config: parseConfig(text, file), text, written: true };
}
