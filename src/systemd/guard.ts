/**
 * What the installers (Linux's, and since card TM1 the Mac's) refuse to install a node with (card L3b), by section, in words the owner can act on. Pure: it reads a parsed config and
 * the platform and returns sentences, so the installer, the node's own check and the tests all say the same thing.
 *
 * (Linux's installer refuses macOS by its own `uname` check: the supervisor there is launchd, scripts/install.sh.)
 *
 * Card J1a (contract multi-node §12): a singleton that is a run-once job (`feeds`, `front_page`, `pages`, `bmoretgif`) is allowed on a node that is not the mini
 * when `job-<name>` (`job-feeds`, `job-front-page`, a page's own id, `job-bmoretgif`) is in `holds.identities` and `holds.prefer` says which node it lives on, with the
 * peers every node that shares a hold must name: only the holder runs it.
 *
 * Card P4 (contract multi-node §14.3, §14.4): `payments` (with `job-payments`) and `seats.scheduled_readings: true` (with `job-seats-reading`) are allowed
 * on the same terms. `sealed/` and `profile/` are written by the job's holder alone (src/holds/payments-job.ts), and the reading opens only the sites whose
 * `seat-*` identity the node also holds (src/holds/seats-reading-job.ts).
 *
 * Card P3 (contract multi-node §14.1): a site profile is an identity named by its own id. A node that is not the mini may have its `keepalive`,
 * `sign_in`, `refresh` and `sites` when `holds.enabled`, the id is in `holds.identities`, `holds.prefer` says which node it lives on, and
 * `holds.peers` names a peer for it; otherwise they stay the mini's. The runtime rules (who runs what) are in the keep-alive scheduler and the
 * registry. `feeds` is job-feeds' (card J1a), not this card's. `gsearch` keeps card R1's rule below.
 * The owner's main Google account itself (the profile `google`, any profile whose `domains` include myaccount.google.com, or a `google_product` other
 * than `search`) is allowed that way only if `holds.main_google_account_profiles` also names it. `login: google` alone (a site signed in to through
 * Google, such as `iarchive` or `tapesearch`) is an ordinary profile.
 *
 * Card R1 (contract multi-node §11): with `holds.enabled`, a node that is not the mini may have `consumers` (a queue request is taken only by the node
 * that holds every identity it may use), and the search account `gsearch` with its keep-alive (not its `sign_in` or `refresh`: the owner signs in there by hand);
 * the identities a node's queues or profiles use must be named in `holds.identities`. A node that is not the mini must name its peers in `holds.peers` (card R1b: with none it would go on alone when the hold document is unreachable). Everything else below still holds.
 *
 * Two roles run as a service on Linux: `role: programs` (the program service and the bridge's program side, no browser) and the whole daemon (role
 * absent). Whatever the role, `seats.bridge.take_requests: true` is refused (the node pairs and
 * beats and takes nothing until the owner says; flipping it is a reload of the live config, not an install). A **whole-daemon node that is not
 * named `mini`** is refused anything that is the mini's alone:
 *
 *   - the private Google account's profiles (`gsearch`, or any profile with `google_product`): that account never leaves the mini, except as card P3 above says;
 *   - a singleton section, because two nodes would double the requests to a real site, write the same record twice or split a count a person reads as
 *     one: `seats.scheduled_readings` (the daily reading of the web chat sites; a node's `seats` is its bridge only, so it says `false`), `bmoretgif`, `front_page`, `pages`, `payments`, `consumers` (a client queue), profiles' `keepalive`, `refresh`, `sign_in`, `sites` (but see card P3) and `feeds`.
 */
import { jobIdentity, pageJobName } from "../holds/jobs.ts";
import { peerNodes, peersFor } from "../holds/peers.ts";
import { HOME_ARCHIVE } from "../home-archive/index.ts";
import type { ResolvedConfig } from "../config/load.ts";

export type InstallMode = "programs" | "full";

export interface NodeCheck {
  mode: InstallMode;
  refusals: string[];
}

/**
 * `running` (card JX1): the daemon says the same problems once at its start, as warnings. `take_requests: true` is the install's posture (a node installs
 * taking nothing; the owner turns it on in the live config once it has paired), so it is not a problem of a running node.
 */
export function nodeCheck(config: ResolvedConfig, options: { running?: boolean } = {}): NodeCheck {
  const mode: InstallMode = config.role === "programs" ? "programs" : "full";
  const refusals: string[] = [];
  // Card TM2: a config without its `node:` line is `mini` only by default; judged here as a machine that is not the mini, so what is the mini's alone is not let through by a missing line.
  // Card NU2: an only computer shares nothing, so nothing here can be done twice, whatever it is called.
  const mini = config.only_computer === true || (config.node === "mini" && config.nodeNamed !== false);
  if (config.seats?.bridge?.take_requests === true && options.running !== true && !mini) {
    refusals.push("seats.bridge.take_requests is true: a node installs taking nothing, and only the owner turns taking on, in the live config, after it has paired and beaten");
  }
  if (mode === "full" && !mini) {
    // Card R1: a hold makes two nodes one: with `holds.enabled` the named identities are used by one node at a time.
    const holds = config.holds.enabled ? config.holds : null;
    const named = (path: string, why: string) => refusals.push(`${path}: ${why}`);
    // Card J1a: a run-once job is this node's only where its hold is named and says where it lives; otherwise the section is the mini's alone.
    const job = (name: string, path: string, why: string) => {
      const identity = jobIdentity(name);
      if (!holds || !holds.identities.includes(identity)) named(path, `${why}; or put ${identity} in holds.identities (with holds.enabled) and say in holds.prefer which node it lives on (contract multi-node §12)`);
      else if (holds.prefer[identity] === undefined) named(path, `${identity} is in holds.identities but holds.prefer does not say which node it lives on: name it, so which node normally runs the job is written down`);
    };
    // Card R1b: a node with no `holds.peers` that has seen no other holder goes on alone when the hold document is out of reach (the mini's
    // case). A node that is not the mini must always hand over, so it names the node it hands to.
    const listed = peersListWords(config);
    if (listed) named("holds.peers", listed);
    if (holds && peerNodes(holds.peers).length === 0) named("holds.peers", "is empty: a node that is not the mini must name the node it shares each hold with (`peers: [mini]`), or it would go on alone when the hold document is out of reach");
    for (const [index, profile] of config.profiles.entries()) {
      const at = `profiles[${index}] (${profile.id})`;
      const product = profile.class === "subs" ? profile.google_product : undefined;
      const searchProfile = profile.id === "gsearch" && product === "search";
      // Card P3: a profile under its own hold, with a peer and a home node, is one identity two nodes share. `gsearch` is card R1's, not this.
      const governed = holds !== null && profile.id !== "gsearch" && holds.identities.includes(profile.id) && holds.prefer[profile.id] !== undefined && peersFor(holds.peers, profile.id, config.node).length > 0;
      // Card P3: whether this profile is signed in with the owner's main Google account, and whether the second key says that is meant.
      const googleProfile = profile.id === "google" || (product !== undefined && !searchProfile);
      const accountPage = profile.class === "subs" && profile.domains.includes("myaccount.google.com");
      const mainGoogle = profile.id !== "gsearch" && (profile.id === "google" || accountPage || (product !== undefined && product !== "search"));
      // (A `google_product: search` profile under another id is the search account misnamed: no key lets it through.)
      const liftable = product !== "search";
      const allowed = governed && liftable && (!mainGoogle || holds!.main_google_account_profiles.includes(profile.id));
      const unnamed = governed && mainGoogle && liftable && !allowed
        ? `; ${profile.id} is in holds.identities, but it signs in with the owner's main Google account: name it in holds.main_google_account_profiles only if the owner means to sign that account in on this node`
        : "";
      if ((googleProfile || unnamed !== "") && !allowed) {
        named(at, `this Google profile stays on the mini; leave it out of this node's config (only the separate search account, \`gsearch\`, may be signed in on a second node, by the owner's hand, under a hold)${unnamed}`);
      } else if (searchProfile && !(holds && holds.identities.includes("gsearch"))) {
        named(at, "the separate Google search account may be signed in on a second node only under a hold: set `holds.enabled: true` with `gsearch` in `holds.identities`, or leave the profile out");
      }
      if (profile.class !== "subs") continue;
      // A keep-alive on the search account runs on the holder and on a standby (card R1); a standby's visits are counted by the holder. Every other keep-alive is the mini's.
      if (!allowed) {
        if (profile.keepalive && !(searchProfile && holds)) named(`${at}.keepalive`, "a keepalive is a singleton (one node keeps a login alive); leave it out of a node that is not the mini");
        if (profile.refresh) named(`${at}.refresh`, "a sign-in recipe is a singleton and types the owner's credentials; leave it out of a node that is not the mini");
        // Card GS2: the search account's own recipe, under gsearch's hold: only the holder starts it, once a day across both nodes (src/registry/index.ts).
        if (profile.sign_in && !(searchProfile && holds?.identities.includes("gsearch"))) named(`${at}.sign_in`, "a sign-in recipe is a singleton; leave it out of a node that is not the mini");
        if ((profile.sites ?? []).length > 0) named(`${at}.sites`, "a site's keepalive is a singleton; leave it out of a node that is not the mini");
      }
      if (profile.feeds.length > 0) job("feeds", `${at}.feeds`, "feed polling is a singleton; leave it out of a node that is not the mini");
    }
    // Card R1h: under holds the Google requests of a queue need `gsearch` (src/holds/gate.ts), so a node that has the search profile must run Google on it:
    // with `defaults.google_search_profile` unset the Google recipes would run on `anon`, signed out, which the owner ruled out (25 November 2026). A node with
    // no such profile is fine: it never holds `gsearch`, so it never claims a Google request.
    if (holds && config.profiles.some((profile) => profile.id === "gsearch") && config.google_search_profile !== "gsearch") {
      named("defaults.google_search_profile", "must be `gsearch` on a node that has the search profile: unset, the Google recipes run on `anon`, signed out, and a signed-out search is `auth_required`, never a quiet fall back");
    }
    if (config.bmoretgif) job("bmoretgif", "bmoretgif", "the Friday runs, their mirror and the site are the mini's alone; leave the section out of a node that is not the mini");
    if (config.front_page) job(pageJobName("front"), "front_page", "the front page and its mirror are the mini's alone; leave the section out of a node that is not the mini");
    for (const [index, page] of config.pages.entries()) job(pageJobName(page.id), "pages", `page ${page.id} (pages[${index}]): the pages beside the front page are the mini's alone; leave them out of a node that is not the mini`);
    if (config.payments) job("payments", "payments", "the proofs, the sweep, the readers, the sealer and spend are the mini's alone (the paired service lets only `job-payments`' holder write `sealed` and `profile`); leave the section out of a node that is not the mini");
    if (config.seats && config.seats.scheduled_readings !== false) {
      job("seats-reading", "seats.scheduled_readings", "the daily reading of the web chat sites is the mini's: a node that has `seats` only for its bridge says `scheduled_readings: false`");
    }
    if (Object.keys(config.consumers).length > 0) {
      if (!holds) {
        named("consumers", "a client queue listened to from two nodes would each pace the same identity as if it were its own alone (rule 10); set `holds.enabled: true` (contract multi-node §11) or leave it out of a node that is not the mini");
      } else {
        // A queue's identities not named in `holds.identities` would be used by this node whether or not the mini holds them.
        const ungoverned = (id: string, why: string) => {
          if (!holds.identities.includes(id)) named("holds.identities", `${id} is missing: ${why}`);
        };
        for (const profile of config.profiles) if (profile.class === "anon") ungoverned(profile.id, "this node's consumers would use it without a hold");
        if (config.profiles.some((profile) => profile.id === "gsearch")) ungoverned("gsearch", "this node's consumers would use it without a hold");
        // Card AB1a: the `iarchive` profile is one account's session, so one node uses it at a time.
        if (config.profiles.some((profile) => profile.id === "iarchive")) ungoverned("iarchive", "this computer's search queue could borrow through it without a hold");
        if (config.consumers["abcd"]) ungoverned("abcd-video", "the video consumer's count and gap would be paced by this node alone");
        // Card H1: the home address has one budget for archive.org; a queue that can send a request there (`ia_scholar`, a `fetch` or `resolve` of an
        // archive.org URL, a `home_job`) would otherwise pace it by this node alone, beside the other node's.
        const reaching = Object.entries(config.consumers).filter(([name, settings]) => name !== "abcd" && reachesArchive(settings, config));
        if (reaching.length > 0) ungoverned(HOME_ARCHIVE, `${reaching.map(([name]) => name).join(", ")} can send a request to archive.org, which the home address budgets once for both nodes`);
      }
    }
  }
  // Card R1i: a node that holds an identity its clients may not use would claim their requests and refuse every one. The hand-over test of 21 December
  // 2026: linuxbox held `anon` with `reachable_by_consumers: false` and answered two fetches `blocked_by_policy` ("anonymous" is not a profile a
  // consuming project may name). So with holds and consumers, a profile in `holds.identities` that a consumer names (its `profiles` list), or that a
  // consumer with no list reaches by default (the `anon`-class profile, a fetch's default), must be `reachable_by_consumers: true` on this node.
  if (mode === "full" && config.holds.enabled && Object.keys(config.consumers).length > 0) {
    for (const [index, profile] of config.profiles.entries()) {
      if (profile.reachable_by_consumers || !config.holds.identities.includes(profile.id)) continue;
      // Card CF1: the Google search profile is listed for a queue's searches, which no profile name reaches, and the loader refuses the switch on it.
      if (profile.class === "subs" && profile.google_product === "search") continue;
      const named = Object.entries(config.consumers).filter(([name, settings]) => (settings.profiles ?? []).includes(profile.id) || (profile.class === "anon" && name !== "abcd" && settings.profiles === undefined));
      if (named.length === 0) continue;
      refusals.push(
        `profiles[${index}] (${profile.id}).reachable_by_consumers: this node could hold ${profile.id} (it is in holds.identities) and claim the requests of ${named.map(([name]) => name).join(", ")}, and then refuse every one of them (blocked_by_policy: a profile a consuming project may not name); set \`reachable_by_consumers: true\` on it here, or take it out of holds.identities`,
      );
    }
  }
  // Card TM2: the cure comes first where the installer refuses: the missing line, then which sections belong to the mini alone.
  if (config.nodeNamed === false && refusals.length > 0 && options.running !== true) {
    refusals.unshift("node: add the line `node: <this machine's name>` (`node: mini` only on the Mac mini): without it this machine counts as the mini, and what follows belongs to the mini alone");
  }
  return { mode, refusals };
}

/**
 * Card H1: whether a queue can send a request to archive.org: its `fetch` or `resolve` route on a profile it may name (the anonymous profile
 * is a `fetch`'s default), the `engine` route with `ia_scholar` allowed (it runs on `anon`), or `home_job`. A route not in the queue's `routes`
 * list, or a profile or engine outside its lists, is a way it cannot reach there.
 */
function reachesArchive(settings: ResolvedConfig["consumers"][string], config: ResolvedConfig): boolean {
  const routes = settings.routes;
  const has = (route: string) => routes === undefined || routes.includes(route);
  const anon = config.profiles.filter((profile) => profile.class === "anon").map((profile) => profile.id);
  const anonAllowed = settings.profiles === undefined || anon.some((id) => settings.profiles!.includes(id));
  if (routes?.includes("home_job") || routes?.includes("ia_borrow") || routes?.includes("ia_save")) return true;
  if ((has("fetch") || has("resolve")) && anonAllowed) return true;
  return has("engine") && anonAllowed && (settings.engines === undefined || settings.engines.includes("ia_scholar"));
}

/**
 * Card TM2: the dashboard row's words for a config without its `node:` line that has sections the mini alone may have (the start only warns, and says each of them as
 * `holds.node_check`); null when the line is there, or nothing here is the mini's alone.
 */
export function nodeMissingWords(config: ResolvedConfig): string | null {
  if (config.nodeNamed !== false || config.only_computer) return null;
  const sections = [...new Set(nodeCheck(config, { running: true }).refusals.map((line) => /^([^:]+?)(?: \(| |:)/.exec(line)?.[1] ?? line.split(":")[0]!))];
  if (sections.length === 0) return null;
  return `This config has no \`node:\` line, so this machine counts as the mini, and it has sections that belong to the mini alone (${sections.join(", ")}). Add \`node: mini\` if this is the Mac mini; otherwise its own name, and leave those sections out.`;
}

/**
 * Card NU2: said beside `nodeCheck`'s lines where nothing is shared yet, since a computer on its own meets them all with no other one to leave the work to; null where there is
 * another computer, the line is there, or nothing was left out. Said too where the line is there and doesn't count.
 */
export function onlyComputerWords(config: ResolvedConfig): string | null {
  if (config.onlyComputerIgnored) return `the line \`only_computer: true\` doesn't count here, since ${config.onlyComputerIgnored.join(", ")} says there is another computer; the holds decide who does the work. Take the line out, or set it to false`;
  // Said `false`: the person has answered.
  if (config.raw.only_computer === false) return null;
  if (config.only_computer || config.holds.enabled || config.role === "programs" || nodeCheck(config, { running: true }).refusals.length === 0) return null;
  return "if no other computer runs onebrowser with these accounts, add the line `only_computer: true`: this one then does all of it, and the lines about another machine don't apply";
}

/**
 * Card TM2 (docs/third-machine.md fault 14): `holds.peers` as a plain list says every node on it shares every identity with this one, so with three machines a machine that loses
 * its line also stops what only it governs. Being on the list makes nobody a deputy: a machine takes only what its own `holds.identities` names. Said, not changed, and never
 * read as "shared with nobody", which would let this machine go on alone with an identity another one may hold: the map form
 * (`peers: {<node>: [<identity>, …]}`) says which. Null with one peer or none (two machines), with the map form, or with holds off.
 */
export function peersListWords(config: ResolvedConfig): string | null {
  // The list may name this machine itself (`["mini", "linuxbox"]` on linuxbox): it counts the peers, which are the others.
  const peers = Array.isArray(config.holds.peers) ? config.holds.peers.filter((node) => node !== config.node) : [];
  if (!config.holds.enabled || !Array.isArray(config.holds.peers) || peers.length < 2) return null;
  return `is a list of ${peers.length} nodes: everything this computer governs counts as shared with each of them, so without its connection it also stops what is its alone; none of them takes anything its own settings don't name. Write it as a map, \`peers: {<node>: [<identities it shares with this one>]}\`, to say what is shared`;
}
