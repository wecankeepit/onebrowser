/**
 * Card NK1: one box. libsodium's `crypto_box`, the sender's private half and the receiver's public half, so only the paired sender can have made
 * it; what is inside repeats where it belongs, because the project's rules cannot tell whether a box is filed under its right name.
 *
 * Nothing here logs, and no error carries a value, a box or a key.
 */
import sodium from "libsodium-wrappers";
import { KEY_NAME, NODE_NAME, type KeyKind } from "./names.ts";

/** What a value and a file may come to. The document's box field holds at most 32,768 characters. */
export const VALUE_MAX_BYTES = 4096;
export const FILE_MAX_BYTES = 16 * 1024;
export const BOX_MAX_CHARS = 32_768;
/** The plain text is padded to a multiple of this, so a box's length says little of the value's. */
const PAD = 512;

export interface BoxInside {
  name: string;
  /** The receiving node. */
  node: string;
  from: string;
  /** `account` (card NK3): a payment account's key, with `account`; a build before the card can't read such a box and refuses it. */
  kind: KeyKind | "account";
  /** Which provider's the key is, and when the owner entered it. */
  account?: { provider: string; keyAt: string };
  /** When it was sealed, by the sender's clock (ms). */
  sealedAt: number;
  press: { id: string; of: number };
  replace: boolean;
  content: Buffer;
}

export interface SealedBox {
  nonce: string;
  box: string;
}

export async function sealBox(inside: BoxInside, senderPrivate: string, receiverPublic: string): Promise<SealedBox> {
  await sodium.ready;
  const { content, sealedAt, ...rest } = inside;
  const text = JSON.stringify({ v: 1, ...rest, sealedAt: new Date(sealedAt).toISOString(), content: content.toString("base64") });
  const nonce = sodium.randombytes_buf(sodium.crypto_box_NONCEBYTES);
  const box = sodium.crypto_box_easy(sodium.pad(sodium.from_string(text), PAD), nonce, Buffer.from(receiverPublic, "base64"), Buffer.from(senderPrivate, "base64url"));
  return { nonce: Buffer.from(nonce).toString("base64"), box: Buffer.from(box).toString("base64") };
}

/** The box's inside, or null when it was not made by that sender for this receiver, or is not in the agreed form. */
export async function openBox(sealed: SealedBox, receiverPrivate: string, senderPublic: string): Promise<BoxInside | null> {
  await sodium.ready;
  let raw: unknown;
  try {
    const plain = sodium.crypto_box_open_easy(
      Buffer.from(sealed.box, "base64"),
      Buffer.from(sealed.nonce, "base64"),
      Buffer.from(senderPublic, "base64"),
      Buffer.from(receiverPrivate, "base64url"),
    );
    raw = JSON.parse(sodium.to_string(sodium.unpad(plain, PAD)));
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const { v, name, node, from, kind, sealedAt, press, replace, content, account } = raw as Record<string, unknown>;
  const at = typeof sealedAt === "string" ? Date.parse(sealedAt) : NaN;
  const { id, of } = (typeof press === "object" && press !== null ? press : {}) as Record<string, unknown>;
  if (v !== 1 || typeof name !== "string" || !KEY_NAME.test(name) || typeof node !== "string" || !NODE_NAME.test(node) || typeof from !== "string" || !NODE_NAME.test(from)) return null;
  if ((kind !== "value" && kind !== "file" && kind !== "account") || !Number.isFinite(at) || typeof replace !== "boolean" || typeof content !== "string") return null;
  if (typeof id !== "string" || !/^[a-z0-9]{8,32}$/.test(id) || typeof of !== "number" || !Number.isInteger(of) || of < 1 || of > 200) return null;
  const bytes = Buffer.from(content, "base64");
  if (bytes.length === 0 || bytes.length > (kind === "file" ? FILE_MAX_BYTES : VALUE_MAX_BYTES)) return null;
  const inside = { name, node, from, sealedAt: at, press: { id, of }, replace, content: bytes };
  if (kind !== "account") return { ...inside, kind };
  const { provider, keyAt } = (typeof account === "object" && account !== null ? account : {}) as Record<string, unknown>;
  const entered = typeof keyAt === "string" ? Date.parse(keyAt) : NaN;
  if (typeof provider !== "string" || provider === "" || provider.length > 80 || !Number.isFinite(entered)) return null;
  return { ...inside, kind, account: { provider, keyAt: new Date(entered).toISOString() } };
}
