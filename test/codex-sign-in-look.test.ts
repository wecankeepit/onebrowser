/** The look at codex's sign-in before a turn: one call at a time, never forced, and no turn held by it. The program is a made-up script; the look is a stand-in. */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { CODEX_FLAGS } from "../src/programs/codex.ts";
import { NO_RENEWAL } from "../src/programs/codex-box.ts";
import { ProgramService } from "../src/programs/service.ts";
import { Store } from "../src/store/index.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "codex-look-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A service whose codex notes each start and answers, with a look the test ends when it likes. */
const made = (name: string, options: { lookWaitMs?: number } = {}) => {
  const home = join(root, `${name}-home`);
  mkdirSync(join(home, ".codex"), { recursive: true });
  const starts = join(root, `${name}.starts`);
  const binary = join(root, `${name}-codex`);
  writeFileSync(binary, `#!${process.execPath}\nrequire("node:fs").appendFileSync(${JSON.stringify(starts)}, "1");
console.log(JSON.stringify({ type: "item.completed", item: { id: "i", type: "agent_message", text: "yes" } }));
console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } }));\n`);
  chmodSync(binary, 0o755);
  const config = parseConfig(`version: 1\nnode: desk\nprograms:\n  enabled: true\n  surfaces: { codex: { enabled: true, binary: ${binary} } }\n`).programs;
  const looks: { force: boolean; end: (answered: boolean) => void }[] = [];
  const events: string[] = [];
  let clock = Date.now();
  const service = new ProgramService({
    config: () => config, store: new Store(":memory:"), root: join(root, `${name}-work`), env: () => ({ PATH: process.env["PATH"], HOME: home }), home,
    record: (e) => e.type === "program.sign_in" && events.push(e.msg),
    switches: async (_surface, held) => (held ? CODEX_FLAGS : null),
    renew: (_surface, _binary, _env, { force }) => new Promise<boolean>((end) => looks.push({ force, end })),
    now: () => clock,
    ...options,
  });
  const turn = (id: string, cancelled?: () => boolean) =>
    service.turn({ requestId: `${name}-${id}`, surface: "codex", tools: ["web search"], permission: "read-only", input: [{ role: "user", content: "x" }], files: [], deadlineMs: clock + 60_000, ...(cancelled ? { cancelled } : {}) });
  const started = () => (existsSync(starts) ? readFileSync(starts, "utf8").length : 0);
  const asked = async (n: number) => {
    while (looks.length < n) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 50));
  };
  return { service, turn, started, looks, asked, events, later: (ms: number) => (clock += ms) };
};

describe("the look at codex's sign-in before a turn", () => {
  it("is one for turns that start side by side, unforced, and they start after it; a later start has its own", async () => {
    const at = made("side", { lookWaitMs: 60_000 });
    const both = [at.turn("a"), at.turn("b")];
    await at.asked(1);
    expect({ looks: at.looks.map((l) => l.force), started: at.started() }).toEqual({ looks: [false], started: 0 });
    at.looks[0]!.end(true);
    for (const result of await Promise.all(both)) expect(result).toMatchObject({ ok: true, text: "yes" });
    // At once, with no time gone by: a sign-in can have come to the program's five minutes since.
    const after = at.turn("c");
    await at.asked(2);
    expect(at.started()).toBe(2);
    at.looks[1]!.end(true);
    expect(await after).toMatchObject({ ok: true });
    expect(at.events).toEqual([]);
    await at.service.close();
  });

  it("that hangs holds no turn past its wait, is left to finish, and isn't started twice", async () => {
    const at = made("hangs", { lookWaitMs: 100 });
    expect(await at.turn("a")).toMatchObject({ ok: true });
    expect(await at.turn("b")).toMatchObject({ ok: true });
    expect({ looks: at.looks.length, started: at.started() }).toEqual({ looks: 1, started: 2 });
    at.looks[0]!.end(true);
    await at.service.close();
  });

  it("that fails lets the turn run as it would have, says so once, and isn't tried again for five minutes", async () => {
    const at = made("fails");
    const first = at.turn("a");
    await at.asked(1);
    at.looks[0]!.end(false);
    expect(await first).toMatchObject({ ok: true });
    at.later(4 * 60_000);
    expect(await at.turn("b")).toMatchObject({ ok: true });
    expect(at.looks).toHaveLength(1);
    expect(at.events).toEqual(["codex: its sign-in could not be looked at before a turn; turns start as they are"]);
    at.later(60_001);
    const third = at.turn("c");
    await at.asked(2);
    at.looks[1]!.end(true);
    expect(await third).toMatchObject({ ok: true });
    await at.service.close();
  });

  it("is the one a read of the plan's limits waits for too", async () => {
    const at = made("limits", { lookWaitMs: 60_000 });
    let read = false;
    const reading = at.service.lookAtSignIn("codex").then(() => (read = true));
    const turn = at.turn("a");
    await at.asked(1);
    expect({ looks: at.looks.length, read, started: at.started() }).toEqual({ looks: 1, read: false, started: 0 });
    at.looks[0]!.end(true);
    await reading;
    expect(await turn).toMatchObject({ ok: true });
    await at.service.close();
  });

  it("starts nothing for a caller who left while it ran", async () => {
    const at = made("left", { lookWaitMs: 60_000 });
    let gone = false;
    const turn = at.turn("a", () => gone);
    await at.asked(1);
    gone = true;
    at.looks[0]!.end(true);
    expect(await turn).toMatchObject({ ok: false, detail: "the request was cancelled" });
    expect(at.started()).toBe(0);
    await at.service.close();
  });
});

/** A service whose codex, in a box that boxes nothing, always says it wanted a renewal; the looks are ended by the test, or never. */
const boxed = (name: string) => {
  const home = join(root, `${name}-home`);
  mkdirSync(join(home, ".codex"), { recursive: true });
  const starts = join(root, `${name}.starts`);
  const binary = join(root, `${name}-codex`);
  writeFileSync(binary, `#!${process.execPath}\nrequire("node:fs").appendFileSync(${JSON.stringify(starts)}, "1");
const said = "unexpected status 401 Unauthorized: your access token could not be refreshed (" + ${JSON.stringify(NO_RENEWAL)} + ")";
console.log(JSON.stringify({ type: "error", message: said }));
console.log(JSON.stringify({ type: "turn.failed", error: { message: said } }));
process.exitCode = 1;\n`);
  chmodSync(binary, 0o755);
  const config = parseConfig(`version: 1\nnode: desk\nprograms:\n  enabled: true\n  surfaces: { codex: { enabled: true, binary: ${binary} } }\n`).programs;
  const looks: { force: boolean; end: (answered: boolean) => void }[] = [];
  const service = new ProgramService({
    config: () => config, store: new Store(":memory:"), root: join(root, `${name}-work`), env: () => ({ PATH: process.env["PATH"], HOME: home }), home,
    record: () => {},
    switches: async (_surface, held) => (held ? CODEX_FLAGS : null),
    box: () => ({ command: binary, prefix: [], env: { HOME: home, CODEX_HOME: home, TMPDIR: root, CODEX_REFRESH_TOKEN_URL_OVERRIDE: NO_RENEWAL }, unrenewed: NO_RENEWAL }),
    renew: (_surface, _binary, _env, { force }) => new Promise<boolean>((end) => looks.push({ force, end })),
    renewWaitMs: 10,
  });
  const ask = (forMs: number, cancelled?: () => boolean) =>
    service.turn({ requestId: name, surface: "codex", tools: ["web search"], permission: "read-only", webOnly: {}, input: [{ role: "user", content: "x" }], files: [], deadlineMs: Date.now() + forMs, ...(cancelled ? { cancelled } : {}) });
  const started = () => (existsSync(starts) ? readFileSync(starts, "utf8").length : 0);
  const asked = async (n: number) => {
    while (looks.length < n) await new Promise((r) => setTimeout(r, 5));
  };
  const settled = () => new Promise((r) => setTimeout(r, 300));
  return { service, ask, started, looks, asked, settled };
};

describe("a boxed question and the look at the sign-in after it", () => {
  it("comes back by its deadline while the look goes on, and nothing starts when the look ends", async () => {
    const at = boxed("late");
    // Not `auth_required`, which its own words would make it: nothing says yet that the person must sign in.
    expect(await at.ask(1_500)).toMatchObject({ ok: false, error: "unavailable", detail: "codex's sign-in ran out and wasn't renewed in time" });
    expect({ looks: at.looks.map((l) => l.force), started: at.started() }).toEqual({ looks: [false], started: 1 });
    at.looks[0]!.end(true);
    await at.settled();
    expect(at.started()).toBe(1);
    await at.service.close();
  }, 10_000);

  it("comes back once its caller has left, and nothing starts for them", async () => {
    const at = boxed("gone");
    let gone = false;
    const answer = at.ask(60_000, () => gone);
    await at.asked(1);
    gone = true;
    expect(await answer).toMatchObject({ ok: false });
    at.looks[0]!.end(true);
    await at.settled();
    expect(at.started()).toBe(1);
    await at.service.close();
  }, 10_000);

  it("waits no longer for a forced renewal either", async () => {
    const at = boxed("forced");
    const answer = at.ask(2_500);
    await at.asked(1);
    at.looks[0]!.end(true);
    expect(await answer).toMatchObject({ ok: false, error: "unavailable" });
    expect({ looks: at.looks.map((l) => l.force), started: at.started() }).toEqual({ looks: [false, true], started: 2 });
    at.looks[1]!.end(true);
    await at.settled();
    expect(at.started()).toBe(2);
    await at.service.close();
  }, 10_000);

  it("starts no program for a caller who left before it could", async () => {
    const at = boxed("never");
    expect(await at.ask(60_000, () => true)).toMatchObject({ ok: false, detail: "the request was cancelled" });
    expect({ looks: at.looks.length, started: at.started() }).toEqual({ looks: 0, started: 0 });
    await at.service.close();
  }, 10_000);
});
