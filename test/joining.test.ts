/** Computers that join each other, are taken away and leave (docs/joining-ceremony.md): the real `Joining` and `TurnShares` on a made-up tailnet. No program is started. */
import { beforeEach, describe, expect, it } from "vitest";
import { JoinError, WRONG_WAIT_MS } from "../src/joining/joining.ts";
import { GONE_COUNTS_MS } from "../src/joining/list.ts";
import { KeyStoreError } from "../src/payments/key-store.ts";
import { Computer, Net } from "./helpers/joining-net.ts";

let net: Net;
let desk: Computer;
let lap: Computer;
beforeEach(async () => {
  net = new Net();
  desk = await net.add("Desk");
  lap = await net.add("Laptop");
});
const why = (work: () => unknown): Promise<string> =>
  Promise.resolve()
    .then(work)
    .then(
      () => "nothing",
      (error) => (error instanceof JoinError ? error.why : String(error)),
    );
const names = (computer: Computer): string[] => (computer.joining.view()["computers"] as { name: string }[]).map(({ name }) => name);
const idOf = (keeper: Computer, name: string): string => (keeper.joining.view()["computers"] as { name: string; id: string }[]).find((one) => one.name === name)!.id;
const minutes = (n: number): Promise<void> => net.pass(n * 2, 30_000);

describe("one code, two words, one yes", () => {
  it("lets the new computer in and divides the turns, never more than before in all", async () => {
    expect([desk.may, lap.may]).toEqual([2, 2]);
    const { mine, theirs } = await lap.showsCodeTo(desk);
    expect(mine).toMatch(/^[a-z]+ [a-z]+$/i);
    expect(theirs).toBe(mine);
    // Until the yes there, nothing has changed on either.
    expect([desk.disk === null || desk.is === "single", lap.is, desk.may]).toEqual([true, "single", 2]);
    await lap.joining.answerWords(true);
    expect([desk.is, lap.is]).toEqual(["keeper", "in"]);
    expect([desk.may, lap.may]).toEqual([2, 0]);
    for (let i = 0; i < 30; i++) {
      await net.pass(1, 30_000);
      expect(desk.may + lap.may).toBeLessThanOrEqual(2);
    }
    expect([desk.may, lap.may]).toEqual([1, 1]);
    expect([names(desk), names(lap)]).toEqual([["Desk", "Laptop"], ["Desk", "Laptop"]]);
    expect(desk.joining.coming()).toMatchObject({ phase: "over", why: "joined" });
  });

  it("changes nothing after a no, on either", async () => {
    await lap.showsCodeTo(desk);
    await lap.joining.answerWords(false);
    expect([desk.is, lap.is, desk.may, lap.may]).toEqual(["single", "single", 2, 2]);
    expect(desk.joining.coming()).toMatchObject({ phase: "over", why: "no" });
    expect(lap.joining.view()).toMatchObject({ showing: null, ended: "no" });
  });

  it("asks the yes again until it is answered, and starts nothing meanwhile", async () => {
    await lap.showsCodeTo(desk);
    net.backAgain = () => null;
    await lap.joining.answerWords(true);
    // It is in the list there already; here nobody knows that yet, not even after a restart.
    expect([desk.is, lap.is, lap.may]).toEqual(["keeper", "waiting", 0]);
    lap.boot();
    await minutes(2);
    expect([lap.is, lap.may]).toEqual(["waiting", 0]);
    net.backAgain = (_f, _t, _p, answer) => answer;
    await minutes(15);
    expect([lap.is, desk.may, lap.may]).toEqual(["in", 1, 1]);
    expect(names(desk)).toEqual(["Desk", "Laptop"]);
  });

  it("is over where the other was started anew before the yes came", async () => {
    await lap.showsCodeTo(desk);
    desk.boot();
    await lap.joining.answerWords(true);
    expect([desk.is, lap.is, lap.may]).toEqual(["single", "single", 2]);
    expect(lap.joining.view()["ended"]).toBe("not_joined");
  });

  it("takes the yes only once it is on disk there", async () => {
    await lap.showsCodeTo(desk);
    desk.full = true;
    await lap.joining.answerWords(true);
    expect([desk.is, lap.is, desk.may]).toEqual(["single", "waiting", 2]);
    desk.full = false;
    await minutes(1);
    expect([desk.is, lap.is]).toEqual(["keeper", "in"]);
  });

  it("says no yes that isn't on its own disk", async () => {
    await lap.showsCodeTo(desk);
    lap.full = true;
    expect(await why(() => lap.joining.answerWords(true))).toBe("not_saved");
    expect([desk.is, lap.is, lap.may]).toEqual(["single", "single", 2]);
  });

  it("ends after ten minutes, on both", async () => {
    await lap.showsCodeTo(desk);
    await net.pass(1, 10 * 60_000);
    expect(await why(() => lap.joining.answerWords(true))).toBe("over");
    expect([lap.joining.view()["ended"], desk.joining.coming()?.why]).toEqual(["late", "late"]);
  });

  it("lets a third in only where the list is kept, and says which that is", async () => {
    await lap.joins(desk);
    const old = await net.add("Old");
    expect(await old.joining.look()).toEqual({ can: ["Desk"], elsewhere: ["Desk"] });
    expect(lap.joining.view()["cannot"]).toBe("elsewhere");
    await old.joins(desk);
    await minutes(20);
    expect(names(lap)).toEqual(["Desk", "Laptop", "Old"]);
    expect(desk.may + lap.may + old.may).toBe(2);
  });

  it("gives a second name to a computer that is called as another is", async () => {
    await lap.joins(desk);
    const other = await net.add("Third");
    Object.assign(other, { name: "Third" });
    other.boot({ name: () => "ＬＡＰＴＯＰ" });
    await other.joins(desk);
    const all = names(desk);
    expect(all).toHaveLength(3);
    expect(new Set(all.map((name) => name.normalize("NFKC").toLowerCase())).size).toBe(3);
  });
});

describe("who is in between", () => {
  it("can't pass a note on to another computer, or answer in its place", async () => {
    const thief = await net.add("Thief");
    // Whatever the new one leaves with the thief goes on to the real one.
    net.there = (from, to, path, body) => {
      if (from === "Laptop" && to === "Thief" && path.endsWith("/note")) void desk.answer(thief.device, path, body!);
      return body;
    };
    await lap.joining.look();
    const code = await lap.joining.newCode();
    // Its own note is there as well and is the one that is found.
    const { slot } = await desk.joining.find(code);
    await desk.joining.ready();
    desk.joining.agree(slot);
    expect(desk.joining.fetch(thief.device, { slot })).toEqual({ is: "over" });
    expect(desk.joining.fetch(lap.device, { slot })).toMatchObject({ is: "answer" });
  });

  it("is found by nobody where only a passed-on note is there", async () => {
    const thief = await net.add("Thief");
    net.there = (from, to, path, body) => {
      if (from !== "Laptop" || !path.endsWith("/note")) return body;
      if (to === "Thief") void desk.answer(thief.device, path, body!);
      return to === "Desk" ? null : body;
    };
    await lap.joining.look();
    const code = await lap.joining.newCode();
    expect(await why(() => desk.joining.find(code))).toBe("wrong_code");
  });

  it("gets no answer to a visit that is sent a second time, or changed on its way", async () => {
    await lap.joins(desk);
    await minutes(15);
    let seen: Record<string, unknown> | null = null;
    net.there = (_f, _t, path, body) => {
      if (path.endsWith("/visit")) seen = body;
      return body;
    };
    await minutes(12);
    expect(seen).not.toBeNull();
    expect(await desk.joining.visit(lap.device, seen!)).toBeNull();
    // A changed answer is none: nothing here goes by it.
    net.backAgain = (_f, _t, path, answer) => (path.endsWith("/visit") && answer ? { sealed: `${String(answer["sealed"]).slice(0, -4)}AAAA` } : answer);
    await minutes(30);
    expect([lap.is, lap.may]).toEqual(["in", 1]);
  });

  it("can't say for a computer that it was taken away", async () => {
    await lap.joins(desk);
    await minutes(15);
    net.backAgain = () => ({ you: "taken", about: idOf(desk, "Laptop") });
    await minutes(15);
    expect([lap.is, lap.may]).toEqual(["in", 1]);
  });
});

describe("the code", () => {
  it("pauses for five minutes after three wrong ones, over a restart too", async () => {
    await lap.joining.look();
    const code = await lap.joining.newCode();
    const wrong = "AAAA-AAAA-AAAA-AAAA";
    expect(await why(() => desk.joining.find(wrong))).toBe("wrong_code");
    desk.boot();
    expect(await why(() => desk.joining.find("no code at all"))).toBe("wrong_code");
    expect(await why(() => desk.joining.find(wrong))).toBe("wrong_code");
    expect(await why(() => desk.joining.find(code))).toBe("pause");
    desk.boot();
    expect(await why(() => desk.joining.find(code))).toBe("pause");
    net.ms += WRONG_WAIT_MS;
    // Its notes went with the restart; the new one leaves them no second time.
    expect(await why(() => desk.joining.find(code))).toBe("wrong_code");
  });

  it("isn't shown before another computer was found, and needs the yes to looking", async () => {
    expect(await why(() => lap.joining.newCode())).toBe("none_found");
    lap.mayLook = false;
    expect(await why(() => lap.joining.look())).toBe("not_yet");
    expect(net.sent).toEqual([]);
  });

  it("isn't taken where the settings have a list of their own", async () => {
    desk.bySettings = true;
    expect((await lap.joining.look()).can).toEqual([]);
    expect(await why(() => desk.joining.find("AAAA-AAAA-AAAA-AAAA"))).toBe("settings");
  });
});

describe("taking away and leaving", () => {
  beforeEach(async () => {
    await lap.joins(desk);
    await minutes(15);
    expect([desk.may, lap.may]).toEqual([1, 1]);
  });

  it("stops the one taken away as soon as it hears, and gives its turns back once its last has ended", async () => {
    lap.running = 1;
    desk.joining.takeAway(idOf(desk, "Laptop"));
    expect(names(desk)).toEqual(["Desk"]);
    await minutes(10);
    expect([lap.is, lap.may, desk.may]).toEqual(["out", 0, 1]);
    lap.running = 0;
    await minutes(3);
    expect(desk.may).toBe(2);
    // Alone at last, it keeps no list.
    expect(desk.is).toBe("single");
    // And the other counts by itself only by a press there.
    expect(lap.may).toBe(0);
    lap.joining.alone();
    await minutes(1);
    expect([lap.is, lap.may]).toEqual(["single", 2]);
  });

  it("waits a good two hours for one that is off", async () => {
    lap.on = false;
    desk.joining.takeAway(idOf(desk, "Laptop"));
    await minutes(GONE_COUNTS_MS / 60_000 - 2);
    expect([desk.may, desk.is]).toEqual([1, "keeper"]);
    await minutes(8);
    expect([desk.may, desk.is]).toEqual([2, "single"]);
    lap.on = true;
    await minutes(6);
    // Nobody here knows it any more, so it goes on with what it had and takes no more.
    expect([lap.is, lap.may]).toEqual(["out", 1]);
    expect(lap.joining.view()["why"]).toBe("lost");
  });

  it("lets one leave at once, and the other hears of it when it can", async () => {
    desk.on = false;
    lap.joining.alone();
    expect([lap.is, lap.may]).toEqual(["single", 2]);
    await minutes(5);
    desk.on = true;
    await minutes(5);
    expect([desk.is, desk.may, names(desk)]).toEqual(["single", 2, []]);
    expect(desk.events.join("\n")).toContain("Laptop left your computers");
  });

  it("lets it in again with a new code, under a new place", async () => {
    const before = idOf(desk, "Laptop");
    lap.joining.alone();
    await lap.joins(desk);
    await minutes(20);
    expect([desk.is, lap.is, desk.may, lap.may]).toEqual(["keeper", "in", 1, 1]);
    expect(names(desk)).toEqual(["Desk", "Laptop"]);
    expect(idOf(desk, "Laptop")).not.toBe(before);
  });

  it("keeps its turns while the one with the list is off", async () => {
    desk.on = false;
    await minutes(26 * 60);
    expect([lap.is, lap.may]).toEqual(["in", 1]);
    expect(lap.joining.view()["with"]).toMatchObject({ name: "Desk", silent: true });
  });

  it("holds what it had, and no more, where the list was lost there", async () => {
    desk.disk = null;
    desk.kept = null;
    desk.boot();
    await minutes(10);
    expect([lap.is, lap.may]).toEqual(["out", 1]);
    await lap.joins(desk);
    await minutes(20);
    expect([lap.is, desk.may, lap.may]).toEqual(["in", 1, 1]);
  });

  it("sees an older copy of the list, and gives nothing by it until its owner has looked", async () => {
    const [disk, kept] = [desk.disk, structuredClone(desk.kept)];
    const old = await net.add("Old");
    await old.joins(desk);
    await minutes(15);
    [desk.disk, desk.kept] = [disk, kept];
    desk.boot();
    await minutes(8);
    expect(desk.joining.view()).toMatchObject({ old: true, cannot: "old" });
    expect(desk.events.join("\n")).toContain("computers.old_copy");
    expect([lap.is, old.is, old.may]).toEqual(["in", "in", old.may]);
    desk.joining.lookedThrough();
    await minutes(8);
    // Laptop is known and goes on; the third isn't in the older list and hears so.
    expect(desk.joining.view()).toMatchObject({ old: false });
    expect([lap.is, old.is]).toEqual(["in", "out"]);
  });

  it("changes nothing by a file it can't read, and starts nothing", async () => {
    const was = desk.disk!;
    desk.disk = "{}";
    desk.boot();
    await minutes(3);
    expect([desk.is, desk.may, desk.disk]).toEqual(["unreadable", 0, "{}"]);
    expect(await why(() => desk.joining.find("AAAA-AAAA-AAAA-AAAA"))).toBe("unreadable");
    desk.disk = was;
    desk.boot();
    await minutes(8);
    expect([desk.is, desk.may]).toEqual(["keeper", 1]);
  });
});

describe("whose press counts", () => {
  it("counts for nothing from a device that is or was in a list with this one, until its own page allows it", async () => {
    expect(desk.joining.asksWhose).toBe(false);
    expect(desk.joining.barred(lap.device)).toBe(false);
    await lap.joining.look();
    await lap.joining.newCode();
    // From its first note on: it could have started everything itself.
    expect(desk.joining.barred(lap.device)).toBe(true);
    await lap.joining.stopShowing();
    expect(desk.joining.barred(lap.device)).toBe(false);
    await lap.joins(desk);
    expect([desk.joining.barred(lap.device), lap.joining.barred(desk.device), desk.joining.barred(null), desk.joining.barred("nphoneCNTRL")]).toEqual([true, true, true, false]);
    expect(desk.joining.formerly()).toEqual([]);
    expect(await why(() => desk.joining.mayPressAgain(lap.device))).toBe("unknown");
    desk.joining.takeAway(idOf(desk, "Laptop"));
    await minutes(10);
    desk.boot();
    expect(desk.joining.barred(lap.device)).toBe(true);
    expect(desk.joining.formerly()).toEqual([{ id: lap.device, name: "Laptop" }]);
    desk.joining.mayPressAgain(lap.device);
    expect(desk.joining.barred(lap.device)).toBe(false);
  });

  it("shows the page no key, and says none in an event", async () => {
    const { mine } = await lap.showsCodeTo(desk);
    const shown = lap.joining.view()["showing"] as { code: string };
    await lap.joining.answerWords(true);
    await minutes(15);
    const said = [desk, lap].flatMap((one) => [JSON.stringify(one.joining.view()), ...one.events]).join("\n");
    for (const secret of [desk.pair.publicKey, lap.pair.publicKey, desk.pair.privateKey, lap.pair.privateKey, shown.code]) expect(said).not.toContain(secret);
    expect([...desk.events, ...lap.events].join("\n")).not.toMatch(new RegExp(`${mine}|CNTRL|ts\\.net|\\bm[0-9a-f]{16}\\b`));
  });
});

/** That a computer is alone and that its turns count alone are two files, one after the other. */
describe("an end between two writes", () => {
  it("leaves nobody without turns who left", async () => {
    await lap.joins(desk);
    await net.pass(20);
    lap.diesAfterWrites = 1;
    expect(() => lap.joining.alone()).toThrow();
    expect(lap.is).toBe("single");
    await net.pass(3);
    expect(lap.may).toBe(2);
  });
  it("nor where the second write was refused, as by a full disk", async () => {
    await lap.joins(desk);
    await net.pass(20);
    const alone = lap.turns.alone.bind(lap.turns);
    lap.turns.alone = () => {
      lap.full = true;
      return alone();
    };
    lap.joining.alone();
    lap.turns.alone = alone;
    await net.pass(3);
    expect([lap.is, lap.may]).toEqual(["single", 0]);
    lap.full = false;
    await net.pass(3);
    expect(lap.may).toBe(2);
  });
  it("nor the one that kept the list, once nobody else is in it", async () => {
    await lap.joins(desk);
    await net.pass(20);
    lap.joining.alone();
    for (let i = 0; i < 60 && desk.is === "keeper"; i++) {
      await lap.look();
      net.ms += 61_000;
      desk.diesAfterWrites = 1;
      await desk.look().catch(() => undefined);
    }
    desk.diesAfterWrites = null;
    expect(desk.is).toBe("single");
    await net.pass(3);
    expect(desk.may).toBe(2);
  });
});

describe("a key store that is locked", () => {
  it("is said in words, on either side", async () => {
    const locked = async (): Promise<never> => {
      throw new KeyStoreError("locked", "the keyring is locked");
    };
    await lap.joining.look();
    const code = await lap.joining.newCode();
    desk.boot({ pair: locked });
    await expect(desk.joining.find(code)).rejects.toMatchObject({ why: "keys" });
    lap.boot({ pair: locked });
    await lap.joining.look();
    await expect(lap.joining.newCode()).rejects.toMatchObject({ why: "keys" });
  });
});
