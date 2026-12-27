/**
 * Card O1 (b): a plan's program sign-in on the Payments page. Fixtures only: no program is run, no page is read. The overview takes the
 * program service's login marks and gives each plan whose catalog surfaces name a program a `program` line, and a signed-out program an
 * act item with the sign-in command as text and no address.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PaygAccounts } from "../src/payments/accounts.ts";
import { MemoryKeyStore } from "../src/payments/key-store.ts";
import { buildOverview, type ProgramLogin } from "../src/payments/overview.ts";
import { Payments } from "../src/payments/service.ts";
import { PaygSubscriptions } from "../src/payments/subscriptions.ts";
import { Store } from "../src/store/index.ts";
import { refusingStrangers } from "./payments-fakes.ts";
import { signInCommand } from "../src/programs/service.ts";
import { planRows, figures } from "../src/ui/payments-view.js";

type Sub = Parameters<typeof buildOverview>[0]["subscriptions"][number];
const sub = (id: string, plan: string, provider: string, surfaces: string[]): Sub =>
  ({ id, provider, providerName: provider, plan, priceUsd: 10, interval: "month", perMonthUsd: 10, renewDay: null, surfaces, note: "", allowance: { out: false, note: "" } }) as Sub;
const totals = { monthlyUsd: 10, priced: 1, unpriced: 0, balanceUsd: 0, balanceAccounts: 0, meteredUsd: 0, meteredAccounts: 0, runwayDays: null, shortestRunwayDays: null };
const NOW = new Date("2026-12-15T12:00:00Z");
const view = (subscriptions: Sub[], programs?: Record<string, ProgramLogin>) => buildOverview({ now: NOW, accounts: [], subscriptions, totals, unproven: [], allowance: {}, ...(programs ? { programs } : {}) });
const nameOf = (id: string) => id;

const PLANS = [
  sub("oc", "OpenCode Go", "opencode", ["opencode"]),
  sub("gpt", "ChatGPT Plus", "openai", ["chatgpt.com", "codex"]),
  sub("claude", "Claude Max", "anthropic", ["claude.ai", "claude-code"]),
  sub("goog", "Google AI Pro", "google", ["gemini.google.com", "antigravity"]),
  sub("nous", "Nous Plus", "nous", ["hermes"]),
  sub("web", "Gemini web only", "google", ["gemini.google.com"]),
];

describe("a plan's program line (card O1)", () => {
  it("gives each plan with a program surface its program, signed in or out with the time, and a plan with none nothing", () => {
    const ov = view(PLANS, {
      opencode: { signedOut: true, since: "2026-12-15T02:14:30.070Z", signIn: "opencode auth login" },
      codex: { signedOut: false },
      "claude-code": { signedOut: false },
      hermes: { signedOut: false },
    });
    const by = Object.fromEntries(ov.plans.map((p) => [p.id, p.program]));
    expect(by["oc"]).toEqual({ surface: "opencode", signedOut: true, since: "2026-12-15T02:14:30.070Z" });
    expect(by["gpt"]).toEqual({ surface: "codex", signedOut: false });
    expect(by["claude"]).toEqual({ surface: "claude-code", signedOut: false });
    expect(by["nous"]).toEqual({ surface: "hermes", signedOut: false });
    // Antigravity is not in the marks (off or not installed): no line, never a guess. A web-only plan has no program at all.
    expect(by["goog"]).toBeUndefined();
    expect(by["web"]).toBeUndefined();
  });

  it("has no line at all where the program service gave no marks", () => {
    expect(view(PLANS).plans.every((p) => p.program === undefined)).toBe(true);
  });

  it("raises a signed-out program as one act item: the command as text, the plan, no address", () => {
    const ov = view(PLANS, { opencode: { signedOut: true, since: "2026-12-15T02:14:30.070Z", signIn: "opencode auth login" }, codex: { signedOut: false } });
    expect(ov.needsYou).toEqual([
      { id: "program_signed_out:opencode", kind: "program_signed_out", severity: "act", text: "OpenCode Go: its program, opencode, is signed out on the mini since 2026-12-15 02:14 UTC. In a terminal there, run: opencode auth login", subscriptionId: "oc" },
    ]);
    expect("href" in ov.needsYou[0]!).toBe(false);
  });

  it("says it once for a program two plans list, and says there is no command where the program has none", () => {
    const two = [sub("a", "ChatGPT Plus", "openai", ["chatgpt.com", "codex"]), sub("b", "ChatGPT Pro", "openai", ["chatgpt.com", "codex"]), sub("g", "Google AI Pro", "google", ["antigravity"])];
    const ov = view(two, { codex: { signedOut: true, signIn: "codex login" }, antigravity: { signedOut: true } });
    expect(ov.needsYou.map((n) => [n.id, n.subscriptionId])).toEqual([["program_signed_out:codex", "a"], ["program_signed_out:antigravity", "g"]]);
    expect(ov.needsYou[0]!.text).toBe("ChatGPT Plus: its program, codex, is signed out on the mini. In a terminal there, run: codex login");
    expect(ov.needsYou[1]!.text).toBe("Google AI Pro: its program, antigravity, is signed out on the mini. Open the program on the mini and sign in; it has no sign-in command of its own.");
  });

  it("raises nothing for a program that is signed in", () => {
    expect(view(PLANS, { opencode: { signedOut: false }, codex: { signedOut: false } }).needsYou).toEqual([]);
  });
});

describe("the subscription row's program line (card O1)", () => {
  it("is one plain line, grey while signed in and warm with its time while out, and a signed-out plan sorts among his moves", () => {
    const ov = view([sub("gpt", "ChatGPT Plus", "openai", ["codex"]), sub("oc", "OpenCode Go", "opencode", ["opencode"]), sub("web", "Gemini web only", "google", ["gemini.google.com"])], {
      codex: { signedOut: false },
      opencode: { signedOut: true, since: "2026-12-15T02:14:30.070Z", signIn: "opencode auth login" },
    });
    const rows = planRows(ov, nameOf, NOW.getTime());
    expect(rows.map((r) => r.id)).toEqual(["oc", "gpt", "web"]);
    expect(rows[0]!.program).toEqual({ text: "program: signed out", tone: "warn", since: "2026-12-15T02:14:30.070Z" });
    expect(rows[1]!.program).toEqual({ text: "program: signed in", tone: "grey", since: null });
    expect(rows[2]!.program).toBeNull();
  });

  it("counts the signed-out program in his moves, by name, and shows its item under the cards", () => {
    const ov = view([sub("oc", "OpenCode Go", "opencode", ["opencode"])], { opencode: { signedOut: true, since: "2026-12-15T02:14:30.070Z", signIn: "opencode auth login" } });
    const f = figures(ov, nameOf);
    expect(f.mine).toBe(1);
    expect(f.figures.find((x) => x.key === "move")).toMatchObject({ value: "1", sub: "a program to sign in" });
    expect(f.free.map((n) => n.id)).toEqual(["program_signed_out:opencode"]);
  });
});

describe("the sign-in commands (card O1)", () => {
  it("are each program's own, as text, and Antigravity's is none", () => {
    const home = mkdtempSync(join(tmpdir(), "hh-"));
    expect(signInCommand("opencode", home)).toBe("opencode auth login");
    expect(signInCommand("codex", home)).toBe("codex login");
    expect(signInCommand("claude-code", home)).toBe("claude auth login");
    expect(signInCommand("hermes", home)).toBe(`HERMES_HOME=${home} ${process.env["HOME"]}/.local/bin/hermes auth add nous --type oauth`);
    expect(signInCommand("antigravity", home)).toBeNull();
  });
});

describe("the Payments service passes the program marks to its overview (card O1)", () => {
  it("shows a plan's program from the dep, and no program line without one", async () => {
    const store = new Store(":memory:");
    const keys = new MemoryKeyStore();
    const subscriptions = new PaygSubscriptions({ store, now: () => NOW });
    subscriptions.create({ provider: "opencode", plan: "OpenCode Go" });
    const make = (programs?: () => Record<string, ProgramLogin>) =>
      new Payments({
        accounts: new PaygAccounts({ store, keys, newId: (p) => `${p}-1`, onKey: () => {} }),
        keys,
        secrets: { resolve: async () => { throw new Error("no"); }, presence: async (names) => Object.fromEntries(names.map((x) => [x, false])) },
        subscriptions,
        config: () => null,
        readings: () => ({}),
        ...(programs ? { programs } : {}),
        fetch: refusingStrangers(async () => ({ status: 200, json: async () => ({}) })),
        now: () => NOW.getTime(),
      });
    const out = await make(() => ({ opencode: { signedOut: true, since: "2026-12-15T02:14:30.070Z", signIn: "opencode auth login" } })).overview();
    expect(out.plans[0]!.program).toEqual({ surface: "opencode", signedOut: true, since: "2026-12-15T02:14:30.070Z" });
    expect(out.needsYou.map((n) => n.id)).toContain("program_signed_out:opencode");
    expect((await make().overview()).plans[0]!.program).toBeUndefined();
  });
});
