/**
 * Card SO1 (23 December 2026): a site profile whose session lapsed on THIS node stays known as signed out after its card is gone. The mini was signed out
 * of `google` (20 December), `social-linkedin`, `social-instagram`, `newyorker` and `wired` (21 December): each keep-alive ended `login_required`, each
 * `login` card was closed 24 hours later by `challenge.abandoned` (a site must not stay blocked for ever by a card nobody answered: the wall may lapse),
 * and from then on nothing said so (the knowledge should not). A card open is the old answer; this is the rest of it.
 *
 * Signed out here means: the last finished keep-alive of this profile on this node ended `login_required`, or its latest `login` card was closed as
 * abandoned, and nothing since has found it signed in: a good keep-alive, or a card closed as signed in (the owner's hand-off, a recipe's success).
 * A library pass's profile has no such reading (its row is the pass's, and may be the other node's), and neither does any other node's state.
 *
 * Card SI1 (25 December 2026): the abandoned card is a mark only where the profile has a keep-alive that reads it. SO1's five all had one and all had `login_required`
 * as well; the card was the mark that outlived a later reading overwriting it. A profile with no keep-alive (`iarchive`) has nothing that can ever cancel it, and its
 * card can be the trace of a sign-in the owner made by hand in the live view that nothing closed: the owner's sign-in of 22 December 2026, 18:45Z, was abandoned a day
 * later and made the mini say "signed out" of an Archive account its Chrome was signed in to. "Nobody pressed anything" is not "signed out". The card is closed
 * by the page that shows the sign-in instead: the Archive reader's `signed_in` answer (`closeLoginCardsAfterProof`).
 */
import type { ResolvedProfile } from "../config/load.ts";
import type { Store } from "../store/index.ts";

export interface LoginLapse {
  /** ISO time the lapse is known from: the abandoned card's detection, or the keep-alive that said so (the earlier). */
  since: string;
}

export function loginLapse(store: Pick<Store, "keepalive" | "latestLoginChallenge">, profile: ResolvedProfile | undefined): LoginLapse | null {
  if (profile?.class !== "subs" || profile.refresh) return null;
  const keepalive = store.keepalive(profile.id);
  const card = store.latestLoginChallenge(profile.id);
  const time = (iso: string | null): number | null => {
    const ms = iso === null ? NaN : Date.parse(iso);
    return Number.isFinite(ms) ? ms : null;
  };
  const marks: number[] = [];
  const keptOut = keepalive.last_result === "login_required" ? time(keepalive.last_at) : null;
  if (keptOut !== null) marks.push(keptOut);
  // Card SI1: an abandoned card is a mark only beside a keep-alive that reads the profile. A profile with none (`iarchive`) has nothing that could ever cancel it, and the
  // card can be the trace of a sign-in made by hand in the live view that nothing closed (22 December 2026): "nobody pressed anything" is not "signed out".
  const abandoned = card?.resolution === "abandoned" && profile.keepalive ? time(card.detected_at) : null;
  if (abandoned !== null) marks.push(abandoned);
  if (marks.length === 0) return null;
  const since = Math.min(...marks);
  // Found signed in since: a card closed as signed in (by the owner, or by a recipe that worked), or a keep-alive that said ok.
  const closedIn = card && (card.resolution === "human" || card.resolution === "auto") ? time(card.resolved_at) : null;
  const sawIn = keepalive.last_result === "ok" ? time(keepalive.last_at) : null;
  const latestOut = Math.max(...marks);
  if ((closedIn !== null && closedIn >= latestOut) || (sawIn !== null && sawIn >= latestOut)) return null;
  return { since: new Date(since).toISOString() };
}

/**
 * Card GS1 (23 December 2026): was this profile's OWN last check good, and has nothing said otherwise since? The profile's own keep-alive found it signed in
 * (`ok`), or its latest `login` card was closed as signed in (the owner's hand-off, a recipe's success, a keep-alive's proof); no lapse is known from
 * {@link loginLapse}; and no `login` card of it is open. A site's visit never writes the profile's row, so a site's wall cannot make this false by itself.
 * Null evidence (never checked, or only `unknown`) is not good: a profile nobody has found signed in proves nothing for its sites.
 */
export function profileCheckGood(store: Pick<Store, "keepalive" | "latestLoginChallenge" | "openChallenges">, profile: ResolvedProfile | undefined): boolean {
  if (profile?.class !== "subs" || profile.refresh) return false;
  if (loginLapse(store, profile) !== null) return false;
  if (store.openChallenges(profile.id).some((open) => open.kind === "login")) return false;
  const keepalive = store.keepalive(profile.id);
  const card = store.latestLoginChallenge(profile.id);
  const ms = (iso: string | null): number => (iso === null ? NaN : Date.parse(iso));
  const sawIn = keepalive.last_result === "ok" && Number.isFinite(ms(keepalive.last_at));
  const closedIn = card !== null && (card.resolution === "human" || card.resolution === "auto") && Number.isFinite(ms(card.resolved_at));
  return sawIn || closedIn;
}
