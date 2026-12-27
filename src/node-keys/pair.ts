/**
 * Card NK1: a node's own X25519 pair, and the code the owner compares on two machines' pages.
 *
 * The code is 16 characters (80 bits) of scrypt over both nodes' ids and public keys, sorted by id, at one fixed cost on every node. The hash is
 * slow on purpose: someone able to write both nodes' documents could swap both keys, and would then need only two keys whose codes match each
 * other, about 2^40 tries. At a third of a second and 128 MB a try that is out of reach; with a fast hash it is not.
 */
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import sodium from "libsodium-wrappers";

export const KID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export interface PublicHalf {
  kid: string;
  /** 32 bytes, base64. */
  publicKey: string;
}

export interface MadePair extends PublicHalf {
  /** 32 bytes, base64url: for the key store only. */
  privateKey: string;
}

/** A random id, lower case so it also names the key store's entry; it says nothing of the key. */
const newKid = (): string => `k${randomBytes(8).toString("hex")}`;

export async function makePair(): Promise<MadePair> {
  await sodium.ready;
  const pair = sodium.crypto_box_keypair();
  return { kid: newKid(), publicKey: Buffer.from(pair.publicKey).toString("base64"), privateKey: Buffer.from(pair.privateKey).toString("base64url") };
}

/** Whether a private half belongs to the public half recorded beside it. */
export async function halvesMatch(privateKey: string, publicKey: string): Promise<boolean> {
  await sodium.ready;
  const secret = Buffer.from(privateKey, "base64url");
  if (secret.length !== sodium.crypto_box_SECRETKEYBYTES) return false;
  return Buffer.from(sodium.crypto_scalarmult_base(secret)).toString("base64") === publicKey;
}

/** A peer's published half, or null when it is not one. */
export function publicHalf(data: Record<string, unknown> | null | undefined): PublicHalf | null {
  const kid = data?.["kid"];
  const publicKey = data?.["publicKey"];
  if (typeof kid !== "string" || !KID.test(kid) || typeof publicKey !== "string") return null;
  const bytes = Buffer.from(publicKey, "base64");
  return bytes.length === 32 && bytes.toString("base64") === publicKey ? { kid, publicKey } : null;
}

const COST = { N: 2 ** 17, r: 8, p: 1, maxmem: 200 * 1024 * 1024 } as const;
/** Without I, L, O and U, so no two characters look alike. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** The code for two nodes: the same whichever machine works it out. */
export async function pairingCode(a: { node: string; publicKey: string }, b: { node: string; publicKey: string }): Promise<string> {
  const text = [a, b]
    .sort((x, y) => (x.node < y.node ? -1 : x.node > y.node ? 1 : 0))
    .map((half) => `${half.node}:${half.publicKey}`)
    .join("|");
  const bytes = await new Promise<Buffer>((resolve, reject) => {
    scrypt(text, "onebrowser node pairing v1", 10, COST, (error, key) => (error ? reject(error) : resolve(key)));
  });
  let bits = 0n;
  for (const byte of bytes) bits = (bits << 8n) | BigInt(byte);
  let code = "";
  for (let i = 15; i >= 0; i--) code += ALPHABET[Number((bits >> BigInt(i * 5)) & 31n)];
  return code.match(/.{4}/g)!.join("-");
}

/** Compared without its dashes, and in constant time. */
export function codesMatch(expected: string, given: unknown): boolean {
  if (typeof given !== "string") return false;
  const a = Buffer.from(expected.replaceAll("-", ""));
  const b = Buffer.from(given.replaceAll("-", "").trim().toUpperCase());
  return a.length === b.length && timingSafeEqual(a, b);
}
