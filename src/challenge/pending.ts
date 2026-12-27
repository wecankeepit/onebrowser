/**
 * Which open challenge stands between a profile and a URL.
 *
 * Scoped by registrable domain, the same rule the live view uses to decide
 * whether a page is still the challenge's page, so `auth.example.com` and
 * `www.example.com` are one site. A challenge with no URL of its own blocks
 * everything: it was raised about the profile rather than about a page, and
 * there is no site to scope it to.
 *
 * That scope is wider than it first looks, and deliberately so. A check raised
 * at `scholar.archive.org` blocks `web.archive.org` too, because the
 * registrable domain is `archive.org` — and since this predicate began
 * refusing consumer requests rather than only reporting, that costs something
 * real rather than nothing.
 *
 * It is still the right trade. "Site" means one thing across the resolver, the
 * per-domain limiter, challenge resolution and this refusal, and one meaning is
 * worth more than the precision four meanings would buy. A wall raised at one
 * host is usually a judgement about the address rather than about the path.
 *
 * If it ever does bite — the likely case is a consumer whose sources include
 * archive material — the fix is a narrower scope for **the refusal alone**, not
 * for the other three. That asymmetry needs arguing for on the day, with the
 * case in front of you, rather than being built in advance against a problem
 * nobody has had.
 */
import type { Registry } from "../registry/index.ts";
import type { Challenge } from "../store/index.ts";
import { registrableOf } from "../policy/resolve.ts";

export function pendingChallengeFor(
  registry: Registry,
  profile: string,
  url: string,
): Challenge | null {
  const wanted = registrableOf(url);
  for (const challenge of registry.store.openChallenges(profile)) {
    const site = registrableOf(challenge.url ?? "");
    if (!site) return challenge;
    if (site === wanted) return challenge;
  }
  return null;
}
