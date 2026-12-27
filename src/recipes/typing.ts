/**
 * Typing into a login form, and the three checks that surround it.
 *
 * These were written inside the `pgcmls-nytimes` recipe, by two real leaks and
 * one corrupted password. They are here because M20 adds a second site that
 * types a credential, and **the safeguards have to be the same code rather than
 * a copy of it** — a copy is a place for one of them to be quietly dropped.
 *
 * What each is for is in its own comment. What they have in common is that they
 * all stop *before* submitting: the expensive mistake is not a wrong password,
 * it is a right one that half arrived, or a right one with a stray keystroke on
 * the end, submitted against a site that counts attempts.
 */
import type { Locator, Page } from "playwright-core";
import type { RecipeContext } from "./index.ts";

/**
 * A password field a reader could actually type into.
 *
 * Not every `input[type=password]` is one: a hidden template, a readonly
 * decoration, or one a site keeps offscreen will match the bare selector, and a
 * fill aimed at it waits for something that was never going to accept anything.
 * A timeout raised that way once quoted the password it was trying to type.
 */
export const PASSWORD_FIELD =
  'input[type="password"]:not([readonly]):not([disabled]):not([aria-hidden="true"]):visible';

/**
 * What a wrong submission costs on this site, said in the recipe's own words.
 *
 * pgcmls speaks of the five attempts the library allows before it locks the
 * card. LinkedIn restricts an account instead. The sentence belongs to the
 * site, so the helper takes it rather than inventing one.
 */
export type Stakes = string;

/**
 * Fill a field and check it took, before anything is submitted.
 *
 * The library locks an account after five failed attempts, so the expensive
 * mistake is not a wrong password — it is submitting a right one that only
 * half arrived. A field can hold less than it was given for ordinary reasons: a
 * maxlength, a script that reformats as you type, a re-render between the fill
 * and the click. One refill, then stop without submitting.
 *
 * Lengths are compared, never values, and only lengths are ever reported.
 */
export async function fillChecked(
  field: Locator,
  value: string,
  name: string,
  stakes: Stakes,
): Promise<string | null> {
  let held = 0;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await field.fill(value);
    held = (await field.inputValue().catch(() => "")).length;
    if (held === value.length) return null;
  }
  return (
    `the ${name} field holds ${held} characters after being given ${value.length}, twice; ` +
    `not submitting, because a half-filled login still counts: ${stakes}`
  );
}

/** How many fields a reader could type a password into, or none if it has gone. */
export async function passwordFields(page: Page): Promise<number> {
  if (page.isClosed()) return 0;
  return page
    .locator(PASSWORD_FIELD)
    .count()
    .catch(() => 0);
}

/**
 * Take focus off the fields, then check them one last time, then submit.
 *
 * A password field that still has focus when the run clicks submit is a
 * password field that will catch whatever anyone types. These are headed
 * windows on the owner's desk: on 6 September 2026 a lowercase `o` arrived
 * on the end of a password this way, and nothing in this codebase types.
 *
 * Focusing the submit control is the part that addresses the cause — a stray
 * keystroke then lands on a button, which ignores it. Reading the fields back
 * immediately before the click is for what that cannot catch, and it is the
 * last moment at which stopping is still free.
 */
export async function settleBeforeSubmit(
  context: RecipeContext,
  page: Page,
  submit: Locator,
  fields: ReadonlyArray<readonly [Locator, string, string]>,
  stakes: Stakes,
): Promise<string | null> {
  await submit.focus().catch(async () => {
    // No control that takes focus: put it nowhere rather than leave it in a
    // password field.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur()).catch(() => {});
  });

  for (const [field, value, name] of fields) {
    const held = await field.inputValue().catch(() => "");
    if (held === value) continue;

    // Lengths, never values, in what is said about this anywhere.
    const detail = `the ${name} field held ${held.length} characters at the moment of submitting, having been filled with ${value.length}`;
    context.focusStolen(detail);
    return (
      `${detail}; not submitting, because a login that is wrong by one keystroke ` +
      `still counts: ${stakes}`
    );
  }
  return null;
}

export async function hasPasswordField(page: Page): Promise<boolean> {
  return (await passwordFields(page)) > 0;
}
