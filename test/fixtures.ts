import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Saved HTML for the classifier rules, one file per thing a site can do. */
export function fixture(name: string): string {
  return readFileSync(join("test", "fixtures", `${name}.html`), "utf8");
}

/** The <title> as the browser would report it, so a snapshot matches reality. */
export function fixtureTitle(name: string): string {
  return /<title>(.*?)<\/title>/s.exec(fixture(name))?.[1]?.trim() ?? "";
}
