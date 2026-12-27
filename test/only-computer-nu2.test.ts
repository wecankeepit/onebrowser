/**
 * Card NU2: a computer whose settings say `only_computer: true` does everything the accounts on it allow, with no holds and no other machine: its jobs, its pages, its sign-ins' keep-alives,
 * its readings, its payments. Without the line a computer that isn't the mini goes on leaving the unshared work, and the mini goes on doing it.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { parseConfig, type ResolvedConfig } from "../src/config/load.ts";
import { firstConfigText } from "../src/config/first.ts";
import { usedElsewhere } from "../src/holds/gate.ts";
import { jobBlock } from "../src/holds/jobs.ts";
import { doesUnshared, isMini } from "../src/holds/mini.ts";
import { PaymentsBeat, PaymentsJob } from "../src/holds/payments-job.ts";
import { SEAT_IDENTITY, SeatsReadingGate } from "../src/holds/seats-reading-job.ts";
import { ABCD_VIDEO } from "../src/holds/state.ts";
import { Leases } from "../src/seats/bridge/lease.ts";
import { nodeCheck, nodeMissingWords, onlyComputerWords } from "../src/systemd/guard.ts";

/** A made-up person's computer: a page, a subscription kept alive with its own sign-in, chat sites that are read, payments, a client's queue. */
const text = (head: string) => `version: 1
${head}
front_page: { enabled: true, api_key: "env:NOT_THERE", sources: [ { id: news, label: News, profile: anon, url: "https://news.example/" } ] }
seats: { read_every_days: 1 }
payments: { publish: true, spend: true }
profiles:
  - { id: anon, class: anon, cdp_port: 7710 }
  - { id: paper, class: subs, cdp_port: 7711, domains: [paper.example], keepalive: { url: "https://paper.example/", every: 24h, signed_in_when: "#account" } }
`;
const config = (head: string): ResolvedConfig => parseConfig(text(head));
const JOBS = ["feeds", "front-page", "bmoretgif", "seats-reading", "payments", "localnews"];

/** What this computer does by itself, by the functions main.ts asks. */
function does(c: ResolvedConfig) {
  const gate = (job: string) => jobBlock(null, job, c.node, undefined, c.only_computer);
  const reading = new SeatsReadingGate({ node: c.node, config: () => c, gate, holds: () => null });
  const payments = new PaymentsJob({ config: () => c, gate, holds: () => null });
  return {
    jobs: JOBS.filter((job) => gate(job) === null),
    sites: (["chatgpt.com", "claude.ai", "gemini.google.com"] as const).filter((site) => reading.allows(site)),
    seat: !usedElsewhere(null, SEAT_IDENTITY["claude.ai"], c.node, c.only_computer),
    video: !usedElsewhere(null, ABCD_VIDEO, c.node, c.only_computer),
    payments: payments.role(),
    write: payments.writeBlocked(),
    warned: nodeCheck(c, { running: true }).refusals,
  };
}

const ALL = { jobs: JOBS, sites: ["chatgpt.com", "claude.ai", "gemini.google.com"], seat: true, video: true, payments: "ungoverned", write: null, warned: [] };

describe("a computer on its own", () => {
  it("does all of it, whatever its name, and exactly what the mini does with nothing shared", () => {
    expect(does(config("node: mini"))).toEqual(ALL);
    for (const head of ["node: desk\nonly_computer: true", "only_computer: true", "node: mini\nonly_computer: true"]) expect(does(config(head)), head).toEqual(ALL);
  });

  it("is told nothing of a missing name, and its installer refuses nothing", () => {
    const c = config("only_computer: true");
    expect(nodeMissingWords(c)).toBeNull();
    expect(nodeCheck(c).refusals).toEqual([]);
    expect(onlyComputerWords(c)).toBeNull();
  });

  it("without the line leaves it all, as before, and the installer and the start name the line", () => {
    const c = config("node: desk");
    expect(does(c)).toMatchObject({ jobs: [], sites: [], seat: false, video: false, payments: "blocked" });
    expect(nodeCheck(c).refusals.length).toBeGreaterThan(0);
    expect(onlyComputerWords(c)).toMatch(/^if no other computer.*`only_computer: true`/);
    expect(onlyComputerWords(config("node: desk\nholds: { enabled: true, identities: [anon], peers: [mini] }"))).toBeNull();
    expect(config("node: desk\nonly_computer: false").only_computer).toBeUndefined();
  });

  it("does the spend, the sealing and the profile in its own beat", async () => {
    const pass = vi.fn(async () => undefined);
    const patch = vi.fn(async () => undefined);
    const beat = (c: ResolvedConfig) => {
      const job = new PaymentsJob({ config: () => c, gate: (j) => jobBlock(null, j, c.node, undefined, c.only_computer), holds: () => null });
      return new PaymentsBeat({ job, session: () => ({ store: { patch } as never, owner: "o" }), spend: { pass }, sealer: { pass }, profile: async () => ({ a: 1 }), record: () => undefined });
    };
    await beat(config("node: desk")).tick();
    expect([pass, patch].map((f) => f.mock.calls.length)).toEqual([0, 0]);
    await beat(config("node: desk\nonly_computer: true")).tick();
    expect([pass, patch].map((f) => f.mock.calls.length)).toEqual([2, 1]);
  });

  it("takes a panel's grouped request, which has nowhere else to go", () => {
    const grouped = { body: { group: "g" } };
    expect(new Leases({ node: "desk", record: () => undefined }).mine(grouped)).toBe(false);
    expect(new Leases({ node: "desk", record: () => undefined, only: () => true }).mine(grouped)).toBe(true);
  });

  it("a first start says it", () => {
    const c = parseConfig(firstConfigText("desk"));
    expect(c.only_computer).toBe(true);
    expect(doesUnshared(c)).toBe(true);
    expect(isMini(c.node)).toBe(false);
  });
});

describe("the line beside another computer doesn't count, since both would then do the work", () => {
  it.each([
    ["holds: { enabled: true, identities: [anon], peers: [mini] }", "holds.enabled, holds.peers"],
    ["holds: { peers: { mini: [anon] }, identities: [anon] }", "holds.peers"],
    ["node_keys: { names: [SOME_KEY] }", "node_keys.names"],
    ["node_keys: { files: [gog-client] }", "node_keys.files"],
    ["programs: { enabled: true, surfaces: { codex: { parallel: 1, parallel_account: 2, parallel_peers: { mini: 1 } } } }", "programs.surfaces.codex.parallel_peers"],
  ])("%s", (more, paths) => {
    const c = parseConfig(`version: 1\nnode: desk\nonly_computer: true\n${more}`);
    expect(c.only_computer).toBeUndefined();
    expect(doesUnshared(c)).toBe(false);
    expect(onlyComputerWords(c)).toMatch(/doesn't count here.*the holds decide/);
    expect(onlyComputerWords(c)).toContain(`${paths} says`);
    // As if it weren't there.
    const { onlyComputerIgnored: _, raw: _raw, ...without } = c;
    const { raw: _other, ...plain } = parseConfig(`version: 1\nnode: desk\n${more}`);
    expect(without).toEqual(plain);
  });

  it("a second computer that starts on the first settings is told when to change the line", () => {
    expect(firstConfigText("desk")).toContain("only_computer: true  # set this to false if onebrowser already runs on another computer with the same accounts");
  });
});

it("main.ts asks for the unshared work in one way: `isMini` stays only for what goes by the name", () => {
  const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
  expect(main.split("\n").filter((line) => /\bisMini\(/.test(line)).map((line) => line.trim().split(/[:(]/)[0])).toEqual(["keyOptional", "importsConfig", "if "]);
  for (const call of main.matchAll(/usedElsewhere\(([^;]*)\)/g)) expect(call[1]).toContain("only_computer");
});
