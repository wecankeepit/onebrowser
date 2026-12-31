import sodium from "libsodium-wrappers";
import { describe, expect, it } from "vitest";
import { makePair } from "../src/node-keys/pair.ts";
import { codeFor, derive, digest, keyId, mac, parts, publicBytes, readCode, same, seal, secretOf, shared, slotOf, unseal, wordsOf } from "../src/joining/seal.ts";
import { FIRST, SECOND } from "../src/joining/words.ts";

const key = (n: number): Buffer => Buffer.alloc(32, n);

describe("joining: what is hashed and sealed", () => {
  it("tells lists of parts apart that would read the same without their lengths", () => {
    expect(digest("ab", "c").equals(digest("a", "bc"))).toBe(false);
    expect(digest("ab", "").equals(digest("ab"))).toBe(false);
    expect(parts("é").readUInt32BE(0)).toBe(2);
    expect(derive([key(1), key(2)], "x").equals(derive([key(2), key(1)], "x"))).toBe(false);
    expect(derive([key(1)], "x", "y").equals(derive([key(1)], "xy"))).toBe(false);
  });

  it("gives both sides of two pairs the same secret, and a third another", async () => {
    const [a, b, c] = await Promise.all([makePair(), makePair(), makePair()]);
    const secret = shared(a.privateKey, b.publicKey)!;
    expect(secret).toHaveLength(32);
    expect(shared(b.privateKey, a.publicKey)!.equals(secret)).toBe(true);
    expect(shared(c.privateKey, a.publicKey)!.equals(secret)).toBe(false);
  });

  it("shares what libsodium shares, another program's X25519", async () => {
    await sodium.ready;
    for (let i = 0; i < 20; i++) {
      const [a, b] = await Promise.all([makePair(), makePair()]);
      const theirs = sodium.crypto_scalarmult(Buffer.from(a.privateKey, "base64url"), Buffer.from(b.publicKey, "base64"));
      expect(shared(a.privateKey, b.publicKey)!.equals(Buffer.from(theirs))).toBe(true);
    }
  });

  it("takes a public key only in its one proper spelling, and none that shares nothing", async () => {
    const pair = await makePair();
    const bytes = publicBytes(pair.publicKey)!;
    const flipped = Buffer.from(bytes);
    flipped[31]! |= 0x80;
    expect(publicBytes(flipped.toString("base64"))).toBeNull();
    const prime = Buffer.from("ed" + "ff".repeat(30) + "7f", "hex");
    expect(publicBytes(prime.toString("base64"))).toBeNull();
    for (const wrong of [undefined, 7, "", "abc", `${pair.publicKey} `, pair.publicKey.slice(0, 43)]) expect(publicBytes(wrong)).toBeNull();
    for (const low of [Buffer.alloc(32), Buffer.from(`01${"00".repeat(31)}`, "hex")]) expect(shared(pair.privateKey, low.toString("base64"))).toBeNull();
  });

  it("opens only with the same key, the same bounds and every byte as sealed", () => {
    const sealed = seal(key(1), { name: "Mac" }, "note", 1);
    expect(unseal(key(1), sealed, "note", 1)).toEqual({ name: "Mac" });
    expect(unseal(key(2), sealed, "note", 1)).toBeNull();
    expect(unseal(key(1), sealed, "answer", 1)).toBeNull();
    expect(unseal(key(1), sealed, "note", 2)).toBeNull();
    const raw = Buffer.from(sealed, "base64");
    for (const at of [0, 12, raw.length - 1]) {
      const other = Buffer.from(raw);
      other[at]! ^= 1;
      expect(unseal(key(1), other.toString("base64"), "note", 1)).toBeNull();
    }
    for (const wrong of [undefined, null, 5, "", "AAAA", `${sealed}\n`]) expect(unseal(key(1), wrong, "note", 1)).toBeNull();
    expect(unseal(key(1), seal(key(1), [1]), "note")).toBeNull();
    expect(seal(key(1), { name: "Mac" }, "note", 1)).not.toBe(sealed);
  });

  it("compares a proof whole", () => {
    const proof = mac(key(1), digest("t"));
    expect(same(proof, mac(key(1), digest("t")))).toBe(true);
    for (const wrong of [mac(key(2), digest("t")), mac(key(1), digest("u")), proof.slice(1), "", undefined, 3]) expect(same(proof, wrong)).toBe(false);
  });

  it("makes the code from the key and the number, and reads it however it is typed", async () => {
    const [a, b] = [Buffer.alloc(32, 9).toString("base64"), Buffer.alloc(32, 8).toString("base64")];
    const code = await codeFor(a, key(3));
    expect(code).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){3}[0-9A-HJKMNP-TV-Z]{4}$/);
    // The same on every version: two computers may have different ones.
    expect(code).toMatchInlineSnapshot(`"G177-9896-41YH-F1DJ"`);
    expect(await codeFor(a, key(3))).toBe(code);
    expect(await codeFor(a, key(4))).not.toBe(code);
    expect(await codeFor(b, key(3))).not.toBe(code);
    expect(readCode(` ${code.toLowerCase().replaceAll("-", " ")} `)).toBe(code);
    for (const wrong of [undefined, 5, "", code.slice(1), `${code}0`, code.replace(/^./, "U"), "x".repeat(200)]) expect(readCode(wrong)).toBeNull();
    const secret = await secretOf(code);
    expect(slotOf(secret)).toMatchInlineSnapshot(`"708663e29e088409759a823539562fae"`);
  }, 30_000);

  it("has two lists of 256 different words, none in both, and shows one of each", () => {
    expect([FIRST.length, SECOND.length]).toEqual([256, 256]);
    expect(new Set([...FIRST, ...SECOND]).size).toBe(512);
    for (const word of [...FIRST, ...SECOND]) expect(word).toMatch(/^[a-z]{3,10}$/);
    expect(wordsOf(key(1))).toMatchInlineSnapshot(`"oaken pirate"`);
    const seen = new Set(Array.from({ length: 2_000 }, (_, i) => wordsOf(digest(i))));
    expect(seen.size).toBeGreaterThan(1_900);
  });

  it("names a key in short", () => {
    expect(keyId(Buffer.alloc(32, 9).toString("base64"))).toMatch(/^k[0-9a-f]{20}$/);
  });
});
