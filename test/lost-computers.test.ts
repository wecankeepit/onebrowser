/** Card LC: "A computer is lost": which keys each other computer had, by name, from the heartbeats read anyway. Every name and figure is made up. */
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ONE_ACCOUNT } from "./helpers/own-page.ts";
import { registerNodeKeysRoutes } from "../src/api/node-keys.ts";
import { Presses } from "../src/api/press.ts";
import { LostComputers, SEEN_KEPT_MS, type LostDeps } from "../src/node-keys/lost.ts";
import type { NodeKeys } from "../src/node-keys/service.ts";
import { LOST_ELSE, lostCount, lostKeyWords, lostWords, type LostComputer } from "../src/ui/keys-view.js";

const START = Date.parse("2026-12-22T14:00:00Z");
let dir: string;
let file: string;
let clock: number;
/** What the cloud holds, by node; a node in `down` can't be read. */
let beats: Record<string, Record<string, unknown>>;
let down: boolean;
let reads: number;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lost-"));
  file = join(dir, "lost-computers.json");
  clock = START;
  beats = {};
  down = false;
  reads = 0;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const make = (change: Partial<LostDeps> = {}): LostComputers =>
  new LostComputers({
    file,
    self: () => "laptop",
    peers: () => ["mini"],
    heartbeat: async (node) => {
      reads++;
      if (down) throw new Error("no answer");
      return beats[node] ?? null;
    },
    names: () => [{ name: "MADEUP_PASSWORD", kind: "value", usedBy: ["madeup-news"], need: "needed" }],
    accounts: () => [{ id: "openrouter-1a2b3c4d", provider: "openrouter", label: "Work" }],
    now: () => clock,
    ...change,
  });
const beat = (holds: (string | { name: string; sent: number })[], more: Record<string, unknown> = {}): Record<string, unknown> => ({
  lastSeen: new Date(clock).toISOString(),
  nodeKeys: { asks: ["MADEUP_MISSING"], holds: holds.map((row) => (typeof row === "string" ? { name: row, at: null, sent: null } : { name: row.name, at: null, sent: new Date(row.sent).toISOString() })), refused: [], confirmed: [] },
  ...more,
});
const only = async (lost: LostComputers): Promise<LostComputer> => (await lost.view()).computers[0]!;
const names = (computer: LostComputer) => computer.keys.map((key) => key.name).sort();

describe("which keys a computer had", () => {
  it("lists them by name with the provider's own page where the catalog has one, and the name alone where not", async () => {
    beats["mini"] = beat(["MADEUP_PASSWORD", "GEMINI_API_KEY", "payg.openrouter-1a2b3c4d", "payg.deepseek-99aa88bb", "ONEBROWSER_BOX_TEST"]);
    const computer = await only(make());
    expect(computer).toMatchObject({ node: "mini", speaks: true, fresh: true, named: true });
    const by = new Map(computer.keys.map((key) => [key.name, key]));
    expect([...by.keys()].sort()).toEqual(["GEMINI_API_KEY", "MADEUP_PASSWORD", "payg.deepseek-99aa88bb", "payg.openrouter-1a2b3c4d"]);
    expect(by.get("MADEUP_PASSWORD")).toMatchObject({ provider: null, keysUrl: null, usedBy: ["madeup-news"], until: null, replacedAt: null });
    expect(by.get("GEMINI_API_KEY")!.keysUrl).toMatch(/^https:\/\/aistudio\.google\.com\//);
    expect(by.get("payg.openrouter-1a2b3c4d")).toMatchObject({ label: "Work", provider: "OpenRouter", keysUrl: "https://openrouter.ai/keys" });
    // An account this computer doesn't have: its provider by the id, and no label.
    expect(by.get("payg.deepseek-99aa88bb")).toMatchObject({ label: null, provider: "DeepSeek" });
  });

  it("still knows them when the paired service doesn't answer, after a restart, and when the config no longer names the computer", async () => {
    make().saw("mini", beat(["MADEUP_PASSWORD"]));
    down = true;
    clock += 3 * 86_400_000;
    const after = await only(make());
    expect(after).toMatchObject({ fresh: false, named: true, lastSeen: new Date(START).toISOString() });
    expect(names(after)).toEqual(["MADEUP_PASSWORD"]);
    expect(await only(make({ peers: () => [] }))).toMatchObject({ node: "mini", named: false });
  });

  it("never drops a name the computer once had, and says until when it listed it", async () => {
    const lost = make();
    lost.saw("mini", beat(["MADEUP_A", "MADEUP_B"]));
    clock += 60_000;
    lost.saw("mini", beat(["MADEUP_A"]));
    beats["mini"] = beat(["MADEUP_A"]);
    for (const one of [lost, make()]) {
      const by = new Map((await only(one)).keys.map((key) => [key.name, key.until]));
      expect(Object.fromEntries(by)).toEqual({ MADEUP_A: null, MADEUP_B: new Date(START).toISOString() });
    }
  });

  it("takes nothing from a daemon that hasn't looked at its keys yet, from an older heartbeat, or from itself", async () => {
    const lost = make();
    lost.saw("mini", beat(["MADEUP_A"]));
    const old = beat(["MADEUP_OLD"], { lastSeen: new Date(clock - 60_000).toISOString() });
    clock += 60_000;
    lost.saw("mini", { lastSeen: new Date(clock).toISOString(), nodeKeys: { asks: [], holds: [], refused: [], confirmed: [] } });
    lost.saw("mini", { lastSeen: new Date(clock).toISOString() });
    lost.saw("mini", old);
    lost.saw("laptop", beat(["MADEUP_MINE"]));
    lost.saw("mini", null);
    down = true;
    const { computers } = await lost.view();
    expect(computers.map((computer) => computer.node)).toEqual(["mini"]);
    expect(computers[0]!.keys).toMatchObject([{ name: "MADEUP_A", until: null }]);
  });

  it("keeps names and times only, for this user alone, and writes a time by itself at most once an hour", async () => {
    const lost = make();
    lost.saw("mini", beat(["MADEUP_A"], { nodeKeys: { asks: [], holds: [{ name: "MADEUP_A", value: "MADEUP-VALUE-1" }, { name: "not a name!" }], refused: [], confirmed: [] }, dashboardUrl: "https://madeup.example/" }));
    const text = readFileSync(file, "utf8");
    expect(text).not.toMatch(/MADEUP-VALUE|madeup\.example|not a name/);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    clock += 60_000;
    lost.saw("mini", beat(["MADEUP_A"]));
    expect(readFileSync(file, "utf8")).toBe(text);
    clock = START + SEEN_KEPT_MS;
    lost.saw("mini", beat(["MADEUP_A"]));
    expect(readFileSync(file, "utf8")).not.toBe(text);
  });

  it("reads one heartbeat a computer for a look at the page, and none by itself", async () => {
    beats["mini"] = beat(["MADEUP_A"]);
    const lost = make();
    lost.saw("mini", beats["mini"]!);
    expect(reads).toBe(0);
    await lost.view();
    expect(reads).toBe(1);
  });

  it("never throws into the reader where the file can't be written, and writes nothing over one it can't read", async () => {
    writeFileSync(join(dir, "in-the-way"), "");
    const blocked = make({ file: join(dir, "in-the-way", "lost.json") });
    expect(() => blocked.saw("mini", beat(["MADEUP_A"]))).not.toThrow();
    writeFileSync(file, "{ half");
    const lost = make();
    expect(lost.unreadable).toBe(true);
    lost.saw("mini", beat(["MADEUP_A"]));
    beats["mini"] = beat(["MADEUP_A"]);
    expect(names(await only(lost))).toEqual(["MADEUP_A"]);
    expect(readFileSync(file, "utf8")).toBe("{ half");
  });
});

describe("the tick", () => {
  it("is a note with its time, kept over a restart, and can be taken back", async () => {
    const lost = make();
    lost.saw("mini", beat(["MADEUP_A", "MADEUP_B"]));
    clock += 5_000;
    expect(lost.note("mini", "MADEUP_A", true)).toBe(true);
    down = true;
    const at = async (one: LostComputers) => Object.fromEntries((await only(one)).keys.map((key) => [key.name, key.replacedAt]));
    expect(await at(make())).toEqual({ MADEUP_A: new Date(clock).toISOString(), MADEUP_B: null });
    const again = make();
    again.note("mini", "MADEUP_A", false);
    expect(await at(make())).toEqual({ MADEUP_A: null, MADEUP_B: null });
    expect(lost.note("mini", "MADEUP_NEVER", true)).toBe(false);
    expect(lost.note("elsewhere", "MADEUP_A", true)).toBe(false);
    expect(lost.note("mini", "constructor", true)).toBe(false);
  });

  it("no longer stands for a key sent to that computer after it", async () => {
    const lost = make();
    lost.saw("mini", beat([{ name: "MADEUP_A", sent: START - 1000 }]));
    lost.note("mini", "MADEUP_A", true);
    clock += 60_000;
    beats["mini"] = beat([{ name: "MADEUP_A", sent: START - 1000 }]);
    expect((await only(lost)).keys[0]!.replacedAt).not.toBeNull();
    clock += 60_000;
    beats["mini"] = beat([{ name: "MADEUP_A", sent: clock - 1000 }]);
    expect((await only(lost)).keys[0]!.replacedAt).toBeNull();
  });

  it("is the owner's own press on this computer's page: the token isn't enough", async () => {
    const lost = make();
    beats["mini"] = beat(["MADEUP_A"]);
    const app = Fastify();
    let him = false;
    const window = { able: async () => false, ask: () => Promise.reject(new Error("no window in this test")) };
    registerNodeKeysRoutes(app, {} as NodeKeys, new Presses({ token: "MADEUP-token", owner: async () => him, farEnd: ONE_ACCOUNT, window }), lost);
    const headers = { host: "127.0.0.1:7700", origin: "http://127.0.0.1:7700" };
    const press = (payload: object, node = "mini", from = headers) => app.inject({ method: "POST", url: `/api/node-keys/lost/${node}/replaced`, headers: from, payload });
    const look = async () => (await app.inject({ method: "GET", url: "/api/node-keys/lost", headers })).json();
    expect(await look()).toMatchObject({ self: "laptop", unreadable: false, computers: [{ node: "mini", keys: [{ name: "MADEUP_A", replacedAt: null }] }], you: { mayPress: false } });
    expect((await press({ name: "MADEUP_A", replaced: true })).statusCode).toBe(403);
    him = true;
    expect((await press({ name: "MADEUP_A", replaced: true }, "mini", { ...headers, origin: "https://elsewhere.example" })).statusCode).toBe(403);
    expect((await look()).computers[0].keys[0].replacedAt).toBeNull();
    expect((await press({ name: "MADEUP_A", replaced: true })).json()).toEqual({ replaced: true });
    expect((await look()).computers[0].keys[0].replacedAt).toBe(new Date(clock).toISOString());
    expect((await press({ name: "MADEUP_A" })).statusCode).toBe(400);
    expect((await press({ name: "MADEUP_NEVER", replaced: true })).statusCode).toBe(404);
    expect((await press({ name: "MADEUP_A", replaced: true }, "elsewhere")).statusCode).toBe(404);
    await app.close();
    expect(existsSync(file)).toBe(true);
  });
});

describe("the page's words", () => {
  const now = new Date(2026, 11, 26, 15, 0).getTime();
  const at = (day: number, hour = 9) => new Date(2026, 11, day, hour, 5).toISOString();
  const computer = (change: Partial<LostComputer> = {}): LostComputer => ({ node: "mini", lastSeen: at(22), speaks: true, fresh: true, named: true, keys: [key()], ...change });
  const key = (change = {}) => ({ name: "MADEUP_A", label: null, provider: null, keysUrl: null, usedBy: [], until: null, replacedAt: null, ...change });

  it("say how old the list is and what may be missing", () => {
    expect(lostWords(computer(), now)).toBe("mini has not been heard from since Tuesday. This is what it had then. A key typed or saved on mini alone may be missing here.");
    expect(lostWords(computer({ lastSeen: at(3) }), now)).toContain("since 3 December.");
    expect(lostWords(computer({ lastSeen: at(26) }), now)).toContain("since 09:05 today.");
    expect(lostWords(computer({ lastSeen: new Date(now - 30_000).toISOString() }), now)).toMatch(/^This is what mini has now\./);
    // Heard from a moment ago by what is remembered, but not readable now.
    expect(lostWords(computer({ lastSeen: new Date(now - 30_000).toISOString(), fresh: false }), now)).toContain("had then");
    expect(lostWords(computer({ keys: [] }), now)).toContain("It listed no keys.");
    expect(lostWords(computer({ named: false }), now)).toMatch(/^mini is no longer one of the computers/);
    expect(lostWords(computer({ speaks: false, keys: [] }), now)).toContain("It may still have some.");
    expect(lostWords(computer({ speaks: false, lastSeen: null, keys: [] }), now)).toContain("has not heard from mini yet");
  });

  it("name each key, what uses it and where it's replaced", () => {
    expect(lostKeyWords(key({ usedBy: ["madeup-news"] }), now)).toEqual({ name: "MADEUP_A", plain: false, about: "used by: madeup-news", link: null });
    expect(lostKeyWords(key({ name: "payg.openrouter-1a2b3c4d", label: "Work", provider: "OpenRouter", keysUrl: "https://openrouter.ai/keys", replacedAt: at(25) }), now)).toEqual({ name: "Work", plain: true, about: "replaced yesterday; from OpenRouter", link: "Replace it at OpenRouter" });
    expect(lostKeyWords(key({ name: "payg.madeup-1" }), now).name).toBe("A payment key this computer no longer has");
    expect(lostKeyWords(key({ until: at(3) }), now).about).toBe("last listed there 3 December");
    expect(lostCount(computer({ keys: [key(), key({ replacedAt: at(25) })] }))).toBe("mini: 2 keys, 1 replaced");
    expect(lostCount(computer())).toBe("mini: 1 key");
    expect(LOST_ELSE.join(" ")).toMatch(/Websites.*Programs.*Tailscale.*Repositories/s);
  });

  it("open nothing by themselves, and only a press opens a provider's page, in a tab that isn't told where it came from", () => {
    const page = readFileSync(new URL("../src/ui/keys.js", import.meta.url), "utf8");
    expect(page).toContain('target: "_blank", rel: "noopener noreferrer"');
    expect(page).not.toMatch(/window\.open|location\s*=|location\.(href|assign|replace)/);
  });
});
