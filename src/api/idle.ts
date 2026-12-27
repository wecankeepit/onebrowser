/**
 * What a profile's window says when it is doing nothing, M13.
 *
 * The owner sat down at the mini and found three overlapping windows all
 * titled `about:blank`. Which one was pgcmls? Was it signed in? Had something
 * asked for a sign-in an hour ago? The windows are parked on the second display
 * so they can be *read*, and reading three identical blanks tells you nothing.
 *
 * So an idle tab shows this instead: the profile's name, whether it is signed
 * in, when it last did anything, and any challenge that is waiting. The tab
 * title carries the same, because from across the desk the title is all that is
 * legible.
 *
 * Two things keep a token-free page honest. It is served on loopback only — a
 * request that arrives over the tailnet is refused, so this is not a hole in
 * the reading proxy's front door. And `decideNavigation` refuses the daemon's
 * own origin to every tab except the one the daemon says it is loading this
 * into, so a CDP consumer cannot point a tab here either.
 *
 * It carries no token, no URL a profile has visited, and no page content. The
 * worst it can tell someone who is already sitting at the machine is something
 * they can see by looking at the window.
 */
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Registry } from "../registry/index.ts";
import { describe, type ActivityLine } from "../policy/activity.ts";
import { sitesLine } from "./awareness.ts";

export interface IdleOptions {
  registry: Registry;
}

/** The address the daemon points a profile's idle tab at. */
export function idleUrl(port: number, profile: string): string {
  return `http://127.0.0.1:${port}/ui/idle?profile=${encodeURIComponent(profile)}`;
}

/**
 * Is this the daemon's own idle page, M25?
 *
 * The daemon's way of saying "this profile has nothing open" is to open a page
 * that says so. The live view then read that statement as **content**: a real
 * URL, not `about:blank`, therefore not idle, therefore no open-a-page box —
 * so waking a sleeping profile from the live view showed a status card with no
 * way to leave it. Nine of eleven profiles now sit on this page, so it was the
 * first thing that happened on almost every live view the owner would open,
 * and it had been that way since profiles began sleeping at boot.
 *
 * Structural rather than a string compare, because `idleUrl` is a template and
 * three separate things have to be true: the daemon's own **loopback** host, the
 * daemon's own **port**, and the idle **path**. A publisher's page that happens
 * to be called `/ui/idle` is on the publisher's host and fails the first two.
 *
 * **The `profile` query is deliberately not required to match.** The idle page
 * is never content whoever it names, and a mismatch would be a bug elsewhere —
 * but answering "not idle" to it would strand the owner on a page with no
 * way out, which is a worse response to that bug than showing them the box.
 */
export function isIdlePageUrl(url: string, port: number): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:") return false;
  if (parsed.hostname !== "127.0.0.1") return false;
  if (parsed.port !== String(port)) return false;
  // One trailing slash either way is the same page, as everywhere else here.
  return parsed.pathname.replace(/\/$/, "") === "/ui/idle";
}

function escape(text: string): string {
  return text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

const RELAYED_HEADERS = [
  "x-forwarded-for",
  "x-forwarded-proto",
  "x-forwarded-host",
  "forwarded",
  "tailscale-user-login",
] as const;

/** Loopback, and only loopback. Chrome on the mini is the only intended reader. */
export function isLoopbackRequest(request: FastifyRequest): boolean {
  const headers = (request.headers ?? {}) as Record<string, unknown>;
  for (const name of RELAYED_HEADERS) {
    if (headers[name] !== undefined) return false;
  }
  const ip = (request.ip ?? "").replace(/^::ffff:/, "");
  return ip === "127.0.0.1" || ip === "::1" || ip === "";
}

/** "4 minutes ago", or "never". The owner wants a glance, not a timestamp. */
export function ago(from: number | null, now = Date.now()): string {
  if (from === null) return "never";
  const seconds = Math.max(0, Math.round((now - from) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

export interface IdleFacts {
  profile: string;
  klass: "anon" | "subs";
  state: string;
  auth: string;
  lastActivity: number | null;
  challenge: string | null;
  /** What this profile is doing right now, longest-running first. */
  doing?: readonly ActivityLine[];
  /**
   * M22: "4 sites, 1 signed out", or absent for a profile with none.
   *
   * One line, in the same place the class and state are, rather than a list.
   * This window is read from across a desk, and what it is for is telling
   * somebody at that keyboard whether the daemon needs them — listing 55 site
   * names would make it a thing to be studied instead.
   */
  sites?: string | null;
}

/**
 * The title is the part that is legible from across the desk, so it says the
 * most urgent true thing: someone is needed, or work is happening, or nothing
 * is. The elapsed seconds stay out of it — a title that changes every tenth of
 * a second is a title nobody can read.
 */
export function idleTitle(facts: IdleFacts): string {
  const doing = facts.doing ?? [];
  if (facts.challenge) return `${facts.profile} · ${facts.auth} · needs you`;
  if (doing.length > 0) return `${facts.profile} · ${doing[0]!.label}`;
  return `${facts.profile} · ${facts.auth} · idle`;
}

export function idlePage(facts: IdleFacts, now = Date.now()): string {
  const title = idleTitle(facts);
  const warn = facts.challenge !== null;
  const doing = facts.doing ?? [];
  return (
    `<!doctype html><meta charset=utf-8>` +
    `<meta name=viewport content="width=device-width,initial-scale=1">` +
    /**
     * The window is watched, not interacted with, so it refreshes itself.
     *
     * Faster while something is running, because the elapsed seconds are the
     * point then; slower when idle, because nothing is changing. Both are
     * navigations the pacer deliberately does not count — see the exemption in
     * navigation-watch.ts, which exists because the first version of this page
     * paced the daemon out of its own day.
     */
    `<meta http-equiv=refresh content=${doing.length > 0 ? 2 : 10}>` +
    `<title>${escape(title)}</title>` +
    /**
     * Dark, always, and not because the system says so.
     *
     * These windows are the daemon's own and they sit on the owner's second
     * display while they work. Three bright white rectangles is the opposite of
     * unobtrusive, and following `prefers-color-scheme` would leave that as the
     * daytime default. The palette is the dashboard's dark one from
     * `src/ui/style.css`, so the daemon looks like one thing.
     */
    `<style>` +
    `:root{color-scheme:dark}` +
    `body{margin:0;height:100vh;display:flex;flex-direction:column;justify-content:center;` +
    `align-items:center;gap:.6rem;font:16px/1.5 -apple-system,BlinkMacSystemFont,sans-serif;` +
    // Black, in every state: "#2a1f0d" for the challenge state was still a
    // lit rectangle on a dark desktop, which is the thing this is rid of.
    // The amber moves to the tag, where it has to be read.
    `background:#000;color:#c8ccd2}` +
    `h1{font-size:2.6rem;margin:0;letter-spacing:-.02em;color:#dfe3e8}` +
    `p{margin:0;color:#7d838c}` +
    `.tag{font-size:1.1rem;padding:.2rem .7rem;border-radius:999px;` +
    `background:#14161a;border:1px solid #262a30;color:#c8ccd2}` +
    // The one thing that must stay legible on a dark window from across a desk.
    `.warn{background:#e0b341;border-color:#e0b341;color:#16171a;font-weight:600}` +
    `.doing{list-style:none;padding:0;margin:.2rem 0;text-align:center;font-size:1.05rem;color:#7aa2f7}` +
    `.doing li{margin:.15rem 0;font-variant-numeric:tabular-nums}` +
    // Quiet, at the bottom, for the moment they reach for the keyboard.
    `.press{margin-top:1.4rem;font-size:.95rem;color:#5b6069}` +
    `</style>` +
    `<h1>${escape(facts.profile)}</h1>` +
    `<p class="tag${warn ? " warn" : ""}">${escape(facts.challenge ?? facts.auth)}</p>` +
    (doing.length > 0
      ? `<ul class="doing">` +
        doing.map((line) => `<li>${escape(describe(line))}</li>`).join("") +
        `</ul>`
      : "") +
    `<p>${escape(facts.klass)} · ${escape(facts.state)}${facts.sites ? ` · ${escape(facts.sites)}` : ""}</p>` +
    `<p>last activity ${escape(ago(facts.lastActivity, now))}</p>` +
    /**
     * The sentence nothing was saying, M21.
     *
     * This window is the one the owner is looking at when they decide to
     * sign in themselves, and on 15 September they did exactly that: typed a
     * LinkedIn password into the daemon's Chrome while the focus guard took the
     * keyboard back ten times in three minutes. The guard is now exempt while
     * they are driving — but the better outcome is that they never fight it,
     * and that means the window has to say what to press. It never did.
     *
     * Only on `subs`, because `anon` has nothing to sign into and a line
     * offering a remedy for a problem that cannot arise is noise.
     */
    (facts.klass === "subs"
      ? `<p class="press">Signing in? Press Hand off on the dashboard first — ` +
        `then this window is yours and the daemon keeps out of it.` +
        /**
         * M22: which sign-in, for a shared-session profile.
         *
         * A profile with sites has one session behind all of them, so the
         * remedy is one sign-in on the profile and not a sign-in per site.
         * Saying so here is the point of the window: this is where somebody
         * decides what to do, and "sign into each of them" is the wrong thing
         * to decide.
         */
        (facts.sites ? ` One sign-in here restores every site on this profile.` : "") +
        `</p>`
      : "")
  );
}

/**
 * The status document's word, in plain words. "n/a" is true of the
 * anon profile and tells a person nothing; "no sign-in needed" tells them the
 * blank is expected rather than broken.
 */
export function authWord(auth: string, klass: "anon" | "subs"): string {
  switch (auth) {
    case "signed_in":
      return "signed in";
    case "login_required":
      return "sign-in needed";
    case "n/a":
      return klass === "anon" ? "no sign-in needed" : "sign-in not checked";
    default:
      return "sign-in unknown";
  }
}

/** The same structural shape registerViaRoutes takes, for the same reason. */
export function registerIdleRoute(
  app: { get: (path: string, handler: (request: FastifyRequest, reply: FastifyReply) => unknown) => unknown },
  options: IdleOptions,
): void {
  app.get("/ui/idle", async (request, reply) => {
    if (!isLoopbackRequest(request)) {
      return reply.code(404).type("text/plain; charset=utf-8").send("no such page\n");
    }

    const wanted = (request.query as { profile?: string }).profile ?? "";
    const profile = options.registry.allProfiles().find((p) => p.id === wanted);
    if (!profile) {
      return reply.code(404).type("text/plain; charset=utf-8").send("no such profile\n");
    }

    /**
     * Everything comes from the status document the dashboard already uses.
     * A second way of working out whether a profile is signed in would be a
     * second thing to get wrong, and the two would disagree in exactly the
     * situation where the owner is standing at the machine trying to find
     * out which one to believe.
     */
    const status = options.registry.status().profiles.find((p) => p.id === profile.id);
    const open = options.registry.store.openChallenges(profile.id)[0] ?? null;
    const lastEvent = options.registry.store
      .recentEvents(200)
      .find((e) => e.profile === profile.id);

    const facts: IdleFacts = {
      profile: profile.id,
      klass: profile.class,
      state: status?.state ?? "stopped",
      auth: authWord(status?.auth ?? "unknown", profile.class),
      lastActivity: lastEvent ? Date.parse(lastEvent.at) : null,
      challenge: open ? `${open.kind.replace(/_/g, " ")} — you are needed` : null,
      doing: options.registry.activity.lines(profile.id),
      // The same line the awareness panel prints, from the same function, so
      // the two surfaces cannot say different numbers about one profile.
      sites: sitesLine(status?.sites),
    };

    return reply.type("text/html; charset=utf-8").send(idlePage(facts));
  });
}
