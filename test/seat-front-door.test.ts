/**
 * Front door card F3 (contract proposals/inference-front-door.md section 12): placement for the web seats. A candidates body read as one
 * request; each pass-over reason on the web; the shared runner lane; the endings that fall over and those that are the answer; the
 * site holds kept in the store; the heartbeat and catalog fields; and the answer written top-level and nested. Fakes for the runner, the
 * plan readings and Firestore: no site, no Chrome and no account is touched.
 */
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { seatCandidatesFrom } from "../src/api/seats.ts";
import { surfaceWindows } from "../src/programs/windows.ts";
import { Registry } from "../src/registry/index.ts";
import { catalogFrom, withLimits, withRefusing, type LevelTable, type OpenRouterRow, type SeatCatalog, type SeatSite } from "../src/seats/catalog.ts";
import { SEAT_KIND, laneBusy, noteSeatEnding, seatOverReason, webHeartbeat, webPlacement, webSiteState, SITE_HOLD_MS, type PlacedSeatAnswer } from "../src/seats/front-door.ts";
import { SeatRequests } from "../src/seats/bridge/requests.ts";
import type { SeatAnswer, SeatTurnRequest } from "../src/seats/turn.ts";
import { Store } from "../src/store/index.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";
import { answer as readingAnswer, fromSecondReading } from "./fixtures/seats/legacy.ts";
import { readFileSync } from "node:fs";
import { absent } from "./docs-here.ts";

const NOW = Date.parse("2026-12-14T16:00:00Z");
const AT = "2026-11-10T23:45:00Z";
const INPUT = [{ role: "user" as const, content: "hello" }];
const TABLE: OpenRouterRow[] = [
  { site: "claude.ai", names: "Opus 4.8", openrouter: "test/claude-opus-4.8" },
  { site: "claude.ai", names: "Haiku 5.5", openrouter: "test/claude-haiku-5.5" },
  { site: "chatgpt.com", names: "GPT-6.1 Sol", openrouter: "test/gpt-6.1-sol" },
  { site: "gemini.google.com", names: "4 Carbon", openrouter: "test/gemini-4-carbon" },
];
const LEVELS: LevelTable = { "claude.ai": { 1: { mode: "chat", modelLabel: "Haiku 5.5", effort: "Low" }, 5: { mode: "chat", modelLabel: "Opus 4.8", effort: null } } };
const catalogOf = (site: string): SeatCatalog => catalogFrom(fromSecondReading(readingAnswer(`second-${site}`)), AT, { openrouter: TABLE, levels: LEVELS })!.catalog;
const GOOD_CHECK = { box: true, send: true, modelButton: true, temporaryOn: false };

/** A store holding the three sites' catalogs, each drivable unless named. */
function stocked(over: { undrivable?: SeatSite[]; none?: SeatSite[] } = {}): Store {
  const store = new Store(":memory:");
  for (const site of ["chatgpt.com", "gemini.google.com", "claude.ai"] as const) {
    if (over.none?.includes(site)) continue;
    const bad = over.undrivable?.includes(site);
    store.putSeatCatalog({ site, readAt: AT, catalog: catalogOf(site), dropped: { modes: 0, models: 0, effort: 0, tools: 0, plan: 0, temporaryChat: 0 }, check: bad ? { box: false, send: false, modelButton: false, temporaryOn: false } : GOOD_CHECK });
  }
  return store;
}

const cand = (site: string, sub: string, model = "default", effort?: string) => ({ site, sub, model, ...(effort ? { effort } : {}) });
const okAnswer = (text = "an answer"): SeatAnswer => ({ ok: true, turnId: 1, response: { text, by: { site: "claude.ai", mode: "chat", modelLabel: null, names: null, effort: null, tools: [], label: null }, artifacts: [], finish: "stop", reply: { chars: text.length, fnv: 1 } } as never, input: { chars: 5, fnv: 1, rawDiffers: false }, trace: [] } as unknown as SeatAnswer);
const failure = (error: string, extra: Record<string, unknown> = {}): SeatAnswer => ({ ok: false, turnId: null, error, detail: "the runner's words", message: "for the owner", trace: [], sent: false, ...extra }) as unknown as SeatAnswer;

describe("a seat body with candidates", () => {
  const body = (over: Record<string, unknown> = {}) => ({ mode: "chat", input: INPUT, group: "turn-3", site: "ignored.example", model: "ignored", level: 4, effort: "ignored", candidates: [cand("chatgpt.com", "openai", "GPT-6", "High"), cand("claude.ai", "anthropic")], ...over });

  it("is one request: the first candidate's site, the list in order with `default` as no model, the group, and the top-level choice ignored", () => {
    const r = seatCandidatesFrom(body(), NOW) as SeatTurnRequest;
    expect(r).toMatchObject({ site: "chatgpt.com", mode: "chat", group: "turn-3", candidates: [{ site: "chatgpt.com", sub: "openai", model: "GPT-6", effort: "High" }, { site: "claude.ai", sub: "anthropic" }] });
    expect(r.candidates![1]).not.toHaveProperty("model");
    expect(r).not.toHaveProperty("model");
    expect(r).not.toHaveProperty("level");
    expect(r).not.toHaveProperty("effort");
    expect(seatCandidatesFrom({ mode: "chat", input: INPUT, site: "claude.ai" }, NOW)).toBeNull();
    expect(seatCandidatesFrom(body({ group: undefined }), NOW)).not.toHaveProperty("group");
  });

  it("is refused in words where it is not one list of web sites with a valid shared body", () => {
    for (const bad of [
      body({ candidates: [] }),
      body({ candidates: "claude.ai" }),
      body({ candidates: [cand("codex", "openai")] }),
      body({ candidates: [cand("chatgpt.com", "openai"), cand("claude-code", "anthropic")] }),
      body({ candidates: [{ site: "chatgpt.com", model: "default" }] }),
      body({ candidates: [{ site: "chatgpt.com", sub: "openai" }] }),
      body({ candidates: [{ site: "chatgpt.com", sub: "", model: "default" }] }),
      body({ candidates: [{ ...cand("chatgpt.com", "openai"), effort: "" }] }),
      body({ candidates: [null] }),
      body({ candidates: Array.from({ length: 11 }, () => cand("claude.ai", "anthropic")) }),
      body({ group: "" }),
      body({ group: 5 }),
      body({ mode: "" }),
      body({ input: [] }),
      body({ long: true }),
      body({ check: { run: "abc" } }),
    ]) expect(typeof seatCandidatesFrom(bad, NOW)).toBe("string");
  });
});

describe("how a seat turn's ending is read", () => {
  const request = { site: "claude.ai", mode: "chat", input: INPUT } as SeatTurnRequest;
  const over = (a: SeatAnswer, r: SeatTurnRequest = request) => seatOverReason(a as PlacedSeatAnswer, r);

  it("falls over for a login, a check, the site's own limit, a broken runner and an undrivable seat, and for the driver's own refusals", () => {
    expect(over(failure("auth_required"))).toEqual({ reason: "signed_out" });
    expect(over(failure("challenge"))).toEqual({ reason: "challenge" });
    expect(over(failure("rate_limited", { kind: "site" }))).toEqual({ reason: "allowance" });
    for (const kind of ["runner", "snippet", "steps", "cli_exit", "page_read", "dialog", "pasteboard"]) expect(over(failure("failed", { kind }))).toEqual({ reason: "crash" });
    expect(over(failure("unavailable", { kind: "not_drivable" }))).toEqual({ reason: "crash" });
    expect(over(failure("unavailable", { kind: "driver", detail: "the driver is signed out of Claude, so no seat turn can run" }))).toEqual({ reason: "signed_out" });
    expect(over(failure("unavailable", { kind: "driver", detail: "the driver ran out of its Claude allowance" }))).toEqual({ reason: "allowance" });
  });

  it("answers with everything else: the budget, googlong's ceiling, busy, a timeout, the output filter, the page's own error, an invalid request, a good answer", () => {
    for (const a of [failure("rate_limited", { kind: "budget" }), failure("rate_limited", { kind: "ceiling" }), failure("rate_limited", { kind: "busy" }), failure("timeout", { kind: "deadline" }), failure("failed", { kind: "withheld" }), failure("failed", { kind: "read" }), failure("failed", { kind: "empty" }), failure("failed"), failure("site_error", { kind: "page" }), failure("site_error", { kind: "needs_input" }), failure("invalid"), failure("unavailable", { kind: "locked" }), failure("cancelled"), failure("input_mismatch", { kind: "box" }), failure("sent_before_gate"), okAnswer()]) expect(over(a)).toBeNull();
  });

  it("never falls over after an acting request may have been sent, whatever the ending", () => {
    const acting = { ...request, acting: true } as SeatTurnRequest;
    expect(over(failure("failed", { kind: "runner", sent: true }), acting)).toBeNull();
    expect(over(failure("challenge", { sent: true }), acting)).toBeNull();
    // Not sent, or not acting: as any other.
    expect(over(failure("failed", { kind: "runner", sent: false }), acting)).toEqual({ reason: "crash" });
    expect(over(failure("failed", { kind: "runner", sent: true }), request)).toEqual({ reason: "crash" });
  });
});

describe("a candidate's own request", () => {
  it("is the shared body with the candidate's site, model and effort, and none of the body's own choice or the list", () => {
    const body = { site: "claude.ai", mode: "chat", input: INPUT, model: "x/own", level: 3, modelLabel: "Own", effort: "Low", candidates: [cand("chatgpt.com", "openai")], group: "g", deadlineMs: NOW + 1000, requestId: "r" } as SeatTurnRequest;
    const one = SEAT_KIND.single(body, { site: "chatgpt.com", sub: "openai", model: "GPT-6", effort: "High" }, NOW + 5000);
    expect(one).toMatchObject({ site: "chatgpt.com", mode: "chat", modelLabel: "GPT-6", effort: "High", group: "g", requestId: "r", deadlineMs: NOW + 5000 });
    expect(one).not.toHaveProperty("model");
    for (const gone of ["candidates", "level"]) expect(one).not.toHaveProperty(gone);
    const plain = SEAT_KIND.single(body, { site: "claude.ai", sub: "anthropic" }, NOW + 5000);
    expect(plain).not.toHaveProperty("model");
    expect(plain).not.toHaveProperty("modelLabel");
    expect(plain).not.toHaveProperty("effort");
  });
});

describe("a site's state for the heartbeat (contract §12.1)", () => {
  const driverOk = { driverState: () => ({ ok: true as const }), busy: false, waiting: 0 };
  const noWindows = () => [];
  const state = (store: Store, over: Partial<Parameters<typeof webSiteState>[0]["runner"]> = {}, running = true, site: SeatSite = "claude.ai", windows = noWindows) => webSiteState({ store, runner: { ...driverOk, ...over }, windows }, site, running, NOW);

  it("says missing for a site never read, asleep while the owner's Chrome is not running, and ok otherwise", () => {
    expect(state(stocked({ none: ["claude.ai"] }))).toEqual({ driver: { ok: false, why: "missing" }, allowance: { out: false } });
    expect(state(stocked(), {}, false)).toEqual({ driver: { ok: false, why: "asleep" }, allowance: { out: false } });
    expect(state(stocked())).toEqual({ driver: { ok: true }, allowance: { out: false } });
  });

  it("gives the one driver's refusal to every site: signed out, or out of allowance with its until", () => {
    const store = stocked();
    for (const site of ["chatgpt.com", "gemini.google.com", "claude.ai"] as const) {
      expect(state(store, { driverState: () => ({ ok: false, why: "signed_out" }) }, true, site).driver).toEqual({ ok: false, why: "signed_out" });
      expect(state(store, { driverState: () => ({ ok: false, why: "allowance", until: "2026-12-14T19:00:00Z" }) }, true, site)).toEqual({ driver: { ok: false, why: "allowance", until: "2026-12-14T19:00:00Z" }, allowance: { out: true, until: "2026-12-14T19:00:00Z" } });
    }
  });

  it("says crash for a catalog whose controls were not found at its last reading", () => {
    expect(state(stocked({ undrivable: ["claude.ai"] })).driver).toEqual({ ok: false, why: "crash" });
    expect(state(stocked({ undrivable: ["claude.ai"] }), {}, true, "chatgpt.com").driver).toEqual({ ok: true });
  });

  it("says crash for a catalog whose every mode a reading marked not drivable (card G0), though its check was good", () => {
    const store = stocked();
    const held = store.seatCatalog("chatgpt.com")!;
    const marked = held.catalog.modes.reduce((c, m) => withRefusing(c, m.id, { kind: "not_drivable" }), held.catalog);
    store.putSeatCatalog({ ...held, catalog: marked });
    expect(state(store, {}, true, "chatgpt.com").driver).toEqual({ ok: false, why: "crash" });
    expect(state(store, {}, true, "claude.ai").driver).toEqual({ ok: true });
  });

  it("carries a site's holds: a check, a sign-in with its reset, and its own usage limit as allowance out", () => {
    const store = stocked();
    store.holdSeatSite("claude.ai", "signed_out", new Date(NOW + 600_000), new Date(NOW));
    expect(state(store).driver).toEqual({ ok: false, why: "signed_out", until: new Date(NOW + 600_000).toISOString() });
    store.holdSeatSite("claude.ai", "challenge", null, new Date(NOW));
    expect(state(store).driver).toEqual({ ok: false, why: "challenge" });
    const limit = stocked();
    limit.holdSeatSite("chatgpt.com", "allowance", new Date(NOW + 1_800_000), new Date(NOW));
    expect(state(limit, {}, true, "chatgpt.com")).toEqual({ driver: { ok: true }, allowance: { out: true, until: new Date(NOW + 1_800_000).toISOString() } });
    // An hour on, the limit hold is past and the site is as it was.
    expect(webSiteState({ store: limit, runner: driverOk, windows: noWindows }, "chatgpt.com", true, NOW + 1_900_000).allowance).toEqual({ out: false });
  });

  it("adds the windows still ahead, and the map is keyed by the full site string", () => {
    const windows = (site: SeatSite) => (site === "gemini.google.com" ? [{ name: "daily", usedPct: 40, resetsAt: "2026-12-15T00:00:00Z", readAt: "2026-12-14T15:00:00Z" }] : []);
    const map = webHeartbeat({ store: stocked(), runner: driverOk, windows }, true, NOW);
    expect(Object.keys(map)).toEqual(["chatgpt.com", "gemini.google.com", "claude.ai"]);
    expect(map["gemini.google.com"]!.allowance).toEqual({ out: false, windows: [{ name: "daily", usedPct: 40, resetsAt: "2026-12-15T00:00:00Z", readAt: "2026-12-14T15:00:00Z" }] });
    expect(map["claude.ai"]!.allowance).toEqual({ out: false });
  });

  it("leaves a site whose seat another node holds out of the map, whole, and says nothing else of it", () => {
    const map = webHeartbeat({ store: stocked(), runner: driverOk, windows: noWindows, elsewhere: (site) => site === "gemini.google.com" }, true, NOW);
    expect(Object.keys(map)).toEqual(["chatgpt.com", "claude.ai"]);
    expect(webHeartbeat({ store: stocked(), runner: driverOk, windows: noWindows, elsewhere: () => false }, true, NOW)).toEqual(webHeartbeat({ store: stocked(), runner: driverOk, windows: noWindows }, true, NOW));
  });
});

describe("a web site's windows, from the plan readings kept", () => {
  it("reads the plan of the site's provider (chatgpt.com openai, gemini google, claude.ai anthropic) and a plan that lists the site", () => {
    const row = (id: string, provider: string, surfaces: string[]) => ({ id, provider, plan: "p", surfaces });
    const reading = (resetsAt: string, source: "program" | "page" = "page") => ({ ok: true, source, at: "2026-12-14T15:00:00.000Z", windows: [{ window: "weekly", usedPercent: 55, resetsAt }] });
    const sources = {
      store: { paygSubscriptions: () => [row("a", "openai", []), row("b", "google", []), row("c", "other", ["claude.ai"])] },
      allowances: { bySource: () => ({ a: [reading("2026-12-20T00:00:00Z")], b: [reading("2026-12-15T00:00:00Z")], c: [reading("2026-12-11T00:00:00Z")] }) },
    } as never;
    expect(surfaceWindows(sources, "chatgpt.com", NOW)).toEqual([{ name: "weekly", usedPct: 55, resetsAt: "2026-12-20T00:00:00Z", readAt: "2026-12-14T15:00:00.000Z" }]);
    expect(surfaceWindows(sources, "gemini.google.com", NOW)).toHaveLength(1);
    // Google's two meters: the page's says nothing of Antigravity, and its program's nothing of the page.
    const google = (source: "program" | "page") => ({ store: { paygSubscriptions: () => [row("b", "google", ["gemini.google.com", "antigravity"])] }, allowances: { bySource: () => ({ b: [reading("2026-12-15T00:00:00Z", source)] }) } }) as never;
    expect(surfaceWindows(google("page"), "antigravity", NOW)).toEqual([]);
    expect(surfaceWindows(google("program"), "antigravity", NOW)).toHaveLength(1);
    expect(surfaceWindows(google("program"), "gemini.google.com", NOW)).toEqual([]);
    // claude.ai: the plan listing it has only a reading whose reset is past, so none.
    expect(surfaceWindows(sources, "claude.ai", NOW)).toEqual([]);
  });
});

/** The web placement over a real store and a scripted runner. */
function rig(over: { store?: Store; running?: boolean; driver?: ReturnType<typeof ok>; busy?: boolean; make?: boolean; turn?: (r: SeatTurnRequest) => SeatAnswer | Promise<SeatAnswer>; windows?: Parameters<typeof webSiteState>[0]["windows"]; now?: () => number } = {}) {
  const store = over.store ?? stocked();
  const asked: SeatTurnRequest[] = [];
  const events: { level: string; type: string; msg: string }[] = [];
  const runner = { driverState: () => over.driver ?? { ok: true as const }, busy: over.busy ?? false, waiting: 0 };
  const placement = webPlacement({
    store,
    runner,
    makeRunning: () => over.make ?? false,
    chromeRunning: async () => over.running ?? true,
    windows: over.windows ?? (() => []),
    table: () => TABLE,
    levels: () => LEVELS,
    turn: async (r) => (asked.push(r), (over.turn ?? (() => okAnswer()))(r)),
    record: (e) => events.push(e),
    now: over.now ?? (() => NOW),
  });
  const place = (candidates: ReturnType<typeof cand>[], extra: Partial<SeatTurnRequest> = {}) => {
    const parsed = seatCandidatesFrom({ mode: "chat", input: INPUT, candidates, group: "g1", request_id: "rq1", ...extra }, NOW) as SeatTurnRequest;
    if (typeof parsed === "string") throw new Error(parsed);
    return placement.place({ ...parsed, requestId: (extra as { request_id?: string }).request_id ?? "rq1" });
  };
  return { place, asked, events, store, runner };
}
const ok = () => ({ ok: true as const });
const asFailure = (a: PlacedSeatAnswer) => {
  if (a.ok) throw new Error("expected a failure");
  return a;
};

describe("placing a request whose chat decides what a site can take (card SE3a)", () => {
  const chatLabel = catalogOf("chatgpt.com").modes.find((m) => m.id === "chat")!.models[0]!.label;
  it("P1: a candidate naming a model on chatgpt.com is passed over (level_unheld) in a temporary chat and placed in an ordinary one; `default` is placed either way", async () => {
    const temporary = rig();
    const out = await temporary.place([cand("chatgpt.com", "openai", chatLabel), cand("claude.ai", "anthropic")]);
    expect(out).toMatchObject({ ok: true, placement: { surface: "claude.ai", passedOver: [{ site: "chatgpt.com", reason: "level_unheld" }] } });
    const ordinary = rig();
    expect(await ordinary.place([cand("chatgpt.com", "openai", chatLabel), cand("claude.ai", "anthropic")], { chat: "ordinary" } as never)).toMatchObject({ ok: true, placement: { surface: "chatgpt.com", passedOver: [] } });
    const none = rig();
    expect(await none.place([cand("chatgpt.com", "openai"), cand("claude.ai", "anthropic")])).toMatchObject({ ok: true, placement: { surface: "chatgpt.com", passedOver: [] } });
    expect(ordinary.asked[0]).toMatchObject({ site: "chatgpt.com", chat: "ordinary", modelLabel: chatLabel });
  });
});

describe("placing a web request", () => {
  it("places the first candidate not passed over, each passed over for one reason in the contract's order, and runs it with the shared body", async () => {
    const store = stocked({ undrivable: ["gemini.google.com"] });
    store.holdSeatSite("chatgpt.com", "allowance", new Date(NOW + 3_600_000), new Date(NOW));
    const t = rig({ store });
    const out = await t.place([cand("claude.ai", "anthropic", "Not A Model"), cand("chatgpt.com", "openai"), cand("gemini.google.com", "google"), cand("claude.ai", "anthropic", "Opus 4.8", "High")], { tools: ["Research"] } as never);
    expect(out).toMatchObject({ ok: true, placement: { surface: "claude.ai", passedOver: [{ site: "claude.ai", reason: "level_unheld" }, { site: "chatgpt.com", reason: "allowance" }, { site: "gemini.google.com", reason: "crash" }] } });
    expect(t.asked).toHaveLength(1);
    expect(t.asked[0]).toMatchObject({ site: "claude.ai", mode: "chat", modelLabel: "Opus 4.8", effort: "High", group: "g1", requestId: "rq1" });
    expect(t.asked[0]).not.toHaveProperty("candidates");
    expect(t.asked[0]).not.toHaveProperty("level");
    expect(t.asked[0]!.input).toEqual(INPUT);
    expect(t.events.map((e) => e.type)).toEqual(["seat.placed"]);
    expect(t.store.seatTurns()).toEqual([]);
  });

  it("holds a level to the site's own resolution: a model only when its catalog has it, an effort only with a model, `default` always", async () => {
    const t = rig();
    const out = await t.place([cand("claude.ai", "anthropic", "default", "High"), cand("claude.ai", "anthropic", "Haiku 5.5", "Nonsense"), cand("claude.ai", "anthropic", "default")]);
    expect(out).toMatchObject({ placement: { surface: "claude.ai", passedOver: [{ site: "claude.ai", reason: "level_unheld" }, { site: "claude.ai", reason: "level_unheld" }] } });
    expect(t.asked[0]).not.toHaveProperty("model");
    expect(t.asked[0]).not.toHaveProperty("effort");
  });

  it("reads a candidate's model as the catalog's label only: a label in the mode places, one that is not does not, an OpenRouter id does not, a label takes its effort", async () => {
    const run = async (model: string, effort?: string) => {
      const t = rig();
      const out = await t.place([cand("claude.ai", "anthropic", model, effort), cand("chatgpt.com", "openai")]);
      return { out, t };
    };
    const placed = await run("Haiku 5.5");
    expect(placed.out).toMatchObject({ placement: { surface: "claude.ai", passedOver: [] } });
    expect(placed.t.asked[0]).toMatchObject({ modelLabel: "Haiku 5.5" });
    expect(placed.t.asked[0]).not.toHaveProperty("model");
    const withEffort = await run("Opus 4.8", "High");
    expect(withEffort.out).toMatchObject({ placement: { surface: "claude.ai", passedOver: [] } });
    expect(withEffort.t.asked[0]).toMatchObject({ modelLabel: "Opus 4.8", effort: "High" });
    for (const bad of ["Opus 9", "test/claude-opus-4.8", "anthropic/claude-opus-4.8", "opus 4.8"]) {
      const r = await run(bad);
      expect(r.out).toMatchObject({ placement: { surface: "chatgpt.com", passedOver: [{ site: "claude.ai", reason: "level_unheld" }] } });
    }
    expect((await run("Opus 4.8", "Nonsense")).out).toMatchObject({ placement: { surface: "chatgpt.com", passedOver: [{ site: "claude.ai", reason: "level_unheld" }] } });
  });

  it("takes a label's vendor through the vendor table, else the site's own maker, for the group", async () => {
    // "Opus 4.8" is not in the table, so it takes claude.ai's maker (anthropic): a second anthropic candidate in the group is passed over.
    const t = rig();
    await t.place([cand("claude.ai", "anthropic", "Opus 4.8")]);
    const again = rig({ store: t.store });
    expect(await again.place([cand("claude.ai", "anthropic-two", "Haiku 5.5"), cand("chatgpt.com", "openai")], { request_id: "rq2" } as never)).toMatchObject({ placement: { surface: "chatgpt.com", passedOver: [{ site: "claude.ai", reason: "group_provider" }] } });
  });

  it("passes every site over while the owner's Chrome is not running (asleep), the driver is signed out, or a site was never read (missing)", async () => {
    expect(asFailure(await rig({ running: false }).place([cand("claude.ai", "anthropic"), cand("chatgpt.com", "openai")]))).toMatchObject({ error: "unavailable", kind: "unavailable", placement: { passedOver: [{ site: "claude.ai", reason: "asleep" }, { site: "chatgpt.com", reason: "asleep" }] } });
    expect(asFailure(await rig({ driver: { ok: false, why: "signed_out" } as never }).place([cand("claude.ai", "anthropic")]))).toMatchObject({ kind: "unavailable", placement: { passedOver: [{ site: "claude.ai", reason: "signed_out" }] } });
    const out = await rig({ store: stocked({ none: ["claude.ai"] }) }).place([cand("claude.ai", "anthropic"), cand("gemini.google.com", "google")]);
    expect(out).toMatchObject({ ok: true, placement: { surface: "gemini.google.com", passedOver: [{ site: "claude.ai", reason: "missing" }] } });
  });

  it("passes a site over for its window at 100, and ends allowance with the earliest reset where every reason was allowance", async () => {
    const full = (reset: string) => [{ name: "weekly", usedPct: 100, resetsAt: reset, readAt: "2026-12-14T15:00:00Z" }];
    const windows = (site: SeatSite) => (site === "chatgpt.com" ? full("2026-12-14T22:00:00Z") : site === "claude.ai" ? full("2026-12-14T18:00:00Z") : []);
    const out = asFailure(await rig({ windows }).place([cand("chatgpt.com", "openai"), cand("claude.ai", "anthropic")]));
    expect(out).toMatchObject({ error: "unavailable", kind: "allowance", until: "2026-12-14T18:00:00Z", sent: false, placement: { passedOver: [{ site: "chatgpt.com", reason: "allowance" }, { site: "claude.ai", reason: "allowance" }] } });
    expect(out.placement).not.toHaveProperty("surface");
  });

  it("reads busy as the one shared lane: every site busy at once, a free one behind a busy one, and the wait on the first when all are busy", async () => {
    const busy = rig({ busy: true });
    const out = await busy.place([cand("claude.ai", "anthropic"), cand("chatgpt.com", "openai")]);
    // All busy only for busy: the first is waited on (the runner's own wait), and a busy candidate placed is not "passed over".
    expect(out).toMatchObject({ ok: true, placement: { surface: "claude.ai", passedOver: [] } });
    expect(busy.asked.map((r) => r.site)).toEqual(["claude.ai"]);
    expect(laneBusy({ runner: { busy: false, waiting: 0 } as never, makeRunning: () => false })).toBe(false);
    expect(laneBusy({ runner: { busy: true, waiting: 0 } as never, makeRunning: () => false })).toBe(true);
    expect(laneBusy({ runner: { busy: false, waiting: 1 } as never, makeRunning: () => false })).toBe(true);
    expect(laneBusy({ runner: { busy: false, waiting: 0 } as never, makeRunning: () => true })).toBe(true);
    // With a make holding the browser the lane is busy for every site alike.
    const make = rig({ make: true });
    expect(await make.place([cand("gemini.google.com", "google")])).toMatchObject({ placement: { surface: "gemini.google.com", passedOver: [] } });
  });

  const endings: [string, SeatAnswer, string][] = [
    ["a login asked for", failure("auth_required"), "signed_out"],
    ["a check shown", failure("challenge"), "challenge"],
    ["the site's usage limit", failure("rate_limited", { kind: "site" }), "allowance"],
    ["a broken runner", failure("failed", { kind: "runner" }), "crash"],
  ];
  for (const [name, ending, reason] of endings) {
    it(`falls over to the next candidate after ${name}`, async () => {
      const t = rig({ turn: (r) => (r.site === "claude.ai" ? ending : okAnswer()) });
      const out = await t.place([cand("claude.ai", "anthropic"), cand("chatgpt.com", "openai")]);
      expect(out).toMatchObject({ ok: true, placement: { surface: "chatgpt.com", passedOver: [{ site: "claude.ai", reason }] } });
      expect(t.asked.map((r) => r.site)).toEqual(["claude.ai", "chatgpt.com"]);
    });
  }

  it("answers with an ending that is not one to fall over for, and never after a sent acting request", async () => {
    for (const ending of [failure("rate_limited", { kind: "budget" }), failure("timeout", { kind: "deadline" }), failure("failed", { kind: "withheld" }), failure("invalid")]) {
      const t = rig({ turn: () => ending });
      expect(await t.place([cand("claude.ai", "anthropic"), cand("chatgpt.com", "openai")])).toMatchObject({ ok: false, placement: { surface: "claude.ai", passedOver: [] } });
      expect(t.asked).toHaveLength(1);
    }
    const acting = rig({ turn: () => failure("failed", { kind: "runner", sent: true }) });
    expect(await acting.place([cand("claude.ai", "anthropic"), cand("chatgpt.com", "openai")], { acting: true } as never)).toMatchObject({ ok: false, error: "failed", placement: { surface: "claude.ai" } });
    expect(acting.asked).toHaveLength(1);
  });

  it("keeps the group: one vendor and one plan at most, by the model's vendor and by `default` as the site's own, released when a candidate falls over", async () => {
    const t = rig({ turn: (r) => (r.site === "claude.ai" ? failure("challenge") : okAnswer()) });
    // claude.ai (anthropic) falls over; its place is given up; chatgpt.com takes openai.
    await t.place([cand("claude.ai", "anthropic"), cand("chatgpt.com", "openai")]);
    expect(t.store.placementGroup("g1").map((r) => [r.plan, r.vendor, r.releasedAt !== null])).toEqual([["anthropic", "anthropic", true], ["openai", "openai", false]]);
    // A sibling: the plan of a placed candidate is taken (chatgpt.com's openai); the released one's vendor is free again (claude.ai).
    const sibling = rig({ store: t.store });
    const out = await sibling.place([cand("chatgpt.com", "openai"), cand("claude.ai", "other-plan", "Opus 4.8")], { request_id: "rq2" } as never);
    expect(out).toMatchObject({ placement: { surface: "claude.ai", passedOver: [{ site: "chatgpt.com", reason: "group_provider" }] } });
    // A third: claude.ai on `default` is the site's own vendor, which rq2 now holds, whatever plan it names.
    const third = rig({ store: t.store });
    expect(await third.place([cand("claude.ai", "yet-another-plan"), cand("gemini.google.com", "google")], { request_id: "rq3" } as never)).toMatchObject({ placement: { surface: "gemini.google.com", passedOver: [{ site: "claude.ai", reason: "group_provider" }] } });
    expect(third.asked).toHaveLength(1);
  });
});

describe("a web request with files (card S1, contract §14.4)", () => {
  const still = (n: number, mime = "image/png") => ({ n, kind: "image", mime, bytes: 100, sha256: "b".repeat(64), name: `${n}.png`, path: `bridge-outbox/o/r/${n}` });
  const files = (count: number, mime = "image/png") => Array.from({ length: count }, (_, i) => still(i + 1, mime));
  const refused = (kind: string, extra: Record<string, unknown> = {}) => failure("file_refused", { kind, ...extra });
  const place = (t: ReturnType<typeof rig>, order: string[], count: number, extra: Record<string, unknown> = {}) =>
    t.place(order.map((site) => cand(site, site === "chatgpt.com" ? "openai" : site === "claude.ai" ? "anthropic" : "google")), { files: files(count), ...extra } as never);

  it("passes a site over when the mode's takes cannot hold the files: the chat, the count, an image type, a kind", async () => {
    // claude.ai takes images in an ordinary chat only (count 12, card S4); gemini takes png and jpeg, count 10; chatgpt.com takes all three image types, count 12, in both chats (cards S3, S3b).
    const t = rig();
    expect(await place(t, ["claude.ai", "gemini.google.com", "chatgpt.com"], 1)).toMatchObject({ placement: { surface: "gemini.google.com", passedOver: [{ site: "claude.ai", reason: "files" }] } });
    const ordinary = rig();
    expect(await place(ordinary, ["claude.ai", "gemini.google.com"], 1, { chat: "ordinary" })).toMatchObject({ placement: { surface: "claude.ai", passedOver: [] } });
    const two = rig();
    expect(await place(two, ["claude.ai", "gemini.google.com", "chatgpt.com"], 2, { chat: "ordinary" })).toMatchObject({ placement: { surface: "claude.ai", passedOver: [] } });
    const eleven = rig();
    expect(await place(eleven, ["gemini.google.com", "claude.ai", "chatgpt.com"], 11, { chat: "ordinary" })).toMatchObject({ placement: { surface: "claude.ai", passedOver: [{ site: "gemini.google.com", reason: "files" }] } });
    const all = rig();
    expect(await place(all, ["claude.ai", "gemini.google.com", "chatgpt.com"], 13, { chat: "ordinary" })).toMatchObject({ ok: false, error: "unavailable", placement: { passedOver: [{ site: "claude.ai", reason: "files" }, { site: "gemini.google.com", reason: "files" }, { site: "chatgpt.com", reason: "files" }] } });
    const three = rig();
    expect(await place(three, ["chatgpt.com"], 13)).toMatchObject({ ok: false, error: "unavailable", placement: { passedOver: [{ site: "chatgpt.com", reason: "files" }] } });
    expect(three.asked).toEqual([]);
    const webp = rig();
    // Card S3b: gemini publishes png and jpeg only, so a webp passes it over; chatgpt.com lists all three types, so it takes the webp.
    const out = await webp.place([cand("gemini.google.com", "google"), cand("chatgpt.com", "openai")], { files: files(1, "image/webp") } as never);
    expect(out).toMatchObject({ placement: { surface: "chatgpt.com", passedOver: [{ site: "gemini.google.com", reason: "files" }] } });
    const pdf = rig();
    const text = await pdf.place([cand("claude.ai", "anthropic"), cand("chatgpt.com", "openai")], { chat: "ordinary", files: [{ ...still(1, "application/pdf"), kind: "pdf" }] } as never);
    expect(text).toMatchObject({ placement: { surface: "chatgpt.com", passedOver: [{ site: "claude.ai", reason: "files" }] } });
  });

  it("changes nothing for a request with no files", async () => {
    const t = rig();
    expect(await t.place([cand("claude.ai", "anthropic")])).toMatchObject({ placement: { surface: "claude.ai", passedOver: [] } });
  });

  it("falls over after a site refused a file before anything was sent, and answers where our own fetch failed or the input was sent", async () => {
    for (const kind of ["type", "count", "size", "site"]) {
      const t = rig({ turn: (r) => (r.site === "chatgpt.com" ? refused(kind) : okAnswer()) });
      expect(await place(t, ["chatgpt.com", "claude.ai"], 1, { chat: "ordinary" })).toMatchObject({ ok: true, placement: { surface: "claude.ai", passedOver: [{ site: "chatgpt.com", reason: "files" }] } });
      expect(t.asked.map((r) => r.site)).toEqual(["chatgpt.com", "claude.ai"]);
    }
    for (const ending of [refused("fetch"), refused("hash"), refused("site", { sent: true })]) {
      const t = rig({ turn: () => ending });
      expect(await place(t, ["chatgpt.com", "claude.ai"], 1, { chat: "ordinary" })).toMatchObject({ ok: false, error: "file_refused", placement: { surface: "chatgpt.com", passedOver: [] } });
      expect(t.asked).toHaveLength(1);
    }
    expect(seatOverReason({ ...refused("type"), sent: false } as never, {} as SeatTurnRequest)).toEqual({ reason: "files" });
    expect(seatOverReason(refused("type") as never, { acting: true } as SeatTurnRequest)).toEqual({ reason: "files" });
    expect(seatOverReason({ ...refused("type"), sent: true } as never, { acting: true } as SeatTurnRequest)).toBeNull();
  });
});

describe("what a turn's ending leaves in the store", () => {
  const events: { type: string }[] = [];
  const note = (store: Store, request: string, answer: SeatAnswer, at = new Date(NOW)) => noteSeatEnding(store, (e) => events.push(e), { site: request } as never, answer, at);

  it("holds a sign-in and the site's own limit for an hour, a check until the owner has looked, and nothing for the driver's or our own refusals", () => {
    const store = new Store(":memory:");
    note(store, "claude.ai", failure("auth_required"));
    note(store, "chatgpt.com", failure("rate_limited", { kind: "site" }));
    note(store, "gemini.google.com", failure("challenge"));
    expect(store.seatSiteHolds(new Date(NOW))).toEqual([
      { site: "claude.ai", kind: "signed_out", heldAt: new Date(NOW).toISOString(), until: new Date(NOW + SITE_HOLD_MS).toISOString() },
      { site: "chatgpt.com", kind: "allowance", heldAt: new Date(NOW).toISOString(), until: new Date(NOW + SITE_HOLD_MS).toISOString() },
      { site: "gemini.google.com", kind: "challenge", heldAt: new Date(NOW).toISOString(), until: null },
    ]);
    const other = new Store(":memory:");
    for (const a of [failure("rate_limited", { kind: "budget" }), failure("unavailable", { kind: "driver" }), failure("failed", { kind: "runner" }), failure("timeout")]) note(other, "claude.ai", a);
    note(other, "not-a-site.example", failure("challenge"));
    expect(other.seatSiteHolds(new Date(NOW))).toEqual([]);
    expect(events.every((e) => e.type === "seat.held")).toBe(true);
  });

  it("frees the timed holds on a good turn, never the challenge, and the hold ends by its own time", () => {
    const store = new Store(":memory:");
    note(store, "claude.ai", failure("auth_required"));
    note(store, "claude.ai", failure("challenge"));
    expect(store.seatSiteHolds(new Date(NOW + SITE_HOLD_MS + 1)).map((h) => h.kind)).toEqual(["challenge"]);
    note(store, "claude.ai", okAnswer(), new Date(NOW + 60_000));
    expect(store.seatSiteHolds(new Date(NOW + 60_001)).map((h) => h.kind)).toEqual(["challenge"]);
  });

  it("keeps rows for good: a hold again keeps its first time while in force, a cleared one starts anew, and nothing is deleted", () => {
    const store = new Store(":memory:");
    store.holdSeatSite("claude.ai", "challenge", null, new Date(NOW));
    store.holdSeatSite("claude.ai", "challenge", null, new Date(NOW + 5_000));
    expect(store.seatSiteHolds(new Date(NOW + 6_000))).toMatchObject([{ heldAt: new Date(NOW).toISOString() }]);
    expect(store.clearSeatSiteHold("claude.ai", "challenge", new Date(NOW + 7_000))).toBe(true);
    expect(store.clearSeatSiteHold("claude.ai", "challenge", new Date(NOW + 8_000))).toBe(false);
    expect(store.seatSiteHolds(new Date(NOW + 9_000))).toEqual([]);
    store.holdSeatSite("claude.ai", "challenge", null, new Date(NOW + 10_000));
    expect(store.seatSiteHolds(new Date(NOW + 11_000))).toMatchObject([{ heldAt: new Date(NOW + 10_000).toISOString() }]);
    expect("deleteSeatSiteHold" in store).toBe(false);
  });

  it("shows a check as the owner's row, and clears it only by his own acknowledge of that row", () => {
    const store = new Store(":memory:");
    const registry = new Registry({ config: parseConfig(configYaml()), store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    note(store, "gemini.google.com", failure("auth_required"));
    expect(registry.status().attention.some((a) => a.id.startsWith("seat:challenge:"))).toBe(false);
    note(store, "gemini.google.com", failure("challenge"));
    expect(registry.status().attention.find((a) => a.id === "seat:challenge:gemini.google.com")).toMatchObject({ type: "seat", profile: "gemini.google.com", action: "acknowledge" });
    expect(registry.acknowledgeAttention("seat:challenge:gemini.google.com")).toBe(true);
    expect(registry.status().attention.some((a) => a.id === "seat:challenge:gemini.google.com")).toBe(false);
    expect(registry.acknowledgeAttention("seat:challenge:gemini.google.com")).toBe(false);
    expect(store.seatSiteHolds(new Date()).some((h) => h.kind === "challenge")).toBe(false);
  });

  it("notes the group and the candidates passed over on the placed turn's row, never text", () => {
    const store = new Store(":memory:");
    const id = store.startSeatTurn({ requestId: "rq9", site: "claude.ai", mode: "chat", inputChars: 5, inputFnv: 1, method: "type", pieces: 1 });
    store.noteSeatPlacement("rq9", { group: "g9", passedOver: [{ site: "chatgpt.com", reason: "challenge" }] });
    expect(store.seatTurns()[0]).toMatchObject({ id, groupId: "g9", passedOver: [{ site: "chatgpt.com", reason: "challenge" }] });
    store.noteSeatPlacement("nobody", { group: null, passedOver: [] });
    expect(store.seatTurns()[0]!.groupId).toBe("g9");
  });
});

describe("the catalog published for a web site (contract §12.2)", () => {
  it("adds kinds, parallel 1, and a provider on each level row: the model's vendor, else the site's own", () => {
    const catalog = catalogOf("claude.ai");
    const published = withLimits({ ...catalog, levels: { 1: { mode: "chat", modelLabel: "Haiku 5.5", effort: "Low" }, 5: { mode: "chat", modelLabel: "Opus 4.8", effort: null } } }, null);
    expect(published).toMatchObject({ kinds: ["text"], parallel: 1, parallelBasis: "structural", provider: "anthropic", levels: { 1: { modelLabel: "Haiku 5.5", provider: "anthropic" }, 5: { modelLabel: "Opus 4.8", provider: "anthropic" } } });
    // A label the table does not know falls to the site's provider; a model of another vendor keeps its own.
    const odd = withLimits({ ...catalogOf("chatgpt.com"), levels: { 2: { mode: "chat", modelLabel: "Something New", effort: null } } }, null);
    expect(odd.levels[2]).toMatchObject({ provider: "openai" });
    expect(withLimits(catalogOf("gemini.google.com"), null).kinds).toEqual(["text"]);
  });
});

/** A Firestore with the calls a seat poll makes. */
class FakeStore {
  docs = new Map<string, { data: Record<string, unknown>; updateTime: string }>();
  masks = new Map<string, string[]>();
  writes = 0;
  open(id: string, data: Record<string, unknown>) {
    this.docs.set(`users/o/bridge/v1/requests/${id}`, { data: { status: "open", route: "seat", ...data }, updateTime: "t0" });
  }
  async where(_p: string, _c: string, field: string, value: unknown) {
    return [...this.docs.entries()].filter(([, d]) => d.data[field] === value).map(([path, d]) => ({ path, data: d.data, updateTime: d.updateTime }));
  }
  async get(path: string) {
    const d = this.docs.get(path);
    return d ? { path, data: d.data, updateTime: d.updateTime } : null;
  }
  async patch(path: string, data: Record<string, unknown>, options: { mask?: string[]; updateTime?: string } = {}) {
    const d = this.docs.get(path);
    if (options.updateTime && d?.updateTime !== options.updateTime) return null;
    if (data["status"] === "done" || data["status"] === "error") this.masks.set(path, options.mask ?? []);
    this.docs.set(path, { data: { ...(d?.data ?? {}), ...data }, updateTime: `u${++this.writes}` });
    return { path, data, updateTime: `u${this.writes}` };
  }
}
const REQ = "users/o/bridge/v1/requests";

describe("the seat poll with candidates", () => {
  function polling(turn: (r: SeatTurnRequest) => Promise<PlacedSeatAnswer>) {
    const store = new FakeStore();
    const asked: SeatTurnRequest[] = [];
    const events: { type: string; msg: string }[] = [];
    const requests = new SeatRequests({
      session: () => ({ store: store as never, owner: "o" }),
      taking: () => true,
      chromeRunning: async () => true,
      turn: async (r) => (asked.push(r), turn(r)),
      record: (e) => events.push(e),
      now: () => NOW,
      setTimeout: () => ({}),
      sleep: async () => undefined,
    });
    return { store, requests, asked, events };
  }
  const candidates = [cand("chatgpt.com", "openai"), cand("claude.ai", "anthropic")];

  it("writes `surface` and `passedOver` top-level, named in the update mask, and nested in the answer; none for a request without candidates", async () => {
    const t = polling(async (r) => (r.requestId === "bad" ? ({ ...failure("unavailable", { kind: "allowance", until: "2026-12-14T19:00:00Z", sent: false }), placement: { passedOver: [{ site: "chatgpt.com", reason: "allowance" }, { site: "claude.ai", reason: "allowance" }] } } as never) : r.candidates ? ({ ...okAnswer(), placement: { surface: "claude.ai", passedOver: [{ site: "chatgpt.com", reason: "challenge" }] } } as never) : okAnswer()));
    t.store.open("ok", { body: { mode: "chat", input: INPUT, candidates, group: "g" } });
    await t.requests.poll();
    t.store.open("bad", { body: { mode: "chat", input: INPUT, candidates } });
    await t.requests.poll();
    t.store.open("single", { body: { site: "claude.ai", mode: "chat", input: INPUT } });
    await t.requests.poll();
    const ok = t.store.docs.get(`${REQ}/ok`)!.data;
    expect(ok).toMatchObject({ status: "done", surface: "claude.ai", passedOver: [{ site: "chatgpt.com", reason: "challenge" }], response: { surface: "claude.ai", passedOver: [{ site: "chatgpt.com", reason: "challenge" }] } });
    expect(t.store.masks.get(`${REQ}/ok`)).toEqual(expect.arrayContaining(["status", "response", "surface", "passedOver", "finishedAt", "updatedAt"]));
    expect(t.store.masks.get(`${REQ}/ok`)!.every((f) => !f.includes("."))).toBe(true);
    const bad = t.store.docs.get(`${REQ}/bad`)!.data;
    expect(bad).toMatchObject({ status: "error", passedOver: [{ site: "chatgpt.com", reason: "allowance" }, { site: "claude.ai", reason: "allowance" }], error: { code: "unavailable", detail: { kind: "allowance", until: "2026-12-14T19:00:00Z", passedOver: [{ site: "chatgpt.com", reason: "allowance" }, { site: "claude.ai", reason: "allowance" }] } } });
    expect(bad).not.toHaveProperty("surface");
    expect(t.store.masks.get(`${REQ}/bad`)).toEqual(expect.arrayContaining(["status", "error", "passedOver"]));
    expect(t.store.masks.get(`${REQ}/bad`)).not.toContain("surface");
    const single = t.store.docs.get(`${REQ}/single`)!.data;
    expect(single).toMatchObject({ status: "done" });
    expect(single).not.toHaveProperty("surface");
    expect(single).not.toHaveProperty("passedOver");
    expect(t.store.masks.get(`${REQ}/single`)).not.toContain("passedOver");
    expect(t.asked.find((r) => r.requestId === "ok")).toMatchObject({ group: "g", candidates: [{ site: "chatgpt.com" }, { site: "claude.ai" }], fromBridge: true });
    expect(t.events.find((e) => e.msg.includes("2 candidates"))?.msg).toContain("chatgpt.com, claude.ai");
  });

  it("answers a body that is not one list of web sites invalid, and a long start or a check with candidates likewise", async () => {
    const t = polling(async () => okAnswer());
    t.store.open("mixed", { body: { mode: "chat", input: INPUT, candidates: [cand("chatgpt.com", "openai"), cand("claude.ai", "anthropic"), { site: "bogus", sub: "x", model: "default" }] } });
    await t.requests.poll();
    t.store.open("long", { body: { mode: "chat", input: INPUT, long: true, candidates } });
    await t.requests.poll();
    t.store.open("check", { body: { mode: "chat", input: INPUT, check: { run: "a" }, candidates } });
    await t.requests.poll();
    for (const id of ["mixed", "long", "check"]) expect(t.store.docs.get(`${REQ}/${id}`)!.data).toMatchObject({ status: "error", error: { code: "invalid" } });
    expect(t.asked).toEqual([]);
  });

  it("does not take a candidates body that is a program's, and leaves its event words documented", async () => {
    const t = polling(async () => okAnswer());
    t.store.open("cli", { body: { input: INPUT, candidates: [{ site: "codex", sub: "openai", model: "default" }] } });
    await t.requests.poll();
    expect(t.store.docs.get(`${REQ}/cli`)!.data["status"]).toBe("open");
    if (absent("docs/api.md")) return;
    const docs = readFileSync("docs/api.md", "utf8");
    for (const type of ["program.placed", "program.unplaced", "seat.placed", "seat.unplaced", "seat.held"]) {
      const [component, action] = type.split(".");
      expect(docs.split("\n").some((row) => row.startsWith(`| \`${component}\` |`) && row.includes(`\`${action}\``))).toBe(true);
    }
    expect(SEAT_KIND.events.placed.type).toBe("seat.placed");
  });
});
