/**
 * Card OS1: settings whose default is not what the code did before them. On a store that was here before those defaults, a file that leaves one out, where what it governs
 * is on, is told so at each start, so that an older file does not change in silence. A new computer's first start says nothing (`Store.madeBefore`).
 * `launchd_label` needs no line here: the installer stops by itself.
 */
import type { ResolvedConfig } from "./load.ts";
import { ownZone } from "./zone.ts";

/** What the public site's settings mean unwritten: each was built into the code before. */
const SITE: Readonly<Record<string, string>> = {
  name: "the issues, their PDFs and the PDFs' Drive folder take the default name, and what went out under another is not found",
  origin: "no feed is written and no web address is said",
  subscribe: "the issue's front page gives no address to subscribe",
  join: "the public page has no join button",
};

/** The settings above, and the time zones, that a settings file as read (before its defaults) does not write, each only where its block is there. */
export function unwritten(document: unknown): string[] {
  const at = (value: unknown, key: string): unknown => (typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined);
  const out: string[] = [];
  const tgif = at(document, "bmoretgif");
  if (tgif !== undefined && tgif !== null) {
    for (const key of Object.keys(SITE)) if (at(at(tgif, "site"), key) === undefined) out.push(`bmoretgif.site.${key}`);
  }
  for (const block of ["front_page", "bmoretgif", "seats"]) {
    const value = at(document, block);
    if (value !== undefined && value !== null && at(value, "timezone") === undefined) out.push(`${block}.timezone`);
  }
  return out;
}

export function leftOut(config: Pick<ResolvedConfig, "backup_dir" | "programs" | "payments" | "seats" | "unwritten">, backupDir: string | null): string[] {
  const out: string[] = [];
  if (config.backup_dir === null) out.push(`backup_dir: the store's daily copy goes to ${backupDir ?? "nowhere"}`);
  if (config.programs?.enabled && config.seats?.bridge && config.programs.cloud_may_skip_permissions === undefined) {
    out.push("programs.cloud_may_skip_permissions: a request from the cloud may not name a level that skips permissions or the sandbox");
  }
  if (config.programs?.enabled && config.seats?.bridge?.take_requests && config.programs.cloud_may_use_tools === undefined) {
    out.push("programs.cloud_may_use_tools: a request from the cloud gets an answer from the web and what it was sent, and no program's tools, no file and no web site signed in to here");
  }
  if (config.payments && config.payments.keys_shared_by_default === undefined) out.push("payments.keys_shared_by_default: a new pay key is not shared");
  for (const path of config.unwritten ?? []) {
    const key = path.split(".").at(-1)!;
    out.push(key === "timezone" ? `${path}: the computer's time zone (${ownZone()}) is used` : `${path}: ${SITE[key]}`);
  }
  return out;
}
