/**
 * Card NB1 (23 December 2026): what `payments.pages` says. `true`: every account page, daily and on the button (as before). `false`, or absent: no daily
 * slot, and the owner's button works for any page (as before). A list of page ids (`[nous:billing]`): only those pages are ever opened, by the
 * daily pass, by the button and by the hermes plan-credit reads; no other. An empty list is `false`. Names only; nothing here reads a page.
 */
export type PagesSwitch = boolean | readonly string[] | undefined;

/** Whether the daily slot runs at all (`true`, or a list with a page in it). */
export function pagesOn(pages: PagesSwitch): boolean {
  return pages === true || (Array.isArray(pages) && pages.length > 0);
}

/** Whether a list restricts the pages to be opened. */
export function pagesListed(pages: PagesSwitch): pages is readonly string[] {
  return Array.isArray(pages) && pages.length > 0;
}

/** Whether the daily pass and the reads made for hermes may open this page: `true`, or listed. */
export function pageAllowed(pages: PagesSwitch, id: string): boolean {
  return pages === true || (Array.isArray(pages) && pages.includes(id));
}
