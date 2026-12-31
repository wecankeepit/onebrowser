/**
 * The zod schema for `profiles.yaml` (onebrowser-plan.md section 5).
 *
 * This schema is the contract a later config-editing UI will write through, so
 * every object is strict: an unknown key is a typo and a typo is an error the
 * owner should see immediately rather than a setting that silently does
 * nothing.
 */
import { isAbsolute } from "node:path";
import { isIP } from "node:net";
import { bmoretgifSourcesSchema } from "../bmoretgif/sources.ts";
import { DEFAULT_SITE_NAME } from "../bmoretgif/names.ts";
import { z } from "zod";
import { CDP_PORT_MAX, CDP_PORT_MIN, defaultGogBin, E2E_PORT_MAX, E2E_PORT_MIN, inE2eBand } from "../paths.ts";
import { homedir } from "node:os";
import { isDuration, parseDuration } from "./duration.ts";
import { ownZone } from "./zone.ts";
import { ASK_SITES, ASKABLE, NOT_ASKED } from "../ask/order.ts";
import { SITE_RULES } from "../seats/catalog.ts";
import { ENGINE_CADENCES, ENGINE_IDS } from "../engines/ids.ts";
import { allPages } from "../payments/providers.ts";
import { claudeIdWellFormed } from "../programs/claude-code.ts";
import { CLAUDE_MODELS } from "../programs/catalog.ts";
import { hermesModelProblem } from "../programs/hermes.ts";

const duration = z
  .string()
  .refine(isDuration, 'must be a duration such as "7d", "4h", or "30m"');

const url = (protocols: readonly string[]) =>
  z.string().refine((value) => {
    try {
      return protocols.includes(new URL(value).protocol);
    } catch {
      return false;
    }
  }, `must be a ${protocols.map((p) => p.replace(":", "")).join(" or ")} URL`);

const httpUrl = url(["http:", "https:"]);
const httpsUrl = url(["https:"]);

/** Profile ids become directory names under the profile root, so keep them tame. */
export const profileIdSchema = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9_-]{0,31}$/,
    "must be 1-32 characters of lowercase letters, digits, hyphen, or underscore, starting with a letter or digit",
  );

/** A registrable domain such as `nytimes.com`. Subdomains match at policy time. */
export const domainSchema = z
  .string()
  .transform((value) => value.trim().toLowerCase().replace(/^\.+/, "").replace(/\.+$/, ""))
  .refine(
    (value) => /^(?!-)[a-z0-9-]+(\.(?!-)[a-z0-9-]+)+$/.test(value) && !value.endsWith("-"),
    'must be a registrable domain such as "nytimes.com", with no scheme, port, or path',
  );

/** A profile's band, or the e2e band, which only a test profile may take (load.ts says so beside the id). */
export const cdpPortSchema = z
  .number()
  .int()
  .refine(
    (port) => (port >= CDP_PORT_MIN && port <= CDP_PORT_MAX) || inE2eBand(port),
    `must be within the reserved range ${CDP_PORT_MIN}-${CDP_PORT_MAX} (or the e2e band ${E2E_PORT_MIN}-${E2E_PORT_MAX}, a test profile's)`,
  );

/**
 * The per-site limiter, M16. This is the one that protects a site.
 *
 * Politeness is a property of a site, not of a profile: forty an hour spread
 * across every domain a profile touches is invisible to each of them, and a
 * loop against one small site is bounded only by that same forty. So the rule
 * that a site can actually observe is counted per registrable domain — the same
 * notion of "site" the resolver uses — and applies to every top-level
 * navigation on the profile, whoever caused it.
 *
 * No jitter. Jitter is there to keep a *cadence* from looking metronomic, and
 * the recipes carry it; this is a floor under how often one site is touched,
 * and a floor reads better as a number than as a distribution.
 */
export const perDomainPacingSchema = z.strictObject({
  min_interval_ms: z.number().int().min(0),
  max_per_hour: z.number().int().min(1),
  max_per_day: z.number().int().min(1),
});

export const pacingSchema = z.strictObject({
  /**
   * The profile ceiling is a **runaway guard** and nothing else, since M16.
   *
   * It used to do per-site politeness, back when there were no per-recipe
   * cadences; now every engine carries its own measured cadence and
   * `per_domain` covers everything else, so the only job left is stopping a
   * loop. That is why these numbers are set where a loop lives rather than
   * where normal use lives, and why the interval and jitter are zero: spacing
   * belongs to the two levers that know which site they are spacing.
   *
   * Do not "restore" the old values. Forty an hour across the totality of
   * non-Google domains is what made the reading proxy unable to become a
   * browsing proxy, and raising this was only safe because `per_domain` exists.
   */
  min_interval_ms: z.number().int().min(0),
  jitter_ms: z.number().int().min(0),
  max_per_hour: z.number().int().min(1),
  max_per_day: z.number().int().min(1),
  per_domain: perDomainPacingSchema,
  /** §4.8's own lever, tightened per profile. See `fetchPacingSchema`. */
  fetch: z.lazy(() => fetchPacingSchema).optional(),
});

/**
 * §4.8's own lever, per profile, M19.
 *
 * `fetch` declares one cadence for every profile — five seconds apart, twelve
 * an hour, a hundred a day — which is the aggregate bound that keeps the route
 * countable. A profile whose whole purpose is a handful of reads an hour under
 * the owner's real name wants a tighter one, and node2bio asked for theirs
 * to be capped rather than trusted.
 *
 * Partial, and merged over the route's own defaults rather than restating them,
 * so there is still one place that says what a fetch costs by default.
 */
export const fetchPacingSchema = z.strictObject({
  min_interval_ms: z.number().int().min(0).optional(),
  max_per_hour: z.number().int().min(1).optional(),
  max_per_day: z.number().int().min(1).optional(),
});

/**
 * A profile may override any subset of the pacing defaults, `per_domain`
 * included — and any subset of `per_domain` itself, so a profile that wants a
 * different daily figure for its sites keeps the default gap.
 */
export const enginePacingSchema = z.strictObject({
  min_interval_ms: z.number().int().min(0).optional(),
  jitter_ms: z.number().int().min(0).optional(),
  max_per_hour: z.number().int().min(1).optional(),
  max_per_day: z.number().int().min(1).optional(),
});

export const enginePacingsSchema = z.record(z.string(), enginePacingSchema).superRefine((engines, context) => {
  for (const id of Object.keys(engines)) {
    if (!ENGINE_IDS.includes(id)) {
      context.addIssue({ code: "custom", path: [id], message: `"${id}" is no engine of this daemon's; the engines are ${ENGINE_IDS.join(", ")}` });
    }
  }
});

export const pacingOverrideSchema = pacingSchema.partial().extend({
  per_domain: perDomainPacingSchema.partial().optional(),
  fetch: fetchPacingSchema.optional(),
  engines: enginePacingsSchema.optional(),
});

export const breakerSchema = z.strictObject({
  trip_after: z.number().int().min(1),
  within_minutes: z.number().int().min(1),
  cooldown_minutes: z.number().int().min(1),
});

/** A profile may override any subset of the breaker defaults. */
export const breakerOverrideSchema = breakerSchema.partial();

export const googleSsoSchema = z.strictObject({
  enabled: z.boolean(),
  clear_session_after_takeover: z.boolean(),
});

/**
 * Only a `subs` profile may override `google_sso`: the setting is about how that
 * profile is allowed to pass through Google auth hosts, and `anon` reaches
 * Google directly.
 */
export const googleSsoOverrideSchema = googleSsoSchema.partial();

export const notifySchema = z.strictObject({
  kind: z.literal("ntfy"),
  /**
   * False until the owner supplies a topic. The daemon still records what it
   * would have sent, so the dashboard shows the notification that did not go
   * out rather than silently dropping it.
   */
  enabled: z.boolean(),
  /**
   * The topic's address, or a reference to one this machine holds (card NT1): the address is a secret (anyone who has it can send to the phone), so a
   * machine other than the one it was made on takes it from the Keys page as `env:NOTIFY_URL`, like a key, and never writes it in its config.
   */
  url: z.union([httpUrl, z.string().regex(/^env:[A-Za-z_][A-Za-z0-9_]*$/, "must be an address, or a reference such as env:NOTIFY_URL to one this machine holds (the Keys page)")]),
});

/**
 * The awareness panel, M13 Part 2.
 *
 * A small always-on-top list on the mini's own desktop saying what the daemon
 * is doing. `activity` is the owner's original ask — it appears while
 * something is driving and goes away a few seconds after — and `always` keeps
 * it up as a console, which is the shape that survives having many profiles.
 */
export const awarenessSchema = z.strictObject({
  enabled: z.boolean().default(true),
  mode: z.enum(["activity", "always"]).default("activity"),
  /**
   * Which display the panel sits on.
   *
   * `main` by default, and that is the point of it: the profile windows are
   * parked on the *non*-main display precisely so they are out of the way, so a
   * panel that followed them would be a status light in the room the owner
   * is not in. It goes where they are working. `last` remains available for a
   * desk arranged the other way round.
   */
  display: z.union([z.number().int().min(0), z.literal("main"), z.literal("last")]).default("main"),
  /** Where on it. Top right of the parked display by default. */
  corner: z.enum(["top-left", "top-right", "bottom-left", "bottom-right"]).default("top-right"),
  width: z.number().int().positive().default(360),
});

/**
 * Split DNS with a private authority, M15.
 *
 * Both listeners are **off by default**. They bind ports on the owner's
 * machine and answer for names the daemon does not own; that should start when
 * somebody means it to, not because a build landed.
 *
 * Phase 2 turns them on, after the owner has installed the root on their
 * devices and pointed Tailscale's split DNS at the mini — see
 * docs/operations.md, which has the order and a rollback line for each step.
 */
export const splitDnsSchema = z.strictObject({
  dns: z
    .strictObject({
      enabled: z.boolean().default(false),
      /** 5354 while testing; 53 needs root or a Tailscale-side redirect. */
      port: z.number().int().min(1).max(65535).default(5354),
      /** Short, so the banner's switch is felt in seconds. */
      ttl_seconds: z.number().int().min(1).max(300).default(10),
    })
    .prefault({}),
  tls: z
    .strictObject({
      enabled: z.boolean().default(false),
      port: z.number().int().min(1).max(65535).default(8443),
      /** The daemon's own name, served with a real certificate rather than a minted one. */
      origin_cert: z.string().optional(),
      origin_key: z.string().optional(),
    })
    .prefault({}),
});

/**
 * Who may reach the browser UI without a token, M25.
 *
 * Absent means the feature is off and the token is required, which is the
 * fail-closed default and the state this ships in: the code changes nothing
 * until somebody writes an account down.
 *
 * **An account, not a tailnet.** "Is a tailnet peer" and "is the owner" are
 * different questions and only the second is an identity. Tailscale can share a
 * single machine with another person's account without their device joining the
 * tailnet, and a tagged device belongs to no user at all — both arrive as
 * peers, and "any peer" would quietly turn a future share into a key to a
 * browser signed into Google.
 *
 * This is the owner's own account name and is not a secret — it is the thing
 * an identity is checked *against*, the same shape as `account_email` sitting
 * in plain sight on the LinkedIn profile.
 */
export const uiIdentitySchema = z.strictObject({
  tailscale_user: z.string().min(3).optional(),
});

/** Card NU1: the port of a config that names none; the extension and the scripts know the same one. */
export const DEFAULT_PORT = 7700;

export const daemonSchema = z.strictObject({
  /** Who may reach the browser UI without a token; off unless named. */
  ui_identity: uiIdentitySchema.prefault({}),
  /** Split DNS and the TLS front, M15; both off until phase 2. */
  split_dns: splitDnsSchema.prefault({}),
  /** The awareness panel; see awarenessSchema. */
  awareness: awarenessSchema.prefault({}),
  bind: z
    .string()
    .refine(
      (value) => value === "tailscale" || isIP(value) !== 0,
      'must be "tailscale" or an explicit IP address',
    )
    // Card NU1: a config without the line is a computer on its own, reachable from itself only.
    .default("127.0.0.1"),
  port: z.number().int().min(1).max(65535).default(DEFAULT_PORT),
  /**
   * The address the daemon asks for its own egress, once at start and hourly. Optional (card L3a): absent, nothing is asked, `home_ip` stays
   * null and the service block says so. A node with no business making an outbound request (a scratch start) leaves it out; the mini names it.
   */
  home_ip_check: httpsUrl.optional(),
  /** Card NU1: absent, nothing is sent to a phone; the dashboard still shows what there is to see. */
  notify: notifySchema.default({ kind: "ntfy", enabled: false, url: "env:NOTIFY_URL" }),
  /**
   * The https origin the daemon is reachable on, when `tailscale serve` fronts
   * it. Optional, and everything that depends on it is off until it is set.
   *
   * It exists because a browser will not install a web app, and therefore will
   * not offer a share target, outside a secure context. Setting it turns on the
   * manifest, makes the reading cookie `Secure`, and gives the bookmarklet an
   * origin that survives being pasted somewhere else.
   *
   * Must be a bare https origin — scheme and host, no path, no query. A path
   * here would silently break `scope`, which Chrome matches exactly, and the
   * failure is an install button that does nothing.
   */
  public_origin: z
    .string()
    .refine(
      (value) => {
        try {
          const url = new URL(value);
          return (
            url.protocol === "https:" &&
            (url.pathname === "" || url.pathname === "/") &&
            !url.search &&
            !url.hash
          );
        } catch {
          return false;
        }
      },
      "must be an https origin with no path, like https://mini.example.ts.net",
    )
    .optional(),
  /** Card NU1: absent, the dashboard on this computer (the bind address where one is written, `127.0.0.1` for `tailscale`); filled in by load.ts. */
  dashboard_url: httpUrl.optional(),
  /**
   * Card OL1: whether this node says its `dashboard_url` in its heartbeat, for the owner's pages on the other nodes. Only `true` says it: the address is
   * private, and whether it may stand in the owner's own Firestore is the owner's decision. Read at each beat, so a config reload is enough.
   */
  share_dashboard_url: z.boolean().optional(),
});

export const onChallengeSchema = z.literal("notify");

export const defaultsSchema = z.strictObject({
  /**
   * Card G2: which profile Google searching runs on: the anon profile's id (absent means that, as before card G2) or
   * the id of the one `google_product: search` profile. One line the manager writes; going back to anon is an edit
   * and a restart.
   */
  google_search_profile: z.string().min(1).optional(),
  // Card NU1: each block a config leaves out has the example's own figures (config/profiles.example.yaml), never looser ones; test/first-start-nu1.test.ts holds the two together.
  on_challenge: onChallengeSchema.default("notify"),
  google_sso: googleSsoSchema.default({ enabled: true, clear_session_after_takeover: false }),
  pacing: pacingSchema.default({ min_interval_ms: 0, jitter_ms: 0, max_per_hour: 600, max_per_day: 5000, per_domain: { min_interval_ms: 2000, max_per_hour: 60, max_per_day: 400 } }),
  breaker: breakerSchema.default({ trip_after: 3, within_minutes: 30, cooldown_minutes: 180 }),
});

/**
 * Reserved by onebrowser-plan.md section 15. Nothing reads it yet; it exists so
 * that adding an alternate egress later is a policy change and not a schema
 * migration.
 */
export const egressSchema = z.strictObject({
  kind: z.literal("direct"),
});

/**
 * Where this profile's window is parked, M13.
 *
 * The owner watches the daemon work on a second display, so a window has a
 * place rather than being minimized out of existence. `rect` is absolute in
 * Chrome's virtual-desktop coordinates and wins when both are given; `display`
 * names a screen and lets the daemon lay the windows out itself. The default,
 * `last`, is the display that is not the main one — which on a two-screen desk
 * is the one the owner is not working on.
 */
export const windowPlacementSchema = z.strictObject({
  /**
   * `tucked` slides full-size windows off the corner until only their title
   * bars show; `tiled` is the side-by-side layout. Never shrink: the window is
   * the viewport a site sees, and an outer/inner mismatch is a bot signal.
   */
  mode: z.enum(["tucked", "tiled"]).default("tucked"),
  display: z.union([z.number().int().min(0), z.literal("last")]).optional(),
  rect: z
    .strictObject({
      left: z.number().int(),
      top: z.number().int(),
      width: z.number().int().positive(),
      height: z.number().int().positive(),
    })
    .optional(),
});

const commonProfileFields = {
  id: profileIdSchema,
  cdp_port: cdpPortSchema,
  /** Where the window is parked; see windowPlacementSchema. */
  window: windowPlacementSchema.optional(),
  /**
   * A profile the owner has configured but does not want running. It is not
   * launched, shows as `disabled`, and refuses sessions.
   */
  enabled: z.boolean().default(true),
  /**
   * May a consuming project *name* this profile, M17.
   *
   * Every route before §4.8 `fetch` resolved its own profile from the recipe,
   * so a consumer could not choose one. `fetch` lets it name one, and the
   * contract says "a registered profile, `anonymous` today" — which reads as a
   * default rather than a boundary.
   *
   * It has to be a boundary. A consumer naming `pgcmls` or `tapesearch` would
   * be asking this daemon to read arbitrary pages using the owner's paid
   * identity and their library entitlement, on the consumer's behalf. That is
   * the thing the class boundary exists to prevent for Google, and it is no
   * less true off Google.
   *
   * So: false unless the owner writes otherwise, and writing otherwise is a
   * line in this file rather than an inference from a route. A profile that is
   * not reachable answers `blocked_by_policy` before the URL is even looked
   * at — the refusal is about whose identity is being asked for, not about
   * where it is being pointed.
   */
  reachable_by_consumers: z.boolean().default(false),
  /**
   * May a caller holding the daemon token be granted a **CDP session** on this
   * profile, M19.
   *
   * Separate from `reachable_by_consumers`, and the separation is the point. A
   * fetch reads one named page under the rules; a session is full control of a
   * running browser — navigate anywhere that profile may go, read any cookie
   * the page can see, act as whoever it is signed in as. For `anonymous` those
   * two are close together, because it is signed into nothing. For a profile
   * carrying the owner's real identity on a platform where the people whose
   * pages are read can see who read them, they are not close together at all.
   *
   * Defaults to true, which is the behaviour every existing profile has. Write
   * `grant_sessions: false` for a profile that a consumer may read pages with
   * and nobody may drive.
   *
   * The live view is unaffected: it runs on its own one-time tickets rather
   * than through the session grant, so the owner can still open the profile,
   * sign in, and clear a challenge on a profile that grants no sessions. That
   * is deliberate — a rail that locked the owner out of fixing their own
   * profile would be traded away the first time it mattered.
   */
  grant_sessions: z.boolean().default(true),
  /**
   * Card CS1: sites this machine does not open through this profile, each a registrable domain (its subdomains too): a site that refuses this machine (a 403 of its own), while
   * another machine's profile reads it. Asked before anything is woken or opened, wherever this machine would open an address through the profile: a tap on a story through
   * /via, a client's fetch, a session, the live view's address, a task, the daemon's own visits. A visit not made counts as none: no wall, no row, no count, nothing in the
   * hold. A front-page source on the site becomes `refuses_here`. Absent or empty, everything is as before. A build from before this card refuses the line (the block is strict).
   */
  sites_closed_here: z.array(domainSchema).max(20).optional(),
  /**
   * May the daemon stop this profile to give its memory back, M21?
   *
   * `auto` lets the rule decide — see `maySleep`, which asks whether the
   * profile can sign itself back in, whether its cookies outlive the browser,
   * and whether it has a session to lose at all. `never` is the owner's own
   * word, and it wins over every one of those.
   *
   * There is deliberately no `always`. A profile that cannot be shown safe
   * should not be made to sleep by writing a word in a file; if the rule says
   * no and that is wrong, the fix is to make the rule able to see why.
   */
  sleep: z.enum(["auto", "never"]).default("auto"),
  /**
   * How long this profile may sit idle before the daemon sleeps it, M21.
   *
   * **Absent means never.** There is no default and that is the whole design:
   * a timer that shipped with a number would put profiles to sleep on the
   * strength of a guess nobody had measured, and the first outing of this
   * feature is exactly when a guess is worth least. The owner sets it per
   * profile once the numbers are in.
   *
   * It is a ceiling on idleness, not a promise. `maySleep` still has to say
   * yes, and a profile with a request in flight, a granted session or an open
   * challenge is not idle whatever the clock says.
   */
  idle_after: duration.optional(),
  /** Which challenge handler this profile uses; defaults from `defaults`. */
  on_challenge: onChallengeSchema.optional(),
  pacing: pacingOverrideSchema.optional(),
  breaker: breakerOverrideSchema.optional(),
  egress: egressSchema.optional(),
};

export const anonProfileSchema = z.strictObject({
  ...commonProfileFields,
  class: z.literal("anon"),
  reset: z
    .strictObject({
      every: duration,
      on_breaker_trip: z.boolean(),
    })
    .optional(),
});

/**
 * `env:<NAME>` from the repo's .env, `value:<literal>` written here in plain
 * sight, or `file:<path>` for tests.
 *
 * `value:` exists because **an account identifier is not a secret**. A recipe
 * needs the email address it signs in with as much as it needs the password,
 * and before this the address had to go into `.env` purely because the schema
 * had no other shape for it — which buries a public fact among private ones and
 * makes the secrets file look bigger than it is. One mechanism, and a reader
 * sees at a glance which values are secret and which are not.
 *
 * The prefix is required rather than treating a bare string as a literal. A
 * bare string is what somebody writes when they have not thought about where
 * the value belongs; `value:` is what they write when they have.
 *
 * See `SECRET_BY_NAME` for the half of this that matters more.
 */
export const secretRefSchema = z
  .string()
  .refine(
    (value) =>
      /^env:[A-Za-z_][A-Za-z0-9_]*$/.test(value) ||
      /^value:.+$/.test(value) ||
      /^file:\S+$/.test(value),
    "must be env:<NAME>, value:<literal> for something that is not secret, or file:<path> in a test",
  );

/**
 * Names that mean the value is a secret, whatever it looks like.
 *
 * **A config that can hold a password in plain text will eventually hold one.**
 * So `value:` is refused for a key named like a credential — and the test is
 * the *key name*, never the value, because a short password looks like nothing
 * in particular and a long one looks like an api token. The owner knows what
 * they called it; the schema cannot know what they pasted.
 *
 * Deliberately broad. A false refusal costs one rename or one `.env` line; a
 * false acceptance puts a credential in a file that is read by the dashboard,
 * quoted in error messages, and committed.
 */
export const SECRET_BY_NAME = /(password|secret|token|key|card|pin|otp)|_pw$/i;

/**
 * A profile's `secrets` map: names the recipe asks for, pointing at where the
 * values actually live.
 */
export const secretsSchema = z.record(z.string(), secretRefSchema).superRefine((map, ctx) => {
  for (const [name, ref] of Object.entries(map)) {
    if (!ref.startsWith("value:") || !SECRET_BY_NAME.test(name)) continue;
    ctx.addIssue({
      code: "custom",
      // On the key itself, so the message points at the line to change.
      path: [name],
      message:
        `"${name}" is named like a secret, so it may not be written as value:<literal>. ` +
        `Put it in .env and refer to it as env:<NAME>.`,
    });
  }
});

/**
 * Section 13: some subscriptions are an entitlement that has to be re-earned
 * rather than a login that persists, and a recipe is what earns it.
 */
export const refreshSchema = z.strictObject({
  /** A module under src/recipes/. */
  recipe: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "must be a recipe name such as pgcmls-nytimes"),
  /** How long before the reported expiry the next run happens. */
  margin: duration,
  /**
   * When a run succeeds but the page does not say when the access runs out.
   * Section 13: the New York Times benefit lasts 72 hours, and a run that
   * cannot read an expiry still has to schedule the next one, so the default
   * sits comfortably inside that.
   */
  fallback_every: duration.default("60h"),
  params: z.record(z.string(), z.string()).default({}),
  /**
   * Card JS1b: `false` says that this machine makes no renewal of this pass (the other machine's config has the pass; this one only holds the profile and reads with it). The schedule starts
   * none here, a pressed Refresh is refused by name, the card does not wait for a first press, and the notice says the pass is renewed when the other machine is back. The holds and the
   * spawn guard do not look at it. A build from before this key refuses a file that has it (the block is strict): take the line out before going back.
   */
  renews_here: z.boolean().default(true),
});

/**
 * The keep-alive block, shared by a profile and by each of its sites, M22.
 *
 * Lifted out of the profile rather than copied into the site. A site's
 * schedule, marker and calibration are the same three questions a profile's
 * are, and two declarations of one idea drift: M21's candidate read would have
 * been added to one of them and not the other, and the gap would have read as
 * "this site has nothing" rather than "nobody looked".
 */
const keepaliveSchema = z
    .strictObject({
      every: duration,
      url: httpUrl,
      /**
       * Wait for this selector before judging the page.
       *
       * A client-rendered site serves a shell and fills it in afterwards, so a
       * probe that reads the document as delivered is reading a page that has
       * not happened yet. Without this the daemon would decide a perfectly good
       * session was a login wall, on the strength of an empty div.
       */
      wait_for: z.string().min(1).optional(),
      /**
       * What being signed in **looks like**, M21's prerequisite.
       *
       * `wait_for` says when the page has finished arriving. This says what on
       * it means the session is good — an account menu, a name, a control only
       * a subscriber sees. They are different questions, and conflating them is
       * how Tapesearch came to report `signed_in` when all it knew was that no
       * login wall had appeared.
       *
       * Optional, and a profile without it behaves exactly as it always has:
       * no wall seen means signed in. That reading is wrong in one direction
       * only — it cannot cry wolf, it can only miss a logout — which is why it
       * is still the default rather than a thing to migrate away from in a
       * hurry.
       */
      signed_in_when: z.string().min(1).optional(),
      /**
       * The other side, M32: what is on the page only when the session is
       * signed OUT, for a site whose public page is the same page signed out —
       * Aeon's home, which raises no wall and so never set off its sign-in
       * recipe. Visible, the visit is a sign-in wall like any other: a `login`
       * challenge, and a profile with a `sign_in` recipe makes its one attempt.
       * A marker the signed-out page was measured to show, never a guess.
       */
      signed_out_when: z.string().min(1).optional(),
      /**
       * Whether anything here can yet tell signed in from signed out.
       *
       * A new subscription profile is configured before the owner has signed
       * into it, so nobody knows what its signed-in page looks like. Until
       * somebody does, the probe must not answer the question — and the old
       * default answers it wrongly, because "no login wall seen" reads as
       * "signed in" on a site nobody has looked at yet.
       *
       * `calibrated: false` makes the visit still happen — keeping the session
       * warm is the other half of a keep-alive's job — and makes the verdict
       * `unknown`, in words, raising nothing. It is the honest state for a
       * profile between being configured and being signed into.
       */
      calibrated: z.boolean().default(true),
    });

/**
 * One site inside a shared-session profile, M22.
 *
 * A Google-auth profile is one Chrome holding one identity, and 55 sites sign
 * in with it. Giving each a profile would be 55 Chromes and 55 copies of one
 * session, so the browser-shaped things stay on the profile — `cdp_port`,
 * class, breaker, reset, the runaway pacer, `idle_after`, and whether its
 * Chrome may sleep — and the site-shaped things live here.
 *
 * There is deliberately no `cdp_port`, no breaker and no `sleep` on a site. A
 * site does not have a Chrome, and giving it fields that look as though it did
 * would invite somebody to try to sleep one.
 */
const siteSchema = z.strictObject({
  /** Stable, and what the card, the attention rows and the events call it. */
  id: z
    .string()
    .min(1)
    .regex(/^[a-z][a-z0-9-]*$/, "a site id is lower-case letters, digits and hyphens"),
  domains: z.array(domainSchema).min(1, "a site must list at least one domain"),
  login_urls: z.array(z.string().min(1)).optional(),
  keepalive: keepaliveSchema.optional(),
  pacing: pacingOverrideSchema.optional(),
});


/**
 * M20: how this profile signs itself back in when its session lapses.
 *
 * **Not `refresh`, and the difference is the whole design.** `refresh` counts
 * back from a reported expiry — it requires a `margin`, it writes a `next_at`
 * on every tick, and `keepalive/index.ts` treats any profile with one as
 * scheduled. That is right for an entitlement with a clock on it. A session has
 * no expiry to count back from, so a `refresh` block here would sign in every
 * `margin` forever, which is the opposite of what this is for.
 *
 * The trigger is a lapse: the profile lands on a sign-in page, §9 calls it a
 * `login` challenge, and that challenge is the signal. The scheduler never
 * looks at this block.
 */
/**
 * The shortest interval a feed may be polled at, M23.
 *
 * **Argued rather than picked.** A feed's poll interval is bounded above by its
 * own backlog: the shortest measured is The Verge at 6.8 hours across ten
 * items, and a quarter of that is 1.7 hours, so **no measured feed can justify
 * anything under an hour**. 15m is four times more generous than the tightest
 * real case and still refuses `1m`, `5m` and `10m`.
 *
 * **The reason it is enforced here and not left to politeness elsewhere is that
 * nothing else catches it.** The per-host gap is 2 seconds, which bounds a
 * burst and not a rate — at `every: 1m` the gap is satisfied on every poll —
 * and the hourly ceiling is counted across all feeds, so sixty polls of one
 * feed passes under it untouched. A publisher answering 200 for ever is not a
 * failure, so the breaker never fires either. **`1m` would be guarded by
 * nothing**, and it is one keystroke from `1h` in a hand-edited file.
 *
 * A violation throws `ConfigError` and the daemon refuses to start, which is a
 * refusal that says so rather than a clamp doing something the file does not.
 */
export const MIN_FEED_INTERVAL_MS = 15 * 60_000;

/**
 * A public feed this profile's publisher offers, M23.
 *
 * Headlines are public, so these are polled by the daemon over plain HTTP with
 * no browser, no cookies and no profile woken — a third kind of egress beside
 * `anon` and `subs`. **The daemon may touch no feed host that is not named
 * here.**
 *
 * Measurements behind every field are in `docs/feeds/findings.md`, which also
 * records how to retake them.
 */
export const feedSchema = z.strictObject({
  url: httpsUrl,
  /**
   * How this URL was found, because **a guessed URL that works today is not a
   * declared one.**
   *
   * Four of the owner's seven were declared by a `<link rel="alternate">`.
   * The Washington Post's were guesses that answered 200 — on a host where a
   * legacy name returned byte-identical content to a current one, so there **a
   * 200 is not evidence that a name means what it says.** If a guessed row
   * goes quiet, suspect the URL before the parser.
   */
  source: z.enum(["declared", "guessed"]),
  /**
   * How often to poll. CHOSEN, and bounded above by `backlog_window`.
   *
   * Within that bound it is a freshness decision rather than a derivation: for
   * five of the owner's seven feeds the interval comes from a cap and not
   * from the backlog, and saying otherwise would make this read as arithmetic.
   */
  every: duration.refine(
    // `isDuration` first, and not for tidiness: a chained refinement still runs
    // when the one before it failed, so calling `parseDuration` on "soon" threw
    // a DurationParseError straight out of config loading rather than reporting
    // an invalid value. Short-circuiting leaves the first refinement's message
    // standing, which is the one that actually describes the mistake.
    (value) => !isDuration(value) || parseDuration(value) >= MIN_FEED_INTERVAL_MS,
    "must be at least 15m; see MIN_FEED_INTERVAL_MS for why no measured feed justifies less",
  ),
  /**
   * How far back the feed's own items reached when it was sampled, in hours:
   * the newest item's date minus the oldest's. MEASURED, and a property of the
   * publisher that changes when their volume does.
   *
   * **Separate from `every` because they are two facts**, and **a number rather
   * than a duration for the same reason.** A duration here is a schedule a
   * person writes — `8h`, `2h` — and the parser takes whole units only. A
   * measurement is not a schedule and does not arrive in whole units: the seven
   * measured windows are 6.8, 10.5, 34, 35.7, 33.8, 46.6 and 117.4 hours, and
   * five of those cannot be written as a duration at all. Rounding a measured
   * value to fit the type used for choices would be the collapse this field
   * exists to prevent, one layer down.
   *
   * It bounds `every`: a feed holding ten items across seven hours loses
   * articles to a daily poll however fresh the front page is. Absent means
   * nobody has sampled this feed, which is different from zero.
   */
  backlog_window_hours: z.number().positive().optional(),
  /**
   * A parameter appended to the image URL **the feed supplied** — never a host,
   * never a path, never a URL assembled from parts.
   *
   * Two of ten Verge images exceeded the 2 MB proxy cap, the largest at
   * 5.59 MB, and `w=800` returned 93 KB for that one. **It is a transformation
   * we perform and not a property of the feed**, which is why it is configured
   * beside the feed rather than stored on the row: a row holding the
   * transformed URL has nothing to fall back to, and the fallback — resized,
   * then the original, then no image — is the whole reason this is safe.
   */
  image_query_append: z.string().min(1).optional(),
});

/**
 * **Deliberately not a field here: whether a feed answers 304.**
 *
 * "Advertises no validator" and "cannot be polled conditionally" are
 * indistinguishable from the headers and separable only by asking — the NYT and
 * the Post advertise nothing and answer 304; Condé Nast advertises nothing and
 * means it. The daemon probes and remembers. A config line saying "this one
 * 304s" is a measurement, and it would go stale silently **in the expensive
 * direction** the day a publisher changed CDN: a free feed reverting to full
 * bodies with nobody looking.
 */

export const signInSchema = z.strictObject({
  /** A module under src/recipes/. */
  recipe: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "must be a recipe name such as linkedin"),
  params: z.record(z.string(), z.string()).default({}),
});

export const subsProfileSchema = z.strictObject({
  ...commonProfileFields,
  class: z.literal("subs"),
  /**
   * How this profile signs in. A declaration, not a permission.
   *
   * `google` means the site's own sign-in hands off to Google. It grants
   * nothing new — `defaults.google_sso` already lets a subs profile reach
   * Google auth hosts, and section 7 already allows that round trip. What it
   * changes is what the daemon expects and says: no password field, no `.env`
   * entry because there is no secret to hold, and a hand-off that tells the
   * owner to sign in with Google by hand.
   *
   * It also widens what a compromised profile reaches: the profile holds a live
   * Google session, which is the owner's primary identity rather than one
   * site's login. That is the trade the manifesto already accepts for subs
   * profiles (principle 2 and the SSO decision), and it is named here because
   * this field is where someone chooses it.
   */
  login: z.enum(["site", "google"]).default("site"),
  /**
   * The one Google product a profile may use as the owner, M33 (5 October
   * 2026): Gemini, on the owner's Pro subscription, by their ruling. The
   * manifesto's non-goal and the subs Google-hosts rule are amended for
   * gemini.google.com alone; Gmail, Drive, Calendar and YouTube stay out.
   *
   * An explicit flag rather than a domain the loader lets through, so the
   * exception is a decision written in the config: the loader accepts it only
   * with `domains: [gemini.google.com]`, `login: google`, and no consumer
   * reach, and enforcement opens that one host and no other Google host.
   */
  /**
   * Card G2: `search` is Google's results host for the Google recipes, on a separate Google account of the owner's
   * that the owner signs in himself. Accepted only with `domains: [www.google.com]`, `login: google`, no sites and no consumer
   * reach, at most one such profile; enforcement opens that host's results paths alone (isGoogleSearchPath).
   */
  google_product: z.enum(["gemini", "search"]).optional(),
  refresh: refreshSchema.optional(),
  /**
   * M20. Attempting is not a config choice: any subs profile that names both a
   * `sign_in` recipe and the `secrets` it needs will attempt one, and a profile
   * without them keeps today's behaviour exactly.
   */
  sign_in: signInSchema.optional(),
  /** Names the recipe asks for, pointing at where the values actually live. */
  secrets: secretsSchema.optional(),
  google_sso: googleSsoOverrideSchema.optional(),
  domains: z.array(domainSchema).min(1, "a subs profile must list at least one domain"),
  login_urls: z.array(z.string().min(1)).optional(),
  /**
   * Card BB1 (23 December 2026): where the dashboard's Sign in button sends the owner, for a site whose sign-in is not a page of its own (The
   * Banner's "Sign In" is a button on its pages, no address). `login_urls` are match patterns that call a page a wall, so a page that is
   * not a wall cannot go there; this is only somewhere to go. Absent: the first `login_urls` pattern, as before.
   */
  signin_url: z.url({ protocol: /^https?$/ }).optional(),
  keepalive: keepaliveSchema.optional(),
  /**
   * The sites this profile signs into with one shared session, M22.
   *
   * Each site has its own schedule, marker, calibration, attention rows and
   * line on the card. The per-domain pacer is already keyed on registrable
   * domain, so politeness is per site rather than per profile and needs
   * nothing added — there is a test saying so rather than a comment claiming
   * it.
   */
  sites: z.array(siteSchema).optional(),
  /**
   * The public feeds this profile's publisher offers, M23.
   *
   * On `subs` and not on `commonProfileFields`: a feed belongs to a publisher
   * the owner subscribes to, and `anon` has no publisher. If that is ever
   * wrong it should be a decision somebody makes rather than a field that was
   * already there.
   */
  feeds: z.array(feedSchema).optional(),
});

/**
 * Card L1b: two rules read from a profile as written, before its class's own schema, so each is refused by name.
 * - The `google_product: search` profile never carries `reset`: a breaker trip's reset wipes a profile's cookies,
 *   which would sign that profile out (anon's own `on_breaker_trip` is why the rule is said).
 * - A `pacing.engines` override is no looser than its recipe's own cadence (a smaller gap, a smaller upper gap, a
 *   larger hour or day), except on the search profile, whose Google figures the owner ruled.
 */
export function profileRuleIssues(raw: unknown): { path: (string | number)[]; message: string }[] {
  if (!raw || typeof raw !== "object") return [];
  const profile = raw as { google_product?: unknown; reset?: unknown; pacing?: { engines?: unknown } };
  const issues: { path: (string | number)[]; message: string }[] = [];
  const search = profile.google_product === "search";
  if (search && profile.reset !== undefined) {
    issues.push({ path: ["reset"], message: "the google_product: search profile carries no reset: a breaker trip's reset would wipe its cookies and sign it out" });
  }
  const engines = profile.pacing?.engines;
  if (!search && engines && typeof engines === "object") {
    for (const [id, value] of Object.entries(engines as Record<string, unknown>)) {
      const own = ENGINE_CADENCES[id];
      if (!own || !value || typeof value !== "object") continue;
      const o = value as { min_interval_ms?: unknown; jitter_ms?: unknown; max_per_hour?: unknown; max_per_day?: unknown };
      const num = (v: unknown, fallback: number) => (typeof v === "number" ? v : fallback);
      const gap = num(o.min_interval_ms, own.minGapMs);
      const looser =
        gap < own.minGapMs ||
        gap + num(o.jitter_ms, own.jitterMs) < own.minGapMs + own.jitterMs ||
        num(o.max_per_hour, own.perHour) > own.perHour ||
        num(o.max_per_day, own.perDay) > own.perDay;
      if (looser) {
        issues.push({
          path: ["pacing", "engines", id],
          message: `looser than ${id}'s own cadence (${own.minGapMs} ms gap plus up to ${own.jitterMs}, ${own.perHour} an hour, ${own.perDay} a day); only the google_product: search profile may loosen a recipe`,
        });
      }
    }
  }
  return issues;
}

export const profileSchema = z
  .unknown()
  .superRefine((raw, context) => {
    for (const issue of profileRuleIssues(raw)) context.addIssue({ code: "custom", path: issue.path, message: issue.message });
  })
  .pipe(z.discriminatedUnion("class", [anonProfileSchema, subsProfileSchema]));

/**
 * A consuming project the daemon serves, plan section 14 (M9).
 *
 * googlong cannot reach a tailnet and onebrowser exposes nothing publicly, so
 * the direction is inverted: googlong writes a request document to Firestore
 * and the daemon holds an outbound listener. The contract is
 * docs/contracts/googlong-v1.md.
 *
 * Card v1 (contract proposals/vtour-client.md): one queue a project. Every entry
 * under `consumers` is one listener on one project's collection, built from the
 * same code; the entry's key (`googlong`, `vtour`) is who asked, recorded with
 * each request. Pacing, the breaker, the cache and the one-navigation-a-profile
 * rule sit below the listeners and are shared: no queue has a lane of its own.
 *
 * The credential is a `file:` secret and is treated exactly like .env — the
 * daemon is its only reader, it is never logged, and the daemon refuses to
 * start if it is readable by anyone else.
 */
export const consumerSchema = z.strictObject({
  enabled: z.boolean().default(false),
  project_id: z.string().min(1),
  credentials: secretRefSchema,
  /** Where the request documents live, so a test can point somewhere harmless. */
  collection: z.string().min(1).default("onebrowser/v1/requests"),
  /**
   * Card v1: a named Firestore database holding the collection, where the project keeps its queue apart from its
   * own data (a credential conditioned on that database). Absent, the project's default database.
   */
  database: z.string().min(1).optional(),
  /**
   * Card v1: the routes this queue may send. Present, any other route is refused `not_found` with nothing fetched;
   * absent, every route the daemon serves, as before. `health` is a route like any other here: list it.
   */
  routes: z.array(z.string().min(1)).min(1).optional(),
  /**
   * Card v2: the engines this queue may ask for, by id (`engine`'s body id; `search` is google, `videos`
   * google_videos). Present, any other engine is refused `not_found` as a route outside `routes` is, and the queue's
   * `health` lists only these engines and the profiles they use, with any profile a consumer may name in `fetch`.
   * Absent, every engine, as before. An id no recipe has is a config error. `tapesearch/episode` is a route: `routes`.
   */
  engines: z.array(z.string().min(1)).min(1).optional(),
  /**
   * Card v3: every profile this queue may reach, by config id, named or not: a `fetch` naming another (its default,
   * anonymous, included), a `resolve` whose tokens are another's, and an engine or `tapesearch/episode` opening another,
   * are all refused. Health lists these profiles alone. Absent, as before. An id no profile has is a config error
   * (load.ts); `fetch` still refuses a listed profile that is not `reachable_by_consumers`.
   */
  profiles: z.array(z.string().min(1)).min(1).optional(),
  /**
   * googlong's seat turns on its queue (card g1; contract §5.12): `take` is the owner's switch (off, every `seat`
   * request is refused before anything opens), `daily_turns` googlong's own ceiling beside `seats.daily_turns`.
   * googlong's alone (card v1): another consumer never reaches the seat route, and may not carry the block.
   */
  seats: z
    .strictObject({
      take: z.boolean().default(false),
      daily_turns: z.number().int().positive().default(30),
    })
    .optional(),
});

/** The name googlong's block has always had; one shape for every consumer now. */
export const googlongSchema = consumerSchema;

/** A consumer's key: who asked, in the log and the event row, so a short plain name. */
export const CONSUMER_NAME = /^[a-z][a-z0-9_-]{0,31}$/;

export const consumersSchema = z
  .record(z.string().regex(CONSUMER_NAME, "a consumer's name is a short lower-case word such as search"), consumerSchema)
  .superRefine((consumers, context) => {
    for (const [name, settings] of Object.entries(consumers)) {
      for (const [index, route] of (settings.routes ?? []).entries()) {
        if (name === "abcd" && route !== "video" && route !== "health") {
          context.addIssue({ code: "custom", path: [name, "routes", index], message: `the video consumer answers "video" and "health" only; "${route}" is not one of them` });
        }
        if (name !== "abcd" && route === "video") {
          context.addIssue({ code: "custom", path: [name, "routes", index], message: 'the "video" route belongs to the video consumer alone' });
        }
        // Card H1: `home_job` runs googlong's archive worker; no other queue may send it, and a list that names no route leaves it out.
        if (name !== "googlong" && route === "home_job") {
          context.addIssue({ code: "custom", path: [name, "routes", index], message: 'the "home_job" route belongs to the search consumer alone' });
        }
        // Card AB1a: `ia_borrow` reads through the owner's archive.org account; googlong's alone, and only where the list names it.
        if (name !== "googlong" && route === "ia_borrow") {
          context.addIssue({ code: "custom", path: [name, "routes", index], message: 'the "ia_borrow" route belongs to the search consumer alone' });
        }
        // Card SP1c: `ia_save` captures through the owner's archive.org account; googlong's alone, and only where the list names it.
        if (name !== "googlong" && route === "ia_save") {
          context.addIssue({ code: "custom", path: [name, "routes", index], message: 'the "ia_save" route belongs to the search consumer alone' });
        }
      }
      for (const key of ["engines", "profiles"] as const) {
        if (name === "abcd" && settings[key]) {
          context.addIssue({ code: "custom", path: [name, key], message: `the video consumer carries no ${key} list: it reaches no engine and no profile` });
        }
      }
      if (settings.seats && name !== "googlong") {
        context.addIssue({ code: "custom", path: [name, "seats"], message: "the seat route belongs to the search consumer alone (card v1); another consumer carries no seats block" });
      }
      // Card v2: a listed engine must be one the daemon has, said at load and on every reload, never a silent no-op.
      for (const [index, id] of (settings.engines ?? []).entries()) {
        if (!ENGINE_IDS.includes(id)) {
          context.addIssue({ code: "custom", path: [name, "engines", index], message: `"${id}" is no engine of this daemon's; the engines are ${ENGINE_IDS.join(", ")}` });
        }
      }
    }
  });

/**
 * One publication on the front page, M30: whose landing page, read as which
 * profile. The page is whatever that profile sees there, scrolled to the
 * bottom, signed in.
 */
export const frontPageSourceSchema = z.strictObject({
  /** A slug: the page's anchor, the storage directory and the store's key. */
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "must be a slug such as nytimes"),
  label: z.string().min(1),
  /** A subs profile, or `anon` for a page with no sign-in; checked against the profiles in load.ts. */
  profile: z.string().min(1),
  /** The publication's landing page; must be inside that profile's domains. */
  url: z.string().url(),
  /**
   * Further landing pages, read after `url`, back to back, into the one
   * capture (M32: Longreads' picks, then its features). Numbering runs on
   * across them; one model call, one section.
   */
  also: z.array(z.string().url()).max(4).optional(),
  /**
   * Which links are stories: `own`, the publication's own pages (the default);
   * `outbound`, any site's, for a page that is a list of links elsewhere (M32:
   * The Morning News). Absent means own. An outbound link's words are its whole item, not the
   * few words that carry the link.
   */
  links: z.enum(["own", "outbound"]).optional(),
  /**
   * M32, the one exception to "only anon serves Google": the owner's own
   * YouTube home page, read on a `login: google` profile by the front page
   * alone, scroll and extract only. Accepted by the loader only on such a
   * source, at https://www.youtube.com/; youtube.com never enters the
   * profile's domains, and nothing else may open it there.
   */
  google_surface: z.literal("youtube").optional(),
  /**
   * How the source is read (plan 6ad784c): absent, its landing page; `latest-pdf`,
   * the newest PDF the landing page links (by a date in its upload path, else the
   * first), fetched by the daemon and read as text with poppler's pdftotext. The
   * stories are the paper's own articles by headline; nothing in it is a link out.
   */
  read: z.literal("latest-pdf").optional(),
  /**
   * The page's language, when it is not English (plan 6ad784c): the section is
   * written in English, each story's words translated, the link words the page's own.
   */
  language: z.literal("es").optional(),
  /**
   * Card RS1: this source's listing differs when signed in (a paywall's own list), so no other node reads it as a standby's visit while the node that
   * holds its identity is the one to read it. Absent, false: the listing reads the same signed out.
   */
  signed_in_only: z.boolean().optional(),
  /**
   * Card NR1: the site refuses this machine (a 403 of its own, known), so it is never read from here: not by a run, a catch-up, a standby's visit or a
   * Refresh, and never for another node; it is passed over as a source another node holds is, with no run row. The page says so in plain words where the
   * source stands. Absent, false. A build from before this card refuses the line (this block is strict).
   */
  refuses_here: z.boolean().optional(),
});

/**
 * The front page, M30 (4 October 2026): each publication's logged-in landing
 * page, read top to bottom once a day, organised by a model into the per-
 * article and Drudge formats. Daemon-level, since it spans profiles. Off unless
 * `enabled`; the block may sit in the file before it runs.
 */
export const frontPageSchema = z.strictObject({
  enabled: z.boolean().default(false),
  /** The local hour of the daily run, in `timezone`. */
  hour: z.number().int().min(0).max(23).default(5),
  timezone: z
    .string()
    .default(() => ownZone())
    .refine((zone) => {
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: zone });
        return true;
      } catch {
        return false;
      }
    }, "must be an IANA time zone, as Region/City"),
  model: z.string().min(1).default("gemini-2.5-flash"),
  /**
   * The model's key: the first daemon-level secret reference. `env:` (or
   * `file:` in a test), never `value:` — the same rule as a profile's
   * credentials, held in load.ts. Card NU8: left out, the stories are sorted by
   * the person's own programs (`sorting`), once they said yes on the page.
   */
  api_key: secretRefSchema.optional(),
  /** Card NU8, for a block with no `api_key`: which programs sort, in order (Ask's order when absent), and by which model instead of the small one we chose. */
  sorting: z
    .strictObject({
      order: z.array(z.enum(ASKABLE)).min(1).refine((names) => new Set(names).size === names.length, "names a program twice").optional(),
      models: z.strictObject({ "claude-code": z.string().min(1).optional(), codex: z.string().min(1).optional(), opencode: z.string().min(1).optional() }).optional(),
    })
    .optional(),
  /** The model's thinking budget, in tokens: bounded, so latency and cost are. */
  thinking_budget: z.number().int().min(0).max(24_576).default(1_024),
  /** Today's text per source, at most; cut at a link boundary with a marker. */
  max_input_bytes: z.number().int().min(10_000).max(2_000_000).default(300_000),
  /** Yesterday's capture of the same page, given as background, at most. */
  background_bytes: z.number().int().min(0).max(500_000).default(60_000),
  /** How long a capture — the page as read, signed in — is kept. Outputs and the index are the archive and stay. */
  retention_days: z.number().int().min(1).max(60).default(7),
  /** How long the archive of outputs is kept; absent means indefinitely (M31: about 50 MB a year). */
  archive_days: z.number().int().min(1).optional(),
  /**
   * Strings replaced with "[reader]" in the text before it is stored or sent:
   * the owner's name as a logged-in header prints it. The owner's to fill.
   */
  redact: z.array(z.string().min(2)).default([]),
  sources: z.array(frontPageSourceSchema).min(1, "the front page needs at least one source"),
  source_pair: z.boolean().optional(),
  /**
   * Card TS1 (contract multi-node §14.11): the owner's saved titles (a sample of at most 300, sealed for each other confirmed node) go with `job-front-page`'s state, so a page made on
   * a node that cannot read them is chosen with the same taste. Off unless true (absent is off), on every node; off takes the key out of the state at the next write.
   */
  taste_sample: z.boolean().optional(),
  /**
   * M34: a read-only mirror of the page, published to Firestore for the hosted,
   * Google-signed-in copy. Off unless `enabled`; `key_file` names the service
   * account key's path through .env (`env:FIREBASE_SERVICE_ACCOUNT_FILE`), and
   * the daemon alone reads the key, as it reads googlong's.
   */
  publish: z
    .strictObject({
      enabled: z.boolean().default(false),
      project: z.string().regex(/^[a-z][a-z0-9-]{4,29}$/, "must be a Firebase project id such as onebrowser"),
      key_file: secretRefSchema,
    })
    .optional(),
});

/**
 * A further page of the same machinery (plan 6ad784c): its own sources, path and
 * hour, everything else the front page's — model, key, redaction, retention,
 * publishing, time zone, thinking budget and byte caps. `front_page` itself is
 * the page `front` at /frontpage.
 */
export const pageSchema = z.strictObject({
  /** A slug that starts with a letter, so it never reads as a day's directory; `front` is the front page's. */
  id: z
    .string()
    .regex(/^[a-z][a-z0-9-]*$/, "must be a slug that starts with a letter, such as localnews")
    .refine((id) => id !== "front", "front is the front page's own id"),
  /** Where the page is served, one segment: /localnews. */
  path: z.string().regex(/^\/[a-z][a-z0-9-]*$/, "must be one path segment such as /localnews"),
  label: z.string().min(1),
  /** Absent, the front page's own: front_page.enabled. */
  enabled: z.boolean().optional(),
  /** The local hour of its daily run; absent, the front page's. */
  hour: z.number().int().min(0).max(23).optional(),
  sources: z.array(frontPageSourceSchema).min(1, "a page needs at least one source"),
});

/**
 * Tailnet readers, M37 (9 October 2026): logins that may read without the
 * token. A listed identity gets the front page and what it fetches, and /via
 * including a device sign-in on identity; never the dashboard, a live view, an
 * API write or the CDP proxy. Identity is derived as `ui_identity`'s is, and
 * compared case-insensitively. Empty by default, which grants nothing.
 */
export const readersSchema = z.array(z.string().trim().min(3, "must be a tailnet login such as someone@example.com"));

/**
 * The bitsin open mode, M38 (12 October 2026): onebrowser's reader view
 * printed to a PDF and posted to bitsin's ingest endpoint. `url` and `secret`
 * are references, read through the secrets module; an empty or absent url
 * switches the mode off. `readers` are the tailnet logins it is offered to,
 * matched lower-cased; the token holder is offered it as the first of them.
 */
export const bitsinSchema = z.strictObject({
  url: secretRefSchema,
  secret: secretRefSchema,
  readers: z
    .array(z.string().trim().min(3, "must be a login such as someone@example.com").transform((login) => login.toLowerCase()))
    .default([]),
});

/**
 * A model a bmoreTGIF stage is asked on (plan cd0de70). An OpenAI-compatible
 * one names its https base URL and its key by reference (`NOUS_API_KEY` reads
 * as `env:NOUS_API_KEY`), never by value; a Gemini one uses the front page's
 * key and names neither. A fallback of the same provider takes the first's
 * URL and key when it names none.
 */
const stageModelFields = {
  provider: z.enum(["gemini", "openai-compatible"]),
  model: z.string().min(1),
  base_url: z
    .string()
    .url()
    .refine((url) => url.startsWith("https://"), "must be an https URL")
    .optional(),
  key: z
    .preprocess((value) => (typeof value === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(value) ? `env:${value}` : value), secretRefSchema)
    .refine((ref) => !ref.startsWith("value:"), "the key is a secret: put it in .env and name it, NOUS_API_KEY or env:NOUS_API_KEY")
    .optional(),
};
type StageModelFields = { provider: "gemini" | "openai-compatible"; base_url?: string | undefined; key?: string | undefined };
const stageModelProblems = (model: StageModelFields, inherited: StageModelFields | null, add: (message: string, path: string) => void) => {
  if (model.provider === "gemini") {
    if (model.base_url) add("a Gemini model names no base_url", "base_url");
    if (model.key) add("a Gemini model uses the front page's key and names none", "key");
    return;
  }
  const from = inherited?.provider === "openai-compatible" ? inherited : null;
  if (!model.base_url && !from?.base_url) add("an openai-compatible model needs its base_url", "base_url");
  if (!model.key && !from?.key) add("an openai-compatible model needs its key's name, such as NOUS_API_KEY", "key");
};
export const bmoretgifStageModelSchema = z.strictObject({ ...stageModelFields, fallback: z.strictObject(stageModelFields).optional() }).superRefine((model, ctx) => {
  const add = (prefix: string[]) => (message: string, path: string) => ctx.addIssue({ code: "custom", message, path: [...prefix, path] });
  stageModelProblems(model, null, add([]));
  if (model.fallback) stageModelProblems(model.fallback, model, add(["fallback"]));
});
export type BmoretgifStageModel = z.infer<typeof bmoretgifStageModelSchema>;

export const bmoretgifSchema = z.strictObject({
  enabled: z.boolean().default(false),
  hour: z.number().int().min(0).max(23).default(4),
  timezone: z
    .string()
    .default(() => ownZone())
    .refine((zone) => {
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: zone });
        return true;
      } catch {
        return false;
      }
    }, "must be an IANA time zone, as Region/City"),
  /** Accepted so an old config still loads, and read by nothing: every model call is on the person's plans since 31 December 2026 (src/bmoretgif/plans.ts). */
  model: z.string().min(1).optional(),
  models: z
    .strictObject({
      ask: bmoretgifStageModelSchema.optional(),
      check: bmoretgifStageModelSchema.optional(),
      describe: bmoretgifStageModelSchema.optional(),
      image: z.strictObject({ provider: z.literal("gemini"), model: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,99}$/, "a Gemini image model's name, such as gemini-3.1-flash-image") }).optional(),
    })
    .optional(),
  /** The Drive folder the issue's doc goes into, by name; its PDF into a folder inside it named `site.name`. */
  folder: z.string().min(1).default("bmoreTGIF issues"),
  /**
   * The public site (plan 359c0b6) and the names an issue goes out under (card OS1: each copy's own, none of them built in).
   * `origin` is where readers find the site, a bare https origin; without it no feed is written and no web address is said.
   * `name` titles each issue's doc and PDF, the PDF's Drive folder and the archive link. `subscribe` is the address the doc's
   * front page gives for getting it by mail, and `join` the public page's button; each is left out when not set.
   */
  site: z
    .strictObject({
      origin: z
        .string()
        .refine((value) => {
          try {
            const url = new URL(value);
            return url.protocol === "https:" && (url.pathname === "" || url.pathname === "/") && !url.search && !url.hash;
          } catch {
            return false;
          }
        }, "must be an https origin with no path, like https://tgif.example.org")
        .transform((value) => new URL(value).origin)
        .optional(),
      name: z
        .string()
        .trim()
        .min(1)
        .max(100)
        .regex(/^[^/\\\n]+$/, "a folder and file name: no slash")
        .default(DEFAULT_SITE_NAME),
      subscribe: z.url({ protocol: /^https$/ }).optional(),
      join: z.url({ protocol: /^https$/ }).optional(),
      /** Where "Publish to the web" puts the site: a Firebase project of the owner's and its Hosting site. Without both, and without a `.firebaserc` in the source, publishing is off. */
      firebase_project: z.string().regex(/^[a-z][a-z0-9-]{3,29}$/, "a Firebase project id").optional(),
      firebase_site: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/, "a Firebase Hosting site's name").optional(),
    })
    .refine((site) => (site.firebase_project === undefined) === (site.firebase_site === undefined), "firebase_project and firebase_site go together")
    .prefault({}),
  /** The firebase CLI that publishes the site. Absent: /opt/homebrew/bin/firebase on the Mac, `firebase` on the deploy's PATH elsewhere (card P5). */
  firebase_bin: z.string().min(1).optional(),
  /**
   * M40 v2: the US Census Geocoder's one-line-address geographies endpoint,
   * named here so the daemon asks only the host the config names. Venue
   * addresses go to it, never a person's.
   */
  geocoder: z
    .string()
    .url()
    .refine((url) => url.startsWith("https://"), "must be an https URL")
    .default("https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress"),
  /**
   * M40 v2: the Google Places API (New) key, by reference, never logged. Without
   * it the place lookup is skipped and a happening keeps the Maps search link.
   */
  places_key: secretRefSchema.default("env:MAPS_API_KEY"),
  /**
   * The owner's Google account as gog knows it, and gog itself. Absent,
   * publishing and the newsletters answer "not configured". The client
   * credentials are gog's own (`config_dir`/credentials.json); the token is
   * exported per operation and never kept.
   */
  google: z
    .strictObject({
      account: z.string().trim().min(3, "must be the account gog was authorised with").transform((account) => account.toLowerCase()),
      /** Absent: /opt/homebrew/bin/gog on the Mac, ~/.local/bin/gog elsewhere (card P5). */
      gog_bin: z.string().min(1).default(() => defaultGogBin(process.platform, homedir())),
      /** gog's config dir; absent, ~/Library/Application Support/gogcli on the Mac, ~/.local/share/gogcli elsewhere. */
      config_dir: z.string().min(1).optional(),
    })
    .optional(),
  /**
   * The mail the daemon may read, by sender, for a `newsletter` source: it can
   * ask for no other. At most 20 messages and 31 days a read.
   */
  newsletters: z
    .array(
      z.strictObject({
        source: z.string().min(1),
        from: z.string().trim().min(3).transform((from) => from.toLowerCase()),
      }),
    )
    .default([]),
  /** Retired with the Apps Script bridge (23 October 2026): accepted so an old config still loads, and read by nothing. */
  bridge_url: secretRefSchema.optional(),
  bridge_secret: secretRefSchema.optional(),
  sources: bmoretgifSourcesSchema.default([]),
});

/**
 * Agentic browsing (the owner's direction and the manager's ruling, 30 October 2026): `POST /api/browse` runs a
 * browser-use prompt through headless Claude Code (`claude -p --chrome`) on the owner's subscription, driving the
 * Claude in Chrome extension in the owner's own Chrome under the extension's own policy. `devices` is the allowlist
 * of the owner's Chrome profiles on this Mac (deviceIds from list_connected_browsers, one per profile carrying the
 * extension, stable across reconnects), in preference order; a call uses the first one connected and on this Mac, and
 * fails closed when none is, whatever else is listed.
 * `effort` maps the universal 1–5 scale to models, a new model being one line; a full id pins one, a family name (card PU6) follows the checked Claude Code's own newest of that family. `policy_file`, when the desktop app's safety sections are not in a bare `claude -p`, is passed by
 * reference with --append-system-prompt-file and never restated here.
 */
const browseEffortSchema = z.strictObject({
  // Card PU6 (24 December): a family name (`fable`, `opus`, `sonnet`, `haiku`) is as good as a full id: the program itself resolves it to the newest of its family it holds, so the line never needs a hand again when a model is replaced. A full id still pins one.
  model: z.string().regex(/^(?:fable|opus|sonnet|haiku|claude-[a-z0-9-]+)$/, "must be a family name (fable, opus, sonnet, haiku) or a full model id such as claude-sonnet-5-5"),
  effort: z.enum(["low", "medium", "high", "xhigh", "max"]).optional(),
});

export const browseSchema = z.strictObject({
  /**
   * Card P1: optional, so a node that serves only the search and answer modes (they open no tab and need no Chrome) names none. A call that drives
   * Chrome (a browse call, a seat turn) on a node with none is refused by name (`no_device`, or the seat's `unavailable`), never run.
   */
  devices: z.array(z.string().regex(/^[0-9a-f-]{36}$/, "must be a deviceId from list_connected_browsers")).default([]),
  policy_file: z.string().startsWith("/", "must be an absolute path").optional(),
  /** The `claude` to run: PATH's by default. */
  binary: z.string().min(1).default("claude"),
  effort: z.strictObject({ 1: browseEffortSchema, 2: browseEffortSchema, 3: browseEffortSchema, 4: browseEffortSchema, 5: browseEffortSchema }),
});

/**
 * Subscription seats (card r1, plan 75fd8b2; the manager's addition 4): the daily catalog reading's local time and zone,
 * the per-site level table (a level 1 to 5 to a mode, the catalog's model label and an effort value), and the path of
 * the OpenRouter table ({"rows": [{site, names, openrouter}]}). Without the block the seat routes answer 503
 * not_configured.
 */
const seatLevelSchema = z.strictObject({
  mode: z.string().min(1),
  model_label: z.string().min(1),
  effort: z.string().min(1).nullable().default(null),
});
const seatSiteSchema = z.enum(["chatgpt.com", "gemini.google.com", "claude.ai"]);
/**
 * The bloomwinnow bridge (card t1, plan 03558d3): the project's web configuration, which the owner carries and the
 * manager writes, and the bridge's clocks. Without it the transport is off. The apiKey is a public web key, kept out of
 * repos all the same, and never in a logged address.
 */
const seatsBridgeSchema = z.strictObject({
  project_id: z.string().regex(/^[a-z0-9-]+$/, "must be a Firebase project id"),
  api_key: z.string().min(10),
  functions_region: z.string().regex(/^[a-z]+-[a-z]+\d+$/).default("us-central1"),
  heartbeat_s: z.number().int().min(10).max(300).default(30),
  /**
   * Whether the bridge asks bloomwinnow for seat requests (card t1-5, the manager's ruling): false, it pairs, beats and
   * writes catalogs and queries nothing. Set true when bloomwinnow says requests will open and the owner says go.
   */
  take_requests: z.boolean().default(false),
  /**
   * The Storage bucket bloomwinnow's inbox is in (card a1; contract 7b86ba2): a seat's images are uploaded there before
   * `done`; absent, no image is uploaded (an answer's `media` still counts them).
   */
  storage_bucket: z.string().regex(/^[a-z0-9][a-z0-9._-]{2,221}$/, "must be a Storage bucket name").optional(),
});

/** One limit, characters: a positive whole number (card e1, the manager's ruling on c2). */
const seatLimitSchema = z.number().int().positive();
const seatLimitsSchema = z.strictObject({ input_chars: seatLimitSchema.optional(), reply_chars: seatLimitSchema.optional() });

export const seatsSchema = z.strictObject({
  read_at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "must be HH:MM").default("04:15"),
  /**
   * How many days a site's reading stands before the slot reads it again (card rd1, plan of 11 November: a daily
   * reading of all three sites cost about half a point of the seven-day window). 1 is daily; on demand stays.
   */
  read_every_days: z.number().int().min(1).max(60).default(7),
  /**
   * Card L3b: whether the daily slot (`read_at`) reads the three web sites on its own. Default true, as the mini runs. A second node that has a
   * `seats` block only for its bridge sets false: it has no signed-in chat sites to read, and the reading would open them (on demand, POST
   * /api/seats/read, still works). Read every minute, so a reload applies it.
   */
  scheduled_readings: z.boolean().default(true),
  /**
   * Card c1: one test turn a site a day at level 1, after that site's scheduled reading has stored; off by default.
   */
  daily_test: z.boolean().default(false),
  /** The most seat turns started in a day (in `timezone`), by the route and the bridge together (card t1-5). */
  daily_turns: z.number().int().min(0).max(1000).default(30),
  timezone: z.string().min(1).default(() => ownZone()),
  levels: z.partialRecord(seatSiteSchema, z.partialRecord(z.enum(["1", "2", "3", "4", "5"]), seatLevelSchema)).default({}),
  /**
   * Card a1 (contract 1.3.19-draft, §5.4): the mode the owner names as the owner's agentic harness, site by site, published as
   * `agentic: true` on that mode of the catalog. A mode id the site's table does not hold is a config error at load.
   */
  agentic: z
    .partialRecord(seatSiteSchema, z.string().min(1))
    .superRefine((table, ctx) => {
      for (const [site, id] of Object.entries(table) as [keyof typeof SITE_RULES, string][]) {
        if (!SITE_RULES[site].modes.some((m) => m.id === id)) ctx.addIssue({ code: "custom", path: [site], message: `${site} has no mode "${id}" in its table (it has ${SITE_RULES[site].modes.map((m) => m.id).join(", ")})` });
      }
    })
    .optional(),
  openrouter_table: z.string().startsWith("/", "must be an absolute path").nullable().default(null),
  /**
   * The sites whose plainest turn (chat, the model as found or a named one the page already shows, text in and text out) onebrowser's own extension works first, with no AI model
   * (src/seats/page-turn.ts); any other request, and one it could not begin, goes to Claude's driver. None by default. Read at each turn.
   */
  page_driver: z.array(z.enum(["gemini.google.com", "chatgpt.com", "claude.ai"])).default([]),
  /**
   * Texts read aloud on Google AI Studio's speech page by onebrowser's own extension, on the owner's plan (src/seats/speech.ts). Absent: off. On one computer only, since the
   * day's figures are kept here. `daily`, `gap_s` and `max_chars` are ours: Google publishes no figure for the page, and 3,837 characters is the longest text measured.
   */
  speech: z
    .strictObject({
      daily: z.number().int().min(1).max(200).default(60),
      gap_s: z.number().int().min(5).max(3600).default(20),
      max_chars: z.number().int().min(1).max(4000).default(4000),
    })
    .optional(),
  /**
   * Card CK1: the contract repository kept current by the daemon in a clone of its own (src/contract/clone.ts): `remote` is what git is given (https, ssh, `git@host:path`, a local path or `file://`),
   * `dir` the folder it lives in (the folder `openrouter_table` names a file of), `branch` the one branch it follows. Absent: off. The remote is never logged and git's words never go into an event.
   */
  contract_clone: z
    .strictObject({
      // An https address has no user part (no `name:token@`): a sign-in inside the address would put a secret into this file. ssh addresses keep theirs (`git@host:`, `ssh://git@host/`).
      remote: z
        .string()
        .regex(/^(https:\/\/[^/@\s]+\/\S*|ssh:\/\/\S+|git@[A-Za-z0-9.-]+:\S+|file:\/\/\S+|\/\S+)$/, "must be an https address without a user part, an ssh address, git@host:path, file:// or an absolute path"),
      dir: z.string().startsWith("/", "must be an absolute path"),
      branch: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/, "must be a branch name").default("main"),
    })
    .optional(),
  bridge: seatsBridgeSchema.optional(),
  /** The address of the service "Connect" on this computer's page connects to; absent, `PAIRED_SERVICE`. For somebody who runs a copy of it. Read when the button is pressed. */
  service_page: z.url({ protocol: /^https$/ }).optional(),
  /**
   * How much a call may carry, by site, each mode's own winning field by field (card e1; contract 1ab40f2): published on
   * the catalog (withLimits), never stored with a reading; an input over its `input_chars` is refused `too_large`.
   */
  /** The owner's Chrome's download folder, where a site's image arrives (card a1); absent, ~/Downloads. */
  downloads_dir: z.string().min(1).optional(),
  limits: z.partialRecord(seatSiteSchema, seatLimitsSchema.extend({ modes: z.record(z.string().min(1), seatLimitsSchema).optional() })).optional(),
});

/**
 * Program seats (plan 09565ab; contract proposals/program-seats.md §11, §12): the labs' own command-line programs run on
 * the owner's plans. Off by default. `parallel` is the most turns a surface runs at once and `parallel_total` the most
 * across every surface (2 and 3, the manager's figures; raised only by the manager, once measured).
 */
/** Card K1: the ceiling a measured figure may take in config, per surface and in all (the ramp's highest steps: 4 and 6). */
export const PROGRAM_PARALLEL_MAX = 4;
export const PROGRAM_PARALLEL_TOTAL_MAX = 6;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z$/;
export const PROGRAM_SURFACE_IDS = ["claude-code", "codex", "opencode", "hermes", "antigravity"] as const;
const programLevelSchema = z.strictObject({ model: z.string().min(1), effort: z.string().min(1) });
export const programSurfaceSchema = z.strictObject({
  /** claude-code and codex are on unless this says false; opencode, hermes (contract §10) and antigravity (§17) are on only when it says true. */
  enabled: z.boolean().optional(),
  /** opencode and hermes only: the models the owner lists for it, with the efforts each has (the program's own list is fetched over the network). */
  models: z.array(z.strictObject({ id: z.string().min(1), label: z.string().min(1).optional(), efforts: z.array(z.string().min(1)).optional() })).optional(),
  /** The program's own path; absent, the one it is installed at. */
  binary: z.string().refine(isAbsolute, "must be an absolute path").optional(),
  default_model: z.string().min(1).optional(),
  /**
   * Card C1 (contract program-seats §23), codex only: audio goes to Codex Cloud through a private GitHub repo of the owner's. `repo` is
   * `owner/name`; each turn's audio is pushed to its main (the cloud checks out the default branch only). Absent, codex's audio takes
   * the program's own path as before.
   */
  cloud_audio: z.strictObject({ repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/, "repo is owner/name") }).optional(),
  /**
   * Card CO1 (contract program-seats §38), claude-code only: the connectors of the person's claude.ai account that a turn asking for them has. Absent or empty: none, as before.
   * `name` and `url` as `claude mcp list` prints them; `reads` the tools a turn may use; `others` the ones it isn't offered. A tool in neither list is refused when it is called.
   * Read live.
   */
  connectors: z
    .array(
      z
        .strictObject({
          name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,59}$/, "a connector's name as claude.ai shows it"),
          url: z.string().regex(/^https:\/\/[A-Za-z0-9.-]+(\/[A-Za-z0-9._~%\/-]*)?$/, "an https address with no query, no sign-in part and no *"),
          reads: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "a tool's bare name")).min(1),
          others: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "a tool's bare name")).default([]),
        })
        .refine((c) => !c.others.some((t) => c.reads.includes(t)), { message: "a tool is in reads or in others, not in both", path: ["others"] }),
    )
    .refine((list) => new Set(list.map((c) => c.name)).size === list.length, "a connector is named twice")
    .optional(),
  /**
   * Card FP1 (contract program-seats §31): the document types a turn of ours ON THIS MACHINE has read with this program, and when; `pdf_pictures` says
   * whether it read a pdf page that is only a picture. A finding of the machine, so it stands in its own config and never in the code: what one machine's
   * program reads, the other's need not. `scripts/measure-documents.mjs` runs the turn and prints these lines. Absent, no document is taken. Read live.
   */
  documents: z
    .strictObject({
      reads: z.array(z.enum(["pdf", "docx", "xlsx"])).min(1).refine((list) => new Set(list).size === list.length, "a type is named twice"),
      pdf_pictures: z.boolean().optional(),
      measured_at: z.string().regex(ISO_TIME, "measured_at is a UTC time, YYYY-MM-DDTHH:MM:SSZ"),
    })
    .refine((d) => d.reads.includes("pdf") === (d.pdf_pictures !== undefined), { message: "pdf_pictures goes with pdf: true where a page that is only a picture was read, false where it was not", path: ["pdf_pictures"] })
    .optional(),
  /**
   * Card H8 (contract program-seats §27), hermes only: whether the daemon measures the listed models with its fixed battery (ten turns on each, on
   * plan credit) and publishes the figures as `measured`. Absent or false, it does not.
   */
  battery: z.boolean().optional(),
  /**
   * Card K1 (contract program-seats §28): the most turns this surface runs at once, in place of `programs.parallel`, and when it was
   * measured (`scripts/concurrency-ramp.mjs`; the manager writes both). With both, the catalog's `parallelBasis` is "measured"; `parallel`
   * alone is "declared". Read live: a turn already running is never cut.
   */
  parallel: z.number().int().min(1).max(PROGRAM_PARALLEL_MAX).optional(),
  parallel_measured_at: z.string().regex(ISO_TIME, "parallel_measured_at is a UTC time, YYYY-MM-DDTHH:MM:SSZ").optional(),
  /**
   * Card N2, third commit (contract proposals/multi-node.md §10.10): the account's figure for this surface across every node, which the OLD
   * `catalog/{surface}` states as its `parallel` while bloomwinnow reads only the old paths; `nodes/{node}/catalog/{surface}` states this
   * node's own `parallel` (the pool's, enforced as ever). At least `parallel` and at most the ceiling; absent, the old catalog states `parallel`.
   * Nothing but that one document reads it. Read live.
   */
  parallel_account: z.number().int().min(1).max(PROGRAM_PARALLEL_MAX).optional(),
  /**
   * Card P2 (the manager's, 23 December 2026; contract multi-node §13.3): the other nodes' shares of this account, by node name (`{ linuxbox: 1 }` on the
   * mini, `{ mini: 3 }` on linuxbox). This node's own share is `parallel`, and the account's whole figure is `parallel_account`, which must be named and must
   * hold every share. While a node named here has been gone for as long as a hold takes to expire (117 s, read from its own heartbeat), this node may use its
   * share too, and never more than `parallel_account`; when it returns the share goes back, and the turns the two nodes report running count against the one
   * figure. A peer whose heartbeat cannot be read is not gone: this node keeps to its own share. Read live. Absent: no share is ever borrowed, as before.
   */
  parallel_peers: z.record(z.string().regex(/^[a-z0-9-]{1,32}$/, "a node name: lower-case letters, digits and hyphens, up to 32"), z.number().int().min(1).max(PROGRAM_PARALLEL_MAX)).optional(),
  /**
   * Front-door card F1 (contract proposals/inference-front-door.md §12.2): whether the plan trains on what is sent, from the plan's own
   * data settings, set here by the manager; published in the catalog as `trains`. Absent, the catalog says null (not known).
   */
  trains: z.boolean().optional(),
  /** When `trains` was read, a date (YYYY-MM-DD) or a time (ISO, UTC); published as `trainsReadAt`. Meaningful only with `trains`. */
  trains_read_at: z.string().regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z)?$/, "trains_read_at is a date, YYYY-MM-DD, or a UTC time, YYYY-MM-DDTHH:MM:SSZ").optional(),
  /**
   * The owner's levels 1 to 5 on this surface, each a model and an effort, copied into its catalog document (plan
   * 6 December 2026). claude-code's are checked here against its own table; codex's models are the program's own cache
   * and are checked when the catalog is built, where one that does not hold is left out and said.
   */
  levels: z
    .strictObject({
      "1": programLevelSchema.optional(),
      "2": programLevelSchema.optional(),
      "3": programLevelSchema.optional(),
      "4": programLevelSchema.optional(),
      "5": programLevelSchema.optional(),
    })
    .optional(),
});
export const programsSchema = z
  .strictObject({
    enabled: z.boolean().default(false),
    /**
     * Card OS1: a request that arrives from the cloud may name a permission level that skips the program's checks or its sandbox (`SKIP_LEVELS`). Absent or false it is
     * refused; turns asked for on this computer are not affected. It does not make a cloud harmless: hermes at its ordinary level runs any command it doesn't flag, and
     * opencode's ordinary level isn't measured. Read live.
     */
    cloud_may_skip_permissions: z.boolean().optional(),
    /**
     * Whether a request that arrives from the cloud may use a program's own tools (its shell, this computer's files) and the web sites signed in here. Absent or false, it is answered
     * as a question typed on this computer's page is: from the web and what it was sent, by a program that something other than words keeps from this computer
     * (`AskService.fromCloud`). A person who connects their computer hasn't thought of whoever gets into that account later. Read live.
     */
    cloud_may_use_tools: z.boolean().optional(),
    parallel: z.number().int().min(1).max(PROGRAM_PARALLEL_MAX).default(2),
    /**
     * Card NU1: look for each program where installers put them (the PATH first), where neither `binary` nor its usual place has it. Off unless set, so a machine whose paths are
     * written keeps to them; the first settings of a new computer set it.
     */
    find: z.boolean().optional(),
    parallel_total: z.number().int().min(1).max(PROGRAM_PARALLEL_TOTAL_MAX).default(3),
    /**
     * For a computer that is to be the last choice, such as a laptop whose lid gets closed: it leaves a request from the paired service for another computer that
     * is awake, can answer it and has room, for a few seconds longer than the others need to find it (`TAKES_LAST_MS`). Where there is none it takes the request at
     * once. Questions asked on its own page are not affected. Read live.
     */
    take_last: z.boolean().optional(),
    /**
     * Card PU3 (24 December 2026): the programs this machine's own update round may keep current, read live; empty by default, so nothing updates by itself until it is set. Per machine
     * (the mini: claude-code and antigravity; linuxbox: hermes), and **meant to differ**: docs/config-differences lists it, so one machine's list is not a new difference. A surface
     * with a `binary` of the owner's in this config is not updated whatever this says (it says so once). Codex is not on the list: it lives inside the ChatGPT app.
     */
    update_rounds: z.array(z.enum(["claude-code", "opencode", "hermes", "antigravity"])).default([]),
    /** Card K1 (§28): when `parallel_total` was measured; with it the heartbeat's `programTotal.basis` is "measured", without it "declared". */
    parallel_total_measured_at: z.string().regex(ISO_TIME, "parallel_total_measured_at is a UTC time, YYYY-MM-DDTHH:MM:SSZ").optional(),
    /**
     * Card P2: the most program turns in all while a surface is using a gone node's share (`parallel_peers`); at least `parallel_total`. Absent, the total
     * stays as it is: a share borrowed cannot raise the machine's own ceiling, and a node whose total is 1 runs one turn at a time whatever it borrows.
     */
    parallel_total_borrowed: z.number().int().min(1).max(PROGRAM_PARALLEL_TOTAL_MAX).optional(),
    surfaces: z.strictObject({ "claude-code": programSurfaceSchema.optional(), codex: programSurfaceSchema.optional(), opencode: programSurfaceSchema.optional(), hermes: programSurfaceSchema.optional(), antigravity: programSurfaceSchema.optional() }).default({}),
  })
  .superRefine((programs, ctx) => {
    if (programs.parallel_total_borrowed !== undefined && programs.parallel_total_borrowed < programs.parallel_total) ctx.addIssue({ code: "custom", path: ["parallel_total_borrowed"], message: `parallel_total_borrowed (${programs.parallel_total_borrowed}) cannot be below parallel_total (${programs.parallel_total})` });
    for (const surface of PROGRAM_SURFACE_IDS) {
      const chosen = programs.surfaces[surface]?.default_model;
      if (chosen !== undefined) {
        const path = ["surfaces", surface, "default_model"];
        if (surface !== "opencode") ctx.addIssue({ code: "custom", path, message: `default_model is for opencode only (${surface} runs its own default)` });
        else if (!(programs.surfaces[surface]?.models ?? []).some((m) => m.id === chosen)) ctx.addIssue({ code: "custom", path, message: `default_model "${chosen}" is not one of opencode's listed models; list it under models, or remove default_model` });
      }
      const account = programs.surfaces[surface]?.parallel_account;
      const share = programs.surfaces[surface]?.parallel ?? programs.parallel;
      if (account !== undefined && account < share) ctx.addIssue({ code: "custom", path: ["surfaces", surface, "parallel_account"], message: `parallel_account (${account}) is the account's figure across nodes and cannot be below this node's parallel (${share})` });
      const peers = programs.surfaces[surface]?.parallel_peers;
      if (peers !== undefined && Object.keys(peers).length > 0) {
        const held = Object.values(peers).reduce((sum, n) => sum + n, 0);
        if (account === undefined) ctx.addIssue({ code: "custom", path: ["surfaces", surface, "parallel_peers"], message: "parallel_peers needs this surface's parallel_account beside it: the account's whole figure that the shares are parts of" });
        else if (share + held > account) ctx.addIssue({ code: "custom", path: ["surfaces", surface, "parallel_peers"], message: `this node's parallel (${share}) and the peers' shares (${held}) come to ${share + held}, above parallel_account (${account})` });
      }
      if (programs.surfaces[surface]?.parallel_measured_at !== undefined && programs.surfaces[surface]?.parallel === undefined) ctx.addIssue({ code: "custom", path: ["surfaces", surface, "parallel_measured_at"], message: "parallel_measured_at needs this surface's parallel beside it" });
      if (programs.surfaces[surface]?.battery !== undefined && surface !== "hermes") ctx.addIssue({ code: "custom", path: ["surfaces", surface, "battery"], message: "battery is for hermes only" });
      if (programs.surfaces[surface]?.connectors !== undefined && surface !== "claude-code") ctx.addIssue({ code: "custom", path: ["surfaces", surface, "connectors"], message: "connectors is for claude-code only" });
      if (programs.surfaces[surface]?.cloud_audio !== undefined && surface !== "codex") ctx.addIssue({ code: "custom", path: ["surfaces", surface, "cloud_audio"], message: "cloud_audio is for codex only" });
      // Card H1: hermes's models are Nous Portal ids, `vendor/model`; a bare name is refused here, by name, before it reaches the portal's 404.
      if (surface === "hermes") {
        (programs.surfaces[surface]?.models ?? []).forEach((m, i) => {
          const wrong = hermesModelProblem(m.id);
          if (wrong) ctx.addIssue({ code: "custom", path: ["surfaces", surface, "models", i, "id"], message: wrong });
        });
      }
      for (const [n, level] of Object.entries(programs.surfaces[surface]?.levels ?? {})) {
        if (!level) continue;
        const path = ["surfaces", surface, "levels", n];
        // Card PU6: an effort is a word; which of them a model takes is the model's own list's to say (the catalog leaves out a level whose model does not offer it, and says so), not a table of ours that goes stale.
        if (surface !== "opencode" && !/^[a-z][a-z0-9_-]{0,30}$/.test(level.effort)) ctx.addIssue({ code: "custom", path: [...path, "effort"], message: `${surface} has no effort "${level.effort}": an effort is one lower-case word (the model's own list says which it takes)` });
        if (surface === "hermes") {
          const wrong = hermesModelProblem(level.model);
          if (wrong) ctx.addIssue({ code: "custom", path: [...path, "model"], message: wrong });
        }
        // Card PU2: our table is a fallback, not the program's list. An alias or a table id passes; so does any well-formed `claude-…` id (the program's own list, read from its binary, decides at run time and a level it does not hold is left out and said).
        if (surface === "claude-code" && !CLAUDE_MODELS.some((m) => m.id === level.model) && !claudeIdWellFormed(level.model)) ctx.addIssue({ code: "custom", path: [...path, "model"], message: `claude-code has no model "${level.model}", and it is not shaped like an id (claude-<family>-<version>) or one of its aliases (fable, opus, sonnet, haiku)` });
      }
    }
  });
export type ProgramsConfig = z.infer<typeof programsSchema>;

/** Card NU1: the question box. `order` is who is asked, in turn, in place of the table's own order (src/ask/order.ts); a program it leaves out isn't asked. */
export const askSchema = z.strictObject({
  order: z
    .array(z.enum(ASKABLE, { error: (issue) => { const out = NOT_ASKED.find((p) => p.surface === issue.input); return out ? `${out.name} isn't asked: ${out.why}` : undefined; } }))
    .min(1)
    .refine((names) => new Set(names).size === names.length, "names a program twice")
    .optional(),
  /** Off unless set: OpenCode may search the web; your search words go to the search company TinyFish, on your own TinyFish key if OpenCode has one. Without it OpenCode is passed over. */
  opencode_search: z.boolean().optional(),
  /** Codex may be asked although the owner's own instructions file goes along with each question (their AGENTS.md; codex has no switch against it). Absent is no. */
  codex_instructions: z.boolean().optional(),
  /** The AI sites a question typed on this computer may go to, in the person's own Chrome where they are signed in (src/ask/in-chrome.ts); written by their press on the page. Absent, none. */
  in_chrome: z.array(z.enum(ASK_SITES.map((s) => s.site))).refine((sites) => new Set(sites).size === sites.length, "names a site twice").optional(),
});
export type AskConfig = z.infer<typeof askSchema>;

/**
 * Card NU5 (docs/new-users-cloud.md): the shared page whose codes this computer takes. Absent, none is: nothing is signed into and nothing
 * is called. It is the published page's address (https), and the computer reads the page's own Firebase configuration from it.
 */
export const homeSchema = z.strictObject({ page: z.url({ protocol: /^https$/ }) });
export type HomeConfig = z.infer<typeof homeSchema>;

/**
 * The owner's AI payments (card P2, plan 3b3a8e2). `subscriptions` are the plans the owner pays a flat fee for, written by
 * the manager from what the owner says; `surfaces` names catalog sites and program surfaces, whose allowance readings onebrowser
 * already keeps. `publish` turns on writing the profile document to bloomwinnow (off until its rules are live).
 */
export const paymentsSubscriptionSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "an id is lower-case letters, digits and hyphens"),
  provider: z.string().min(1).max(40),
  plan: z.string().min(1).max(80),
  surfaces: z.array(z.string().min(1).max(60)).default([]),
  /** The day the plan renews, YYYY-MM-DD, shown and published as written. */
  renews: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "renews is a date, YYYY-MM-DD").optional(),
});
export const paymentsSchema = z
  .strictObject({
    subscriptions: z.array(paymentsSubscriptionSchema).default([]),
    /**
     * Card OS1: a key added without saying may be sealed to the cloud. Absent or false, a new key stays on this computer unless the one adding it says `shared`.
     * Read live.
     */
    keys_shared_by_default: z.boolean().optional(),
    publish: z.boolean().default(false),
    /**
     * Card D2: the daily slot that reads each provider's account page in the owner's Chrome. Off until the manager has seen a reading; the owner's Read now works either way.
     * Card NB1: `true`, `false`, or a list of page ids (`[nous:billing]`): only the listed pages are ever opened, by the daily pass, the button and the hermes plan-credit
     * reads. A node that is not the mini says the one page it needs. An id that is no page is an error.
     */
    pages: z.union([z.boolean(), z.array(z.string().min(1))]).default(false),
    /**
     * onebrowser's own extension reads the account pages first, with no AI model (src/payments/page-code.ts). While a page's figures have not yet agreed with Claude's
     * on two visits, Claude reads it as well and its figures are the ones kept; after that Claude never opens the page again. Read at each visit.
     */
    pages_code: z.boolean().optional(),
    /** The slot's local time (the seats block's timezone), after the seat readings' 04:15. */
    pages_at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "pages_at is a time, HH:MM").optional(),
    /** Card D2 widened: once an hour, ask Codex's own app-server for the plan's windows (spends no allowance). A program's own turns report their windows whatever this says. */
    program_limits: z.boolean().default(false),
    /** Card P3: seal the keys marked shared for bloomwinnow's cloud (libsodium sealed box, to its published public key). Off until the manager turns it on; `.env` keys are never sealed whatever this says. */
    seal: z.boolean().default(false),
    /** Card P3: while present, only these accounts are sealed (a first proof with one key). Absent: every shared Keychain account. */
    seal_only: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "an account id is lower-case letters, digits and hyphens")).optional(),
    /** Card P4: read the spend bloomwinnow's Functions report (users/{owner}/bridge/v1/spend/*) once a minute on the bridge's heartbeat, sum it per account per day, and stop an account at its daily cap. Off until bloomwinnow's B4 writes. */
    spend: z.boolean().default(false),
  })
  .superRefine((payments, ctx) => {
    if (Array.isArray(payments.pages)) {
      const known = new Set(allPages().map((page) => page.id));
      for (const [i, id] of payments.pages.entries()) {
        if (!known.has(id)) ctx.addIssue({ code: "custom", path: ["pages", i], message: `"${id}" is no account page; the pages are ${[...known].join(", ")}` });
      }
    }
    const seen = new Set<string>();
    for (const [i, sub] of payments.subscriptions.entries()) {
      if (seen.has(sub.id)) ctx.addIssue({ code: "custom", path: ["subscriptions", i, "id"], message: `subscription id "${sub.id}" is listed twice` });
      seen.add(sub.id);
    }
  });
export type PaymentsConfig = z.infer<typeof paymentsSchema>;

export const configSchema = z.strictObject({
  version: z.literal(1),
  /**
   * Card N1 (contract proposals/multi-node.md §10.1): this daemon's name among the nodes bloomwinnow's bridge knows, 1 to 24 of a to z, 0 to 9 and
   * `-`. The mini is `mini`. Read at start (a change takes a restart).
   * Card TM1: required with `holds.enabled` or `seats.bridge` (load.ts): a second machine whose config lacked the line acted as the mini. A machine alone may
   * leave it out, and is then `mini` as before.
   */
  node: z.string().regex(/^[a-z0-9-]{1,24}$/, "node is 1 to 24 of a-z, 0-9 and -").optional(),
  /**
   * Card NU2: `true` says that no other computer runs onebrowser with these accounts. It then does everything the accounts on it allow by itself: the pages, the keep-alives, the
   * readings, the payments. Without it, a computer that isn't the mini leaves what no hold governs to the other one. Read live. Beside settings that name another computer or a shared record it doesn't count (src/config/load.ts).
   */
  only_computer: z.boolean().optional(),
  /**
   * Piece 1 of docs/joining.md: the person's computers that run onebrowser, this one among them, by their `node` names; the same line on each. Each program's turns
   * are then divided among them through the shared page (`home.page`), an odd one to whoever stands earlier (src/computers/turns.ts); a program with `parallel_peers`
   * stays as written there. The first one does the work that is done once for all; with a paired service, `holds.peers`, where it isn't written, names the others with
   * nothing shared. Read live. A build from before 26 December 2026 refuses this line.
   */
  computers: z
    .array(z.string().regex(/^[a-z0-9-]{1,24}$/, "a computer's name is its `node`: 1 to 24 of a-z, 0-9 and -"))
    .min(2, "name at least two computers, this one among them, or leave the line out")
    .max(10)
    .refine((list) => new Set(list).size === list.length, "a computer is named twice")
    .optional(),
  /**
   * Card N2 (contract proposals/multi-node.md §9, §10): `programs` starts only the store, config, the program service and the bridge's
   * program side (src/main-programs.ts): no Chrome, no web seats, no consumers, no payments, and no `anon` profile required. Absent, the
   * start is the whole daemon's, as before. Read at start.
   */
  role: z.enum(["programs"]).optional(),
  /**
   * Card L1: the full path of the Chrome the daemon starts. Optional, and absent on the mini, where the browser is the one at
   * `/Applications/Google Chrome.app/…`. Absent on Linux, the first of google-chrome-stable, google-chrome and chromium found on PATH is
   * used. Read when a profile's browser is created, so a change takes a restart.
   */
  chrome_binary: z.string().regex(/^\//, "chrome_binary is the browser's full path, starting with /").optional(),
  /**
   * Cards L3a and L3b: whether every profile's Chrome starts headless (`--headless=new`, a flag the daemon already carries). Absent, the daemon
   * decides when it starts (`src/chrome/display.ts`): headed on a Mac, headed on Linux when WAYLAND_DISPLAY or DISPLAY is in its environment,
   * else headless; the profile list says which each Chrome is. `true` or `false` overrides that. A site may treat a headless browser differently, so
   * a node that reads real sites with a display has no reason to say `true`. Read when a profile's browser is created, so a change takes a restart.
   */
  chrome_headless: z.boolean().optional(),
  /**
   * Card OS1: the LaunchAgent's label on a Mac; absent, `local.onebrowser`. The install, uninstall and restart scripts read this line
   * themselves, so write it at the top level on one line. An agent already installed under another label needs its label here.
   */
  launchd_label: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/, "a launchd label: letters, digits, dots, hyphens").optional(),
  /** One link at the foot of the start page, in a new tab: its words and its address. Absent, there is none. Takes a reload of the settings and of the page. */
  footer_link: z.strictObject({ text: z.string().trim().min(1).max(60), url: z.string().url().regex(/^https:\/\//, "an https address") }).optional(),
  /** Card OS1: where the daily copy of the store goes, such as a second drive's folder; `off` for none. Absent, `backups` in the data folder. Read at start. */
  backup_dir: z.string().regex(/^(\/|off$)/, "backup_dir is a folder's full path, starting with /, or off").optional(),
  /** How many of its own copies of the store `scripts/go-live.mjs` keeps, the newest: the older ones are deleted for good once a new build runs. Absent, all stay. */
  release_copies: z.number().int().min(2).max(100).optional(),
  /**
   * Card OS1: folders for the trial scripts (`scripts/concurrency-ramp.mjs`, `scripts/battery-run.mjs`), which run from a shell without the
   * daemon's environment: `data_dir`, the daemon's data folder; `out_dir`, a folder the ramp's output must go under.
   */
  trial: z
    .strictObject({
      data_dir: z.string().regex(/^\//, "a full path").optional(),
      out_dir: z.string().regex(/^\//, "a full path").optional(),
    })
    .optional(),
  /**
   * Card P7: on a Hyprland desktop (Linux), the workspace the windows of the daemon's own Chromes open on, never taking the focus and drawing while
   * hidden (`src/chrome/hyprland.ts`): a number, or a special workspace by name (`special:onebrowser`), which no key lands on by accident. Absent,
   * windows stay where the desktop puts them. A hand-off's window is left alone. Takes a reload, for windows opened after it.
   */
  chrome_workspace: z.union([z.number().int().min(1).max(99), z.string().regex(/^special:[a-z0-9_-]{1,32}$/, "chrome_workspace is a number from 1 to 99 or special:<name>")]).optional(),
  /**
   * Card R1 (contract proposals/multi-node.md §11): one holder per paced identity across the nodes. Absent, or `enabled` not true, nothing here
   * runs and the daemon is as it was: no hold document is read or written, no request is held back, no pacer has a gate. Read at start;
   * `prefer` is read at every tick, so the owner moves a hold by editing the config.
   */
  holds: z
    .strictObject({
      enabled: z.boolean().default(false),
      /** The identities this node governs by hold: a request or an internal use of one is allowed only while this node holds it. */
      identities: z.array(z.string().regex(/^[a-z0-9-]{1,32}$/)).min(1).default(["anon", "gsearch", "abcd-video"]),
      /**
       * identity → the node it lives on while that node is alive (card R1g). A node named something else takes the identity only when the preferred
       * node's per-node heartbeat is older than 120 s or absent, and hands it back (`holdUntil` = now) once that heartbeat has been fresh for 60 s.
       */
      prefer: z.record(z.string().regex(/^[a-z0-9-]{1,32}$/), z.string().regex(/^[a-z0-9-]{1,24}$/)).default({}),
      /**
       * Card P3 (contract multi-node section 14.1): profiles signed in with the owner's main Google account itself (`google`, a profile claiming
       * myaccount.google.com, a `google_product` other than `search`; not every `login: google` site) that may run on a node that is not the mini, because the owner signs that account in there himself. Each must also be in
       * `identities` and `prefer`. None by default: the account never reaches a second node by accident.
       */
      main_google_account_profiles: z.array(z.string().regex(/^[a-z0-9-]{1,32}$/)).default([]),
      /**
       * The other nodes that may hold an identity: their heartbeats carry the use a standby made of it (`standbyUse`), which the holder adds to its
       * counts, and an identity no peer lists is solo here (card R1b). A list means every node for every identity; a map (card R1d), node → the
       * identities it may hold, such as `{linuxbox: [anon]}`, limits each node to those.
       */
      peers: z
        .union([
          z.array(z.string().regex(/^[a-z0-9-]{1,24}$/)),
          z.record(z.string().regex(/^[a-z0-9-]{1,24}$/), z.array(z.string().regex(/^[a-z0-9-]{1,32}$/))),
        ])
        .default([]),
      /**
       * Card G2 (contract multi-node section 13.2): a placement group's rows are kept on bloomwinnow's Firestore (`users/{uid}/bridge/v1/groups/{turnId}`),
       * read once per grouped request and claimed in one compare-and-set at the pick, so two nodes never place seats of one group on one vendor or plan.
       * On, a node that is not the mini also takes grouped requests (card G1's rule lifts), and a group's rows are never decided from local rows alone: with
       * the store unreachable the request is answered unavailable. Off (the default), local rows decide and a node other than the mini leaves a grouped
       * request. Needs `seats.bridge` (the pairing). Read live, so it changes at config.reloaded, on every node alike; turn it on where the mini runs it first.
       */
      groups_shared: z.boolean().default(false),
      /**
       * Card J1d (contract multi-node section 12.6): a run-once job's control state (day-run marks, feed due times, bmoreTGIF's source settings: a few KB, never
       * bulk) is kept on bloomwinnow's Firestore at `users/{uid}/bridge/v1/jobs/{name}` by the node that holds `job-<name>`, and read once by a node that takes the
       * hold over, forward only, before the job's first tick. A missing, stale or unreachable copy is said aloud and the job goes on as it did. Applies only to
       * the jobs named in `identities` as `job-<name>`. Needs `seats.bridge`. Read live; off by default.
       */
      jobs_state: z.boolean().default(false),
    })
    .prefault({}),
  /**
   * Card NK1 (contract proposals/node-keys.md): names this node asks its peers for beside those its other blocks refer to, for what no other
   * block names yet. `files` are the few files the daemon knows the place of by itself: `gog-client`, gog's `credentials.json`. Read live.
   */
  node_keys: z
    .strictObject({
      names: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, "the name of an env: reference")).max(40).default([]),
      files: z.array(z.enum(["gog-client"])).default([]),
    })
    .prefault({}),
  /**
   * Card H1 (contract proposals/home-fetch.md §8 and §9): the home address's archive.org work. Absent, nothing of it runs: the `home-archive` hold
   * still counts and paces the requests the daemon's own routes send there (`ia_scholar`, an anonymous `fetch`), but no `home_job` is served.
   * `job` makes the daemon able to run googlong's archive worker as a supervised child for a `home_job` request; the route itself is registered
   * only where the queue's `routes` also names `home_job` (googlong's alone). Nothing here changes a pacing figure: those are in the code.
   */
  home_archive: z
    .strictObject({
      quiet: z.string().regex(/^\d{1,2}:\d{2}-\d{1,2}:\d{2}$/, "quiet is a local window such as 03:15-05:30").default("03:15-05:30"),
      /**
       * Card O2 (contract proposals/home-fetch.md section 9.4): the seconds one page of OCR may take on this node, told to the child as
       * `ONEBROWSER_OCR_PAGE_SECONDS` beside `ONEBROWSER_OCR`; the worker sizes its OCR timeout as pages times it. Unset, nothing is passed
       * and the worker uses its own default. Read live at each spawn.
       */
      ocr_page_seconds: z.number().positive().max(30).optional(),
      /**
       * Card H3 (23 December 2026): until this time (ISO, with a zone) the Archive counts as stopped, on every path that asks its budget (the
       * child, `fetch` and `resolve` of archive.org, `ia_scholar`, `ia_save`, `ia_borrow`); listed primary hosts are unaffected. The end of a stop is
       * the later of this and the stored one. Read live. To lift a stop set this way, name a time that has passed, on each node: this node's kept
       * copy of the other's is then over for good, and a stop the Archive's own answer made still stands. While such a line is there, no stop set by hand on another
       * node is taken in; so once every node is lifted, take the line out everywhere. Taking it out without that lifts only this node's own, not a copy it has kept.
       */
      archive_not_before: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/, "an ISO time with a zone, such as 2026-12-24T13:00:00Z")
        .refine((text) => Number.isFinite(Date.parse(text)), "not a time")
        .optional(),
      primary_hosts: z
        .array(z.string().regex(/^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?)+$/, "a bare lower-case host name such as accessdata.fda.gov"))
        .max(16)
        .default([])
        .superRefine((hosts, ctx) => {
          const seen = new Set<string>();
          for (const [i, host] of hosts.entries()) {
            if (seen.has(host)) ctx.addIssue({ code: "custom", path: [i], message: `${host} is listed twice` });
            seen.add(host);
            if (host === "archive.org" || host.endsWith(".archive.org")) ctx.addIssue({ code: "custom", path: [i], message: `${host} is the Archive: its requests are the home-archive budget's own, not a primary host's` });
          }
        }),
      job: z
        .strictObject({
          /** googlong's worker build, in its installed snapshot: `<snapshot>/lib/archive/main.js`. Its working folder is the snapshot. */
          child: z.string().regex(/^\/\S+\/lib\/archive\/[A-Za-z0-9_.-]+\.js$/, "child is the absolute path of the build's lib/archive/main.js"),
          /** The child's `--max-old-space-size`, in MB. The default is the worker's own 128; a backstop above that is the owner's to name. */
          heap_mb: z.number().int().min(64).max(4096).default(128),
          /** The `ARCHIVE_*` names handed to the child, each read through the daemon's secrets (`.env`) at spawn; never logged. */
          env: z.array(z.string().regex(/^ARCHIVE_[A-Z0-9_]{1,48}$/, "a name starting ARCHIVE_")).max(24).default([]),
          /** How long one `home_job` request runs before it answers `waiting` (minutes). */
          max_run_minutes: z.number().int().min(1).max(360).default(30),
          /** How long one child may run before it is ended (minutes). */
          claim_timeout_minutes: z.number().int().min(1).max(240).default(30),
        })
        .optional(),
    })
    .optional(),
  /** Card L3b: the daemon's own upkeep. Absent, as the mini runs. */
  maintenance: z
    .strictObject({
      /**
       * One real search through `anon` per engine a week (`src/schedule/engine-probe.ts`). `false` makes none and records none: a node that must
       * make no request of its own leaves it off. Read at each maintenance tick, so a reload applies it.
       */
      engine_probes: z.boolean().default(true),
    })
    .prefault({}),
  daemon: daemonSchema.prefault({}),
  readers: readersSchema.default([]),
  bitsin: bitsinSchema.optional(),
  bmoretgif: bmoretgifSchema.optional(),
  browse: browseSchema.optional(),
  seats: seatsSchema.optional(),
  programs: programsSchema.optional(),
  /** Card NU1: the question box; absent, the table's own order. */
  ask: askSchema.optional(),
  /** Card NU5: the shared page. */
  home: homeSchema.optional(),
  /** The owner's AI payments (card P2). */
  payments: paymentsSchema.optional(),
  defaults: defaultsSchema.prefault({}),
  consumers: consumersSchema.default({}),
  front_page: frontPageSchema.optional(),
  /** Further pages beside the front page, plan 6ad784c; each takes the front page's settings. */
  pages: z.array(pageSchema).default([]),
  /** At least one is required unless `role: programs` (checked in load.ts, same words), which runs none. No line at all is the first profile, switched off (card NU1, first.ts). */
  profiles: z.array(profileSchema).default([]),
});

/** A profile's resolved pacing: the defaults with its override, and (card L1) its own recipe cadences, if any. */
export type Pacing = z.infer<typeof pacingSchema> & { engines?: z.infer<typeof enginePacingsSchema> };
export type PerDomainPacing = z.infer<typeof perDomainPacingSchema>;
export type FetchPacing = z.infer<typeof fetchPacingSchema>;
export type Breaker = z.infer<typeof breakerSchema>;
export type GoogleSso = z.infer<typeof googleSsoSchema>;
/** As load.ts gives it out: the dashboard's address is always there (card NU1). */
export type DaemonConfig = Omit<z.infer<typeof daemonSchema>, "dashboard_url"> & { dashboard_url: string };
export type GooglongConfig = z.infer<typeof consumerSchema>;
export type ConsumerConfig = z.infer<typeof consumerSchema>;
export type ConsumersConfig = z.infer<typeof consumersSchema>;
export type FrontPageConfig = z.infer<typeof frontPageSchema>;
export type FrontPageSource = z.infer<typeof frontPageSourceSchema>;
export type PageConfig = z.infer<typeof pageSchema>;
export type BitsinConfig = z.infer<typeof bitsinSchema>;
export type BmoretgifConfig = z.infer<typeof bmoretgifSchema>;
export type BrowseConfig = z.infer<typeof browseSchema>;
export type SeatsConfig = z.infer<typeof seatsSchema>;
export type SeatsBridgeConfig = z.infer<typeof seatsBridgeSchema>;
export type Defaults = z.infer<typeof defaultsSchema>;
export type FeedConfig = z.infer<typeof feedSchema>;
export type AnonProfileConfig = z.infer<typeof anonProfileSchema>;
export type SubsProfileConfig = z.infer<typeof subsProfileSchema>;
export type ProfileConfig = z.infer<typeof profileSchema>;
export type RawConfig = z.infer<typeof configSchema>;
export type ProfileClass = ProfileConfig["class"];
