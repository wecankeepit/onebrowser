/**
 * The WSJ renewal's hand-off without the owner's hand (card w3, plan a7d58bf): the press named as their request in
 * the prompt, the one auto mode exception on that call only, a wait and at most one more press, and what the answer
 * and a refusal said. The run itself is test/bcpl-wsj-recipe.e2e.test.ts; this is the request and the answer alone.
 */
import { describe, expect, it } from "vitest";
import { browseSchema } from "../src/config/schema.ts";
import { browseArgs, type BrowseOutcome } from "../src/browse/run.ts";
import { answerOf, FORM_LINE_CHARACTERS, handOffRequest, REGISTER_ALLOW, REGISTER_REQUEST } from "../src/recipes/bcpl-wsj.ts";

const ADDRESS = "https://partner.wsj.com/p/abc123/enter-redemption-code/RC9X7Y5Z3W";
const WSJ = { email: "reader@example.org", password: "fixture-password" };
const CONFIG = browseSchema.parse({
  devices: ["0b5e0000-0000-4000-8000-00000000b001"],
  effort: {
    1: { model: "claude-haiku-5-5" },
    2: { model: "claude-sonnet-5-5", effort: "low" },
    3: { model: "claude-sonnet-5-5" },
    4: { model: "claude-opus-5-5", effort: "high" },
    5: { model: "claude-fable-5-2", effort: "max" },
  },
});
const settingsOf = (args: string[]) => (args.includes("--settings") ? JSON.parse(args[args.indexOf("--settings") + 1]!) : null);

describe("the hand-off that may press REGISTER (params.register: press)", () => {
  const asked = handOffRequest(ADDRESS, true, WSJ);

  it("names the transaction as the owner's own request, after the benefit's line and before the steps", () => {
    const lines = asked.prompt.split("\n");
    expect(lines[0]).toMatch(/^This is the owner's own library benefit/);
    expect(lines[1]).toBe(REGISTER_REQUEST);
    expect(REGISTER_REQUEST).toBe(
      "The owner of this machine has asked for this exact transaction: on partner.wsj.com/p/<id>/register, signed in as them, untick the marketing box, tick the terms box and press REGISTER, to redeem their library's complimentary 72-hour WSJ pass. It involves no payment and creates no new account.",
    );
    expect(asked.prompt.split(REGISTER_REQUEST)).toHaveLength(2);
  });

  it("waits at least 15 seconds after the press, reports a line beside the form, and presses at most once more", () => {
    expect(asked.prompt).toContain("untick the updates box, tick the terms box, and press REGISTER.\n");
    expect(asked.prompt).toContain(
      `After the press, wait at least 15 seconds, then read the page before judging what happened. If a validation or error line shows beside the form, report it word for word (up to ${FORM_LINE_CHARACTERS} characters). Press REGISTER again at most once more, and only while the same signed-in register page still shows its REGISTER and no such line; never a third time.`,
    );
    expect(FORM_LINE_CHARACTERS).toBe(200);
    expect(asked.prompt).not.toContain("press REGISTER once");
    expect(asked.schema.required).toContain("form_line");
    expect(asked.schema.properties).toHaveProperty("form_line", { type: ["string", "null"] });
  });

  it("carries the one exception, which the runner passes as --settings beside the CLI's defaults and nothing else", () => {
    expect(asked.autoModeAllow).toBe(REGISTER_ALLOW);
    const args = browseArgs(asked, CONFIG);
    expect(settingsOf(args)).toEqual({ autoMode: { allow: ["$defaults", REGISTER_ALLOW] } });
    expect(args.filter((arg) => arg === "--settings")).toHaveLength(1);
    // Never a wider mode: the CLI's own permission prompts stay off and no mode is named.
    expect(args).not.toContain("--permission-mode");
    expect(args).not.toContain("--dangerously-skip-permissions");
    expect(args.join(" ")).not.toContain("bypassPermissions");
  });

  it("the exception names that one action on that page, for that purpose, and carries nothing of the account", () => {
    expect(REGISTER_ALLOW).toContain("partner.wsj.com/p/<id>/register");
    expect(REGISTER_ALLOW).toContain("pressing REGISTER once more only if the same page still shows it and no validation or error line after a wait");
    expect(REGISTER_ALLOW).toContain("complimentary 72-hour Wall Street Journal pass");
    expect(REGISTER_ALLOW).toContain("No payment, no new account; nothing else on any other page or site.");
    for (const value of [WSJ.email, WSJ.password, "RC9X7Y5Z3W", "@"]) expect(REGISTER_ALLOW).not.toContain(value);
  });
});

describe("the hand-off that may not press (any other params.register)", () => {
  const asked = handOffRequest(ADDRESS, false, WSJ);

  it("names no transaction and carries no exception, so its call has no --settings", () => {
    expect(asked.prompt).not.toContain(REGISTER_REQUEST);
    expect(asked.prompt).toContain("3. Press nothing and tick nothing: report the controls the partner page shows.");
    expect(asked).not.toHaveProperty("autoModeAllow");
    expect(browseArgs(asked, CONFIG)).not.toContain("--settings");
  });
});

describe("what the answer said (card w3)", () => {
  const outcome = (answer: unknown, permissionDenials: unknown[] = []): BrowseOutcome =>
    ({ ok: true, failure: null, device: null, listed: [], effort: 2, ms: 1, answer, pages: [], actions: [], steps: 1, usage: null, modelUsage: null, webSearches: null, model: null, terminalReason: "completed", permissionDenials, tabsLeftOpen: [] }) as BrowseOutcome;
  const answer = (over: Record<string, unknown> = {}) => ({ final_url: "https://partner.wsj.com/p/<code>/register", headings: ["Create Account"], pressed: "REGISTER (twice)", form_line: null, stopped_because: "the page did not move", partner_requests: [], ...over });

  it("keeps a line beside the form, spaces folded, cut to 200 characters; none is null", () => {
    const line = "Please  accept\n the Subscriber Agreement " + "y".repeat(300);
    expect(answerOf(outcome(answer({ form_line: line }))).formLine).toBe(("Please accept the Subscriber Agreement " + "y".repeat(300)).slice(0, FORM_LINE_CHARACTERS));
    expect(answerOf(outcome(answer())).formLine).toBeNull();
    expect(answerOf(outcome(answer({ form_line: "   " }))).formLine).toBeNull();
    expect(answerOf(outcome("not JSON at all")).formLine).toBeNull();
  });

  it("names each refused tool, and the first refusal's own words when the call kept them", () => {
    const denials = [
      { tool_name: "mcp__claude-in-chrome__computer", tool_use_id: "a", tool_input: {} },
      { tool_name: "mcp__claude-in-chrome__computer", tool_use_id: "b", tool_input: {}, result: "Denied: Real-World Transactions" },
      { tool_name: "mcp__claude-in-chrome__get_page_text", tool_use_id: "c", tool_input: {}, result: "a later one" },
    ];
    expect(answerOf(outcome(answer(), denials))).toMatchObject({ refused: ["computer", "computer", "get_page_text"], refusedSaid: "Denied: Real-World Transactions" });
    expect(answerOf(outcome(answer(), denials.slice(0, 1)))).toMatchObject({ refused: ["computer"], refusedSaid: null });
    expect(answerOf(outcome("not JSON", denials))).toMatchObject({ refusedSaid: "Denied: Real-World Transactions" });
  });
});
