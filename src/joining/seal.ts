/**
 * Joining over Tailscale (docs/joining-ceremony.md): what is hashed, sealed and compared. Only Node's own cryptography, and nothing here keeps anything.
 *
 * Nothing logs, and no error carries a key, a code or a text. What can't be opened is null, whatever the reason.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey, createPublicKey, diffieHellman, hkdfSync, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { FIRST, SECOND } from "./words.ts";

export type Part = string | number | Buffer;

const VERSION = "onebrowser join v1";
/** As in node-keys/pair.ts: about a third of a second and 128 MB a try. */
const COST = { N: 2 ** 17, r: 8, p: 1, maxmem: 200 * 1024 * 1024 } as const;
/** Without I, L, O and U, so no two characters look alike. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const NONCE = 12;
const TAG = 16;
/** How X25519 keys are wrapped in DER; the raw 32 bytes follow. */
const SPKI = Buffer.from("302a300506032b656e032100", "hex");
const PKCS8 = Buffer.from("302e020100300506032b656e04220420", "hex");
/** 2^255 - 19. A key at or above it is a second spelling of a smaller one. */
const PRIME = 2n ** 255n - 19n;

/** Each part with its length before it, so that no two lists of parts read the same. */
export function parts(...list: readonly Part[]): Buffer {
  return Buffer.concat(
    list.flatMap((part) => {
      const bytes = typeof part === "number" ? Buffer.from(String(part)) : typeof part === "string" ? Buffer.from(part, "utf8") : part;
      const length = Buffer.alloc(4);
      length.writeUInt32BE(bytes.length);
      return [length, bytes];
    }),
  );
}

export const digest = (...list: readonly Part[]): Buffer => createHash("sha256").update(parts(...list)).digest();

/** A key for one purpose: `label` says which. `secrets` are the code's secret, the shared secret, or both. */
export const derive = (secrets: readonly Buffer[], label: string, ...list: readonly Part[]): Buffer =>
  Buffer.from(hkdfSync("sha256", parts(...secrets), VERSION, parts(label, ...list), 32));

/** 32 bytes of a public key from base64, or null: only its one proper spelling. */
export function publicBytes(value: unknown): Buffer | null {
  if (typeof value !== "string" || value.length !== 44) return null;
  const bytes = Buffer.from(value, "base64");
  if (bytes.length !== 32 || bytes.toString("base64") !== value) return null;
  return BigInt(`0x${Buffer.from(bytes).reverse().toString("hex")}`) < PRIME ? bytes : null;
}

/** What two key pairs share, or null for a key that isn't one, or that would share nothing but zeros. `privateKey` is as pair.ts makes it (base64url). */
export function shared(privateKey: string, publicKey: string): Buffer | null {
  const theirs = publicBytes(publicKey);
  const mine = Buffer.from(privateKey, "base64url");
  if (!theirs || mine.length !== 32) return null;
  try {
    const secret = diffieHellman({
      privateKey: createPrivateKey({ key: Buffer.concat([PKCS8, mine]), format: "der", type: "pkcs8" }),
      publicKey: createPublicKey({ key: Buffer.concat([SPKI, theirs]), format: "der", type: "spki" }),
    });
    return secret.some((byte) => byte !== 0) ? secret : null;
  } catch {
    return null;
  }
}

/** Names a key in short; whoever is meant is always decided by the whole key. */
export const keyId = (publicKey: string): string => `k${createHash("sha256").update(Buffer.from(publicKey, "base64")).digest("hex").slice(0, 20)}`;

/** Sealed for one step: nonce, text and tag, base64. `bound` is what isn't in the text but has to be the same on both sides; the length is bound too. */
export function seal(key: Buffer, value: unknown, ...bound: readonly Part[]): string {
  const nonce = randomBytes(NONCE);
  const text = Buffer.from(JSON.stringify(value), "utf8");
  const cipher = createCipheriv("chacha20-poly1305", key, nonce, { authTagLength: TAG });
  cipher.setAAD(parts(...bound, text.length), { plaintextLength: text.length });
  return Buffer.concat([nonce, cipher.update(text), cipher.final(), cipher.getAuthTag()]).toString("base64");
}

/** The inside as a plain object, or null. */
export function unseal(key: Buffer, sealed: unknown, ...bound: readonly Part[]): Record<string, unknown> | null {
  if (typeof sealed !== "string") return null;
  const raw = Buffer.from(sealed, "base64");
  if (raw.length < NONCE + TAG || raw.toString("base64") !== sealed) return null;
  try {
    const open = createDecipheriv("chacha20-poly1305", key, raw.subarray(0, NONCE), { authTagLength: TAG });
    open.setAAD(parts(...bound, raw.length - NONCE - TAG), { plaintextLength: raw.length - NONCE - TAG });
    open.setAuthTag(raw.subarray(raw.length - TAG));
    const value: unknown = JSON.parse(Buffer.concat([open.update(raw.subarray(NONCE, raw.length - TAG)), open.final()]).toString("utf8"));
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export const mac = (key: Buffer, over: Buffer): string => createHmac("sha256", key).update(over).digest("base64");
/** In constant time. */
export function same(expected: string, given: unknown): boolean {
  if (typeof given !== "string") return false;
  const [a, b] = [Buffer.from(expected), Buffer.from(given)];
  return a.length === b.length && timingSafeEqual(a, b);
}

/** One at a time: each takes 128 MB. */
let before: Promise<unknown> = Promise.resolve();
function slow(over: Buffer, label: string, length: number): Promise<Buffer> {
  const run = before.then(
    () => new Promise<Buffer>((resolve, reject) => scrypt(over, `${VERSION} ${label}`, length, COST, (error, key) => (error ? reject(error) : resolve(key)))),
  );
  before = run.catch(() => undefined);
  return run;
}

/** The code for a key and a random number: 16 characters, 80 bits, in groups of four. */
export async function codeFor(publicKey: string, random: Buffer): Promise<string> {
  let bits = BigInt(`0x${(await slow(parts(Buffer.from(publicKey, "base64"), random), "code", 10)).toString("hex")}`);
  let code = "";
  for (let i = 0; i < 16; i++, bits >>= 5n) code = ALPHABET[Number(bits & 31n)] + code;
  return code.match(/.{4}/g)!.join("-");
}

/** As typed: any case, any spaces and dashes. Null: it can't be a code. */
export function readCode(typed: unknown): string | null {
  if (typeof typed !== "string" || typed.length > 64) return null;
  const plain = typed.toUpperCase().replace(/[\s-]/g, "");
  return plain.length === 16 && [...plain].every((c) => ALPHABET.includes(c)) ? plain.match(/.{4}/g)!.join("-") : null;
}

/** The secret behind a code, from which a note's place and its key come. */
export const secretOf = (code: string): Promise<Buffer> => slow(parts(code), "note", 32);
export const slotOf = (secret: Buffer): string => derive([secret], "slot").subarray(0, 16).toString("hex");

/** The two words both screens show: 16 bits. */
export function wordsOf(transcript: Buffer): string {
  const [first, second] = derive([transcript], "words");
  return `${FIRST[first!]} ${SECOND[second!]}`;
}
