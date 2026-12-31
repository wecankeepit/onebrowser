/** The list of computers at its edges (docs/another-computer.md): the one line in the settings, the program service that goes by it, the routes and the page's words. */
import Fastify from "fastify";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { registerComputersRoutes, type ComputersTurns } from "../src/api/computers.ts";
import type { PressHere, Question } from "../src/api/press.ts";
import { ConfigError } from "../src/config/errors.ts";
import { parseConfig } from "../src/config/load.ts";
import { ProgramService } from "../src/programs/service.ts";
import { Store } from "../src/store/index.ts";
import { turnsFile } from "../src/computers/file.ts";
import type { Kept, TurnStore } from "../src/computers/turns.ts";
import { nameWords, programWords, shows, stateWords, type ComputersBody } from "../src/ui/computers-view.js";
import { configYaml } from "./helpers.ts";

const settings = (list: string[] | null, more: (doc: any) => void = () => undefined, node = "mini") =>
  configYaml((doc) => {
    doc.node = node;
    doc.only_computer = true;
    doc.seats = { bridge: { project_id: "made-up", api_key: "made-up-key-of-no-project-at-all" } };
    doc.home = { page: "https://page.test" };
    if (list) doc.computers = list;
    doc.programs = { enabled: true, surfaces: { codex: { enabled: true }, "claude-code": { enabled: true } } };
    more(doc);
  });
const problems = (yaml: string): string => {
  try {
    parseConfig(yaml);
    return "";
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return error.problems.map((p) => `${p.path}: ${p.message}`).join("\n");
  }
};

describe("the line `computers`", () => {
  it("names the others for everything that asks who they are, with nothing shared, and leaves names written by hand alone", () => {
    expect(parseConfig(settings(["mini", "study"])).holds.peers).toEqual({ study: [] });
    expect(parseConfig(settings(["mini", "study"], (doc) => void (doc.holds = { enabled: true, identities: ["anon"], prefer: { anon: "mini" }, peers: { study: ["anon"] } }))).holds.peers).toEqual({ study: ["anon"] });
    expect(parseConfig(settings(null))).toMatchObject({ computers: [], holds: { peers: [] }, only_computer: true });
    // Without a paired service there is nobody to ask for them.
    expect(parseConfig(settings(["mini", "study"], (doc) => void delete doc.seats)).holds.peers).toEqual([]);
  });

  it("leaves what is done once for all to the first in the list", () => {
    expect(parseConfig(settings(["mini", "study"])).only_computer).toBe(true);
    const second = parseConfig(settings(["mini", "study"], undefined, "study"));
    expect(second.only_computer).toBeUndefined();
    expect(second.onlyComputerIgnored).toContain("computers");
  });

  it("is refused without this computer in it, twice the same, alone, or with no shared page", () => {
    expect(problems(settings(["study", "laptop"]))).toContain("must be in the list");
    expect(problems(settings(["mini", "mini"]))).toContain("named twice");
    expect(problems(settings(["mini"]))).toContain("at least two");
    expect(problems(settings(["mini", "study"], (doc) => void delete doc.home))).toContain("needs home.page");
    expect(problems(settings(["mini", "study"], (doc) => void (doc.role = "programs"), "study"))).toContain("write its shares by hand");
  });
});

describe("the program service by the list", () => {
  /** One document in memory, as the shared page keeps it. */
  const shared = () => {
    let doc: { version: string; data: Record<string, any> } | null = null;
    return (id: string): TurnStore => ({
      me: () => ({ id, place: "c0" }),
      read: async () => structuredClone(doc),
      write: async (version, { n, lost, mine }) => {
        if ((doc?.version ?? null) !== version) return false;
        doc = { version: String(n), data: { n, lost, rows: { ...doc?.data["rows"], [id]: mine } } };
        return doc.version;
      },
    });
  };

  it("starts what its part allows, keeps it over a restart, and leaves a program divided by hand as written", async () => {
    let ms = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => ms);
    try {
      const at = shared();
      const kept = new Map<string, Kept | null>();
      const make = (name: string, more?: (doc: any) => void, store: TurnStore = at(name)) => {
        const config = parseConfig(settings(["mini", "study"], more, name));
        return new ProgramService({ config: () => config.programs, store: new Store(":memory:"), root: "/nonexistent/computers", env: () => ({ PATH: "/nonexistent" }), home: "/nonexistent", self: () => name, executable: () => true, record: () => undefined, pressure: () => 1, computers: { list: () => config.computers, store, load: () => kept.get(name) ?? null, save: (next) => void kept.set(name, next) } });
      };
      const hand = (own: number, other: string) => (doc: any) => void (doc.programs.surfaces["claude-code"] = { enabled: true, parallel: own, parallel_account: 4, parallel_peers: { [other]: 4 - own } });
      const both = [make("mini", hand(3, "study")), make("study", hand(1, "mini"))] as const;
      expect(both.map((svc) => svc.share("codex"))).toMatchObject([{ value: 0, waiting: true }, { value: 0, waiting: true }]);
      expect(both[1].waitingShares()).toContain("codex");
      for (let i = 0; i < 12 * 12; i++) {
        ms += 5_000;
        for (const svc of both) await svc.turns.tick();
      }
      expect(both.map((svc) => svc.share("codex").value)).toEqual([1, 1]);
      expect(both.map((svc) => svc.turns.limit("claude-code"))).toEqual([null, null]);
      expect(both[0].catalog("codex")?.parallel).toBe(1);
      expect(both[0].turns.now()!.shares).toMatchObject([{ surface: "codex", mine: 1, part: 1, figure: 2, others: 1, why: "agreed" }]);
      // Begun again with the shared page's service made a moment later, and the page out of reach.
      let place: { id: string; place: string } | null = null;
      const again = make("mini", hand(3, "study"), { me: () => place, read: () => Promise.reject(new Error("no answer")), write: async () => false });
      await again.turns.tick();
      expect(again.share("codex").value).toBe(0);
      place = { id: "mini", place: "c0" };
      await again.turns.tick();
      expect(again.share("codex").value).toBe(1);
    } finally {
      clock.mockRestore();
    }
  });

  it("takes no request for a program whose turns are all the others'", () => {
    const config = parseConfig(settings(["mini", "study"], undefined, "study"));
    const svc = new ProgramService({ config: () => config.programs, store: new Store(":memory:"), root: "/nonexistent/computers", env: () => ({ PATH: "/nonexistent" }), home: "/nonexistent", self: () => "study", executable: () => true, record: () => undefined, computers: { list: () => config.computers, load: () => null, save: () => undefined } });
    expect(svc.answers()).toContain("codex");
    expect(svc.answersRequests()).toEqual([]);
  });

  it("is given the list, the shared page's document and its file by the start", () => {
    const main = readFileSync("src/main.ts", "utf8");
    expect(main).toContain('computers: { list: () => (byJoining() ? joining.places() : listed()), self: () => (byJoining() ? joining.self() : configStore.current.config.node), store: turnStore, ...turnsFile(join(DATA_DIR, "computers.json")) }');
    // The line in the settings goes first.
    expect(main).toContain("const byJoining = (): boolean => listed().length === 0 && joining.places().length > 0;");
    expect(main).toContain("homeTurns = home.turns;");
    expect(main).toContain("leaving: () => programs.turns.giveBack()");
  });
});

describe("the file it is kept in", () => {
  it("gives back what was saved, and nothing for one that is missing, damaged or of an earlier build", () => {
    const dir = mkdtempSync(join(tmpdir(), "ob-computers-"));
    try {
      const path = join(dir, "data", "computers.json");
      const { load, save } = turnsFile(path);
      expect(load()).toBeNull();
      const kept: Kept = { id: "computer-a", n: 7, at: 5, has: { codex: 2 }, leaving: false };
      save(kept);
      expect(load()).toEqual(kept);
      expect(statSync(path).mode & 0o777).toBe(0o600);
      for (const other of ["{", "null", '{"has":{"codex":2}}', JSON.stringify({ ...kept, has: { codex: -1 } }), JSON.stringify({ ...kept, n: "7" })]) {
        writeFileSync(path, other);
        expect(load(), other).toBeNull();
      }
      save(null);
      expect(existsSync(path)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the routes", () => {
  const share = { surface: "codex", mine: 1, part: 1, figure: 2, others: 1, why: "agreed" as const, waitsFor: null };
  const serve = (press: PressHere, turns: Partial<ComputersTurns> = {}) => {
    const app = Fastify();
    registerComputersRoutes(app, { self: () => "mini", turns: { now: () => ({ list: ["mini", "study"], place: true, read: true, fits: true, there: [0], removed: 1, shares: [share, { ...share, surface: "hermes", mine: 0, why: "lost", waitsFor: 1 }] }), alone: () => "alone", ...turns }, press });
    return app;
  };
  const yes: PressHere = async () => ({ ok: true, by: "here" });
  const ALONE = { method: "POST" as const, url: "/api/computers/alone", headers: { "content-type": "application/json" }, payload: "{}" };

  it("says the list by its own names, who has joined in, and each program's part", async () => {
    expect((await serve(yes).inject({ url: "/api/computers" })).json()).toEqual({
      self: "mini",
      on: true,
      list: ["mini", "study"],
      place: true,
      read: true,
      fits: true,
      there: ["mini"],
      removed: 1,
      programs: [
        { program: "codex", mine: 1, part: 1, figure: 2, others: 1, why: "agreed", waitsFor: null },
        { program: "hermes", mine: 0, part: 1, figure: 2, others: 1, why: "lost", waitsFor: "study" },
      ],
    });
    expect((await serve(yes, { now: () => null }).inject({ url: "/api/computers" })).json()).toEqual({ self: "mini", on: false });
  });

  it("counts alone only by the owner's own press, and says when that couldn't be kept", async () => {
    let done = 0;
    const alone = () => (done++, "alone" as const);
    expect((await serve(async () => ({ ok: false, why: "declined" }), { alone }).inject(ALONE)).statusCode).toBe(403);
    expect((await serve(yes, { alone }).inject({ ...ALONE, headers: { "content-type": "text/plain" } })).statusCode).toBe(415);
    expect(done).toBe(0);
    let asked: Question | null = null;
    const app = serve(async (_request, question) => ((asked = typeof question === "function" ? await question() : question), { ok: true, by: "here" }), { alone });
    expect((await app.inject(ALONE)).json()).toEqual({ alone: true });
    expect(done).toBe(1);
    // It raises what a computer uses, so it doesn't go without the window where there is none (docs/press-here.md).
    expect(asked!.what).toBe("this computer counts alone");
    expect(asked!.orWithout).toBeUndefined();
    for (const [said, code] of [["in_a_list", 409], ["not_saved", 507]] as const) {
      const answer = await serve(yes, { alone: () => said }).inject(ALONE);
      expect([answer.statusCode, answer.json().error]).toEqual([code, said]);
    }
  });
});

describe("the page's words", () => {
  const row = { program: "codex", mine: 1, part: 1, figure: 2, others: 1, why: "agreed", waitsFor: null };
  const body: ComputersBody = { self: "mini", on: true, list: ["mini", "study"], place: true, read: true, fits: true, there: ["mini"], removed: 0, programs: [row] };

  it("says what runs here and with how many it is shared", () => {
    expect(programWords(row)).toBe("Codex: 1 turn at once here, of 2 in all, shared with one other computer.");
    expect(programWords({ ...row, others: 0, mine: 2, part: 2 })).toBe("Codex: 2 turns at once here, of 2 in all.");
    expect(programWords({ ...row, mine: 0, part: 0 })).toContain("fewer turns than computers");
    expect(programWords({ ...row, why: "not_taken" })).toContain("not signed in here");
    expect(programWords({ ...row, mine: 2, why: "unread" })).toBe("Codex: 2 turns at once here.");
  });

  it.each(["telling", "held", "listening", "lost", "by_hand"])("says in a sentence what a smaller part waits for: %s", (why) => {
    const said = programWords({ ...row, mine: 0, why, waitsFor: "study" });
    expect(said).toMatch(/^Codex: no turns here now[.,] .+\.$/);
    expect(said.split(". ").length).toBeGreaterThan(1);
    expect(said).not.toMatch(/undefined|null/);
  });

  it("says who hasn't joined in, and what concerns all programs", () => {
    expect([nameWords("mini", body), nameWords("study", { ...body, there: ["mini", "study"] })]).toEqual(["mini: this one", "study"]);
    expect(nameWords("study", body)).toContain("hasn't joined in yet");
    expect(nameWords("study", { ...body, read: false })).toBe("study");
    expect(stateWords(body)).toEqual([]);
    expect(stateWords({ ...body, place: false })).toHaveLength(1);
    expect(stateWords({ ...body, read: false, removed: 2, list: [] })).toHaveLength(3);
    expect(stateWords({ ...body, removed: 1 })[0]).toContain("about two hours after");
    expect(stateWords({ ...body, read: false, fits: false }).join("|")).toMatch(/^[^|]+to the same version[^|]+$/);
    expect([shows({ self: "mini", on: false }), shows(null), shows(body)]).toEqual([false, false, true]);
  });

  it("is on the page, hidden until there is a list", () => {
    const page = readFileSync("src/ui/index.html", "utf8");
    expect(page).toContain('<section id="computers-section" hidden>');
    expect(page).toContain('src="./computers.js"');
    const script = readFileSync("src/ui/computers.js", "utf8");
    for (const [, id] of script.matchAll(/"(computers-[a-z]+)"/g)) expect(page, id).toContain(`id="${id}"`);
  });
});
