/**
 * The ledger: what each profile is, and what it lets the daemon do.
 *
 * `docs/ledger.md` is **generated** by `scripts/ledger.ts` from two sources and
 * nothing else: the live config, and the engine and recipe registries. Nothing
 * in it is typed by hand except the opening section, which is fixed text. A
 * ledger that somebody edits is a second description of the config, and the
 * second description is always the one that is wrong.
 *
 * **No secret value is ever read into it.** A profile's `secrets` block is a
 * map of names to references — `env:LINKEDIN_PASSWORD` — and the ledger
 * prints the `.env` key *names*, which say what the daemon holds without
 * saying what it is. If any reference is not of that shape, `secretLookalikes`
 * names the profile and key and the script refuses to write at all: a ledger
 * that printed a bare value would publish the one thing it exists to account
 * for without exposing.
 */
import { SECRET_BY_NAME, type BrowseConfig, type FrontPageConfig, type PageConfig } from "./config/schema.ts";
import type { ResolvedProfile } from "./config/load.ts";
import type { EngineRecipe } from "./engines/index.ts";
import type { Recipe } from "./recipes/index.ts";

/**
 * The fixed opening: what onebrowser does that curl or headless Chrome cannot.
 * Fixed text, supplied 29 September 2026 and kept verbatim; a claim about the
 * product belongs to whoever owns the product's plan, not to the generator.
 */
export const LEDGER_INTRO =
  "onebrowser is one daemon on the owner's machine that keeps real Chrome profiles alive, signed in, and reachable by policy. What a caller gets through it that a generic agent with curl or headless Chrome cannot: (1) reads as a signed-in account on each registered platform, from a home IP, in a Chrome profile the platform has already accepted; (2) reads of sites that block datacentres or render by script, with completeness stated by the caller and enforced; (3) a profile bound to its own hosts, so no caller can point one identity at another site; (4) pacing by site and by recipe, and a stop on a challenge rather than a bypass; (5) form-driven searches as reviewed recipes the daemon owns, so a caller names a search and can never type into a page; (6) the owner's own hand-off — sign in from the tablet, watch any profile live, put one to sleep or wake it. The table below is generated from the live configuration and the engine registry; nothing in it is typed by hand, and no secret value is read to produce it.";

/**
 * How a profile comes to be signed in, derived from config alone.
 *
 * - `daemon-signed` — it names a `sign_in` or `refresh` recipe, and `.env`
 *   holds what that recipe types.
 * - `by hand; .env holds credentials no recipe uses` — the gap between what
 *   `.env` keeps and what the daemon keeps signed in, shown rather than hidden.
 * - `by hand, adopted` — no credentials at all; signed in by the owner.
 * - `by hand, via Google SSO, adopted` — `login: google` on a site that is not
 *   Google: the owner signs in through the hand-off and the daemon types
 *   nothing. An `env:` email here is an identity label, not a credential.
 * - `never` — the Google account profile itself (`login: google`, every domain
 *   a Google one): the daemon never types the Google credential.
 * - `none` — the anonymous profile, which signs into nothing.
 */
export type SignInClass =
  | "daemon-signed"
  | "by hand; .env holds credentials no recipe uses"
  | "by hand, adopted"
  | "by hand, via Google SSO, adopted"
  | "never"
  | "none";

const isGoogleDomain = (domain: string) => domain === "google.com" || domain.endsWith(".google.com");

export function signInClass(profile: ResolvedProfile): SignInClass {
  if (profile.class === "anon") return "none";
  if (profile.login === "google") {
    // Card G2 step three: the Google search profile, signed in by its own recipe from its own .env lines.
    if (profile.google_product === "search" && profile.sign_in !== null && Object.keys(profile.secrets).length > 0) return "daemon-signed";
    return profile.domains.every(isGoogleDomain) ? "never" : "by hand, via Google SSO, adopted";
  }
  const hasSecrets = Object.keys(profile.secrets).length > 0;
  const hasRecipe = profile.sign_in !== null || profile.refresh !== null;
  if (hasSecrets && hasRecipe) return "daemon-signed";
  if (hasSecrets) return "by hand; .env holds credentials no recipe uses";
  return "by hand, adopted";
}

const ENV_REF = /^env:[A-Z][A-Z0-9_]*$/;

/**
 * Everything read from config that could be a secret rather than a name.
 *
 * A `secrets` reference must be `env:NAME`; anything else — a `value:`
 * literal, which the schema allows for keys not named like secrets, or
 * anything the schema grows later — is refused here, because the ledger does
 * not get to decide which literals are harmless. And a recipe param whose key
 * is named like a secret is refused too: params are printed by key, and a key
 * called `password` in a params block means a password is in the config file.
 *
 * Messages name the profile and the key, never the value.
 */
export function secretLookalikes(profiles: readonly ResolvedProfile[]): string[] {
  const problems: string[] = [];
  for (const profile of profiles) {
    if (profile.class !== "subs") continue;
    for (const [name, ref] of Object.entries(profile.secrets)) {
      if (!ENV_REF.test(ref)) {
        problems.push(`${profile.id}: secrets.${name} is not an env: reference`);
      }
    }
    for (const [block, params] of [
      ["sign_in", profile.sign_in?.params ?? {}],
      ["refresh", profile.refresh?.params ?? {}],
    ] as const) {
      for (const key of Object.keys(params)) {
        if (SECRET_BY_NAME.test(key)) {
          problems.push(`${profile.id}: ${block}.params.${key} is named like a secret`);
        }
      }
    }
  }
  return problems;
}

/** The `.env` key names a profile's secrets refer to. Names only. */
export function envKeysOf(profile: ResolvedProfile): string[] {
  if (profile.class !== "subs") return [];
  return Object.values(profile.secrets)
    .filter((ref) => ENV_REF.test(ref))
    .map((ref) => ref.slice("env:".length))
    .sort();
}

/**
 * The params an engine takes, as it declares them (`EngineRecipe.params`).
 *
 * Not inferred: an engine that has not declared is printed as undeclared. The
 * first version of this read each engine's refusal message, and printed
 * `google_images`'s "q, page, gl and hl in the body" as its params — which is
 * that recipe saying it takes none. A message is prose for a person; a list is
 * a fact for a table.
 */
export function engineParams(recipe: EngineRecipe): string {
  if (recipe.params === undefined) return "undeclared";
  return recipe.params.length ? recipe.params.join(", ") : "none";
}

function keyCell(key: string, presence: LedgerInput["presence"]): string {
  if (!presence) return `\`${key}\``;
  return presence[key] ? `\`${key}\` present` : `\`${key}\` **missing**`;
}

function cell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

function sleepRule(profile: ResolvedProfile): string {
  if (profile.sleep === "never") return "never";
  return profile.idle_after ? `after ${profile.idle_after} idle` : "never (no idle_after)";
}

/**
 * Both levers, because they mean different things: the profile ceiling is a
 * runaway guard, and per-domain is the politeness budget each site gets.
 */
function pacing(profile: ResolvedProfile): string {
  const p = profile.pacing;
  const d = p.per_domain;
  return `${p.max_per_hour}/h, ${p.max_per_day}/day; per site ${d.min_interval_ms / 1000} s, ${d.max_per_hour}/h, ${d.max_per_day}/day`;
}

export interface LedgerInput {
  intro: string;
  profiles: readonly ResolvedProfile[];
  engines: readonly EngineRecipe[];
  recipes: readonly Recipe[];
  /** What the header says it was generated from. */
  source: string;
  /**
   * Which `.env` keys are present, from the running daemon's
   * `/api/secrets/presence` — names and booleans. `null` when the daemon did
   * not answer; the ledger then says so rather than guessing. Never read from
   * `.env` by the script: only the daemon opens that file.
   */
  presence?: Readonly<Record<string, boolean>> | null;
  /** The front page, M30, whose model key is the daemon's own secret reference. */
  frontPage?: FrontPageConfig | null;
  /** Further pages beside it (plan 6ad784c), each on the front page's settings but its sources, path and hour. */
  pages?: readonly PageConfig[];
  /** Agentic browsing through the owner's Chrome (30 October 2026). */
  browse?: BrowseConfig | null;
}

/** A page's settings line and its sources' table: the front page's, or a further page's on the front page's settings. */
function pageSection(fp: FrontPageConfig, page: { enabled: boolean; hour: number; sources: FrontPageConfig["sources"] }, presence: LedgerInput["presence"]): string[] {
  return [
    `${page.enabled ? "On" : "Off"}; daily at ${String(page.hour).padStart(2, "0")}:00 ${fp.timezone}; ${fp.api_key === undefined ? "no model key, so the operator's own programs sort it" : `model \`${fp.model}\` (thinking budget ${fp.thinking_budget}); key ${keyCell(fp.api_key.slice("env:".length), presence)}`}; ` +
      `${fp.max_input_bytes} bytes of today's page and ${fp.background_bytes} of yesterday's per source; ` +
      `kept ${fp.retention_days} days; ${fp.redact.length} redaction${fp.redact.length === 1 ? "" : "s"}.`,
    "",
    "| source | label | profile | landing page |",
    "|---|---|---|---|",
    ...page.sources.map((src) => "| " + [`\`${src.id}\``, src.label, `\`${src.profile}\``, src.url].map(cell).join(" | ") + " |"),
  ];
}

export function renderLedger(input: LedgerInput): string {
  const problems = secretLookalikes(input.profiles);
  if (input.frontPage?.api_key !== undefined && !ENV_REF.test(input.frontPage.api_key)) {
    problems.push("front_page: api_key is not an env: reference");
  }
  if (problems.length > 0) {
    throw new Error(`refusing to write the ledger:\n  ${problems.join("\n  ")}`);
  }

  const lines: string[] = [];
  lines.push(
    `<!-- Generated by scripts/ledger.ts from ${input.source} and the engine and recipe registries. Do not edit; run \`pnpm ledger\`. -->`,
    "",
    "# Ledger",
    "",
    input.intro.trim(),
    "",
    "## Profiles",
    "",
    input.presence === undefined
      ? ""
      : input.presence === null
        ? "_Whether each `.env` key is present is unknown: the daemon did not answer `/api/secrets/presence`._"
        : "_`.env` keys are marked present or **missing** by the running daemon (`/api/secrets/presence`); no value is read to do it._",
    "",
    "| profile | class | domains | enabled | consumers | sessions | sleeps | pacing | signed in | `.env` keys |",
    "|---|---|---|---|---|---|---|---|---|---|",
  );
  for (const p of input.profiles) {
    const keys = envKeysOf(p);
    lines.push(
      "| " +
        [
          `\`${p.id}\``,
          p.class,
          // The anonymous profile claims no domain because it goes anywhere.
          p.domains.length ? p.domains.join(", ") : "any",
          p.enabled ? "yes" : "no",
          p.reachable_by_consumers ? "yes" : "no",
          p.grant_sessions ? "yes" : "no",
          sleepRule(p),
          pacing(p),
          signInClass(p),
          keys.length ? keys.map((k) => keyCell(k, input.presence)).join(", ") : "—",
        ]
          .map(cell)
          .join(" | ") +
        " |",
    );
  }

  if (input.frontPage) {
    const fp = input.frontPage;
    lines.push("", "## Front page", "", ...pageSection(fp, fp, input.presence));
    for (const page of input.pages ?? []) {
      // Its enabled and hour default to the front page's, as the daemon runs it (front-page/pages.ts).
      lines.push(
        "",
        `## ${page.label} (${page.path})`,
        "",
        `A page beside the front page, \`${page.id}\`, on its settings but for its own sources${page.hour === undefined ? "" : " and hour"}.`,
        "",
        ...pageSection(fp, { enabled: page.enabled ?? fp.enabled, hour: page.hour ?? fp.hour, sources: page.sources }, input.presence),
      );
    }
  }

  if (input.browse) {
    const b = input.browse;
    lines.push(
      "",
      "## Browse",
      "",
      `\`POST /api/browse\`: a browser-use prompt run by headless Claude Code (\`${b.binary}\`) on the owner's subscription, ` +
        `driving the Claude in Chrome extension in the owner's own Chrome, in the first of its profiles ${b.devices.map((id) => `\`${id}\``).join(", ")} connected on this Mac, under the extension's own policy` +
        `${b.policy_file ? ` and the policy file \`${b.policy_file}\`, by reference` : ""}; one call at a time; each page it opens counted as a read of its site by \`browse\`.`,
      "",
      "| effort | model | thinking |",
      "|---|---|---|",
      ...([1, 2, 3, 4, 5] as const).map((n) => `| ${n} | \`${b.effort[n].model}\` | ${b.effort[n].effort ?? "default"} |`),
    );
  }

  lines.push("", "## Engines", "", "| engine | recipe | profile | params | cadence |", "|---|---|---|---|---|");
  for (const e of [...input.engines].sort((a, b) => a.id.localeCompare(b.id))) {
    const c = e.cadence;
    lines.push(
      "| " +
        [
          e.engine,
          `\`${e.id}\``,
          `\`${e.profile}\``,
          engineParams(e),
          `${c.minGapMs / 1000} s gap, ${c.perHour}/h, ${c.perDay}/day`,
        ]
          .map(cell)
          .join(" | ") +
        " |",
    );
  }

  lines.push("", "## Sign-in and refresh recipes", "", "| recipe | used by | as | secrets it needs |", "|---|---|---|---|");
  for (const r of [...input.recipes].sort((a, b) => a.name.localeCompare(b.name))) {
    const users = input.profiles.flatMap((p) => {
      if (p.class !== "subs") return [];
      const as: string[] = [];
      if (p.sign_in?.recipe === r.name) as.push("sign_in");
      if (p.refresh?.recipe === r.name) as.push("refresh");
      return as.map((a) => ({ id: p.id, as: a }));
    });
    const needs = [
      ...(r.requiredSecrets ?? []),
      ...(r.optionalSecrets ?? []).map((s) => `${s} (optional)`),
    ];
    lines.push(
      "| " +
        [
          `\`${r.name}\``,
          users.length ? users.map((u) => `\`${u.id}\``).join(", ") : "no profile",
          users.length ? [...new Set(users.map((u) => u.as))].join(", ") : "—",
          needs.length ? needs.join(", ") : "—",
        ]
          .map(cell)
          .join(" | ") +
        " |",
    );
  }
  lines.push("");
  return lines.join("\n");
}
