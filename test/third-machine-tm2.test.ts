/**
 * Card TM2 (24 December 2026; docs/third-machine.md faults 9, 10, 12, 14): what is left before a third machine is paired. A config without its `node:` line that is a machine
 * by itself (no holds, no bridge) is `mini` only by default; it is judged as a machine that is not the mini where it has what the mini alone may have, and says so on the dashboard.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { otherAsk } from "../src/api/attention-ask.ts";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { nodeCheck, nodeMissingWords } from "../src/systemd/guard.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const FRONT = { enabled: false, hour: 5, api_key: "env:GEMINI_API_KEY", sources: [{ id: "a", label: "A", profile: "anon", url: "https://example.test/" }] };
/** A machine by itself, as a second Mac would start: the one anonymous profile, nothing signed in, nothing kept alive. */
const config = (change: (doc: any) => void) => {
  const doc = baseConfig() as any;
  doc.profiles = doc.profiles.filter((profile: any) => profile.class === "anon");
  change(doc);
  return yaml(doc);
};

describe("fault 10, the rest: a machine by itself without its `node:` line", () => {
  it("N1: it still starts as `mini` (nothing is refused at load), and one holds.node_check says the mini's section, at the start (running)", () => {
    const parsed = parseConfig(config((d) => (d.front_page = FRONT)));
    expect(parsed.node).toBe("mini");
    expect(parsed.nodeNamed).toBe(false);
    const said = nodeCheck(parsed, { running: true }).refusals;
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^front_page: the front page and its mirror are the mini's alone/);
  });

  it("N2: the installers' check names the cure first, then the section", () => {
    const refusals = nodeCheck(parseConfig(config((d) => (d.front_page = FRONT)))).refusals;
    expect(refusals[0]).toMatch(/^node: add the line `node: <this machine.s name>` \(`node: mini` only on the Mac mini\)/);
    expect(refusals[1]).toMatch(/^front_page:/);
  });

  it("N3: the mini that says its name, and a nameless config with nothing of the mini's alone, are refused nothing and have no row", () => {
    expect(nodeCheck(parseConfig(config((d) => { d.node = "mini"; d.front_page = FRONT; }))).refusals).toEqual([]);
    const plain = parseConfig(config(() => undefined));
    expect(nodeCheck(plain).refusals).toEqual([]);
    expect(nodeMissingWords(plain)).toBeNull();
    expect(nodeMissingWords(parseConfig(config((d) => { d.node = "mini"; d.front_page = FRONT; })))).toBeNull();
  });

  it("N4: the row: one, the words name the cure and the sections; Acknowledge clears it; the ask says so", () => {
    const words = nodeMissingWords(parseConfig(config((d) => (d.front_page = FRONT))));
    expect(words).toMatch(/no `node:` line, so this machine counts as the mini.*\(front_page\)\. Add `node: mini` if this is the Mac mini; otherwise its own name, and leave those sections out\./);
    const registry = new Registry({ config: parseConfig(config(() => undefined)), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    registry.noteNodeMissing(words);
    const rows = () => registry.status().attention.filter((row) => row.id === "config:node_missing");
    expect(rows()).toHaveLength(1);
    expect(otherAsk(rows()[0]!)).toContain("Add `node: mini` if this is the Mac mini");
    expect(registry.acknowledgeAttention("config:node_missing")).toBe(true);
    expect(rows()).toEqual([]);
  });

  it("N5: the start warns for it, as for a named machine that is not the mini (wiring is in the source), and safe-restart's --start does not refuse it", () => {
    const main = readFileSync(resolve("src/main.ts"), "utf8");
    expect(main).toMatch(/nodeName !== "mini" \|\| configStore\.current\.config\.nodeNamed === false\) \{\n\s+for \(const problem of nodeCheck\(configStore\.current\.config, \{ running: true \}\)/);
    expect(main).toContain("registry.noteNodeMissing(nodeMissingWords(configStore.current.config))");
    const check = readFileSync(resolve("scripts/check-node-config.mjs"), "utf8");
    expect(check).toMatch(/if \(start\) \{\n\s+process\.stdout\.write\("ok\\n"\);/);
  });
});

describe("fault 9: the Keys page shows when the other machine was last seen, and says how long a key waits for it", () => {
  const NOW = Date.parse("2026-12-24T18:00:00Z");
  const ago = (ms: number) => new Date(NOW - ms).toISOString();
  it("K1: awake, a few minutes, hours, days, and never seen, each in plain words", async () => {
    const { seenWords } = await import("../src/ui/keys-view.js");
    expect(seenWords({ node: "macbook", lastSeen: ago(20_000) }, NOW)).toBe("macbook is awake (seen just now).");
    expect(seenWords({ node: "macbook", lastSeen: ago(75_000) }, NOW)).toBe("macbook is awake (seen a minute ago).");
    expect(seenWords({ node: "macbook", lastSeen: ago(14 * 60_000) }, NOW)).toBe("macbook was last seen 14 minutes ago.");
    expect(seenWords({ node: "macbook", lastSeen: ago(5 * 3_600_000) }, NOW)).toBe("macbook was last seen 5 hours ago.");
    expect(seenWords({ node: "macbook", lastSeen: ago(3 * 86_400_000) }, NOW)).toBe("macbook was last seen 3 days ago.");
    expect(seenWords({ node: "macbook", lastSeen: null }, NOW)).toBe("macbook has not been seen lately.");
  });

  it("K2: the line beside Send says the key waits 59 minutes and has to be sent again; 59 is the box's life in the code; the page draws it beside Send", async () => {
    const { waitWords, KEY_WAITS_MINUTES } = await import("../src/ui/keys-view.js");
    const { BOX_LIFE_MS } = await import("../src/node-keys/documents.ts");
    expect(KEY_WAITS_MINUTES * 60_000).toBe(BOX_LIFE_MS);
    expect(waitWords({ node: "macbook", lastSeen: ago(3 * 3_600_000) }, NOW)).toBe(
      "macbook was last seen 3 hours ago. A key you send waits 59 minutes for macbook to take it; after that it is gone and has to be sent again while macbook is awake.",
    );
    expect(readFileSync(resolve("src/ui/keys.js"), "utf8")).toMatch(/textContent: waitWords\(shown\) \}\), el\("div", \{ className: "row" \}, \.\.\.\(joined \? \[go\] : \[go, off\]\)\)/);
  });
});

describe("fault 12 (card OS1): the trial scripts' folders are the config's, none written in the source", async () => {
  const { rampOutRefusal, trialHermesHome, trialOfConfigText, TRIAL_HOME_REFUSAL } = await import("../src/paths.ts");
  const own = "/home/a/.local/share/onebrowser";
  const set = "version: 1\ntrial:\n  data_dir: /srv/big/onebrowser\n  out_dir: /srv/big\n";

  it("F1: with the block, its data folder's hermes home and its output folder", () => {
    const trial = trialOfConfigText(set);
    expect(trial).toEqual({ dataDir: "/srv/big/onebrowser", outDir: "/srv/big" });
    expect(trialHermesHome(trial)).toBe("/srv/big/onebrowser/hermes-home");
    expect(rampOutRefusal({ out: "/srv/big/ramp-out", repo: "/src/repo", dataDir: own, fixture: false, outDir: trial.outDir })).toBeNull();
    expect(rampOutRefusal({ out: "/tmp/elsewhere", repo: "/src/repo", dataDir: own, fixture: false, outDir: trial.outDir })).toMatch(/is not under \/srv\/big /);
  });

  it("F2: without it, no default home, and any output folder outside the repository and the data folder", () => {
    for (const text of [undefined, "version: 1\n", "trial: [", "trial:\n  data_dir: relative\n"]) expect(trialHermesHome(trialOfConfigText(text)), String(text)).toBeNull();
    expect(rampOutRefusal({ out: "/tmp/elsewhere", repo: "/src/repo", dataDir: own, fixture: false })).toBeNull();
    expect(rampOutRefusal({ out: `${own}/inside`, repo: "/src/repo", dataDir: own, fixture: false })).toMatch(/is inside the daemon's data folder/);
    expect(rampOutRefusal({ out: "/src/repo/x", repo: "/src/repo", dataDir: own, fixture: false })).toMatch(/is inside the repository/);
  });

  it("F4: the scripts take the home from the block, and stop before they read or run anything when there is none (card TM2b)", () => {
    expect(TRIAL_HOME_REFUSAL).toMatch(/--home PATH is required.*trial\.data_dir.*throwaway/);
    for (const file of ["scripts/battery-run.mjs", "scripts/concurrency-ramp.mjs"]) {
      const script = readFileSync(resolve(file), "utf8");
      expect(script).not.toContain("/Volumes/");
      expect(script).toContain('flag("home") ?? trialHermesHome(TRIAL)');
      expect(script).toContain("TRIAL_HOME_REFUSAL");
      expect(script, `${file} must stop before it reads or runs anything when no home is given`).toMatch(/homeFlag === null\) \{\n\s+console\.error\(TRIAL_HOME_REFUSAL\);\n\s+process\.exit\(64\)/);
    }
  });
});

describe("fault 14: `holds.peers` as a list is said, not changed", () => {
  const holds = (peers: unknown) => (d: any) => {
    d.node = "macbook";
    d.holds = { enabled: true, identities: ["anon"], peers, prefer: { anon: "mini" } };
  };
  it("L1: two or more nodes in the list: the installers' check says it, naming the map form; one node, a map, or holds off say nothing", async () => {
    const { peersListWords } = await import("../src/systemd/guard.ts");
    const said = nodeCheck(parseConfig(config(holds(["mini", "linuxbox"])))).refusals.filter((line) => line.startsWith("holds.peers:"));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("is a list of 2 nodes");
    expect(said[0]).toContain("`peers: {<node>: [<identities it shares with this one>]}`");
    expect(nodeCheck(parseConfig(config(holds(["mini"])))).refusals.filter((line) => line.startsWith("holds.peers:"))).toEqual([]);
    expect(nodeCheck(parseConfig(config(holds({ mini: ["anon"], linuxbox: ["anon"] })))).refusals.filter((line) => line.startsWith("holds.peers:"))).toEqual([]);
    expect(peersListWords(parseConfig(config((d) => { d.holds = { enabled: false, identities: ["anon"], peers: ["a", "b"] }; })))).toBeNull();
  });

  it("L3: a list that names this machine itself counts the others: this machine and one other say nothing, this machine and two others say 2, not 3", async () => {
    const { peersListWords } = await import("../src/systemd/guard.ts");
    const on = (node: string, peers: string[]) => parseConfig(config((d) => { d.node = node; d.holds = { enabled: true, identities: ["anon"], peers, prefer: { anon: "mini" } }; }));
    const linuxbox = on("linuxbox", ["mini", "linuxbox"]);
    expect(peersListWords(linuxbox)).toBeNull();
    expect(nodeCheck(linuxbox).refusals.filter((line) => line.startsWith("holds.peers:"))).toEqual([]);
    const three = on("linuxbox", ["mini", "linuxbox", "macbook"]);
    expect(peersListWords(three)).toMatch(/^is a list of 2 nodes/);
    expect(nodeCheck(three).refusals.filter((line) => line.startsWith("holds.peers:"))).toEqual([expect.stringMatching(/^holds\.peers: is a list of 2 nodes/)]);
    expect(peersListWords(on("linuxbox", ["mini"]))).toBeNull();
  });

  it("L2: the mini is said it at the start only (a warning), never refused at install; the wiring is in the source", async () => {
    const { peersListWords } = await import("../src/systemd/guard.ts");
    const mini = parseConfig(config((d) => { d.node = "mini"; d.holds = { enabled: true, identities: ["anon"], peers: ["linuxbox", "macbook"] }; }));
    expect(nodeCheck(mini).refusals).toEqual([]);
    expect(peersListWords(mini)).toMatch(/^is a list of 2 nodes/);
    const main = readFileSync(resolve("src/main.ts"), "utf8");
    expect(main).toContain('registry.record({ level: "warn", type: "holds.node_check", msg: `holds.peers: ${listed}` })');
  });
});
