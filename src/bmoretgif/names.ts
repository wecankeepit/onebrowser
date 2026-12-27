/**
 * What an issue goes out under (card OS1): the config's `bmoretgif.site`, so no
 * copy carries another's addresses.
 */
export const DEFAULT_SITE_NAME = "bmoreTGIF";

export interface SiteNames {
  /** The issue's name: its doc and PDF titles, the PDF's folder, the archive link's words. */
  name: string;
  /** Where the public site is read; absent, no link to it. */
  origin?: string | undefined;
  /** Where one asks for it by mail; absent, no link. */
  subscribe?: string | undefined;
  /** The public page's join button; absent, no button. */
  join?: string | undefined;
}

export function siteNames(block: { site?: Partial<SiteNames> | undefined } | null | undefined): SiteNames {
  return { ...block?.site, name: block?.site?.name ?? DEFAULT_SITE_NAME };
}

/** An issue's title: the name and the Friday's digits. */
export const issueTitle = (name: string, friday: string) => `${name} ${friday.replace(/-/g, "")}`;

/** A preview's doc, beside the published one's title. */
export const previewTitle = (name: string, friday: string) => `${issueTitle(name, friday)} (preview)`;

/** The Friday an archive PDF's name gives (the name's case aside), or null for any other file. */
export function fridayOfPdf(name: string, file: string): string | null {
  const literal = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`^${literal} (\\d{4})(\\d{2})(\\d{2})\\.pdf$`, "i").exec(file.trim());
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}
