/**
 * Card TM1: what has to hold before a third machine is paired (docs/third-machine.md, faults 4, 5, 10, 11, 13): a machine says its own name, the Mac's installer
 * asks what Linux's does, an identity goes only to a machine that governs it, one beat of a machine that woke for a moment takes nothing back, and two configs that
 * disagree on where something lives are said once. Several nodes over the fake Firestore of card R1; no Chrome, no daemon and no launchd.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { otherAsk } from "../src/api/attention-ask.ts";
import { parseConfig } from "../src/config/load.ts";
import { Holds, PREFER_SETTLES_MS } from "../src/holds/manager.ts";
import { RegistryHoldState } from "../src/holds/state.ts";
import { HoldsStore } from "../src/holds/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { nodeCheck } from "../src/systemd/guard.ts";
import { FakeFirestore } from "./helpers/fake-holds-firestore.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";
import { scriptEnv } from "./script-env.ts";

const BRIDGE = { project_id: "p", api_key: "AIzaXXXX-not-a-real-key-0123456789", storage_bucket: "x.appspot.com" };
const config = (change: (doc: any) => void) => {
  const doc = baseConfig() as any;
  change(doc);
  return yaml(doc);
};

describe("a config that does not say which machine it is (fault 10)", () => {
  it("is refused with the holds or the bridge on, and names the line", () => {
    const missing = /node: the line `node: <this machine's name>` is missing: with (holds\.enabled|seats\.bridge) on/;
    expect(() => parseConfig(config((d) => (d.holds = { enabled: true, identities: ["anon"], peers: ["linuxbox"] })))).toThrow(missing);
    expect(() => parseConfig(config((d) => (d.seats = { bridge: BRIDGE })))).toThrow(missing);
  });

  it("is `mini` as before for one machine alone, and a named one is what it says", () => {
    expect(parseConfig(config(() => undefined)).node).toBe("mini");
    expect(parseConfig(config((d) => (d.holds = { enabled: false, identities: ["anon"] }))).node).toBe("mini");
    expect(parseConfig(config((d) => { d.node = "mini"; d.seats = { bridge: BRIDGE }; })).node).toBe("mini");
    expect(parseConfig(config((d) => { d.node = "linuxbox"; d.holds = { enabled: true }; })).node).toBe("linuxbox");
  });
});

describe("the Mac's installer asks what Linux's does (fault 11)", () => {
  let home: string;
  let bin: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "tm1-home-"));
    bin = join(home, "bin");
    mkdirSync(bin);
    mkdirSync(join(home, ".config/onebrowser"), { recursive: true });
    // Nothing of this machine is asked: no agent is loaded, no port listened on, no daemon running; and the plist is "not valid", so an accepted config stops there.
    for (const name of ["launchctl", "lsof", "pgrep", "plutil", "swiftc"]) writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${home}/calls"\nexit 1\n`);
    writeFileSync(join(bin, "mktemp"), `#!/bin/sh\n: > "${home}/plist"\necho "${home}/plist"\n`);
    for (const name of ["launchctl", "lsof", "pgrep", "plutil", "swiftc", "mktemp"]) chmodSync(join(bin, name), 0o755);
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  function install(text: string): string {
    writeFileSync(join(home, ".config/onebrowser/profiles.yaml"), text);
    const env = scriptEnv({ HOME: home, PATH: `${bin}:${process.env["PATH"]}` });
    try {
      return execFileSync("bash", [resolve("scripts/install.sh"), "--repo-form"], { env, stdio: "pipe" }).toString();
    } catch (error) {
      return (error as { stderr: Buffer }).stderr.toString();
    }
  }
  const untouched = () => expect(existsSync(join(home, "Library")) || existsSync(join(home, "plist"))).toBe(false);

  it("refuses a second Mac with the mini's own sections, a config with no name, and a program-only one, before it writes anything", () => {
    expect(install(config((d) => { d.node = "macbook"; d.payments = {}; }))).toMatch(/cannot be installed on this machine, by section:[\s\S]*payments: the proofs[\s\S]*Nothing was changed/);
    untouched();
    expect(install(config((d) => (d.holds = { enabled: true, identities: ["anon"], peers: ["mini"] })))).toContain("the line `node: <this machine's name>` is missing");
    untouched();
    expect(install(config((d) => { delete d.profiles; d.role = "programs"; d.node = "box"; d.programs = { enabled: true, surfaces: { codex: {} } }; d.seats = { bridge: BRIDGE }; }))).toContain("this installer starts the whole daemon only");
    untouched();
  });

  it("is not held up by a system that doesn't say who holds the port", () => {
    writeFileSync(join(bin, "lsof"), "#!/bin/sh\nexec /bin/sleep 30\n");
    const started = Date.now();
    expect(install(config((d) => { d.node = "mini"; d.payments = {}; d.seats = { bridge: { ...BRIDGE, take_requests: true } }; }))).toContain("didn't say in 5 s who holds port 7700, so the port is tried");
    expect(Date.now() - started).toBeLessThan(20_000);
  }, 40_000);

  it("lets the mini through with requests taken, as it is installed on every way back", () => {
    const mini = config((d) => { d.node = "mini"; d.payments = {}; d.seats = { bridge: { ...BRIDGE, take_requests: true } }; });
    expect(install(mini)).toContain("the rendered plist is not valid");
    expect(nodeCheck(parseConfig(mini)).refusals).toEqual([]);
    expect(install(config((d) => { d.node = "macbook"; d.seats = { bridge: { ...BRIDGE, take_requests: true } }; }))).toContain("seats.bridge.take_requests is true");
  });
});

const BASE = new Date(2026, 11, 23, 12, 0, 0).getTime();
const at = (ms: number) => vi.setSystemTime(BASE + ms);
let fs: FakeFirestore;
let clock = 0;

interface Node {
  name: string;
  registry: Registry;
  holds: Holds;
  signedOut: Set<string>;
  /** Seconds between its beats; 0 while it is asleep. */
  every: number;
}

function makeNode(name: string, prefer: Record<string, string>, options: { governs?: string[]; peers?: string[] | Record<string, string[]> } = {}): Node {
  const governs = options.governs ?? ["anon", "nytimes"];
  const doc = baseConfig() as any;
  doc.node = name;
  doc.holds = { enabled: true, identities: governs, prefer, peers: options.peers ?? ["mini", "linuxbox", "macbook"].filter((n) => n !== name) };
  const parsed = parseConfig(yaml(doc));
  const signedOut = new Set<string>();
  const registry = new Registry({ config: parsed, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const state = new RegistryHoldState({ registry });
  state.signedOut = (identity: string) => signedOut.has(identity);
  state.siteProfile = (identity: string) => identity !== "anon";
  const holds = new Holds({
    node: name,
    store: new HoldsStore(() => ({ store: fs.client(name), owner: "owner" })),
    state,
    identities: () => parsed.holds.identities,
    prefer: () => prefer,
    peers: () => parsed.holds.peers,
    record: (event) => registry.record(event),
    notePrefer: (peer, words) => registry.notePrefer(peer, words),
  });
  registry.setHolds(holds);
  return { name, registry, holds, signedOut, every: 30 };
}

const said = (node: Node, type: string) => node.registry.status().events.filter((event) => event.type === type);
const rows = (node: Node) => node.registry.status().attention.filter((item) => item.id.startsWith("holds:prefer:"));

/** `ms` pass in 5 s ticks; a node beats every `every` seconds and works only while it beats. */
async function run(nodes: Node[], ms: number, each: () => void = () => undefined) {
  for (const end = clock + ms; clock < end; ) {
    clock += 5_000;
    at(clock);
    for (const node of nodes) {
      if (node.every === 0) continue;
      if (clock % (node.every * 1000) === 0) fs.setHeartbeat("owner", node.name, { lastSeen: new Date(), ...node.holds.heartbeatFields() });
      await node.holds.tick();
    }
    each();
  }
}

describe("the machines and what they share", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    at(0);
    clock = 0;
    fs = new FakeFirestore();
  });
  afterEach(() => vi.useRealTimers());

  describe("only a machine that governs an identity is a candidate for it (fault 4)", () => {
    it("a free hold is not left by a signed-out machine to a living one that does not have it; to one that has it, it is", async () => {
      for (const theirs of [["anon"], ["anon", "nytimes"]]) {
        fs = new FakeFirestore();
        const linuxbox = makeNode("linuxbox", { anon: "mini" }, { peers: ["macbook"] });
        linuxbox.signedOut.add("nytimes");
        const beat = () => fs.setHeartbeat("owner", "macbook", { lastSeen: new Date(), signedOut: [], governs: theirs });
        beat();
        await run([linuxbox], 3 * 60_000, beat);
        expect(linuxbox.holds.held("nytimes"), theirs.join()).toBe(theirs.length === 1);
      }
    });

    it("an identity that prefers a living machine without it is not left unheld", async () => {
      const linuxbox = makeNode("linuxbox", { anon: "mini", nytimes: "macbook" }, { peers: ["macbook"] });
      const macbook = makeNode("macbook", { anon: "mini" }, { governs: ["anon"], peers: ["linuxbox"] });
      await run([linuxbox, macbook], 6 * 60_000);
      expect(linuxbox.holds.held("nytimes")).toBe(true);
      expect(said(linuxbox, "holds.taken").filter((e) => e.msg.includes("nytimes"))).toHaveLength(1);
      expect(said(linuxbox, "holds.released")).toEqual([]);
    });

    it("an older build that lists nothing counts as it did", async () => {
      const linuxbox = makeNode("linuxbox", { anon: "mini" }, { peers: ["macbook"] });
      linuxbox.signedOut.add("nytimes");
      const beat = () => fs.setHeartbeat("owner", "macbook", { lastSeen: new Date(), signedOut: [] });
      beat();
      await run([linuxbox], 3 * 60_000, beat);
      expect(linuxbox.holds.held("nytimes")).toBe(false);
    });
  });

  describe("a third machine that is only on a list (card lw-third-computer)", () => {
    const WHERE = { anon: "mini", nytimes: "linuxbox" };
    /** The two at home name each other and the laptop in a plain list; the laptop's own settings name one of its own. */
    const three = () => [
      makeNode("mini", WHERE, { peers: ["linuxbox", "macbook"] }),
      makeNode("linuxbox", WHERE, { peers: ["mini", "macbook"] }),
      makeNode("macbook", {}, { peers: ["mini", "linuxbox"], governs: ["paper"] }),
    ] as const;

    it("takes nothing it doesn't name, with both others there, one of them, or neither", async () => {
      const [mini, linuxbox, macbook] = three();
      const never = () => expect(["anon", "nytimes"].filter((id) => macbook.holds.held(id) || macbook.holds.usable(id))).toEqual([]);
      await run([mini, linuxbox, macbook], 5 * 60_000, never);
      expect([mini.holds.held("anon"), linuxbox.holds.held("nytimes")]).toEqual([true, true]);
      mini.every = 0;
      await run([mini, linuxbox, macbook], 10 * 60_000, never);
      expect([linuxbox.holds.held("anon"), linuxbox.holds.held("nytimes")]).toEqual([true, true]);
      linuxbox.every = 0;
      await run([mini, linuxbox, macbook], 10 * 60_000, never);
    });

    it("has nothing given up to it by a machine that is signed out", async () => {
      const [, linuxbox, macbook] = three();
      linuxbox.signedOut.add("nytimes");
      await run([linuxbox, macbook], 20 * 60_000);
      expect(linuxbox.holds.held("nytimes")).toBe(true);
    });

    it("a list never reads as shared with nobody: no machine on one counts itself alone with what it governs", () => {
      const [mini, linuxbox] = three();
      for (const node of [mini, linuxbox]) expect([node.holds.solo("anon"), node.holds.solo("nytimes")]).toEqual([false, false]);
    });

    it("an identity both govern that this one's map names for nobody there is said once, and is quiet once it is named", async () => {
      const peers: Record<string, string[]> = { mini: ["anon"] };
      const mini = makeNode("mini", WHERE, { peers: { linuxbox: ["anon", "nytimes"] } });
      const linuxbox = makeNode("linuxbox", WHERE, { peers });
      await run([mini, linuxbox], 10 * 60_000);
      expect(said(linuxbox, "holds.names_differ").map((e) => [e.level, e.msg])).toEqual([["warn", expect.stringMatching(/^nytimes: mini may use it as well.*add it under mini in `holds\.peers`$/)]]);
      expect(said(mini, "holds.names_differ")).toEqual([]);
      const named = makeNode("linuxbox", WHERE, { peers: { mini: ["anon", "nytimes"] } });
      await run([mini, named], 10 * 60_000);
      expect(said(named, "holds.names_differ")).toEqual([]);
    });

    it("a map with the same names shares the same, and what it leaves out is this machine's alone", () => {
      const all = makeNode("linuxbox", WHERE, { peers: { mini: ["anon", "nytimes"] } });
      const one = makeNode("linuxbox", WHERE, { peers: { mini: ["anon"] } });
      expect([all.holds.solo("anon"), all.holds.solo("nytimes")]).toEqual([false, false]);
      expect([one.holds.solo("anon"), one.holds.solo("nytimes")]).toEqual([false, true]);
    });
  });

  describe("one beat of a machine that woke for a moment takes nothing back (fault 5)", () => {
    const WHERE = { anon: "macbook", nytimes: "macbook" };

    /** The machine that prefers it has been asleep and this one holds everything. */
    async function asleep() {
      const linuxbox = makeNode("linuxbox", WHERE, { peers: ["macbook"] });
      const macbook = makeNode("macbook", WHERE, { peers: ["linuxbox"] });
      macbook.every = 0;
      await run([linuxbox, macbook], 5 * 60_000);
      expect(linuxbox.holds.held("anon")).toBe(true);
      return { linuxbox, macbook };
    }
    const beat = (node: Node) => fs.setHeartbeat("owner", node.name, { lastSeen: new Date(), ...node.holds.heartbeatFields() });

    it("nor does one beat every 10 minutes, for two hours", async () => {
      const { linuxbox, macbook } = await asleep();
      for (let i = 0; i < 12; i++) {
        beat(macbook);
        await run([linuxbox, macbook], 10 * 60_000, () => expect(linuxbox.holds.held("anon")).toBe(true));
      }
      expect(said(linuxbox, "holds.released")).toEqual([]);
    });

    it("nor do two beats half a minute apart", async () => {
      const { linuxbox, macbook } = await asleep();
      beat(macbook);
      await run([linuxbox, macbook], 30_000);
      beat(macbook);
      await run([linuxbox, macbook], 10 * 60_000, () => expect(linuxbox.holds.held("anon")).toBe(true));
    });

    it("one that is really back has it within two minutes, never before the first", async () => {
      const { linuxbox, macbook } = await asleep();
      macbook.every = 30;
      const from = clock;
      let gave = 0;
      await run([linuxbox, macbook], 3 * 60_000, () => void (gave ||= linuxbox.holds.held("anon") ? 0 : clock - from));
      expect(gave).toBeGreaterThanOrEqual(60_000);
      expect(gave).toBeLessThanOrEqual(120_000);
      expect(macbook.holds.held("anon")).toBe(true);
    });

    it("a stretch that broke counts for nothing: the beats before it are not the first of the next", async () => {
      const { linuxbox, macbook } = await asleep();
      beat(macbook);
      await run([linuxbox, macbook], 30_000);
      beat(macbook);
      await run([linuxbox, macbook], 4 * 60_000);
      beat(macbook);
      await run([linuxbox, macbook], 4 * 60_000, () => expect(linuxbox.holds.held("anon")).toBe(true));
    });
  });

  describe("two configs that disagree on where something lives (fault 13)", () => {
    const HERE = { anon: "mini", nytimes: "mini" };
    const THERE = { anon: "mini", nytimes: "linuxbox" };
    const pair = (there: Record<string, string>, governs?: string[]) => [makeNode("mini", HERE, { peers: ["linuxbox"] }), makeNode("linuxbox", there, { peers: ["mini"], ...(governs ? { governs } : {}) })] as const;

    it("each heartbeat says where its governed identities live, and nothing of one it does not govern", () => {
      const node = makeNode("mini", { ...HERE, gsearch: "mini" }, { governs: ["anon"] });
      expect(node.holds.heartbeatFields()["prefer"]).toEqual({ anon: "mini" });
    });

    it("is said once by each, in plain words, and stands on the dashboard until they agree", async () => {
      const where: Record<string, string> = { ...THERE };
      const [mini, linuxbox] = pair(where);
      await run([mini, linuxbox], PREFER_SETTLES_MS + 20 * 60_000);
      expect(said(mini, "holds.prefer_differs").map((e) => [e.level, e.msg])).toEqual([["warn", expect.stringContaining("This machine and linuxbox don't agree on which machine normally does what: nytimes (mini here, linuxbox on linuxbox)")]]);
      expect(said(linuxbox, "holds.prefer_differs")).toHaveLength(1);
      expect(rows(mini)).toHaveLength(1);
      expect(otherAsk(rows(mini)[0]!)).toMatch(/^This machine and linuxbox don't agree .*The row goes by itself once they agree/);
      where["nytimes"] = "mini";
      await run([mini, linuxbox], 3 * 60_000);
      expect(rows(mini)).toEqual([]);
      expect(said(mini, "holds.prefer_differs")).toHaveLength(1);
      where["nytimes"] = "linuxbox";
      await run([mini, linuxbox], PREFER_SETTLES_MS + 3 * 60_000);
      expect(said(mini, "holds.prefer_differs")).toHaveLength(2);
    });

    it("a hand-over's minute between the two edits says nothing", async () => {
      const where: Record<string, string> = { ...THERE };
      const [mini, linuxbox] = pair(where);
      await run([mini, linuxbox], PREFER_SETTLES_MS - 60_000);
      where["nytimes"] = "mini";
      await run([mini, linuxbox], 30 * 60_000);
      expect(said(mini, "holds.prefer_differs")).toEqual([]);
      expect(rows(mini)).toEqual([]);
    });

    it("acknowledged, the row stays away while nothing changes", async () => {
      const [mini, linuxbox] = pair(THERE);
      await run([mini, linuxbox], PREFER_SETTLES_MS + 3 * 60_000);
      expect(mini.registry.acknowledgeAttention("holds:prefer:linuxbox")).toBe(true);
      await run([mini, linuxbox], 10 * 60_000);
      expect(rows(mini)).toEqual([]);
      expect(mini.registry.acknowledgeAttention("holds:prefer:nobody")).toBe(false);
    });

    it("an identity only one of them governs, a machine asleep and an older build say nothing", async () => {
      const [mini, linuxbox] = pair(THERE, ["anon"]);
      await run([mini, linuxbox], 20 * 60_000);
      expect(said(mini, "holds.prefer_differs")).toEqual([]);
      const old = () => fs.setHeartbeat("owner", "linuxbox", { lastSeen: new Date(), governs: ["anon", "nytimes"] });
      await run([mini], 20 * 60_000, old);
      expect(said(mini, "holds.prefer_differs")).toEqual([]);
    });

    it("a machine that went back to an older build has no row any more, and its names are still compared", async () => {
      const [mini, linuxbox] = pair(THERE);
      await run([mini, linuxbox], PREFER_SETTLES_MS + 3 * 60_000);
      expect(rows(mini)).toHaveLength(1);
      await run([mini], 3 * 60_000, () => fs.setHeartbeat("owner", "linuxbox", { lastSeen: new Date(), governs: ["anon"] }));
      expect(rows(mini)).toEqual([]);
      expect(said(mini, "holds.names_differ")).toHaveLength(1);
    });

    it("a machine that went to sleep takes its row away, and coming back unchanged is not said again", async () => {
      const [mini, linuxbox] = pair(THERE);
      await run([mini, linuxbox], PREFER_SETTLES_MS + 3 * 60_000);
      linuxbox.every = 0;
      await run([mini, linuxbox], 5 * 60_000);
      expect(rows(mini)).toEqual([]);
      linuxbox.every = 30;
      await run([mini, linuxbox], PREFER_SETTLES_MS + 3 * 60_000);
      expect(rows(mini)).toHaveLength(1);
      expect(said(mini, "holds.prefer_differs")).toHaveLength(1);
    });

    it("words from a heartbeat that are no machine's name are not repeated", async () => {
      const mini = makeNode("mini", HERE, { peers: ["linuxbox"] });
      await run([mini], PREFER_SETTLES_MS + 3 * 60_000, () => fs.setHeartbeat("owner", "linuxbox", { lastSeen: new Date(), governs: ["anon", "nytimes"], prefer: { anon: "mini", nytimes: "Press <here>" } }));
      expect(rows(mini)[0]!.detail).toContain("nytimes (mini here, no machine on linuxbox)");
      expect(rows(mini)[0]!.detail).not.toContain("<here>");
    });
  });
});
