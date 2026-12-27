/**
 * Card one-home (27 December 2026): every service bloomwinnow can spend a key of is in the catalog with a check, because a key without one never reads usable and so could never
 * be used by a client, shared or not. Fakes only: no provider is called and every key is made up.
 */
import { describe, expect, it } from "vitest";
import { checkHeaders, checkKey, type CheckFetch } from "../src/payments/check.ts";
import { checkSpecOf, providerById, publishedKind } from "../src/payments/providers.ts";

const KEY = "MADEUP-one-home-0123456789";

describe("the services bloomwinnow uses keys of", () => {
  it("sends each key in the one header its service reads, never in the address", async () => {
    const want: Record<string, Record<string, string>> = {
      fal: { authorization: `Key ${KEY}` },
      fish: { authorization: `Bearer ${KEY}` },
      perplexity: { authorization: `Bearer ${KEY}` },
      manus: { "x-manus-api-key": KEY },
      letta: { authorization: `Bearer ${KEY}` },
      "moonshot-cn": { authorization: `Bearer ${KEY}` },
      zai: { authorization: `Bearer ${KEY}` },
      alibaba: { authorization: `Bearer ${KEY}` },
    };
    for (const [id, header] of Object.entries(want)) {
      const spec = checkSpecOf(id)!;
      expect(Object.entries(checkHeaders(spec, KEY)).filter(([, v]) => v.includes(KEY)), id).toEqual(Object.entries(header));
      const seen: string[] = [];
      const says = (status: number): CheckFetch => async (url) => (seen.push(url), { status, json: async () => ({}) });
      expect(await checkKey(id, KEY, says(401)), id).toMatchObject({ ok: false, code: "unauthorized" });
      expect(await checkKey(id, KEY, says(200)), id).toMatchObject({ ok: true });
      expect(seen.join(" "), id).not.toContain(KEY);
    }
  });

  it("takes an account already kept under the owner's own name for the service, and nothing that only looks near", () => {
    for (const [name, id] of [["other:Fish Audio", "fish"], ["other:fish.audio", "fish"], ["other:Fish", "fish"], ["other:Perplexity", "perplexity"], ["other:Manus", "manus"], ["other:Letta", "letta"], ["other:Kimi China", "moonshot-cn"]] as const) expect(providerById(name)?.id, name).toBe(id);
    for (const name of ["other:Fishing", "other:Kimi", "other:Man"]) expect(providerById(name), name).toBeNull();
    // Voices and pictures are never offered as a model account.
    expect(publishedKind("other:Fish Audio", "inference")).toBe("media");
  });
});
