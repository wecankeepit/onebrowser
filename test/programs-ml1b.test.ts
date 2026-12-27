/**
 * Card ML1, repair of 24 December (contract program-seats §30): two machines resolve their levels against what the other really publishes, and settle. Each machine publishes `lines`: per level, what it
 * could run by itself; the other resolves against that, so neither waits for the other to list a version first (the manager's run: both pools had glm-5.5, config glm-5.4, and both stayed on 5.4).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { NOUS_INFERENCE_BASE } from "../src/programs/hermes.ts";
import { peerLists } from "../src/programs/peer-lists.ts";
import { ProgramService } from "../src/programs/service.ts";
import type { ProgramRequest, TurnResult } from "../src/programs/types.ts";
import { Store } from "../src/store/index.ts";
import { configYaml } from "./helpers.ts";

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
});
const clock = { at: Date.parse("2026-12-24T12:00:00Z") };
const settle = () => new Promise((done) => setTimeout(done, 15));

type Surface = "codex" | "hermes" | "opencode";
interface Machine {
  name: string;
  svc: ProgramService;
  home: string;
  store: Store;
  away: boolean;
  doc: () => Record<string, unknown> | null;
}

const PROGRAMS: Record<Surface, string> = {
  codex: `  surfaces:\n    codex:\n      levels:\n        "4": { model: gpt-6.2-astra, effort: high }\n`,
  hermes: `  surfaces:\n    hermes:\n      enabled: true\n      models:\n        - { id: z-ai/glm-5.4, efforts: [low, high] }\n      levels:\n        "3": { model: z-ai/glm-5.4, effort: high }\n`,
  opencode: `  surfaces:\n    opencode:\n      enabled: true\n      models:\n        - { id: opencode-go/glm-5.4, efforts: [low, high] }\n      levels:\n        "2": { model: opencode-go/glm-5.4, effort: high }\n`,
};
const FLOOR: Record<Surface, string> = { codex: "gpt-6.2-astra", hermes: "z-ai/glm-5.4", opencode: "opencode-go/glm-5.4" };
const LEVEL: Record<Surface, string> = { codex: "4", hermes: "3", opencode: "2" };
const slug = (id: string) => ({ slug: id, display_name: id, visibility: "list", supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }] });

/** What a machine's program lists: the ids, written the way the program's own cache holds them. */
function writeList(surface: Surface, home: string, ids: string[]): void {
  if (surface === "codex") {
    mkdirSync(join(home, ".codex"), { recursive: true });
    writeFileSync(join(home, ".codex", "models_cache.json"), JSON.stringify({ client_version: "0.180.0", models: ids.map(slug) }));
  } else if (surface === "hermes") {
    mkdirSync(join(home, "hermes-home", "cache"), { recursive: true });
    const row = { pricing: { prompt: "0.000001", completion: "0.000003" }, name: "x" };
    writeFileSync(join(home, "hermes-home", "cache", "endpoint_model_metadata.json"), JSON.stringify({ [NOUS_INFERENCE_BASE]: { at: 1797507829, models: Object.fromEntries(ids.map((id) => [id, row])) } }));
    writeFileSync(join(home, "hermes-home", "cache", "reasoning_caps.json"), JSON.stringify({ [NOUS_INFERENCE_BASE]: { ts: 1797507829, caps: Object.fromEntries(ids.map((id) => [id, { supported_efforts: ["low", "high"] }])) } }));
  } else {
    mkdirSync(join(home, ".cache", "opencode"), { recursive: true });
    const m = (id: string) => [id.replace("opencode-go/", ""), { id, reasoning: true, reasoning_options: [{ type: "effort", values: ["low", "high"] }], cost: { input: 1, output: 3 } }];
    writeFileSync(join(home, ".cache", "opencode", "models.json"), JSON.stringify({ "opencode-go": { models: Object.fromEntries(ids.map(m)) } }));
  }
}

function machine(surface: Surface, name: string, ids: string[], peer: () => Machine | undefined, store = new Store(":memory:"), existing?: string): Machine {
  const home = existing ?? mkdtempSync(join(tmpdir(), `ml1b-${name}-`));
  if (!existing) made.push(home);
  writeList(surface, home, ids);
  const config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n${PROGRAMS[surface]}`).programs;
  const me: Machine = {
    name,
    home,
    store,
    away: false,
    // The document as another machine reads it from the shared store: JSON, nothing else.
    doc: () => (me.away ? null : (JSON.parse(JSON.stringify(me.svc.catalog(surface))) as Record<string, unknown> | null)),
    svc: new ProgramService({
      config: () => config,
      store,
      root: join(home, "program-work"),
      env: () => ({ PATH: process.env["PATH"], HOME: home, CODEX_HOME: join(home, ".codex") }),
      home,
      record: () => undefined,
      now: () => new Date(clock.at),
      peerCatalogs: async (s: string) =>
        peerLists({ nodes: async () => (peer() ? [{ node: peer()!.name, alive: !peer()!.away }] : []), catalog: async () => peer()?.doc() ?? null }, s),
    } as never),
  };
  return me;
}

/** Rounds of both machines publishing and reading, the clock moving past the peer-list read each time, until neither level changes any more. */
async function settleBoth(surface: Surface, a: Machine, b: Machine, rounds = 12): Promise<{ a: string; b: string; rounds: number }> {
  let last = "";
  let still = 0;
  for (let i = 1; i <= rounds; i++) {
    clock.at += 3 * 60_000;
    for (const m of [a, m_(b)]) m.svc.catalog(surface);
    await settle();
    const now = `${modelOf(surface, a)}|${modelOf(surface, b)}`;
    still = now === last ? still + 1 : 0;
    last = now;
    if (still >= 2) return { a: modelOf(surface, a), b: modelOf(surface, b), rounds: i };
  }
  throw new Error(`the two machines did not settle in ${rounds} rounds: ${last}`);
}
const m_ = (m: Machine) => m;
const rowOf = (surface: Surface, m: Machine) => (m.svc.catalog(surface)!.levels as Record<string, { model: string; movedFrom?: string; newer?: { model: string; why: string } }>)[LEVEL[surface]]!;
const modelOf = (surface: Surface, m: Machine) => rowOf(surface, m).model;
const idsOf = (surface: Surface, versions: string[]) => versions.map((v) => (surface === "codex" ? `gpt-${v}-astra` : surface === "hermes" ? `z-ai/glm-${v}` : `opencode-go/glm-${v}`));

describe.each(["codex", "hermes", "opencode"] as const)("two machines settle on %s (card ML1, repair)", (surface) => {
  const floorV = surface === "codex" ? "6.2" : "5.4";
  const next = surface === "codex" ? "6.3" : "5.5";
  const after = surface === "codex" ? "6.4" : "5.6";
  const pair = (aVersions: string[], bVersions: string[]) => {
    let a: Machine, b: Machine;
    a = machine(surface, "mini", idsOf(surface, aVersions), () => b);
    b = machine(surface, "linuxbox", idsOf(surface, bVersions), () => a);
    return { a, b };
  };

  it("both list the newer version only in their own program's list, which neither has published as a model: both move to it, and stay there", async () => {
    const { a, b } = pair([floorV, next], [floorV, next]);
    const got = await settleBoth(surface, a, b);
    expect(got).toMatchObject({ a: idsOf(surface, [next])[0], b: idsOf(surface, [next])[0] });
    expect(rowOf(surface, a)).toMatchObject({ movedFrom: FLOOR[surface] });
    expect(rowOf(surface, b)).toMatchObject({ movedFrom: FLOOR[surface] });
    // The document each publishes says what it could run by itself, for the other.
    expect((a.doc()!["lines"] as Record<string, { model: string }[]>)[LEVEL[surface]]!.map((m) => m.model)).toEqual(idsOf(surface, [floorV, next]));
  });

  it("settles on the newest version both list when one machine lists a newer one than the other, flags it `not_on_every_node` on the machine that has it, and follows when the other catches up", async () => {
    const { a, b } = pair([floorV, next, after], [floorV, next]);
    await settleBoth(surface, a, b);
    expect(modelOf(surface, a)).toBe(idsOf(surface, [next])[0]);
    expect(modelOf(surface, b)).toBe(idsOf(surface, [next])[0]);
    expect(rowOf(surface, a).newer).toEqual({ model: idsOf(surface, [after])[0], why: "not_on_every_node" });
    writeList(surface, b.home, idsOf(surface, [floorV, next, after]));
    // Its program's list changed on disk: the catalog is built again at the next publish.
    clock.at += 30 * 60_000;
    const got = await settleBoth(surface, a, b);
    expect(got).toMatchObject({ a: idsOf(surface, [after])[0], b: idsOf(surface, [after])[0] });
  });

  it("with one machine gone it follows its own list alone, and when the machine comes back with an older list the level goes back, once, and then stays", async () => {
    const { a, b } = pair([floorV, next, after], [floorV, next]);
    b.away = true;
    await settleBoth(surface, a, b);
    expect(modelOf(surface, a)).toBe(idsOf(surface, [after])[0]);
    b.away = false;
    const got = await settleBoth(surface, a, b);
    expect(got.a).toBe(idsOf(surface, [next])[0]);
    // And it does not move again with nothing changed.
    const again = await settleBoth(surface, a, b);
    expect(again).toMatchObject({ a: got.a, b: got.b });
  });

  it("an older build's catalog (no `lines`, its `models` the configured list) is read by its `models`, as before: the level waits, flagged, until that list names the newer version", async () => {
    const { a, b } = pair([floorV, next], [floorV, next]);
    let listed = [FLOOR[surface]];
    b.doc = () => {
      const doc = JSON.parse(JSON.stringify(b.svc.catalog(surface))) as { models: { id: string; efforts: string[] }[] } & Record<string, unknown>;
      delete doc["lines"];
      doc.models = listed.map((id) => ({ id, efforts: ["low", "high"] }));
      return doc;
    };
    await settleBoth(surface, a, b);
    expect(rowOf(surface, a)).toMatchObject({ model: FLOOR[surface], newer: { why: "not_on_every_node" } });
    listed = idsOf(surface, [floorV, next]);
    await settleBoth(surface, a, b);
    expect(modelOf(surface, a)).toBe(idsOf(surface, [next])[0]);
  });

  it("carries a refusal across: a model one machine was refused is not picked by the other either", async () => {
    const { a, b } = pair([floorV, next], [floorV, next]);
    await settleBoth(surface, a, b);
    expect(modelOf(surface, a)).toBe(idsOf(surface, [next])[0]);
    // The turn on the mini is refused by the program as an unknown model.
    const request = { surface, model: idsOf(surface, [next])[0] } as ProgramRequest;
    const refusal = { ok: false, error: "unavailable", kind: "model", detail: `unknown model ${idsOf(surface, [next])[0]}`, trace: [], by: null } as unknown as TurnResult;
    a.svc.noteRefusal(request, refusal);
    const got = await settleBoth(surface, a, b);
    expect(got).toMatchObject({ a: FLOOR[surface], b: FLOOR[surface] });
    expect(rowOf(surface, b).newer).toEqual({ model: idsOf(surface, [next])[0], why: "not_on_every_node" });
  });
});
