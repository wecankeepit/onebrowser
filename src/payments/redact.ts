/**
 * The daemon's end of the redactor (card P2c). The code is src/ui/redact.js, which the page runs on the paste; here it
 * is run again on what arrives, and the request is refused if it changes anything: a key the page missed is a key the
 * model must not see, and the daemon is the last place that can say so.
 */
import { CLASS_NAMES, PUBLIC_PREFIXES, redact, type KeyClass, type KeyHint } from "../ui/redact.js";

export { CLASS_NAMES, PUBLIC_PREFIXES, classesOf, entropyOf, hintOf, looksLikeKey, placeholderOf, placeholdersIn, prefixOf, redact } from "../ui/redact.js";
export type { KeyClass, KeyHint, RedactedKey } from "../ui/redact.js";

/** A key's hint with its placeholder's number, as the page sends it. */
export interface PlaceholderHint extends KeyHint {
  ph: string;
}

/** How many keys the redactor still finds in a text that arrived as already redacted: any is a refusal. */
export function leftover(text: string): number {
  return redact(text).keys.length;
}

const PH = /^⟦K[1-9][0-9]{0,2}⟧$/;

/**
 * The hints the page sent, checked one by one: a placeholder, a public prefix or none, a plausible length, classes from
 * the four. Nothing else passes, so a hint cannot carry a key's characters to the model. Null when any is malformed.
 */
export function checkHints(value: unknown): PlaceholderHint[] | null {
  if (!Array.isArray(value) || value.length > 200) return null;
  const out: PlaceholderHint[] = [];
  const seen = new Set<string>();
  for (const hint of value) {
    if (hint === null || typeof hint !== "object") return null;
    const { ph, prefix, length, classes } = hint as Record<string, unknown>;
    if (typeof ph !== "string" || !PH.test(ph) || seen.has(ph)) return null;
    if (!(prefix === null || (typeof prefix === "string" && (PUBLIC_PREFIXES as readonly string[]).includes(prefix)))) return null;
    if (typeof length !== "number" || !Number.isInteger(length) || length < 1 || length > 512) return null;
    if (!Array.isArray(classes) || classes.length > 4 || !classes.every((c) => (CLASS_NAMES as readonly string[]).includes(c as string)) || new Set(classes).size !== classes.length) return null;
    seen.add(ph);
    out.push({ ph, prefix, length, classes: classes as KeyClass[] });
  }
  return out;
}
