/** bmoreTGIF's model calls on the person's plans (src/bmoretgif/plans.ts). No program is started: a stand-in answers for the program service. */
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PLAN_REQUEST_PREFIX, PlanModels, PlansOut } from "../src/bmoretgif/plans.ts";
import { strictShape } from "../src/programs/codex.ts";
import type { ProgramService } from "../src/programs/service.ts";
import type { ProgramRequest } from "../src/programs/types.ts";

type Turn = Awaited<ReturnType<ProgramService["turn"]>>;
const good = (text: string, finish = "stop"): Turn => ({ ok: true, text, finish, by: { model: null }, usage: { inputTokens: 10, cachedInputTokens: 90, outputTokens: 7 }, trace: [], artifacts: [], cleanup: () => undefined }) as unknown as Turn;
const failed = (over: object): Turn => ({ ok: false, error: "program_error", detail: "it broke", trace: [], by: null, ...over }) as unknown as Turn;
const SCHEMA = { type: "OBJECT", properties: { verdict: { type: "STRING" }, link: { type: "INTEGER", nullable: true } }, required: ["verdict"] };
const CALL = { system: "Check it.", user: "The card.", schema: SCHEMA };
const PICTURE = { mimeType: "image/jpeg", base64: Buffer.from("a poster's bytes").toString("base64") };

function bench(answer: (r: ProgramRequest) => Turn | Promise<Turn>, over: { surfaces?: string[]; out?: Record<string, string>; room?: number; asking?: boolean; catalog?: Record<string, string[]> } = {}) {
  const surfaces = over.surfaces ?? ["claude-code", "codex", "opencode"];
  const asked: ProgramRequest[] = [];
  const programs = {
    surfaces: () => surfaces,
    heartbeat: () => Object.fromEntries(surfaces.map((s) => [s, { driver: { ok: true }, allowance: over.out?.[s] ? { out: true, until: over.out[s] } : { out: false } }])),
    room: () => over.room ?? 4,
    catalog: (s: string) => ({ models: (over.catalog?.[s] ?? []).map((id) => ({ id })) }),
    turn: async (r: ProgramRequest) => (asked.push(r), answer(r)),
  };
  return { asked, models: new PlanModels({ ask: () => undefined, programs: programs as never, asking: () => over.asking ?? false }) };
}

describe("a call on a plan", () => {
  it("goes to Codex first, with no tool and held to its shape, and its answer is read back in the shape's own words", async () => {
    const b = bench(() => good('{"verdict":"ok","link":null}'));
    const answer = await b.models.ask("ask", CALL);
    expect(answer).toMatchObject({ json: { verdict: "ok" }, by: { program: "codex", model: "gpt-6-luna" }, tried: [], usage: { promptTokens: 100, outputTokens: 7, thinkingTokens: null } });
    expect(b.asked).toHaveLength(1);
    expect(b.asked[0]).toMatchObject({ surface: "codex", model: "gpt-6-luna", effort: "low", tools: ["none"], sealed: true, answerShape: SCHEMA, files: [] });
    await b.models.ask("check", CALL);
    expect(b.asked[1]!.effort).toBe("medium");
  });

  it("is asked of the next program when one is out, breaks, or answers out of shape, and says who came to nothing", async () => {
    const out = bench(() => good('{"verdict":"ok"}'), { out: { codex: "2099-01-01T00:00:00.000Z" } });
    expect(await out.models.ask("ask", CALL)).toMatchObject({ by: { program: "opencode" }, tried: [] });
    // Claude last, only when neither other plan can.
    expect(await bench(() => good('{"verdict":"ok"}'), { out: { codex: "2099-01-01T00:00:00.000Z", opencode: "2099-01-01T00:00:00.000Z" } }).models.ask("ask", CALL)).toMatchObject({ by: { program: "claude-code" } });
    for (const first of [failed({}), good('{"link":3}'), good("words"), good('{"verdict":"o', "timeout"), failed({ error: "unavailable", kind: "allowance" })]) {
      const b = bench((r) => (r.surface === "codex" ? first : good('{"verdict":"ok"}')));
      const answer = await b.models.ask("ask", CALL);
      expect(answer.by.program).toBe("opencode");
      expect(answer.tried).toMatchObject([{ program: "codex", model: "gpt-6-luna", error: expect.any(String) }]);
    }
  });

  it("asks OpenCode once more when it breaks, and goes on at once when its allowance is used up", async () => {
    const codex = { out: { codex: "2099-01-01T00:00:00.000Z" } };
    for (const [first, turns] of [[failed({ error: "auth_required" }), 2], [good("words"), 2], [failed({ error: "unavailable", kind: "allowance" }), 1]] as const) {
      const once = bench((r) => (r.surface === "opencode" && once.asked.length === 1 ? first : good('{"verdict":"ok"}')), codex);
      expect((await once.models.ask("ask", CALL)).by.program).toBe(turns === 2 ? "opencode" : "claude-code");
      const always = bench((r) => (r.surface === "opencode" ? first : good('{"verdict":"ok"}')), codex);
      expect(await always.models.ask("ask", CALL)).toMatchObject({ by: { program: "claude-code" }, tried: Array.from({ length: turns }, () => ({ program: "opencode" })) });
    }
  });

  it("fails with each program's reason when no plan can answer, and asks nobody", async () => {
    const until = "2099-01-01T00:00:00.000Z";
    const b = bench(() => good("{}"), { surfaces: ["codex", "opencode"], out: { codex: until }, catalog: { opencode: ["opencode-go/another"] } });
    const error = await b.models.ask("ask", CALL).catch((e) => e);
    expect(error).toBeInstanceOf(PlansOut);
    expect(error.message).toContain(`Codex has used up its allowance until ${until}`);
    expect(error.message).toContain("OpenCode doesn't offer opencode-go/gpt-6-luna to you");
    expect(b.asked).toEqual([]);
    // A breakage isn't a plan that is out: its own words are said.
    const broken = await bench(() => failed({}), { surfaces: ["codex"] }).models.ask("ask", CALL).catch((e) => e);
    expect(broken).not.toBeInstanceOf(PlansOut);
    expect(broken.message).toContain("it broke");
  });

  it("with pictures it asks the same programs in the same order, hands them over by the request, and they are gone after it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tgif-plans-"));
    try {
      const b = bench(async (r) => {
        const claim = r.files[0]!;
        expect(claim).toMatchObject({ n: 1, name: "picture-1.jpg", mime: "image/jpeg", bytes: 16 });
        const saved = await b.models.fileTo(r.requestId, claim, join(dir, "one.jpg"));
        expect(saved).toEqual({ bytes: 16, sha256: claim.sha256 });
        return good('{"verdict":"ok"}');
      });
      await b.models.ask("check", { ...CALL, images: [PICTURE] });
      expect(readFileSync(join(dir, "one.jpg"), "utf8")).toBe("a poster's bytes");
      expect(readdirSync(dir)).toEqual(["one.jpg"]);
      expect(b.asked[0]!.requestId.startsWith(PLAN_REQUEST_PREFIX)).toBe(true);
      await expect(b.models.fileTo(b.asked[0]!.requestId, { n: 1 }, join(dir, "two.jpg"))).rejects.toThrow("no such picture");
      const out = bench(() => good('{"verdict":"ok"}'), { out: { codex: "2099-01-01T00:00:00.000Z" } });
      expect(await out.models.ask("check", { ...CALL, images: [PICTURE] })).toMatchObject({ by: { program: "opencode" } });
      expect(out.asked[0]!.files).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs at most three of a make's turns at once on a program, and leaves a place while a question is being answered", async () => {
    for (const [asking, room, most] of [[false, 6, 3], [true, 3, 2], [true, 1, 1]] as const) {
      let now = 0;
      let peak = 0;
      const b = bench(async () => {
        peak = Math.max(peak, ++now);
        await new Promise((resolve) => setTimeout(resolve, 5));
        now--;
        return good('{"verdict":"ok"}');
      }, { room, asking });
      await Promise.all(Array.from({ length: 5 }, () => b.models.ask("ask", CALL)));
      expect(peak).toBe(most);
      expect(b.asked).toHaveLength(5);
    }
  });
});

describe("Codex's shape of a nullable value", () => {
  it("may be null, required or not, with null among its choices, and the word itself is gone", () => {
    const shape = strictShape({ type: "OBJECT", properties: { a: { type: "STRING", nullable: true, enum: ["x"] }, b: { type: "OBJECT", nullable: true, properties: { c: { type: "INTEGER" } }, required: ["c"] }, d: { type: "INTEGER", nullable: true } }, required: ["a", "b"] });
    expect(shape).toMatchObject({ properties: { a: { type: ["string", "null"], enum: ["x", null] }, b: { type: ["object", "null"], properties: { c: { type: "integer" } } }, d: { type: ["integer", "null"] } }, required: ["a", "b", "d"] });
    expect(JSON.stringify(shape)).not.toContain("nullable");
  });
});
