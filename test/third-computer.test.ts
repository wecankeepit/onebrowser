/**
 * Card lw-third-computer: the question before the first pairing code, and what the answer does to `only_computer: true`, which every first settings file carries.
 * A stand-in for the bridge and a settings file in a temporary folder; no service is called and no program started.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerBridgeRoutes, type OnlyComputer } from "../src/api/bridge.ts";
import { firstConfigText } from "../src/config/first.ts";
import { withAnotherComputer, writeAnotherComputer } from "../src/config/set-owner.ts";
import { ConfigStore } from "../src/config/store.ts";
import { parseConfig } from "../src/config/load.ts";
import { doesUnshared } from "../src/holds/mini.ts";
import type { Bridge } from "../src/seats/bridge/index.ts";
import { onlyComputerWords } from "../src/systemd/guard.ts";

let dir: string;
let file: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "third-")); file = join(dir, "profiles.yaml"); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function app(state: string, only?: OnlyComputer) {
  const pair = vi.fn(async () => ({ code: "QXRT-7KMW", expiresAt: "2026-12-26T18:00:00.000Z" }));
  const made = Fastify();
  let here = true;
  registerBridgeRoutes(made, { status: () => ({ configured: true, state }), pair } as unknown as Bridge, async () => here, only);
  const post = async (payload?: unknown, type = "application/json") => {
    const answer = await made.inject({ method: "POST", url: "/api/seats/bridge/pair", ...(payload === undefined ? {} : { headers: { "content-type": type }, payload: typeof payload === "string" ? payload : JSON.stringify(payload) }) });
    return { status: answer.statusCode, body: answer.json() as Record<string, unknown> };
  };
  return { pair, post, elsewhere: () => void (here = false) };
}
async function settings(text = firstConfigText("desk")) {
  writeFileSync(file, text, { mode: 0o600 });
  const store = new ConfigStore(file);
  await store.load();
  const only: OnlyComputer = { counts: () => store.current.config.only_computer === true, another: () => writeAnotherComputer(store) };
  return { store, only };
}

describe("the first pairing code on a computer that takes itself for the only one", () => {
  it("isn't given without an answer, whatever else is sent, and nothing is written", async () => {
    const { only } = await settings();
    const { post, pair } = await app("unpaired", only);
    for (const body of [undefined, {}, { another: "yes" }, { another: null }, []]) expect(await post(body)).toMatchObject({ status: 409, body: { error: "another_computer" } });
    expect(pair).not.toHaveBeenCalled();
    expect(readFileSync(file, "utf8")).toBe(firstConfigText("desk"));
  });

  it("no: the code, and it goes on as the only one", async () => {
    const { store, only } = await settings();
    const { post } = await app("unpaired", only);
    expect(await post({ another: false })).toMatchObject({ status: 200, body: { code: "QXRT-7KMW" } });
    expect(doesUnshared(store.current.config)).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(firstConfigText("desk"));
  });

  it("yes: the line is false at once and in the file, before the code, and only the value changed", async () => {
    const { store, only } = await settings();
    const { post, pair } = await app("unpaired", only);
    pair.mockImplementation(async () => {
      expect(doesUnshared(store.current.config)).toBe(false);
      return { code: "QXRT-7KMW", expiresAt: "2026-12-26T18:00:00.000Z" };
    });
    expect((await post({ another: true })).status).toBe(200);
    expect(readFileSync(file, "utf8")).toBe(firstConfigText("desk").replace("only_computer: true", "only_computer: false"));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(existsSync(`${file}.new`)).toBe(false);
    // Answered: not asked again, and not told to put the line back.
    expect((await post()).status).toBe(200);
    expect(onlyComputerWords(store.current.config)).toBeNull();
  });

  it("no code where the settings can't be changed, and no word of what is in them", async () => {
    const { only } = await settings();
    const { post, pair } = await app("unpaired", { ...only, another: async () => { throw new Error("SECRET line 3"); } });
    const answer = await post({ another: true });
    expect(answer).toMatchObject({ status: 500, body: { error: "settings" } });
    expect(JSON.stringify(answer.body)).not.toContain("SECRET");
    const untaken = await app("unpaired", { counts: () => true, another: async () => undefined });
    expect((await untaken.post({ another: true })).status).toBe(500);
    expect(pair).not.toHaveBeenCalled();
    expect(untaken.pair).not.toHaveBeenCalled();
  });

  it("isn't asked where the line doesn't count, nor of a computer that is paired already", async () => {
    const { only } = await settings("version: 1\nnode: desk\nonly_computer: true\nholds: { enabled: true, identities: [anon], peers: { mini: [anon] } }\n");
    expect((await (await app("unpaired", only)).post()).status).toBe(200);
    expect((await (await app("unpaired")).post()).status).toBe(200);
    expect((await (await app("paired", (await settings()).only)).post()).status).toBe(200);
  });

  it("asks and writes nothing for somebody who isn't at the computer", async () => {
    const { only } = await settings();
    const { post, elsewhere } = await app("unpaired", only);
    elsewhere();
    expect((await post({ another: true })).status).toBe(403);
    expect(readFileSync(file, "utf8")).toBe(firstConfigText("desk"));
  });
});

describe("the line in the settings", () => {
  it("is changed where it stands, and added where it is missing", () => {
    expect(withAnotherComputer("version: 1\n# mine\nonly_computer:   true   # why\nnode: desk\n")).toBe("version: 1\n# mine\nonly_computer:   false   # why\nnode: desk\n");
    expect(parseConfig(withAnotherComputer("version: 1\nnode: desk\n")).raw.only_computer).toBe(false);
    expect(() => withAnotherComputer("a: [\n")).toThrow(/can't be read/);
  });
});
