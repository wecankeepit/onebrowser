/**
 * What a computer may be called among the others (docs/joining-ceremony.md, section 5): so that none looks like another.
 */
export const NAME_MAX = 40;

const ALPHABETS = ["Latin", "Cyrillic", "Greek", "Armenian", "Hebrew", "Arabic", "Devanagari", "Thai", "Hangul"] as const;
const OF = ALPHABETS.map((name) => new RegExp(`\\p{Script=${name}}`, "u"));

/** As it is shown, or null for one that can't be taken: letters, digits, spaces and a few signs, the letters of one alphabet. */
export function readName(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 200) return null;
  const name = value.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (name === "" || name.length > NAME_MAX || !/^[\p{L}\p{M}\p{N} '’()._-]+$/u.test(name) || !/[\p{L}\p{N}]/u.test(name)) return null;
  return OF.filter((letters) => letters.test(name)).length <= 1 ? name : null;
}

/** Two names are the same where these are. */
export const nameKey = (name: string): string => name.normalize("NFKC").toLowerCase().replace(/[\s'’()._-]+/g, " ").trim();

/** The name, or the name with the next number that is free: "Mac", "Mac 2". */
export function freeName(name: string, taken: readonly string[]): string {
  const there = new Set(taken.map(nameKey));
  if (!there.has(nameKey(name))) return name;
  const stem = name.replace(/ \d+$/, "").slice(0, NAME_MAX - 4);
  for (let i = 2; ; i++) if (!there.has(nameKey(`${stem} ${i}`))) return `${stem} ${i}`;
}
