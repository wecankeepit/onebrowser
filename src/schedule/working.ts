/**
 * Card AR1: what reads on `anon` as a chain with gaps between its drives, which `busyForSleep` (each single drive, a session, a challenge) does not see. A page run (the front page, Local news and
 * the pages beside them, between two sources too) and a bmoreTGIF make (its reads go through `assemblyReadOptions`). Asked by the weekly reset and by the reset after a breaker trip.
 */
export function anonWorking(parts: { pages: () => boolean; make: () => boolean }): (profile: string) => boolean {
  return (profile) => profile === "anon" && (parts.pages() || parts.make());
}
