/**
 * bmoreTGIF's language calls on the plans the person already pays for. Every structured call of a make, of a card's prompt edit and of the
 * standing seed is one turn of a program on this computer, with no tool of any kind (`ProgramRequest.sealed`): what it is given comes from web pages.
 *
 * **Nothing here can be paid by key.** No key is resolved and no provider's address is known in src/bmoretgif; a call no plan can answer now fails with
 * the reason (`PlansOut`), and the make is set aside.
 *
 * The order isn't Ask's: gpt-6-luna, which the ChatGPT and the OpenCode plan both hold, won the bake-off on kept calls of a real make (26 October 2026: every check and ask answered, 96 to 98 % of its
 * verdicts as Gemini's), so Codex is first, wherever its version can be run without a tool. Claude is last.
 * A call's pictures go into the message itself, whoever answers: no program opens a file for them.
 */
import { createHash, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { lookAt, type AskDeps, type AskLook } from "../ask/index.ts";
import { ASK_ORDER, type Askable } from "../ask/order.ts";
import type { AskConfig } from "../config/schema.ts";
import { jsonIn, shapeWords, SORT_ROWS } from "../front-page/sorter.ts";
import { ModelError, type ModelUsage } from "../front-page/model.ts";
import { restoreOptional, schemaMisses } from "../model/json-schema.ts";
import type { ProgramService } from "../programs/service.ts";
import type { ProgramFileClaim } from "../programs/types.ts";

/** What a call is for: a hop's choice, a page's listings, collation's questions, the card check, the descriptions' writer. */
export type PlanStage = "hop" | "listings" | "ask" | "check" | "describe";

export interface PlanCall {
  system: string;
  user: string;
  /** The answer's shape, in Gemini's words for one. */
  schema: object;
  images?: readonly { mimeType: string; base64: string }[];
}

export interface PlanAnswer {
  json: unknown;
  usage: ModelUsage;
  latencyMs: number;
  /** Who answered: the program and its model. */
  by: { program: Askable; model: string };
  /** Those asked first that came to no answer. */
  tried: { program: Askable; model: string; error: string; latencyMs: number }[];
}

export type PlanAsk = (stage: PlanStage, call: PlanCall) => Promise<PlanAnswer>;

/** No plan can answer now, and nothing else is asked: the message says of each program why. */
export class PlansOut extends ModelError {}

interface PlanRow {
  surface: Askable;
  model: string;
  effort?: string;
  /** Its effort for the card check, which weighs a card against its sources. */
  checkEffort?: string;
  /**
   * Asked once more when it breaks, before the next program is. OpenCode now and then starts without its plan's models (2 of 8 listings with a new settings folder, as every such turn has,
   * 31 December 2026) and calls that being signed out; each of those would else go to the plan asked last.
   */
  again?: true;
}

export const PLAN_ROWS: readonly PlanRow[] = [
  { surface: "codex", model: SORT_ROWS.codex.model!, effort: "low", checkEffort: "medium" },
  { surface: "opencode", model: "opencode-go/gpt-6-luna", effort: "low", checkEffort: "medium", again: true },
  { surface: "claude-code", model: SORT_ROWS["claude-code"].model!, effort: "low", checkEffort: "medium" },
];

/** The most of a make's turns one program runs at once, within the plan's share: the rest is for whoever else asks. */
export const PLAN_AT_ONCE = 3;
/** One turn's time, from its start. */
export const PLAN_TIMEOUT_MS = 5 * 60_000;
/** A make's requests, by their id: their pictures are this module's to hand over, not the bridge's. */
export const PLAN_REQUEST_PREFIX = "tgif-";

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };

export interface PlanDeps extends Pick<AskDeps, "codexTools" | "claudeGate" | "signIn"> {
  ask: () => AskConfig | undefined;
  programs: Pick<ProgramService, "surfaces" | "heartbeat" | "turn" | "room"> & Partial<Pick<ProgramService, "ownFile" | "logins" | "catalog">>;
  /** Whether a question of Ask is being answered: a place is left for it. */
  asking: () => boolean;
}

const sum = (...of: (number | undefined)[]): number | null => (of.every((n) => n === undefined) ? null : of.reduce<number>((a, n) => a + (n ?? 0), 0));

const REASON: Partial<Record<AskLook["state"], string>> = {
  off: "is switched off in the settings",
  missing: "isn't on this computer",
  signed_out: "needs you to sign in again",
  checking: "was updated and is being checked",
};
const whyNot = (name: string, look: Pick<AskLook, "state" | "until" | "why">): string =>
  look.state === "limit" ? `${name} has used up its allowance${look.until ? ` until ${look.until}` : ""}` : `${name} ${REASON[look.state] ?? `can't be asked now${look.why ? `: ${look.why}` : ""}`}`;

/** A program that can't answer anybody just now, found out by asking it. */
class Unready extends Error {}
class SpentPlan extends Unready {}

export class PlanModels {
  readonly #deps: PlanDeps;
  readonly #files = new Map<string, Buffer[]>();
  readonly #going = new Map<Askable, number>();

  constructor(deps: PlanDeps) {
    this.#deps = deps;
  }

  /** One of a request's pictures, written where its turn reads it. */
  async fileTo(requestId: string, claim: { n: number }, dest: string): Promise<{ bytes: number; sha256: string }> {
    const data = this.#files.get(requestId)?.[claim.n - 1];
    if (!data) throw new Error("no such picture");
    writeFileSync(dest, data, { mode: 0o600 });
    return { bytes: data.length, sha256: createHash("sha256").update(data).digest("hex") };
  }

  readonly ask: PlanAsk = async (stage, call) => {
    await Promise.all([this.#deps.codexTools?.now().catch(() => undefined), this.#deps.claudeGate?.now().catch(() => undefined)]);
    const said: string[] = [];
    const tried: PlanAnswer["tried"] = [];
    let failed: unknown = null;
    for (const row of PLAN_ROWS) {
      const named = ASK_ORDER.find((each) => each.surface === row.surface)!;
      const [look] = lookAt({ ...this.#deps, config: this.#deps.ask }, [named], { search: false });
      if (look!.state !== "ready" && look!.again !== true) {
        said.push(whyNot(named.name, look!));
        continue;
      }
      const listed = this.#deps.programs.catalog?.(row.surface)?.models ?? [];
      // Its own word on what this person is offered; an empty list says nothing.
      if (row.surface !== "claude-code" && listed.length > 0 && !listed.some((model) => model.id === row.model)) {
        said.push(`${named.name} doesn't offer ${row.model} to you`);
        continue;
      }
      for (let left = row.again ? 2 : 1; left > 0; left--) {
        const started = Date.now();
        try {
          return { ...(await this.#turn(row, stage, call)), tried };
        } catch (error) {
          tried.push({ program: row.surface, model: row.model, error: (error as Error).message, latencyMs: Date.now() - started });
          if (error instanceof SpentPlan) left = 0;
          if (left > 1) continue;
          if (error instanceof Unready) said.push(`${named.name} ${error.message}`);
          else failed = error;
        }
      }
    }
    if (failed) throw failed;
    throw new PlansOut(`no plan can answer now: ${said.join("; ")}`);
  };

  async #place(surface: Askable): Promise<() => void> {
    const free = () => {
      const room = this.#deps.programs.room(surface);
      return Math.max(1, Math.min(PLAN_AT_ONCE, this.#deps.asking() ? room - 1 : room));
    };
    while ((this.#going.get(surface) ?? 0) >= free()) await new Promise((resolve) => setTimeout(resolve, 100));
    this.#going.set(surface, (this.#going.get(surface) ?? 0) + 1);
    return () => void this.#going.set(surface, this.#going.get(surface)! - 1);
  }

  async #turn(row: PlanRow, stage: PlanStage, call: PlanCall): Promise<Omit<PlanAnswer, "tried">> {
    const leave = await this.#place(row.surface);
    const requestId = `${PLAN_REQUEST_PREFIX}${randomUUID()}`;
    const data = (call.images ?? []).map((image) => Buffer.from(image.base64, "base64"));
    const files: ProgramFileClaim[] = data.map((bytes, i) => {
      const mime = call.images![i]!.mimeType;
      return { n: i + 1, name: `picture-${i + 1}.${EXT[mime] ?? "jpg"}`, mime, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), path: "" };
    });
    if (data.length > 0) this.#files.set(requestId, data);
    const started = Date.now();
    const effort = (stage === "check" ? row.checkEffort : undefined) ?? row.effort;
    try {
      const result = await this.#deps.programs.turn({
        requestId,
        surface: row.surface,
        model: row.model,
        ...(effort ? { effort } : {}),
        tools: ["none"],
        sealed: true,
        answerShape: call.schema,
        ...(this.#deps.ask()?.codex_instructions === true ? { withOwnFile: true as const } : {}),
        input: [
          { role: "system", content: `${call.system}\n\n${shapeWords(call.schema)}` },
          { role: "user", content: call.user },
        ],
        files,
        deadlineMs: started + PLAN_TIMEOUT_MS,
      });
      if (!result.ok) {
        if (result.error === "auth_required") throw new Unready("needs you to sign in again");
        if (result.error === "unavailable" && result.kind === "allowance") throw new SpentPlan(`has used up its allowance${result.until ? ` until ${result.until}` : ""}`);
        throw new ModelError(`the model returned no answer (${row.surface}: ${result.detail ?? result.error})`);
      }
      result.cleanup();
      if (result.finish !== "stop") throw new ModelError(`the model did not answer within ${PLAN_TIMEOUT_MS / 1000} s`);
      const json = restoreOptional(call.schema, jsonIn(result.text));
      const misses = schemaMisses(call.schema, json);
      if (misses.length > 0) throw new ModelError(`the model's answer did not match its schema: ${misses.join("; ")}`);
      const usage = result.usage;
      return {
        json,
        latencyMs: Date.now() - started,
        by: { program: row.surface, model: result.by.model ?? row.model },
        usage: { promptTokens: sum(usage?.inputTokens, usage?.cachedInputTokens, usage?.cacheWrite), outputTokens: usage?.outputTokens ?? null, thinkingTokens: usage?.reasoningTokens ?? null },
      };
    } finally {
      this.#files.delete(requestId);
      leave();
    }
  }
}
