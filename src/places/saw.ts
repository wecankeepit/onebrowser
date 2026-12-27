/**
 * What a visit to a place added from the page saw that asks for a sign-in, for the one case where that decides something: the look after Done, and what
 * the person can then answer by their own word (docs/first-place.md).
 */

export interface PlaceSeen {
  /** The sign-in form the first look wrote down is on the page. */
  form?: true;
  /** The site sent the browser to the sign-in address the first look wrote down. */
  address?: true;
  /** No such form, but a password box or a username field is. */
  box?: true;
  /** The page couldn't be read for one. */
  unread?: true;
}

/** Run in the page: a password box or a username field to be seen, other than one for changing a password. */
const ASKS = `(() => {
  const seen = (el) => el.type !== "hidden" && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  const fresh = 'input[autocomplete~="new-password" i]';
  const changing = (el) => el.matches(fresh) || Boolean(el.closest("form") && el.closest("form").querySelector(fresh));
  return [...document.querySelectorAll('input[type="password" i], input[autocomplete~="username" i]')].some((el) => seen(el) && !changing(el));
})()`;

/** Whether the page still asks for a sign-in, though not with the form it was known by. */
export async function asksForSignIn(page: { evaluate: (script: string) => Promise<unknown> }): Promise<boolean> {
  return (await page.evaluate(ASKS)) === true;
}

/** What the look after Done is written down as, and what the row says of it. */
const SAW = {
  form: "You pressed Done, and the sign-in form was still there.",
  address: "You pressed Done, and the site still sent onebrowser to its sign-in page.",
  both: "You pressed Done, and the site still sent onebrowser to its sign-in page, with the sign-in form on it.",
  box: "You pressed Done. The sign-in form was gone, but a password box or a username field was there, so onebrowser can't tell.",
} as const;

const NOTHING_SEEN = "You pressed Done, and nothing seen asks for a sign-in.";

/** After a look that has no evidence either way: it couldn't tell, couldn't read the page, or wasn't made. */
const CANT = {
  unknown: "Can't tell whether you're signed in.",
  unread: "You pressed Done, and the page couldn't be read. Can't tell whether you're signed in.",
  failed: "You pressed Done, and the look at the site failed. Can't tell whether you're signed in.",
} as const;

/** `result` is what the visit answered; "error" where it failed. */
export function lookWords(seen: PlaceSeen | undefined, result: string): string {
  if (seen?.form) return seen.address ? SAW.both : SAW.form;
  if (seen?.address) return SAW.address;
  if (seen?.box) return SAW.box;
  if (seen?.unread) return CANT.unread;
  if (result === "ok" || result === "login_required") return NOTHING_SEEN;
  return result === "unknown" ? CANT.unknown : CANT.failed;
}

/** What written words say misread, when they are ones the person can answer; null otherwise. */
export function misreadIn(words: string): { form: boolean; address: boolean } | null {
  if (!([...Object.values(SAW), ...Object.values(CANT)] as string[]).includes(words)) return null;
  return { form: words === SAW.form || words === SAW.both, address: words === SAW.address || words === SAW.both };
}
