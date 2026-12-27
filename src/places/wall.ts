/**
 * What a signed-out page shows beside its password box (docs/first-place.md): enough to know that page again, and not to take the box for changing a
 * password on an account page for it.
 */

export interface Wall {
  /** Whether the page has a password box to be seen. */
  box: boolean;
  /** A selector for the form that holds it, by what stands beside the box; null where nothing does. */
  form: string | null;
}

export const NO_WALL: Wall = { box: false, form: null };

/** Run in the page: its first password box to be seen, and what its form holds beside it. */
const IN_PAGE = `(() => {
  const seen = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  const box = [...document.querySelectorAll('input[type="password" i]')].find(seen);
  if (!box) return null;
  const form = box.closest("form");
  if (!form || form.querySelector('input[autocomplete="new-password" i]')) return { action: null, name: null, autocomplete: null, type: null };
  const beside = [...form.querySelectorAll("input")].find((el) => ["text", "email", "tel", ""].includes((el.getAttribute("type") || "").toLowerCase()) && seen(el));
  return {
    action: form.getAttribute("action"),
    name: beside ? beside.getAttribute("name") : null,
    autocomplete: beside ? beside.getAttribute("autocomplete") : null,
    type: beside ? beside.getAttribute("type") : null,
  };
})()`;

/** A value that goes into a selector as it is, and is the same at the next visit: nothing that looks made for one load. */
const stable = (value: unknown, pattern: RegExp): value is string => typeof value === "string" && pattern.test(value) && !/\d{4,}|[0-9a-f]{8,}/i.test(value);
const NAME = /^[A-Za-z0-9_.:[\]-]{1,80}$/;
const ACTION = /^[A-Za-z0-9_./:-]{1,200}$/;

function formOf(beside: { action: unknown; name: unknown; autocomplete: unknown; type: unknown }, address: string): string | null {
  // Posting to the page itself says nothing about which form it is.
  const own = [address, new URL(address).pathname, "."];
  const action = stable(beside.action, ACTION) && !own.includes(beside.action) ? `[action="${beside.action}"]` : "";
  const autocomplete = String(beside.autocomplete).toLowerCase();
  const companion = stable(beside.name, NAME)
    ? `input[name="${beside.name}"]`
    : autocomplete === "username" || autocomplete === "email"
      ? `input[autocomplete="${autocomplete}" i]`
      : String(beside.type).toLowerCase() === "email"
        ? 'input[type="email" i]'
        : null;
  // The box alone is nothing to know a page by.
  if (!action && !companion) return null;
  return `form${action}:has(input[type="password" i]:visible)${companion ? `:has(${companion}:visible)` : ""}:not(:has(input[autocomplete="new-password" i]))`;
}

export interface WallPage {
  evaluate: (script: string) => Promise<unknown>;
  locator: (selector: string) => { first: () => { isVisible: () => Promise<boolean> } };
}

export async function readWall(page: WallPage, address: string): Promise<Wall> {
  const beside = (await page.evaluate(IN_PAGE)) as Parameters<typeof formOf>[0] | null | undefined;
  if (!beside) return NO_WALL;
  const form = formOf(beside, address);
  // Kept only if it finds the page it was read from.
  if (!form || !(await page.locator(form).first().isVisible())) return { box: true, form: null };
  return { box: true, form };
}
