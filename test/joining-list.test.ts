/** The pieces under joining: the list and its turns (src/joining/list.ts), names, the file, and what Tailscale says of a device. */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { joinFile } from "../src/joining/file.ts";
import { alone, begun, COMPUTERS_MAX, letIn, lookedThrough, newList, remembers, shows, stands, strike, takeAway, versionOf, writeTurns, type List } from "../src/joining/list.ts";
import { freeName, readName } from "../src/joining/names.ts";
import { Devices, devicesOf } from "../src/tailscale/devices.ts";

const who = (name: string) => ({ key: `key of ${name}`, name, device: null, at: "2026-12-30T00:00:00.000Z", slot: `slot of ${name}` });
const made = (): List => newList(who("Desk"), { has: { codex: 2 }, wants: { codex: 2 }, hand: [] });
const change = (id: string, n: number, has: number, more: object = {}) => ({ id, n, lost: 0, strike: null, mine: { place: id, no: 1, at: n, has: { codex: has }, wants: { codex: 2 }, hand: [] }, ...more });

describe("the list", () => {
  it("begins with all that its first computer holds, and gives each joining a place of its own", () => {
    const list = made();
    expect(list.turns.rows[list.me]).toMatchObject({ has: { codex: 2 }, at: 1 });
    const first = letIn(list, who("Laptop"));
    const again = letIn(list, who("Laptop"));
    expect(again.place).not.toBe(first.place);
    expect([list.members.map(({ name }) => name), list.gone.map(({ place }) => place)]).toEqual([["Desk", "Laptop"], [first.place]]);
    for (let i = list.members.length; i < COMPUTERS_MAX; i++) letIn(list, who(`c${i}`));
    expect(() => letIn(list, who("one more"))).toThrow("full");
    expect(takeAway(list, list.me)).toBe(false);
  });

  it("takes only a computer's own row, on the version it read, with the count going up", () => {
    const list = made();
    const { place } = letIn(list, who("Laptop"));
    const at = versionOf(list);
    expect(writeTurns(list, place, at, change(list.me, 2, 0))).toBe("wrong");
    expect(writeTurns(list, place, at, change(place, 2, 0, { strike: list.me }))).toBe("wrong");
    expect(writeTurns(list, place, at, change(place, 2, 0, { lost: 2 }))).toBe("wrong");
    expect(writeTurns(list, place, at, { ...change(place, 2, 0), mine: { ...change(place, 2, 0).mine, at: 9 } })).toBe("wrong");
    expect(writeTurns(list, place, at, change(place, 1, 0))).toBe("first");
    expect(writeTurns(list, place, at, change(place, 2, 0))).toBe("written");
    expect(writeTurns(list, place, at, change(place, 3, 0))).toBe("first");
    // Nothing but what a row is made of is kept.
    expect(writeTurns(list, place, versionOf(list), { ...change(place, 3, 1), mine: { ...change(place, 3, 1).mine, more: "x" } })).toBe("written");
    expect(JSON.stringify(list)).not.toContain("more");
    takeAway(list, place);
    expect(writeTurns(list, place, versionOf(list), change(place, 4, 0))).toBe("wrong");
  });

  it("counts the turns of one that is gone until it is struck out, and only such a one can be", () => {
    const list = made();
    const { place } = letIn(list, who("Laptop"));
    writeTurns(list, place, versionOf(list), change(place, 2, 1));
    expect(strike(list, place)).toBe(false);
    takeAway(list, place);
    expect([list.turns.rows[place], alone(list)]).toMatchObject([{ gone: true, has: { codex: 1 } }, false]);
    expect(strike(list, place)).toBe(true);
    expect(alone(list)).toBe(true);
  });

  it("tells an older copy of itself by its marks, also once it has counted on past what was seen", () => {
    const list = made();
    letIn(list, who("Laptop"));
    const copy = structuredClone(list);
    begun(list);
    letIn(list, who("Old"));
    const seen = stands(list);
    expect([remembers(list, stands(copy)), remembers(list, seen)]).toEqual([true, true]);
    begun(copy);
    for (let i = 0; i < 5; i++) letIn(copy, who(`c${i}`));
    expect(remembers(copy, seen)).toBe(false);
    const { place } = copy.members[1]!;
    expect(["m of the third", place, place].map((about) => shows(copy, about, seen))).toEqual(["old", "note", "fine"]);
    expect(writeTurns(copy, place, versionOf(copy), change(place, 9, 1))).toBe("first");
    lookedThrough(copy);
    // Asked again, as after a lost answer, it is still no question; with what it hears then, it is over.
    expect([copy.old, ...["m of the third", place, place].map((about) => shows(copy, about, seen)), shows(copy, place, stands(copy)), shows(copy, place, seen)]).toEqual([false, "fine", "fine", "fine", "note", "old"]);
    lookedThrough(copy);
    expect(writeTurns(copy, place, versionOf(copy), change(place, 9, 1))).toBe("written");
  });
});

describe("a name", () => {
  it("is one of one alphabet, without anything that can't be seen", () => {
    expect(readName("  Anna's Laptop 2 ")).toBe("Anna's Laptop 2");
    for (const bad of ["", " ", "a\u202eb", "Lapt\u043ep", "<b>", "x".repeat(200), 5, null]) expect(readName(bad), String(bad)).toBeNull();
    const taken = ["Laptop", "laptop 2"];
    expect(taken).not.toContain(freeName("LAPTOP", taken));
    expect(freeName("Study", taken)).toBe("Study");
  });
});

describe("the file", () => {
  it("is the owner's alone, comes back as it was saved, and is not taken for none where it can't be read", () => {
    const dir = mkdtempSync(join(tmpdir(), "ob-joined-"));
    try {
      const path = join(dir, "data", "joined.json");
      const file = joinFile(path);
      expect(file.load()).toBeNull();
      file.save({ v: 1 });
      file.save({ v: 2 });
      expect([file.load(), readdirSync(join(dir, "data"))]).toEqual([{ v: 2 }, ["joined.json"]]);
      if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
      writeFileSync(path, '{"v":');
      expect(() => file.load()).toThrow();
      expect(readFileSync(path, "utf8")).toBe('{"v":');
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});

describe("what Tailscale says of a device", () => {
  const status = { BackendState: "Running", Self: { ID: "n1", DNSName: "desk.made-up.ts.net.", UserID: 1, TailscaleIPs: ["100.64.0.1"] }, Peer: { a: { ID: "n2", DNSName: "Laptop.made-up.ts.net.", UserID: 1, Online: true, TailscaleIPs: ["100.64.0.2"] }, b: { ID: "n3", DNSName: "evil.example.com.", UserID: 1 }, c: { ID: "n4", UserID: 2, DNSName: "x.made-up.ts.net." }, d: { ID: "n5", UserID: 1, ShareeNode: true } } };
  it("names the person's own ones, and no address that isn't on their tailnet", () => {
    expect(devicesOf(status).map(({ id, host, own, on, self }) => [id, host, own, on, self])).toEqual([["n1", "desk.made-up.ts.net", true, true, true], ["n2", "laptop.made-up.ts.net", true, true, false], ["n3", "", true, false, false], ["n4", "x.made-up.ts.net", false, false, false], ["n5", "", false, false, false]]);
    expect([devicesOf(null), devicesOf({ ...status, BackendState: "Stopped" })]).toEqual([[], []]);
  });

  it("is read once for requests that come together, and only with the one command that changes nothing", async () => {
    const asked: (readonly string[])[] = [];
    let ms = 0;
    const devices = new Devices({ steady: () => ms, run: () => async (args: readonly string[]) => (asked.push(args), { ok: true, stdout: JSON.stringify(status), stderr: "", code: 0 }) as never });
    expect((await Promise.all([devices.at("100.64.0.2"), devices.at("::ffff:100.64.0.2"), devices.self()])).map((one) => one?.id)).toEqual(["n2", "n2", "n1"]);
    expect(asked).toEqual([["status", "--json"]]);
    ms = 5_000;
    expect(await devices.at("100.64.0.9")).toBeNull();
    expect(asked).toHaveLength(2);
    expect(await new Devices({ run: () => null }).all()).toEqual([]);
  });
});
