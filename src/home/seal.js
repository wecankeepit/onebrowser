/**
 * Card NU5 (docs/new-users-cloud.md): the code, the keys and the sealing the shared page and a person's computer both do. One file for
 * both, in the browser's own cryptography (WebCrypto, which Node has too): no import, nothing of Node's, and the browser can hold its
 * private key where no script can take it out. The curve (X25519), the 32-letter alphabet without I, L, O and U, the padding and "the
 * inside says where it belongs" are those of src/node-keys/.
 */

export const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const CODE_LENGTH = 10;
export const CODE_LIFE_MS = 10 * 60_000;
/** How long after a computer's yes the page may take to add it; the computer forgets the account then. */
export const ADD_WITHIN_MS = 10 * 60_000;
/** A question older than this is not answered. */
export const QUESTION_LIFE_MS = 10 * 60_000;
/** A question and its answer are deleted when they are this old. */
export const QUESTION_KEPT_MS = 86_400_000;
export const ROUNDS = 1_000_000;
const PAD = 512;

const subtle = globalThis.crypto.subtle;
const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder();

export const toBase64 = (bytes) => btoa(Array.from(new Uint8Array(bytes), (b) => String.fromCharCode(b)).join(""));
export const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const hex = (bytes) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");

/** How many computers one person may add, and how many of their questions one computer may hold: each has a numbered place. */
export const COMPUTER_SLOTS = Array.from({ length: 10 }, (_, i) => `c${i}`);
export const QUESTION_SLOTS = Array.from({ length: 5 }, (_, i) => `q${i}`);

/** Where each document is. `slot` is a computer's place under its person; its own account id is in the document. */
export const paths = {
  joins: () => "joins",
  join: (join) => `joins/${join}`,
  computers: (uid) => `users/${uid}/computers`,
  computer: (uid, slot) => `users/${uid}/computers/${slot}`,
  status: (uid, slot) => `users/${uid}/computers/${slot}/status/now`,
  questions: (uid, slot) => `users/${uid}/computers/${slot}/questions`,
  question: (uid, slot, id) => `users/${uid}/computers/${slot}/questions/${id}`,
  /** A browser the person removed from a computer: the document is the removal. */
  gones: (uid, slot) => `users/${uid}/computers/${slot}/gone`,
  gone: (uid, slot, browser) => `users/${uid}/computers/${slot}/gone/${browser}`,
  questionTally: (uid) => `users/${uid}/limits/questions`,
  /** How the person's computers divide their programs' turns. */
  turns: (uid) => `users/${uid}/turns/now`,
  codeTally: (uid) => `users/${uid}/limits/code`,
};

/** A new random name for a question, sealed inside it: the computer takes each once. */
export const newNonce = () => hex(globalThis.crypto.getRandomValues(new Uint8Array(16)));

/** Whether this browser can do what the page needs (X25519 that keeps its private key). No weaker way is offered. */
export async function canSeal() {
  try {
    await makePair();
    return true;
  } catch {
    return false;
  }
}

/** A sealed box and nothing else. */
export const isSealed = (value) => !!value && typeof value === "object" && typeof value.iv === "string" && typeof value.box === "string" && Object.keys(value).length === 2;
/** Whether an object has exactly these fields: what comes from the cloud may bring nothing more. */
export const hasExactly = (value, fields) => !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === fields.length && fields.every((f) => Object.hasOwn(value, f));

/* ------------------------------------------------------------------ the code */

export function newCode() {
  // 256 is a multiple of 32, so each letter is as likely as any other.
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(CODE_LENGTH)), (b) => ALPHABET[b & 31]).join("");
}

export const showCode = (code) => `${code.slice(0, 5)}-${code.slice(5)}`;

/** What somebody typed, as a code, or null. O is read as 0 and I or L as 1: none of them is in a code. */
export function readCode(typed) {
  const code = String(typed ?? "").toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  return code.length === CODE_LENGTH && [...code].every((c) => ALPHABET.includes(c)) ? code : null;
}

/**
 * The slow hash of a code, giving two unrelated things: the join's name, which the cloud sees, and the check key, which it never does.
 * The two are separate blocks of the hash, so the name says nothing about the key without first finding the code.
 */
export async function deriveCode(code) {
  const material = await subtle.importKey("raw", utf8.encode(code), "PBKDF2", false, ["deriveBits"]);
  const bits = await subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: utf8.encode("onebrowser join v1"), iterations: ROUNDS }, material, 512);
  return {
    join: hex(bits.slice(0, 16)),
    checkKey: await subtle.importKey("raw", bits.slice(32, 64), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]),
  };
}

/* ------------------------------------------------------- keys and the checks */

/** An X25519 pair. The browser's private key can't be taken out of it; a computer keeps its own in a file, so it asks for one that can. */
export const makePair = (extractable = false) => subtle.generateKey({ name: "X25519" }, extractable, ["deriveBits"]);
export const publicOf = async (pair) => toBase64(await subtle.exportKey("raw", pair.publicKey));
export const privateText = async (pair) => toBase64(await subtle.exportKey("pkcs8", pair.privateKey));
export const privateFrom = (text) => subtle.importKey("pkcs8", fromBase64(text), { name: "X25519" }, false, ["deriveBits"]);
/** A browser key's short name, from the key itself. */
export const keyName = async (publicKey) => `b${hex(await subtle.digest("SHA-256", fromBase64(publicKey))).slice(0, 16)}`;

const words = (role, fields) => utf8.encode(JSON.stringify(["onebrowser join v1", role, ...fields]));
export const makeCheck = async (checkKey, role, fields) => toBase64(await subtle.sign("HMAC", checkKey, words(role, fields)));
export async function checkHolds(checkKey, check, role, fields) {
  try {
    return await subtle.verify("HMAC", checkKey, fromBase64(check), words(role, fields));
  } catch {
    return false;
  }
}
/** What each side's check is made over. */
export const browserFields = (join) => [join.owner, join.email, join.browserKey, join.browser, join.have?.mac, join.have?.windows, join.have?.linux];
export const computerFields = (join) => [join.owner, join.computer, join.browserKey, join.computerKey, join.sealedName?.iv, join.sealedName?.box, join.system];

/* -------------------------------------------------------------------- the word */

/** As many as a byte can name, so each is as likely as any other. */
export const WORDS = (
  "acorn almond anchor apple apron arrow attic badge bagel bamboo banana banjo barn basket beach beacon bean beard beetle bell " +
  "bench berry bicycle birch biscuit blanket boat bonnet book boot bottle bowl box branch bread brick bridge broom brush bubble " +
  "bucket button cabin cactus cake camel camera candle canoe canyon carpet carrot castle cat cave cedar chair chalk cheese cherry " +
  "chess chimney circle cliff clock cloud clover coat cobweb cocoa coconut coffee coin comet compass cookie copper coral cork corn " +
  "cottage cotton cow crab cradle crane crayon creek cricket crown cube cup curtain cushion daisy deer desert desk diamond dish " +
  "dolphin donkey door dragon drum duck dune eagle easel eel egg elbow elm engine envelope falcon fan farm feather fence fern ferry " +
  "fiddle fig finch fire fish flag flame flask flower flute fog forest fork fossil fountain fox frog garden garlic gate gecko gem " +
  "ginger giraffe glacier glass globe glove goat goose grape grass gravel guitar gull hammer hammock harbor harp hat hawk hazel " +
  "heart hedge helmet hen heron hill hinge honey hood hoof hook horn horse house iceberg igloo ink iris iron island ivy jacket " +
  "jaguar jam jar jelly jersey jewel jigsaw jug jungle juniper kayak kettle key kite kitten kiwi knee knot koala ladder ladle lake " +
  "lamb lamp lantern leaf lemon lily lime lion lizard llama lobster lock lotus magnet mango maple marble meadow melon mirror mitten " +
  "moon moose moss moth mouse mug mushroom needle nest nut oak oar ocean olive onion orange orchid otter owl paddle paint panda " +
  "paper parrot peach pear pebble "
).trim().split(" ");

/**
 * The word both sides show once a computer has said yes, made from the two keys and not from the code. Somebody else who read the code off
 * the screen can type it into their own computer and say yes there, but the person's computer then shows no word, so they say no.
 */
export async function wordOf(browserKey, computerKey) {
  const bytes = new Uint8Array(await subtle.digest("SHA-256", utf8.encode(JSON.stringify(["onebrowser join word v1", browserKey, computerKey]))));
  return WORDS[bytes[0]];
}

/* ------------------------------------------------------------------- sealing */

/**
 * The two keys between one browser and one computer: `question` for what the browser seals, `answer` for what the computer seals.
 * `mine` is this side's private key, `theirs` the other side's public key as text, `computer` the computer's own account id.
 */
export async function directionKeys(mine, theirs, { uid, computer, browser }) {
  const their = await subtle.importKey("raw", fromBase64(theirs), { name: "X25519" }, false, []);
  const shared = await subtle.deriveBits({ name: "X25519", public: their }, mine, 256);
  const root = await subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  const key = (direction) =>
    subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt: utf8.encode("onebrowser home v1"), info: utf8.encode(JSON.stringify([direction, uid, computer, browser])) },
      root,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
  return { question: await key("question"), answer: await key("answer") };
}

/** Where a sealed thing belongs (person, computer, document, kind): opening it anywhere else fails. */
export const belongs = (uid, computer, document, what) => utf8.encode(JSON.stringify([uid, computer, document, what]));

/** A value, sealed. Padded with spaces (which JSON ignores), so its length says little. */
export async function seal(key, value, where) {
  const bytes = utf8.encode(JSON.stringify(value));
  const padded = new Uint8Array(Math.ceil((bytes.length + 1) / PAD) * PAD).fill(32);
  padded.set(bytes);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const box = await subtle.encrypt({ name: "AES-GCM", iv, additionalData: where }, key, padded);
  return { iv: toBase64(iv), box: toBase64(box) };
}

/** What was sealed, or null when it was not sealed with this key for this place. */
export async function unseal(key, sealed, where) {
  try {
    const plain = await subtle.decrypt({ name: "AES-GCM", iv: fromBase64(sealed.iv), additionalData: where }, key, fromBase64(sealed.box));
    return JSON.parse(fromUtf8.decode(plain));
  } catch {
    return null;
  }
}
