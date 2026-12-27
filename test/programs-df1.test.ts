/**
 * Card DF1 (24 December 2026): opencode's default is the pick the OpenRouter table's file gives (`defaults.opencode.id`) where this machine lists it, else the config's
 * `default_model`, else none. One function (`DefaultPick`) answers for the catalog's `default`, the turn and the placement. Fixtures and stand-ins only: no real opencode is
 * started (the service test uses the fake ACP program of the D1 tests), no network, no git.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { DefaultPick, type DefaultPickDeps } from "../src/programs/default-pick.ts";
import { ProgramService } from "../src/programs/service.ts";
import { Store } from "../src/store/index.ts";
import { configYaml } from "./helpers.ts";
import { makeFakeAcp } from "./programs-fake-acp.ts";

const TABLE = "/stand-in/seat-openrouter-rows.json";
const file = (id: unknown) => JSON.stringify({ rows: [], defaults: { about: "x", opencode: { id, openrouter: "x/y", why: "the text of a file is never said" } } });

interface Rig {
  pick: DefaultPick;
  events: { level: string; type: string; msg: string }[];
  state: { text: string | Error; listed: string[]; configured: string | undefined; table: string | null; busy: boolean; size: number };
}
function rig(text: string | Error = file("opencode-go/minimax-m4"), more: Partial<Rig["state"]> = {}, events: Rig["events"] = []): Rig {
  const state: Rig["state"] = { text, listed: ["opencode-go/minimax-m4", "opencode-go/claude-haiku-5-5"], configured: "opencode-go/claude-haiku-5-5", table: TABLE, busy: false, size: 100, ...more };
  const newestEvent: DefaultPickDeps["newestEvent"] = (type, like) => {
    const prefix = (like ?? "").replace(/%$/, "");
    const found = [...events].reverse().find((e) => e.type === type && e.msg.startsWith(prefix));
    return found ? { msg: found.msg } : null;
  };
  const pick = new DefaultPick({
    table: () => state.table,
    listed: () => state.listed,
    configured: () => state.configured,
    busy: () => state.busy,
    record: (e) => events.push(e),
    newestEvent,
    read: () => {
      if (state.text instanceof Error) throw state.text;
      return state.text;
    },
    size: () => state.size,
  });
  return { pick, events, state };
}
const types = (r: Rig) => r.events.map((e) => e.type);

describe("which model runs for a request naming none", () => {
  it("the file's pick, where this machine's own list has it", () => {
    const r = rig();
    r.pick.refresh();
    expect(r.pick.pick("opencode")).toBe("opencode-go/minimax-m4");
    expect(r.events).toEqual([expect.objectContaining({ type: "program.default_pick", level: "info", msg: "opencode: default model now opencode-go/minimax-m4 (was none; from the table's file)" })]);
  });

  it("the config's default_model where the pick is not in the list, with one warning for that pick", () => {
    const r = rig(file("opencode-go/not-listed"));
    r.pick.refresh();
    expect(r.pick.pick("opencode")).toBe("opencode-go/claude-haiku-5-5");
    r.pick.pick("opencode");
    r.pick.refresh();
    expect(types(r).filter((t) => t === "program.default_pick_unlisted")).toHaveLength(1);
    expect(r.events.find((e) => e.type === "program.default_pick_unlisted")).toMatchObject({ level: "warn", msg: "opencode: pick opencode-go/not-listed is not in this machine's opencode list; opencode-go/claude-haiku-5-5 (the config's default_model) runs" });
    expect(types(r).filter((t) => t === "program.default_pick")).toHaveLength(1);
  });

  it.each([
    ["the file is missing", new Error("ENOENT: no such file"), "unreadable"],
    ["the file is not JSON", "{ not json", "not JSON"],
    ["the file has no defaults", JSON.stringify({ rows: [] }), "no pick in it"],
    ["the file's pick is not an id", file("has a space/and more"), "not an id"],
    ["the file's pick is not a string", file(7), "not an id"],
  ])("%s: the config's default_model, said once with the kind of the trouble and never the file's text", (_name, text, kind) => {
    const r = rig(text as string | Error);
    r.pick.refresh();
    expect(r.pick.pick("opencode")).toBe("opencode-go/claude-haiku-5-5");
    expect(r.events).toHaveLength(1);
    expect(r.events[0]!.msg).toContain(`(the table's file: ${kind})`);
    expect(JSON.stringify(r.events)).not.toContain("never said");
  });

  it("a file over 1 MB is not read", () => {
    const r = rig(file("opencode-go/minimax-m4"), { size: 2_000_000 });
    r.pick.refresh();
    expect(r.pick.pick("opencode")).toBe("opencode-go/claude-haiku-5-5");
    expect(r.events[0]!.msg).toContain("over 1 MB");
  });

  it("no table configured: the config's alone, as before; and nothing at all where neither is there", () => {
    const r = rig(file("opencode-go/minimax-m4"), { table: null });
    r.pick.refresh();
    expect(r.pick.pick("opencode")).toBe("opencode-go/claude-haiku-5-5");
    const none = rig(file("opencode-go/minimax-m4"), { table: null, configured: undefined });
    none.pick.refresh();
    expect(none.pick.pick("opencode")).toBeUndefined();
    expect(none.events).toEqual([]);
  });

  it("another family's list is not accepted: a pick this machine does not list is never run", () => {
    const r = rig(file("anthropic/claude-haiku-5.5"));
    r.pick.refresh();
    expect(r.pick.pick("opencode")).toBe("opencode-go/claude-haiku-5-5");
  });

  it("a surface other than opencode gets the config's, never the file's", () => {
    const r = rig();
    r.pick.refresh();
    expect(r.pick.pick("codex")).toBe("opencode-go/claude-haiku-5-5");
  });
});

describe("a change, and when the file is read", () => {
  it("changed during the run: read again at the reload, one event with old and new, none while nothing changes", () => {
    const r = rig();
    r.pick.refresh();
    r.pick.pick("opencode");
    r.state.text = file("opencode-go/claude-haiku-5-5");
    expect(r.pick.pick("opencode")).toBe("opencode-go/minimax-m4"); // not read again until it is asked to
    r.pick.refresh();
    expect(r.pick.pick("opencode")).toBe("opencode-go/claude-haiku-5-5");
    r.pick.refresh();
    expect(r.events.map((e) => e.msg)).toEqual([
      "opencode: default model now opencode-go/minimax-m4 (was none; from the table's file)",
      "opencode: default model now opencode-go/claude-haiku-5-5 (was opencode-go/minimax-m4; from the table's file)",
    ]);
  });

  it("changed across a restart: the newest event is read back, so a restart says nothing again and a change says it once", () => {
    const events: Rig["events"] = [];
    const first = rig(file("opencode-go/minimax-m4"), {}, events);
    first.pick.refresh();
    const again = rig(file("opencode-go/minimax-m4"), {}, events);
    again.pick.refresh();
    again.pick.pick("opencode");
    expect(events).toHaveLength(1);
    const changed = rig(file("opencode-go/claude-haiku-5-5"), {}, events);
    changed.pick.refresh();
    expect(events.map((e) => e.msg).at(-1)).toBe("opencode: default model now opencode-go/claude-haiku-5-5 (was opencode-go/minimax-m4; from the table's file)");
    expect(events).toHaveLength(2);
    // an unlisted pick's warning is not said again after a restart either
    const un1 = rig(file("opencode-go/gone"), {}, events);
    un1.pick.refresh();
    const un2 = rig(file("opencode-go/gone"), {}, events);
    un2.pick.refresh();
    expect(events.filter((e) => e.type === "program.default_pick_unlisted")).toHaveLength(1);
  });

  it("the file is never read in the middle of a turn: the reload waits and is taken at the next look", () => {
    const r = rig();
    r.pick.refresh();
    r.state.text = file("opencode-go/claude-haiku-5-5");
    r.state.busy = true;
    r.pick.refresh();
    expect(r.pick.pick("opencode")).toBe("opencode-go/minimax-m4");
    r.state.busy = false;
    r.pick.refresh();
    expect(r.pick.pick("opencode")).toBe("opencode-go/claude-haiku-5-5");
  });

  it("pick() itself reads nothing: a file that vanishes is not noticed until a read is asked for", () => {
    const r = rig();
    r.pick.refresh();
    r.state.text = new Error("gone");
    for (let i = 0; i < 5; i++) expect(r.pick.pick("opencode")).toBe("opencode-go/minimax-m4");
  });
});

describe("the catalog's default follows it", () => {
  it("the service's opencode catalog says the file's pick where listed, and the config's where it is not", () => {
    const fake = makeFakeAcp("fake-oc-df1");
    const home = mkdtempSync(join(tmpdir(), "oc-df1-"));
    const config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    opencode:\n      enabled: true\n      binary: ${fake.bin}\n      default_model: opencode-go/a\n      models:\n        - { id: opencode-go/a }\n        - { id: opencode-go/b }\n`).programs;
    const r = rig(file("opencode-go/b"), { listed: ["opencode-go/a", "opencode-go/b"], configured: "opencode-go/a" });
    const svc = new ProgramService({ config: () => config, defaultModel: (s) => r.pick.pick(s), store: new Store(":memory:"), root: join(home, "program-work"), env: () => ({ PATH: process.env["PATH"], HOME: home }), home, record: () => undefined, pressure: () => 1 });
    r.pick.refresh();
    expect(svc.catalog("opencode")!.default).toMatchObject({ model: "opencode-go/b", effort: null });
    r.state.text = file("opencode-go/not-listed");
    r.pick.refresh();
    expect(svc.catalog("opencode")!.default).toMatchObject({ model: "opencode-go/a", effort: null });
    // an older build or a service given no function: the config's own, as before
    const plain = new ProgramService({ config: () => config, store: new Store(":memory:"), root: join(home, "program-work"), env: () => ({ PATH: process.env["PATH"], HOME: home }), home, record: () => undefined, pressure: () => 1 });
    expect(plain.catalog("opencode")!.default).toMatchObject({ model: "opencode-go/a", effort: null });
  });
});

describe("a failed read does not throw away a good pick, and nothing is said before the first read", () => {
  afterEach(() => vi.useRealTimers());
  const HOUR = 3_600_000;

  /** A rig whose clock the fake timers move, with the hourly look running. */
  function clocked(text: string | Error, events: Rig["events"] = []) {
    vi.useFakeTimers();
    let clock = 0;
    const state = { text, reads: 0 };
    const pick = new DefaultPick({
      table: () => TABLE,
      listed: () => ["opencode-go/minimax-m4", "opencode-go/claude-haiku-5-5"],
      configured: () => "opencode-go/claude-haiku-5-5",
      record: (e) => events.push(e),
      newestEvent: (type, like) => {
        const prefix = (like ?? "").replace(/%$/, "");
        const found = [...events].reverse().find((e) => e.type === type && e.msg.startsWith(prefix));
        return found ? { msg: found.msg } : null;
      },
      read: () => {
        state.reads++;
        if (state.text instanceof Error) throw state.text;
        return state.text;
      },
      size: () => 100,
      now: () => clock,
    });
    // An hour at a time, so that every hourly look sees its own time.
    const wait = (ms: number) => {
      for (let left = ms; left > 0; left -= HOUR) {
        clock += Math.min(HOUR, left);
        vi.advanceTimersByTime(Math.min(HOUR, left));
      }
    };
    return { pick, state, events, wait };
  }

  it("good, then broken (gone, half written, over 1 MB), then good again with the same id: no event, read again after one hour and not after 24", () => {
    const r = clocked(file("opencode-go/minimax-m4"));
    r.pick.start();
    r.pick.refresh();
    expect(r.events).toHaveLength(1);
    r.wait(24 * HOUR); // the daily read
    expect(r.state.reads).toBe(2);
    r.state.text = new Error("ENOENT");
    r.wait(HOUR); // not due: a day has not passed
    expect(r.state.reads).toBe(2);
    r.wait(23 * HOUR);
    expect(r.state.reads).toBe(3); // the daily read found it gone
    expect(r.pick.pick("opencode")).toBe("opencode-go/minimax-m4"); // the last good id stays
    r.state.text = '{"rows": [';
    r.wait(HOUR);
    expect(r.state.reads).toBe(4); // read again after one hour, now half written
    expect(r.pick.pick("opencode")).toBe("opencode-go/minimax-m4");
    r.state.text = file("opencode-go/minimax-m4");
    r.wait(HOUR);
    expect(r.state.reads).toBe(5);
    r.wait(10 * HOUR); // good: not read again until a day has passed
    expect(r.state.reads).toBe(5);
    expect(r.events, "no event for a read that failed and one that gave the same id").toHaveLength(1);
    r.pick.stop();
  });

  it("good, then the file gone, then another id: one event for the other id", () => {
    const r = clocked(file("opencode-go/minimax-m4"));
    r.pick.start();
    r.pick.refresh();
    r.state.text = new Error("ENOENT");
    r.wait(24 * HOUR);
    expect(r.pick.pick("opencode")).toBe("opencode-go/minimax-m4");
    r.state.text = file("opencode-go/claude-haiku-5-5");
    r.wait(HOUR);
    expect(r.pick.pick("opencode")).toBe("opencode-go/claude-haiku-5-5");
    expect(r.events.map((e) => e.msg)).toEqual([
      "opencode: default model now opencode-go/minimax-m4 (was none; from the table's file)",
      "opencode: default model now opencode-go/claude-haiku-5-5 (was opencode-go/minimax-m4; from the table's file)",
    ]);
    r.pick.stop();
  });

  it("a real answer counts at once: a file with no pick in it gives the config's line, though a good id was read before", () => {
    const r = clocked(file("opencode-go/minimax-m4"));
    r.pick.refresh();
    r.state.text = JSON.stringify({ rows: [] });
    r.pick.refresh();
    expect(r.pick.pick("opencode")).toBe("opencode-go/claude-haiku-5-5");
  });

  it("with no good read yet the config's line runs and the file is read again in an hour", () => {
    const r = clocked(new Error("ENOENT"));
    r.pick.start();
    r.pick.refresh();
    expect(r.pick.pick("opencode")).toBe("opencode-go/claude-haiku-5-5");
    r.state.text = file("opencode-go/minimax-m4");
    r.wait(HOUR);
    expect(r.pick.pick("opencode")).toBe("opencode-go/minimax-m4");
    r.pick.stop();
  });

  it("pick() before the first refresh() answers from the config's line and says nothing; the first refresh says the way it is, once, and nothing where the newest event already names the file's pick", () => {
    const events: Rig["events"] = [{ level: "info", type: "program.default_pick", msg: "opencode: default model now opencode-go/minimax-m4 (was none; from the table's file)" }];
    const r = rig(file("opencode-go/minimax-m4"), {}, events);
    expect(r.pick.pick("opencode")).toBe("opencode-go/claude-haiku-5-5");
    expect(events).toHaveLength(1);
    r.pick.refresh();
    expect(r.pick.pick("opencode")).toBe("opencode-go/minimax-m4");
    expect(events).toHaveLength(1);
    const fresh = rig(file("opencode-go/minimax-m4"));
    fresh.pick.pick("opencode");
    expect(fresh.events).toEqual([]);
    fresh.pick.refresh();
    expect(fresh.events).toHaveLength(1);
  });
});

