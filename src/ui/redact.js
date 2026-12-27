
/** Public key prefixes, longest first. A test holds this list to the catalog's key shapes. */
export const PUBLIC_PREFIXES = ["sk-proj-", "sk-ant-", "sk-or-", "AIza", "xai-", "fw_", "BSA", "sk-"];

export const CLASS_NAMES = ["lower", "upper", "digit", "symbol"];

const KEY_CHARS = /^[A-Za-z0-9_\-+/=.]+$/;
const MIN_LENGTH = 16;
const MIN_ENTROPY = 3.5;
const PREFIX_REST = 8;
const LONG_REST = 20;
const MIN_MIXED = 16;
const QUERY_MIN = 8;
const PLACEHOLDER = /⟦K(\d+)⟧/g;
const HOSTLIKE = /^(?:[a-z][a-z0-9_-]*\.)+[a-z]{2,}(?:[/:?#][^\s]*)?$/;
const SECRET_LITERAL = /\[secret\]/gi;
const URL_START = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//;

/** The placeholder for key number `n`. */
export const placeholderOf = (n) => `⟦K${n}⟧`;

/** The classes a value has, in a fixed order. */
export function classesOf(value) {
  const has = [/[a-z]/.test(value), /[A-Z]/.test(value), /[0-9]/.test(value), /[^A-Za-z0-9]/.test(value)];
  return CLASS_NAMES.filter((_, i) => has[i]);
}

/** Shannon entropy in bits per character. */
export function entropyOf(value) {
  const counts = new Map();
  for (const ch of value) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let bits = 0;
  for (const n of counts.values()) bits -= (n / value.length) * Math.log2(n / value.length);
  return bits;
}

/** The longest public prefix a value starts with, or null. */
export function prefixOf(value) {
  return PUBLIC_PREFIXES.find((p) => value.startsWith(p)) ?? null;
}

/**
 * Reads as an identifier made of words and short numbers (`claude-sonnet-4-5-20250929`, `pay-as-you-go-plan`,
 * `invoice-2026-1208`): at least one separator, every piece either two or more letters or one to eight digits, and
 * about a third of the letters vowels. Random text is not: its pieces mix letters and digits, or its vowels are a fifth.
 */
function identifierLike(value) {
  const pieces = value.split(/[-_.]/);
  if (pieces.length < 2 || !pieces.every((piece) => /^(?:[A-Za-z]{2,}|[0-9]{1,8})$/.test(piece))) return false;
  const letters = value.replace(/[^A-Za-z]/g, "").toLowerCase();
  return letters.length > 0 && letters.replace(/[^aeiou]/g, "").length / letters.length >= 0.3;
}

/** Whether one word (no spaces, no wrapping punctuation) is key-shaped by rules 1 to 3 and the host exemption. */
export function looksLikeKey(word) {
  if (word.length === 0 || !KEY_CHARS.test(word)) return false;
  const prefix = prefixOf(word);
  if (prefix) {
    const rest = word.slice(prefix.length);
    if (rest.length >= PREFIX_REST && (rest.length >= LONG_REST || /[0-9]/.test(rest) || (/[a-z]/.test(rest) && /[A-Z]/.test(rest)) || !identifierLike(rest))) return true;
  }
  if (word.length < MIN_LENGTH || HOSTLIKE.test(word) || identifierLike(word)) return false;
  if (classesOf(word).length >= 3) return true;
  if (word.length >= MIN_MIXED && /[0-9]/.test(word) && /[A-Za-z]/.test(word)) return true;
  if (word.length >= MIN_MIXED && /^[A-Za-z]+$/.test(word) && word.length >= 20 && entropyOf(word) >= 3.2) return true;
  return entropyOf(word) >= MIN_ENTROPY;
}

/** What a model may be told of a key: nothing of its characters beyond a public prefix. */
export function hintOf(value) {
  return { prefix: prefixOf(value), length: value.length, classes: classesOf(value) };
}

const WORDS = /[^\s"'`()\[\]{}<>,;|]+/g;
const TRAILING = /[.:!?*]+$/;

/** Spans `[start, end)` of the text that are keys, found by the rules. */
function spansOf(text) {
  const spans = [];
  for (const found of text.matchAll(SECRET_LITERAL)) spans.push([found.index, found.index + found[0].length]);
  for (const found of text.matchAll(WORDS)) {
    const word = found[0].replace(TRAILING, "");
    const base = found.index;
    if (word === "") continue;
    if (URL_START.test(word)) {
      const authority = word.slice(word.indexOf("://") + 3).split(/[/?#]/)[0] ?? "";
      const at = authority.lastIndexOf("@");
      if (at > 0) {
        const colon = authority.indexOf(":");
        if (colon > -1 && colon < at) {
          const from = word.indexOf("://") + 3 + colon + 1;
          spans.push([base + from, base + from + (at - colon - 1)]);
        }
      }
      const cut = word.search(/[?#]/);
      if (cut > -1) {
        for (const piece of word.slice(cut + 1).matchAll(/[^&;#?]+/g)) {
          const eq = piece[0].indexOf("=");
          const value = eq > -1 ? piece[0].slice(eq + 1) : piece[0];
          if (value.length >= QUERY_MIN) {
            const start = base + cut + 1 + piece.index + (eq > -1 ? eq + 1 : 0);
            spans.push([start, start + value.length]);
          }
        }
      }
      continue;
    }
    for (const piece of word.matchAll(/[^=:]+={0,2}/g)) {
      const value = piece[0];
      const bare = value.replace(/=+$/, "");
      // A trailing `=` is base64 padding when the whole is a key, else an assignment's sign and not part of it.
      if (looksLikeKey(value)) spans.push([base + piece.index, base + piece.index + value.length]);
      else if (looksLikeKey(bare)) spans.push([base + piece.index, base + piece.index + bare.length]);
    }
  }
  return joined(text, spans);
}

/**
 * Two key-shaped words joined by one `:` and nothing else are one key (an `id:secret` pair, fal's): the spans merge, so
 * it is one placeholder, with the first part's prefix and the whole length. `12:30` and `host:port` are not key-shaped,
 * so nothing joins them.
 */
function joined(text, spans) {
  const sorted = [...spans].sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const out = [];
  for (const span of sorted) {
    const last = out[out.length - 1];
    if (last && span[0] === last[1] + 1 && text[last[1]] === ":") last[1] = span[1];
    else out.push([...span]);
  }
  return out;
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Spans of the exact words the owner marked, wherever they stand as whole words. */
function markedSpans(text, words) {
  const spans = [];
  for (const word of words) {
    if (typeof word !== "string" || word === "") continue;
    for (const found of text.matchAll(new RegExp(`(?<![A-Za-z0-9_-])${escapeRegExp(word)}(?![A-Za-z0-9_-])`, "g"))) spans.push([found.index, found.index + word.length]);
  }
  return spans;
}

/**
 * The text with every key as a placeholder, and the keys: `{ph, value, prefix, length, classes}`, in order of first
 * appearance. `words` are further exact words the owner marked; `start` is how many keys the owner already holds, so a
 * second pass numbers on from the first. Text already holding placeholders keeps them.
 */
export function redact(text, options = {}) {
  const start = Number.isInteger(options.start) && options.start > 0 ? options.start : 0;
  const spans = [...spansOf(text), ...markedSpans(text, options.words ?? [])].sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const keys = [];
  const numbered = new Map();
  let out = "";
  let at = 0;
  for (const [from, to] of spans) {
    if (from < at) continue;
    const value = text.slice(from, to);
    let key = numbered.get(value);
    if (!key) {
      key = { ph: placeholderOf(start + keys.length + 1), value, ...hintOf(value) };
      numbered.set(value, key);
      keys.push(key);
    }
    out += text.slice(at, from) + key.ph;
    at = to;
  }
  return { text: out + text.slice(at), keys };
}

/** The placeholders a text holds, as numbers. */
export function placeholdersIn(text) {
  return [...text.matchAll(PLACEHOLDER)].map((m) => Number(m[1]));
}
