/**
 * Card NU1: the computer's own time zone, the default of every clock a config does not name one for. A zone Intl cannot say is UTC. Read when asked, so a
 * daemon that outlives a change of the computer's zone follows it where the config is read again.
 */
export function ownZone(): string {
  try {
    return new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}
