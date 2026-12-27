/** Types for `redact.js`, plain browser JavaScript (see its header). Kept to what the page, the daemon and the tests use. */

export const PUBLIC_PREFIXES: readonly string[];
export const CLASS_NAMES: readonly ["lower", "upper", "digit", "symbol"];
export type KeyClass = (typeof CLASS_NAMES)[number];

/** What a model may be told of a key. */
export interface KeyHint {
  prefix: string | null;
  length: number;
  classes: KeyClass[];
}

export interface RedactedKey extends KeyHint {
  /** `⟦K1⟧`. */
  ph: string;
  /** The key itself: the page's memory only, never sent. */
  value: string;
}

export function placeholderOf(n: number): string;
export function classesOf(value: string): KeyClass[];
export function entropyOf(value: string): number;
export function prefixOf(value: string): string | null;
export function looksLikeKey(word: string): boolean;
export function hintOf(value: string): KeyHint;
export function redact(text: string, options?: { words?: readonly string[]; start?: number }): { text: string; keys: RedactedKey[] };
export function placeholdersIn(text: string): number[];
