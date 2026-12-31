/**
 * Front door card F2 (contract proposals/inference-front-door.md section 12.3): placement for the program surfaces. The
 * candidates in order, each passed over for one fixed reason or placed; the fall-over after a placement; the group's vendors
 * and plans kept in the store; the answer's `surface` and `passedOver`; and the request's own body. Fakes for the program,
 * for Firestore and for the heartbeat: no real program, no network, no account.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { bodySites, isProgramDocument } from "../src/programs/ids.ts";
import { Kept } from "../src/programs/keep.ts";
import { GROUP_KEPT_MS, overReason, Placement, PROGRAM_KIND, SurfaceLoad, type PlacementDeps, type SurfaceState } from "../src/programs/placement.ts";
import { answersOnlyRefusal, programRequestFrom, ProgramRequests, skipRefusal } from "../src/programs/requests.ts";
import { ProgramService } from "../src/programs/service.ts";
import type { Candidate, ProgramRequest, Surface, TurnResult } from "../src/programs/types.ts";
import { Store } from "../src/store/index.ts";
import { configYaml } from "./helpers.ts";
import { makeFake } from "./programs-fake.ts";

const NOW = Date.parse("2026-12-13T16:00:00Z");
const INPUT = [{ role: "user" as const, content: "hello" }];
const cand = (site: Surface, sub: string, model?: string, effort?: string): Candidate => ({ site, sub, ...(model ? { model } : {}), ...(effort ? { effort } : {}) });
const answer = (surface: Surface): TurnResult => ({ ok: true, text: "an answer", finish: "stop", by: { surface, model: null, effort: null, tools: [], permissions: "default" }, usage: {}, trace: [], artifacts: [], cleanup: () => undefined });
const failure = (over: Partial<Extract<TurnResult, { ok: false }>> & { error: string; kind?: string }): TurnResult => ({ ok: false, trace: [], by: null, detail: "x", ...over }) as TurnResult;

const HEALTHY: SurfaceState = { driver: { ok: true }, allowance: { out: false } };
const CATALOG = { models: [{ id: "claude-opus-5-5", efforts: ["low", "high"] }, { id: "gpt-6-luna", efforts: ["low", "max"] }, { id: "gemini-3-pro", efforts: ["low"] }, { id: "some-unknown-model", efforts: [] }], efforts: ["low", "high", "max"] };

/** A placement over fakes. `states` is by site; a site not named is on and healthy. */
function rig(over: { states?: Record<string, SurfaceState | null>; off?: string[]; busy?: string[]; defaults?: Record<string, string>; turn?: (r: ProgramRequest) => TurnResult | Promise<TurnResult>; store?: Store; now?: () => number } = {}) {
  const store = over.store ?? new Store(":memory:");
  const asked: ProgramRequest[] = [];
  const events: { level: string; type: string; msg: string }[] = [];
  const deps: PlacementDeps = {
    on: (site) => !(over.off ?? []).includes(site),
    state: (site) => (over.states && site in over.states ? over.states[site]! : HEALTHY),
    catalog: () => CATALOG,
    busy: (site) => (over.busy ?? []).includes(site),
    defaultModel: (site) => over.defaults?.[site],
    turn: async (r) => (asked.push(r), (over.turn ?? ((x) => answer(x.surface)))(r)),
    store,
    record: (e) => events.push(e),
    now: over.now ?? (() => NOW),
  };
  const placement = new Placement(deps);
  const place = (candidates: Candidate[], extra: Partial<ProgramRequest> = {}) => placement.place({ requestId: "r1", surface: candidates[0]!.site as Surface, candidates, tools: [], input: INPUT, files: [], ...extra });
  return { place, asked, events, store };
}
const asFailure = (r: TurnResult) => {
  if (r.ok) throw new Error("expected a failure");
  return r;
};

describe("passing a candidate over", () => {
  it("places the first candidate not passed over and says which were, each for one reason, in the contract's order", async () => {
    const t = rig({
      states: {
        codex: { driver: { ok: false, why: "asleep" }, allowance: { out: false } },
        opencode: { driver: { ok: true }, allowance: { out: true, until: "2026-12-13T20:00:00Z" } },
        hermes: { driver: { ok: true }, allowance: { out: false, windows: [{ usedPct: 40, resetsAt: "2026-12-14T00:00:00Z" }, { usedPct: 100, resetsAt: "2026-12-14T06:00:00Z" }] } },
      },
    });
    const out = await t.place([cand("claude-code", "anthropic", "claude-nope"), cand("codex", "openai", "gpt-6-luna"), cand("opencode", "opencode", "gpt-6-luna"), cand("hermes", "nous", "gpt-6-luna"), cand("antigravity", "google", "gemini-3-pro")]);
    expect(out).toMatchObject({ ok: true, placement: { surface: "antigravity", passedOver: [{ site: "claude-code", reason: "level_unheld" }, { site: "codex", reason: "asleep" }, { site: "opencode", reason: "allowance" }, { site: "hermes", reason: "allowance" }] } });
    expect(t.asked.map((r) => [r.surface, r.model])).toEqual([["antigravity", "gemini-3-pro"]]);
  });

  it("holds a model and its effort to the catalog now, and a candidate with no model to the surface's own efforts", async () => {
    const t = rig();
    const out = await t.place([cand("claude-code", "anthropic", "claude-opus-5-5", "max"), cand("codex", "openai", undefined, "ultra"), cand("claude-code", "anthropic", "claude-opus-5-5", "high")]);
    expect(out).toMatchObject({ ok: true, placement: { surface: "claude-code", passedOver: [{ site: "claude-code", reason: "level_unheld" }, { site: "codex", reason: "level_unheld" }] } });
    expect(t.asked[0]).toMatchObject({ model: "claude-opus-5-5", effort: "high" });
    // "default": no model and no effort asked, and the program runs its own.
    const d = rig();
    await d.place([cand("codex", "openai")]);
    expect(d.asked[0]!.model).toBeUndefined();
    expect(d.asked[0]!.effort).toBeUndefined();
  });

  it("sends the program that needs a model named only a candidate it can run, and calls any other driver word a crash", async () => {
    const t = rig({ states: { claude: null as never, codex: { driver: { ok: false, why: "weird" as never }, allowance: { out: false } } } });
    const out = await t.place([cand("opencode", "opencode"), cand("hermes", "nous", undefined, "low"), cand("codex", "openai"), cand("claude-code", "anthropic")]);
    expect(out).toMatchObject({ placement: { surface: "claude-code", passedOver: [{ site: "opencode", reason: "level_unheld" }, { site: "hermes", reason: "level_unheld" }, { site: "codex", reason: "crash" }] } });
  });

  it("passes over a surface that is off as missing, and one whose driver says allowance as allowance", async () => {
    const t = rig({ off: ["codex"], states: { opencode: { driver: { ok: false, why: "allowance", until: "2026-12-13T21:00:00Z" }, allowance: { out: false } } } });
    const out = await t.place([cand("codex", "openai"), cand("opencode", "opencode", undefined), cand("claude-code", "anthropic")]);
    expect(out).toMatchObject({ placement: { surface: "claude-code", passedOver: [{ site: "codex", reason: "missing" }, { site: "opencode", reason: "level_unheld" }] } });
    const w = rig({ states: { claude: null as never, "claude-code": { driver: { ok: false, why: "allowance", until: "2026-12-13T21:00:00Z" }, allowance: { out: false } } } });
    expect(asFailure(await w.place([cand("claude-code", "anthropic")]))).toMatchObject({ error: "unavailable", kind: "allowance", until: "2026-12-13T21:00:00Z" });
  });

  it("reads a window as full only while its reset is still ahead", async () => {
    const t = rig({ states: { codex: { driver: { ok: true }, allowance: { out: false, windows: [{ usedPct: 100, resetsAt: "2026-12-13T15:00:00Z" }] } } } });
    expect(await t.place([cand("codex", "openai")])).toMatchObject({ ok: true, placement: { surface: "codex", passedOver: [] } });
  });
});

describe("every candidate passed over", () => {
  it("ends unavailable with kind allowance, and the earliest reset, where every reason was allowance", async () => {
    const t = rig({ states: { codex: { driver: { ok: true }, allowance: { out: true, until: "2026-12-14T09:00:00Z" } }, "claude-code": { driver: { ok: true }, allowance: { out: false, windows: [{ usedPct: 100, resetsAt: "2026-12-13T19:00:00Z" }] } } } });
    const out = asFailure(await t.place([cand("codex", "openai"), cand("claude-code", "anthropic")]));
    expect(out).toMatchObject({ error: "unavailable", kind: "allowance", until: "2026-12-13T19:00:00Z", placement: { passedOver: [{ site: "codex", reason: "allowance" }, { site: "claude-code", reason: "allowance" }] } });
    expect(out.placement).not.toHaveProperty("surface");
    expect(t.asked).toEqual([]);
  });

  it("ends unavailable with kind unavailable where the reasons differ, and says each", async () => {
    const t = rig({ states: { codex: { driver: { ok: true }, allowance: { out: true, until: "2026-12-14T09:00:00Z" } }, "claude-code": { driver: { ok: false, why: "signed_out" }, allowance: { out: false } } } });
    const out = asFailure(await t.place([cand("codex", "openai"), cand("claude-code", "anthropic")]));
    expect(out).toMatchObject({ error: "unavailable", kind: "unavailable", placement: { passedOver: [{ site: "codex", reason: "allowance" }, { site: "claude-code", reason: "signed_out" }] } });
    expect(out).not.toHaveProperty("until");
    expect(out.detail).toContain("codex (allowance)");
    expect(t.events.map((e) => e.type)).toEqual(["program.unplaced"]);
  });
});

describe("busy", () => {
  it("passes a busy candidate over for a free one behind it, and lists it", async () => {
    const t = rig({ busy: ["claude-code"] });
    expect(await t.place([cand("claude-code", "anthropic"), cand("codex", "openai")])).toMatchObject({ ok: true, placement: { surface: "codex", passedOver: [{ site: "claude-code", reason: "busy" }] } });
  });

  it("waits on the first busy one, and only when everything else is passed over", async () => {
    const t = rig({ busy: ["claude-code", "codex"], states: { opencode: { driver: { ok: false, why: "asleep" }, allowance: { out: false } } } });
    const out = await t.place([cand("opencode", "opencode", "x"), cand("claude-code", "anthropic"), cand("codex", "openai")]);
    // opencode passes over first: it has no model here, which is level_unheld; then the first busy is waited on, and a busy one placed is not "passed over".
    expect(out).toMatchObject({ ok: true, placement: { surface: "claude-code", passedOver: [{ site: "opencode", reason: "level_unheld" }] } });
    expect(t.asked.map((r) => r.surface)).toEqual(["claude-code"]);
  });

  it("ends as the pool ends it where the wait runs out: busy, the request's answer", async () => {
    const t = rig({ busy: ["codex"], turn: () => failure({ error: "unavailable", kind: "busy", retryAfterSec: 120 }) });
    expect(asFailure(await t.place([cand("codex", "openai")]))).toMatchObject({ error: "unavailable", kind: "busy", placement: { surface: "codex", passedOver: [] } });
  });

  it("counts the turns in hand by surface, and the pool's total", async () => {
    const load = new SurfaceLoad();
    let release: () => void = () => undefined;
    const held = load.track("codex", () => new Promise<void>((done) => (release = done)));
    expect(load.held("codex")).toBe(1);
    expect(load.busy("codex", 1, 3)).toBe(true);
    expect(load.busy("codex", 2, 3)).toBe(false);
    expect(load.busy("claude-code", 2, 1)).toBe(true);
    release();
    await held;
    expect(load.held("codex")).toBe(0);
    await expect(load.track("codex", async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(load.held("codex")).toBe(0);
  });
});

describe("falling over after a placement", () => {
  const endings: [string, TurnResult, string][] = [
    ["allowance", failure({ error: "unavailable", kind: "allowance", until: "2026-12-13T22:00:00Z" }), "allowance"],
    ["auth_required", failure({ error: "auth_required" }), "signed_out"],
    ["a crash", failure({ error: "unavailable", kind: "crash" }), "crash"],
    ["a challenge", failure({ error: "unavailable", kind: "challenge" as never }), "challenge"],
  ];
  for (const [name, ending, reason] of endings) {
    it(`moves on to the next candidate after ${name}, and says it was passed over`, async () => {
      const t = rig({ turn: (r) => (r.surface === "claude-code" ? ending : answer(r.surface)) });
      const out = await t.place([cand("claude-code", "anthropic"), cand("codex", "openai")]);
      expect(out).toMatchObject({ ok: true, placement: { surface: "codex", passedOver: [{ site: "claude-code", reason }] } });
      expect(t.asked.map((r) => r.surface)).toEqual(["claude-code", "codex"]);
    });
  }

  it("answers with any other ending: invalid, a refusal, a deadline, busy, and a cancel", async () => {
    for (const ending of [failure({ error: "invalid", detail: "no such model" }), failure({ error: "unavailable", kind: "busy" }), { ...answer("claude-code"), finish: "deadline" } as TurnResult]) {
      const t = rig({ turn: () => ending });
      const out = await t.place([cand("claude-code", "anthropic"), cand("codex", "openai")]);
      expect(out).toMatchObject({ placement: { surface: "claude-code", passedOver: [] } });
      expect(t.asked).toHaveLength(1);
    }
    const t = rig({ turn: () => failure({ error: "unavailable", kind: "crash", detail: "the request was cancelled" }) });
    const out = await t.place([cand("claude-code", "anthropic"), cand("codex", "openai")], { cancelled: () => true });
    expect(out).toMatchObject({ ok: false, error: "unavailable", kind: "crash", placement: { surface: "claude-code" } });
    expect(t.asked).toHaveLength(1);
  });

  it("ends unavailable where every candidate fell over, allowance when every one did, with the earliest reset", async () => {
    const t = rig({ turn: (r) => failure({ error: "unavailable", kind: "allowance", until: r.surface === "codex" ? "2026-12-13T18:00:00Z" : "2026-12-13T20:00:00Z" }) });
    expect(asFailure(await t.place([cand("claude-code", "anthropic"), cand("codex", "openai")]))).toMatchObject({ error: "unavailable", kind: "allowance", until: "2026-12-13T18:00:00Z", placement: { passedOver: [{ site: "claude-code", reason: "allowance" }, { site: "codex", reason: "allowance" }] } });
    const m = rig({ turn: (r) => (r.surface === "codex" ? failure({ error: "auth_required" }) : failure({ error: "unavailable", kind: "allowance", until: "2026-12-13T20:00:00Z" })) });
    expect(asFailure(await m.place([cand("claude-code", "anthropic"), cand("codex", "openai")]))).toMatchObject({ kind: "unavailable" });
  });

  it("gives every turn the request's one deadline, and stops falling over once it has passed", async () => {
    let at = NOW;
    const t = rig({ now: () => at, turn: (r) => ((at += 10_000), r.surface === "claude-code" ? failure({ error: "unavailable", kind: "crash" }) : answer(r.surface)) });
    const out = await t.place([cand("claude-code", "anthropic"), cand("codex", "openai")], { deadlineMs: NOW + 5_000 });
    expect(t.asked.map((r) => r.deadlineMs)).toEqual([NOW + 5_000]);
    expect(asFailure(out)).toMatchObject({ kind: "unavailable", placement: { passedOver: [{ site: "claude-code", reason: "crash" }] } });
    const open = rig({ now: () => NOW });
    await open.place([cand("codex", "openai")]);
    expect(open.asked[0]!.deadlineMs).toBe(NOW + 30 * 60_000);
  });

  it("takes the usual fields of the request for whichever candidate is placed, and the top-level site, model and effort are not asked", async () => {
    const t = rig();
    await t.place([cand("codex", "openai", "gpt-6-luna", "low")], { tools: ["web search"], permission: "read-only", model: "ignored", effort: "ignored", group: "g1" });
    expect(t.asked[0]).toMatchObject({ surface: "codex", model: "gpt-6-luna", effort: "low", tools: ["web search"], permission: "read-only", group: "g1", requestId: "r1" });
    expect(t.asked[0]).not.toHaveProperty("candidates");
  });

  it("runs a candidate at the level it names itself, by its own program's name for it, and at the request's where it names none", async () => {
    const t = rig({ off: ["codex"] });
    const list: Candidate[] = [{ ...cand("codex", "openai"), permission: "workspace-write" }, { ...cand("claude-code", "anthropic"), permission: "auto" }];
    await t.place(list);
    expect(t.asked[0]).toMatchObject({ surface: "claude-code", permission: "auto" });
    await t.place([cand("codex", "openai"), cand("hermes", "nous", "some-unknown-model")]);
    expect(t.asked[1]).not.toHaveProperty("permission");
    const both = rig();
    await both.place([{ ...cand("codex", "openai"), permission: "workspace-write" }], { permission: "read-only" });
    expect(both.asked[0]).toMatchObject({ permission: "workspace-write" });
  });

  it("reads the endings: only allowance, a login, a crash and a challenge come before an answer", () => {
    expect(overReason(answer("codex"))).toBeNull();
    expect(overReason(failure({ error: "invalid" }))).toBeNull();
    expect(overReason(failure({ error: "unavailable", kind: "busy" }))).toBeNull();
    expect(overReason(failure({ error: "unavailable", kind: "unavailable" }))).toBeNull();
    expect(overReason(failure({ error: "unavailable", kind: "crash" }))).toEqual({ reason: "crash" });
  });
});

describe("the group's vendors and plans", () => {
  it("never places two requests of one group on one vendor, or on one plan, and a model the table does not know counts by its plan", async () => {
    const t = rig();
    expect(await t.place([cand("codex", "openai", "gpt-6-luna")], { requestId: "a", group: "g" })).toMatchObject({ placement: { surface: "codex" } });
    // The same vendor through another surface and plan; the same plan with another vendor's model; and an unknown model on a fresh plan.
    const b = await t.place([cand("antigravity", "google", "gpt-6-luna"), cand("opencode", "openai", "gemini-3-pro"), cand("hermes", "nous", "some-unknown-model")], { requestId: "b", group: "g" });
    expect(b).toMatchObject({ placement: { surface: "hermes", passedOver: [{ site: "antigravity", reason: "group_provider" }, { site: "opencode", reason: "group_provider" }] } });
    // A second unknown model on the same plan is the same plan; another group is not this one's.
    const c = await t.place([cand("opencode", "nous", "some-unknown-model"), cand("claude-code", "anthropic", "claude-opus-5-5")], { requestId: "c", group: "g" });
    expect(c).toMatchObject({ placement: { surface: "claude-code", passedOver: [{ site: "opencode", reason: "group_provider" }] } });
    expect(await t.place([cand("codex", "openai", "gpt-6-luna")], { requestId: "d", group: "other" })).toMatchObject({ placement: { surface: "codex", passedOver: [] } });
  });

  it("takes the vendor of the surface's own default for a candidate on `default`: the configured default model, else the plan's vendor for codex and claude-code, else none", async () => {
    const t = rig({ defaults: { opencode: "gemini-3-pro", hermes: "some-unknown-model" } });
    // codex on its default is openai, so a later openai model through another plan is the same vendor.
    await t.place([cand("codex", "openai")], { requestId: "a", group: "g" });
    expect(t.store.placementGroup("g")[0]).toMatchObject({ vendor: "openai", plan: "openai" });
    expect(await t.place([cand("antigravity", "google", "gpt-6-luna"), cand("claude-code", "anthropic")], { requestId: "b", group: "g" })).toMatchObject({ placement: { surface: "claude-code", passedOver: [{ site: "antigravity", reason: "group_provider" }] } });
    expect(t.store.placementGroup("g")[1]).toMatchObject({ vendor: "anthropic" });
    // And claude-code's default is anthropic: a Claude model on another plan now conflicts.
    expect(asFailure(await t.place([cand("antigravity", "google", "claude-opus-5-5")], { requestId: "c", group: "g" }))).toMatchObject({ placement: { passedOver: [{ site: "antigravity", reason: "group_provider" }] } });
    // The configured default model's vendor wins on a surface that names one; an unknown one falls to the plan alone (null).
    const o = rig({ defaults: { opencode: "gemini-3-pro", hermes: "some-unknown-model" } });
    await o.place([cand("opencode", "opencode", undefined)], { requestId: "d", group: "h" }).catch(() => undefined);
    await o.place([cand("hermes", "nous")], { requestId: "e", group: "h2" }).catch(() => undefined);
    expect(o.store.placementGroup("h").map((r) => r.vendor)).toEqual(["google"]);
    expect(o.store.placementGroup("h2").map((r) => r.vendor)).toEqual([null]);
    // No default, no single-vendor plan (antigravity): none, by plan alone.
    await t.place([cand("antigravity", "google")], { requestId: "f", group: "g3" });
    expect(t.store.placementGroup("g3")[0]).toMatchObject({ vendor: null, plan: "google" });
  });

  it("holds a candidate's place while its turn runs, so a sibling request of the group is passed over at once", async () => {
    const t = rig({ turn: () => new Promise<TurnResult>(() => undefined) });
    void t.place([cand("codex", "openai", "gpt-6-luna")], { requestId: "a", group: "g" });
    await new Promise((r) => setImmediate(r));
    expect(t.store.placementGroup("g")).toMatchObject([{ requestId: "a", vendor: "openai", plan: "openai", releasedAt: null }]);
    const sibling = rig({ store: t.store });
    expect(await sibling.place([cand("antigravity", "google", "gpt-6-luna"), cand("claude-code", "anthropic", "claude-opus-5-5")], { requestId: "b", group: "g" })).toMatchObject({ placement: { surface: "claude-code", passedOver: [{ site: "antigravity", reason: "group_provider" }] } });
  });

  it("gives a request's own fall-over to a second candidate of one vendor its own place, and a failed candidate's place to the group", async () => {
    const store = new Store(":memory:");
    const t = rig({ store, turn: (r) => (r.surface === "codex" ? failure({ error: "unavailable", kind: "crash" }) : answer(r.surface)) });
    const out = await t.place([cand("codex", "openai", "gpt-6-luna"), cand("antigravity", "google", "gemini-3-pro")], { requestId: "a", group: "g" });
    expect(out).toMatchObject({ placement: { surface: "antigravity", passedOver: [{ site: "codex", reason: "crash" }] } });
    expect(store.placementGroup("g").map((r) => [r.plan, r.releasedAt !== null])).toEqual([["openai", true], ["google", false]]);
    // The failed candidate's vendor and plan are free again for a sibling; the answered one's are not.
    const sibling = rig({ store });
    expect(await sibling.place([cand("opencode", "openai", "gpt-6-luna")], { requestId: "b", group: "g" })).toMatchObject({ ok: true, placement: { surface: "opencode", passedOver: [] } });
    const same = await sibling.place([cand("claude-code", "google", "claude-opus-5-5"), cand("opencode", "anthropic", "gemini-3-pro")], { requestId: "c", group: "g" });
    expect(same).toMatchObject({ ok: false, placement: { passedOver: [{ site: "claude-code", reason: "group_provider" }, { site: "opencode", reason: "group_provider" }] } });
  });

  it("keeps a placement for 24 hours, across a restart, and never deletes a row on the request path", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "placement-")), "s.sqlite");
    const first = new Store(path);
    const a = rig({ store: first });
    await a.place([cand("codex", "openai", "gpt-6-luna")], { requestId: "a", group: "g" });
    first.close();
    const reopened = new Store(path);
    expect(reopened.placementGroup("g")).toHaveLength(1);
    const inside = rig({ store: reopened, now: () => NOW + GROUP_KEPT_MS - 60_000 });
    expect(asFailure(await inside.place([cand("codex", "openai", "gpt-6-luna")], { requestId: "b", group: "g" }))).toMatchObject({ placement: { passedOver: [{ site: "codex", reason: "group_provider" }] } });
    const after = rig({ store: reopened, now: () => NOW + GROUP_KEPT_MS + 60_000 });
    expect(await after.place([cand("codex", "openai", "gpt-6-luna")], { requestId: "c", group: "g" })).toMatchObject({ ok: true });
    // Nothing deletes a row (card F2b, rule 9): the first is still there, ignored now by its age alone.
    expect(reopened.placementGroup("g").map((r) => r.requestId)).toEqual(["a", "c"]);
    expect("prunePlacementGroups" in reopened).toBe(false);
    reopened.close();
  });

  it("records nothing in the group where the request names none, and the group and the candidates passed over on the turn's own row", async () => {
    const store = new Store(":memory:");
    const t = rig({ store, states: { codex: { driver: { ok: false, why: "asleep" }, allowance: { out: false } } } });
    await t.place([cand("codex", "openai"), cand("claude-code", "anthropic")]);
    expect(store.placementGroup("")).toEqual([]);
    const turn = store.startProgramTurn({ requestId: "r2", surface: "claude-code", model: null, effort: null, tools: [], permission: null, inputChars: 5, filesIn: 0 });
    store.notePlacement("r2", { group: "g9", passedOver: [{ site: "codex", reason: "asleep" }] });
    store.finishProgramTurn(turn, { outcome: "ok", finish: "stop", error: null, kind: null, exitCode: 0, waitedMs: 0, model: null, effort: null, replyChars: 3, artifacts: 0, usage: null, trace: [], env: null });
    expect(store.programTurns()[0]).toMatchObject({ requestId: "r2", groupId: "g9", passedOver: [{ site: "codex", reason: "asleep" }] });
    // The event says the group and the sites, never a word of the input.
    expect(JSON.stringify(t.events)).not.toContain("hello");
    expect(t.events[0]).toMatchObject({ type: "program.placed", msg: "a request: placed on claude-code; passed over codex (asleep)" });
  });
});

/** The body a request document carries, and what the poll makes of it. */
describe("a request with candidates", () => {
  const body = (over: Record<string, unknown> = {}) => ({ input: INPUT, group: "turn-7", candidates: [{ site: "codex", sub: "openai", model: "gpt-6-luna", effort: "low" }, { site: "claude-code", sub: "anthropic", model: "default" }], ...over });

  it("is read into a request: the candidates in order, `default` as no model, and the top-level site, model and effort ignored", () => {
    expect(programRequestFrom(body({ site: "chatgpt.com", model: "x", effort: 4 }), "r", NOW)).toEqual({ requestId: "r", surface: "codex", group: "turn-7", candidates: [{ site: "codex", sub: "openai", model: "gpt-6-luna", effort: "low" }, { site: "claude-code", sub: "anthropic" }], tools: [], input: INPUT, files: [] });
    expect(programRequestFrom(body({ group: undefined }), "r", NOW)).not.toHaveProperty("group");
    expect(programRequestFrom({ site: "codex", input: INPUT, group: "g" }, "r", NOW)).toMatchObject({ surface: "codex", group: "g" });
  });

  it("reads a candidate's own level, and holds it to the same rule as the request's where the computer allows no level that skips the checks", () => {
    const own = (site: string, permissions: unknown) => body({ candidates: [{ site: "codex", sub: "openai", model: "default" }, { site, sub: "x", model: "default", permissions }] });
    const read = programRequestFrom(own("claude-code", "auto"), "r", NOW) as ProgramRequest;
    expect(read.candidates).toEqual([{ site: "codex", sub: "openai" }, { site: "claude-code", sub: "x", permission: "auto" }]);
    expect(read).not.toHaveProperty("permission");
    // claude-code's `auto` checks each step; opencode's `auto` skips the checks: the level is judged on the candidate's own surface.
    expect(skipRefusal(read)).toBeNull();
    expect(answersOnlyRefusal(own("claude-code", "auto"), [])).toBeNull();
    for (const [site, level] of [["codex", "bypass"], ["claude-code", "bypassPermissions"], ["opencode", "auto"], ["hermes", "yolo"], ["antigravity", "auto"]] as const) {
      expect(skipRefusal(programRequestFrom(own(site, level), "r", NOW) as ProgramRequest)).toContain(`${site}'s permission level "${level}" skips`);
      expect(answersOnlyRefusal(own(site, level), [])).toContain(`"${level}"`);
    }
    // The request's level still counts for a candidate that names none.
    expect(skipRefusal(programRequestFrom({ ...own("claude-code", "auto"), permissions: "bypass" }, "r", NOW) as ProgramRequest)).toContain("codex's");
    for (const bad of ["", 3, null]) expect(programRequestFrom(own("claude-code", bad), "r", NOW)).toBe("a candidate's permissions must be a non-empty string");
  });

  it("is refused in words where it is not one list of program surfaces", () => {
    for (const bad of [
      body({ candidates: [] }),
      body({ candidates: "codex" }),
      body({ candidates: [{ site: "codex", sub: "openai", model: "default" }, { site: "chatgpt.com", sub: "openai", model: "default" }] }),
      body({ candidates: [{ site: "codex", model: "default" }] }),
      body({ candidates: [{ site: "codex", sub: "openai" }] }),
      body({ candidates: [{ site: "codex", sub: "openai", model: "default", effort: "" }] }),
      body({ candidates: [null] }),
      body({ candidates: Array.from({ length: 11 }, () => ({ site: "codex", sub: "openai", model: "default" })) }),
      body({ group: "" }),
      body({ group: 3 }),
    ]) expect(typeof programRequestFrom(bad, "r", NOW)).toBe("string");
  });

  it("is a program document when its candidates are program surfaces, and the web poll leaves it alone", () => {
    expect(isProgramDocument({ route: "seat", body: body() })).toBe(true);
    expect(isProgramDocument({ route: "seat", body: body({ site: "chatgpt.com" }) })).toBe(true);
    expect(isProgramDocument({ route: "seat", body: body({ candidates: [{ site: "chatgpt.com", sub: "openai", model: "default" }, { site: "claude.ai", sub: "anthropic", model: "default" }], site: "codex" }) })).toBe(false);
    // A mixed list is the program poll's, to answer invalid, so no request is left with no one.
    expect(isProgramDocument({ route: "seat", body: body({ candidates: [{ site: "chatgpt.com", sub: "openai" }, { site: "codex", sub: "openai" }] }) })).toBe(true);
    // An empty or malformed list falls back to the body's own site, as before.
    expect(isProgramDocument({ route: "seat", body: { site: "codex", candidates: [] } })).toBe(true);
    expect(isProgramDocument({ route: "seat", body: { candidates: [] } })).toBe(false);
    expect(bodySites({ site: "codex", candidates: [{ site: "claude-code" }, 5] })).toEqual(["claude-code", "undefined"]);
  });
});

/** A Firestore with the calls a request poll makes. */
class FakeStore {
  docs = new Map<string, { data: Record<string, unknown>; updateTime: string }>();
  writes = 0;
  /** The update mask of each answer write (status done/error), by document path. */
  masks = new Map<string, string[]>();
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
  async patch(path: string, data: Record<string, unknown>, options: Record<string, unknown> = {}) {
    const d = this.docs.get(path);
    if (options["updateTime"] && d?.updateTime !== options["updateTime"]) return null;
    if (data["status"] === "done" || data["status"] === "error") this.masks.set(path, (options["mask"] as string[] | undefined) ?? []);
    this.docs.set(path, { data: { ...(d?.data ?? {}), ...data }, updateTime: `u${++this.writes}` });
    return { path, data, updateTime: `u${this.writes}` };
  }
}
const REQ = "users/o/bridge/v1/requests";

describe("the answer", () => {
  function listening(turn: (r: ProgramRequest) => Promise<TurnResult>, surfaces: string[] = ["codex", "claude-code"]) {
    const store = new FakeStore();
    const asked: ProgramRequest[] = [];
    const requests = new ProgramRequests({
      session: () => ({ store: store as never, owner: "o" }),
      taking: () => true,
      surfaces: () => surfaces,
      maxInFlight: () => 6,
      turn: async (r) => (asked.push(r), turn(r)),
      record: () => undefined,
      now: () => NOW,
      setTimeout: () => ({}),
      sleep: async () => undefined,
    });
    const settle = async () => {
      for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    };
    return { store, requests, asked, settle };
  }
  const withPlacement = (r: TurnResult, surface: Surface | undefined, passedOver: { site: string; reason: never }[]): TurnResult => ({ ...r, placement: { ...(surface ? { surface } : {}), passedOver } }) as TurnResult;

  it("adds `surface` and `passedOver` to done and to error, and nothing to a request without candidates", async () => {
    const t = listening(async (r) => (r.requestId === "bad" ? withPlacement(failure({ error: "unavailable", kind: "allowance", until: "2026-12-13T19:00:00Z" }), undefined, [{ site: "codex", reason: "allowance" as never }]) : r.candidates ? withPlacement(answer("claude-code"), "claude-code", [{ site: "codex", reason: "asleep" as never }]) : answer("codex")));
    const candidates = [{ site: "codex", sub: "openai", model: "default" }, { site: "claude-code", sub: "anthropic", model: "default" }];
    t.store.open("ok", { body: { input: INPUT, candidates, group: "g" } });
    t.store.open("bad", { body: { input: INPUT, candidates } });
    t.store.open("single", { body: { site: "codex", input: INPUT } });
    await t.requests.poll();
    await t.settle();
    expect(t.store.docs.get(`${REQ}/ok`)!.data).toMatchObject({ status: "done", response: { surface: "claude-code", passedOver: [{ site: "codex", reason: "asleep" }] } });
    expect(t.store.docs.get(`${REQ}/bad`)!.data["error"]).toEqual({ code: "unavailable", message: expect.any(String), detail: { kind: "allowance", until: "2026-12-13T19:00:00Z", line: "x", passedOver: [{ site: "codex", reason: "allowance" }] } });
    const single = t.store.docs.get(`${REQ}/single`)!.data["response"] as Record<string, unknown>;
    expect(single).not.toHaveProperty("surface");
    expect(single).not.toHaveProperty("passedOver");
    // Top-level on the document too (run-contract §15.19), on done and on error, the nested copies kept; none on a request without candidates.
    expect(t.store.docs.get(`${REQ}/ok`)!.data).toMatchObject({ surface: "claude-code", passedOver: [{ site: "codex", reason: "asleep" }] });
    expect(t.store.docs.get(`${REQ}/bad`)!.data).toMatchObject({ passedOver: [{ site: "codex", reason: "allowance" }] });
    expect(t.store.docs.get(`${REQ}/bad`)!.data).not.toHaveProperty("surface");
    expect(t.store.docs.get(`${REQ}/single`)!.data).not.toHaveProperty("surface");
    expect(t.store.docs.get(`${REQ}/single`)!.data).not.toHaveProperty("passedOver");
    // The update mask names them, since the rule allows exactly those names; a request without candidates masks neither.
    expect(t.store.masks.get(`${REQ}/ok`)).toEqual(expect.arrayContaining(["status", "response", "surface", "passedOver"]));
    expect(t.store.masks.get(`${REQ}/bad`)).toEqual(expect.arrayContaining(["status", "error", "passedOver"]));
    expect(t.store.masks.get(`${REQ}/bad`)).not.toContain("surface");
    expect(t.store.masks.get(`${REQ}/single`)).not.toContain("surface");
    expect(t.store.masks.get(`${REQ}/single`)).not.toContain("passedOver");
    expect(t.asked.find((r) => r.requestId === "ok")).toMatchObject({ group: "g", surface: "codex", candidates: [{ site: "codex", sub: "openai" }, { site: "claude-code", sub: "anthropic" }] });
  });

  it("takes a request whose candidates include a surface that is on, leaves one with none on, and answers a mixed list invalid", async () => {
    const t = listening(async () => answer("codex"), ["codex"]);
    t.store.open("some", { body: { input: INPUT, candidates: [{ site: "claude-code", sub: "anthropic", model: "default" }, { site: "codex", sub: "openai", model: "default" }] } });
    t.store.open("none", { body: { input: INPUT, candidates: [{ site: "claude-code", sub: "anthropic", model: "default" }] } });
    t.store.open("mixed", { body: { input: INPUT, candidates: [{ site: "chatgpt.com", sub: "openai", model: "default" }, { site: "codex", sub: "openai", model: "default" }] } });
    await t.requests.poll();
    await t.settle();
    expect(t.store.docs.get(`${REQ}/some`)!.data["status"]).toBe("done");
    expect(t.store.docs.get(`${REQ}/none`)!.data["status"]).toBe("open");
    expect(t.store.docs.get(`${REQ}/mixed`)!.data).toMatchObject({ status: "error", error: { code: "invalid" } });
    expect(t.asked.map((r) => r.requestId)).toEqual(["some"]);
  });
});

describe("placement over the program service", () => {
  const ON = `${configYaml()}\nprograms:\n  enabled: true\n`;
  const init = { type: "system", subtype: "init", model: "claude-opus-5-5", permissionMode: "default", apiKeySource: "none", mcp_servers: [], tools: ["Bash"] };
  const said = { type: "assistant", message: { content: [{ type: "text", text: "UNIQUE-ANSWER-4410" }] } };
  const resultOk = { type: "result", subtype: "success", is_error: false, result: "UNIQUE-ANSWER-4410", usage: { input_tokens: 1, output_tokens: 1 }, total_cost_usd: 0, num_turns: 1 };
  const limit = [init, { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: Math.floor(Date.now() / 1000) + 3600, rateLimitType: "five_hour" } }, { type: "result", is_error: true, result: "You've hit your limit ∙ resets soon" }];

  function world(scenario: object[], code = 0) {
    const home = mkdtempSync(join(tmpdir(), "place-home-"));
    const store = new Store(":memory:");
    const fake = makeFake("fake-place");
    fake.scenario({ lines: scenario, code });
    const config = parseConfig(`${ON}  surfaces:\n    claude-code:\n      binary: ${fake.bin}\n`).programs;
    const events: { level: string; type: string; msg: string }[] = [];
    const svc = new ProgramService({ config: () => config, store, root: join(home, "program-work"), env: () => ({ PATH: process.env["PATH"], HOME: home, CODEX_HOME: join(home, ".codex") }), home, record: (e) => events.push(e), pressure: () => 1, executable: (p) => p === fake.bin });
    const load = new SurfaceLoad();
    const turn = (r: ProgramRequest) => load.track(r.surface, () => svc.turn(r));
    const placement = new Placement({
      on: (site) => (svc.surfaces() as string[]).includes(site),
      state: (site) => svc.heartbeat()[site] ?? null,
      catalog: (site) => svc.catalog(site as Surface),
      busy: (site) => load.busy(site, svc.catalog(site as Surface)?.parallel ?? 2, svc.capacity().total),
      turn,
      store,
      record: (e) => events.push(e),
    });
    const request = (candidates: Candidate[], extra: Partial<ProgramRequest> = {}): ProgramRequest => ({ requestId: "w1", surface: candidates[0]!.site as Surface, candidates, tools: [], input: INPUT, files: [], ...extra });
    return { svc, store, fake, placement, request, events };
  }

  it("passes over a surface whose program is not there, and runs the next on a real turn", async () => {
    const w = world([init, said, resultOk]);
    const out = await w.placement.place(w.request([cand("codex", "openai"), cand("claude-code", "anthropic", "claude-opus-5-5", "low")], { group: "g" }));
    expect(out).toMatchObject({ ok: true, text: "UNIQUE-ANSWER-4410", placement: { surface: "claude-code", passedOver: [{ site: "codex", reason: "missing" }] } });
    expect(w.store.programTurns()[0]).toMatchObject({ requestId: "w1", surface: "claude-code", model: "claude-opus-5-5", effort: "low", groupId: "g", passedOver: [{ site: "codex", reason: "missing" }] });
    expect(JSON.stringify(w.store.programTurns())).not.toContain("UNIQUE-ANSWER");
    if (out.ok) out.cleanup();
  });

  it("falls over after a plan's limit is reached, then passes the surface over from its own state", async () => {
    const w = world(limit, 1);
    const first = asFailure(await w.placement.place(w.request([cand("claude-code", "anthropic"), cand("codex", "openai")])));
    expect(first).toMatchObject({ error: "unavailable", kind: "unavailable", placement: { passedOver: [{ site: "claude-code", reason: "allowance" }, { site: "codex", reason: "missing" }] } });
    expect(w.fake.runs()).toBe(1);
    // The surface's state now says out, so a second request passes it over without starting the program, and every reason is allowance only if both are.
    const second = asFailure(await w.placement.place(w.request([cand("claude-code", "anthropic")], { requestId: "w2" })));
    expect(second).toMatchObject({ error: "unavailable", kind: "allowance", placement: { passedOver: [{ site: "claude-code", reason: "allowance" }] } });
    expect(Date.parse((second as { until: string }).until)).toBeGreaterThan(Date.now());
    expect(w.fake.runs()).toBe(1);
  });
});

describe("a request that is to leave nothing (contract program-seats §37)", () => {
  it("goes to each candidate as such, and every one says what stayed in the same place", () => {
    const kept = new Kept();
    const asked: ProgramRequest = { requestId: "k", surface: "codex", candidates: [{ site: "codex", sub: "a" }, { site: "hermes", sub: "b" }], keep: false, kept, tools: [], input: [{ role: "user", content: "x" }], files: [] };
    for (const c of asked.candidates!) {
      const one = PROGRAM_KIND.single(asked, c, 5);
      expect(one).toMatchObject({ surface: c.site, keep: false });
      expect(one.kept).toBe(kept);
    }
  });
});
