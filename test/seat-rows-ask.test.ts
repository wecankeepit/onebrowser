/**
 * Card m1 (24 November): each seat row says what it is about. The put-back words ("did not put the page back … choose
 * the model you use there again") are the restore row's alone; the daily test's row and the tools row had borrowed them.
 */
import { describe, expect, it } from "vitest";
import { otherAsk } from "../src/api/attention-ask.ts";
import type { AttentionItem } from "../src/api/status.ts";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const row = (id: string, detail: string): AttentionItem => ({ id, type: "seat", profile: "gemini.google.com", since: "2026-11-24T09:35:34.060Z", action: "acknowledge", kind: null, url: null, live_url: null, until: null, detail }) as unknown as AttentionItem;

describe("the seat rows' own words (card m1)", () => {
  it("keeps the put-back words for the restore row only", () => {
    expect(otherAsk(row("seat:restore:gemini.google.com", "it found Flash Low and left Flash Medium"))).toMatch(/did not put the page back as it found it: it found Flash Low and left Flash Medium\. Open gemini\.google\.com in your Chrome and choose the model you use there again\. Acknowledge clears this row\.$/);
  });

  it("says a daily test did not pass and that nothing needs setting again", () => {
    const ask = otherAsk(row("seat:daily:gemini.google.com", "gemini.google.com's daily test turn failed: not answered (timeout)"));
    expect(ask).toBe("gemini.google.com's daily test turn did not pass: not answered (timeout). The page was put back; nothing to set again. Acknowledge clears this row.");
  });

  it("gives the tools row and the others their own detail, never the put-back words", () => {
    const tools = otherAsk(row("seat:tools:claude.ai", "a temporary chat on claude.ai has on: Research; seat turns there that do not act are refused until it is turned off in the site's own menu"));
    expect(tools).toMatch(/^a temporary chat on claude\.ai has on: Research; seat turns there that do not act are refused until it is turned off in the site's own menu \(since .*\)\. Acknowledge clears this row\.$/);
    expect(tools).not.toContain("put the page back");
    expect(otherAsk(row("seat:levels:gemini.google.com", "gemini.google.com: levels 3 (model) of the owner's table do not hold"))).not.toContain("put the page back");
  });
});

// Card ph2 (24 November, turn 247): a page as found that was not read has no model to name; the row says so in its own
// words, never as a model the button showed.
describe("the restore row where the page as found was not read (card ph2)", () => {
  it("takes the turn's own words, and the ask keeps them", () => {
    const registry = new Registry({ config: parseConfig(configYaml()), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    registry.noteSeatRestore("chatgpt.com", { found: "(not read)", left: "GPT-6 Medium", words: "the page as found was not read; check chatgpt.com's model" });
    const item = registry.status().attention.find((a) => a.id === "seat:restore:chatgpt.com")!;
    expect(item.detail).toBe("the page as found was not read; check chatgpt.com's model");
    expect(otherAsk(item)).toContain("did not put the page back as it found it: the page as found was not read; check chatgpt.com's model.");
    registry.noteSeatRestore("gemini.google.com", { found: "Flash Low", left: "Flash Medium" });
    expect(registry.status().attention.find((a) => a.id === "seat:restore:gemini.google.com")!.detail).toBe('it found the model button reading "Flash Low" and left it reading "Flash Medium"');
  });
});
