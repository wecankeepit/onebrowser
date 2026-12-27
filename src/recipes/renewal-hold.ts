
export const HAND_OFF_CLEARED_PARAM = "hand_off_cleared_at";

/** What a node keeps of it, ISO times: this node's own and what the last holder's document gave, the later of each. */
export interface RenewalHold {
  /** The last good run. */
  ran_at: string | null;
  held_since: string | null;
  local_held_since?: string | null;
  cleared_at: string | null;
}

const ms = (iso: string | null | undefined): number | null => {
  const time = Date.parse(iso ?? "");
  return Number.isFinite(time) ? time : null;
};

export function clearedAt(hold: Pick<RenewalHold, "cleared_at">, param: string | undefined): number | null {
  const both = [ms(hold.cleared_at), ms(param)].filter((time): time is number => time !== null);
  return both.length > 0 ? Math.max(...both) : null;
}

/** Whether a stop still counts: no good run is later than it. Equal times count as held. */
export function holdBegan(hold: RenewalHold): number | null {
  const since = ms(hold.held_since);
  if (since === null) return null;
  const good = ms(hold.ran_at);
  return good !== null && good > since ? null : since;
}

/** Card RF1: this node's own hold. A good run does not end it here by comparison (another node's is written in `ran_at`): `finish` clears it on this node's own. */
export function localHoldBegan(hold: RenewalHold): number | null {
  return ms(hold.local_held_since);
}

export function renewalHeld(hold: RenewalHold, param: string | undefined): boolean {
  const cleared = clearedAt(hold, param);
  const standing = (since: number | null): boolean => since !== null && !(cleared !== null && cleared > since);
  return standing(holdBegan(hold)) || standing(localHoldBegan(hold));
}

/** Card JS1: under which name a pass's notice stands in `notice_told`: the profile and the moment the pass ends (the next pass is another notice). */
export const passNoticeSubject = (profile: string, endsAt: number): string => `pass:${profile}:${endsAt}`;
