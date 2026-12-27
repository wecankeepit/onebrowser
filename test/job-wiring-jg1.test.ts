/**
 * Card JG1 (23 December 2026): every place `src/main.ts` hands a job's gate to a part of the daemon has a test. The gates are tested where they are made
 * (`jobs-j1a`, V5, `job-payments-p4`); what no test saw was which gate `main.ts` gave which part, because no test runs `main.ts`. Now `main.ts` names no job:
 * it builds `jobHookups(jobGate)` once and gives each part its own member. This file checks, with a gate that records what it is asked, that each member asks
 * the job it should, and reads `main.ts` (as the AB1f3 wiring tests do) to see that each part takes its own member and nothing else is wired to the gate.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BMORETGIF_JOB } from "../src/bmoretgif/mirror.ts";
import { FEEDS_JOB, jobHookups } from "../src/holds/job-wiring.ts";

const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
const lines = main.split("\n");

/** The text of a constructor call or object block that starts at the first line holding `start`: that line, or down to the line that closes it at the same indent. */
function blockAt(start: string): string {
  const at = lines.findIndex((line) => line.includes(start));
  expect(at, start).toBeGreaterThan(-1);
  expect(lines.filter((line) => line.includes(start)), `${start} appears once`).toHaveLength(1);
  const line = lines[at]!;
  if (/[;,]\s*$/.test(line) && !/[({]\s*$/.test(line)) return line;
  const indent = line.match(/^ */)![0].length;
  const end = lines.findIndex((l, i) => i > at && new RegExp(`^ {${indent}}[})\\]]`).test(l));
  return lines.slice(at, end + 1).join("\n");
}

describe("what each member of the hookups asks", () => {
  function recording() {
    const asked: string[] = [];
    const gate = (job: string): string | null => (asked.push(job), job === "held" ? "held elsewhere" : null);
    return { asked, hooks: jobHookups(gate) };
  }

  it("the feeds ask `feeds`, bmoreTGIF's parts ask `bmoretgif`, whichever way they are called", () => {
    const { asked, hooks } = recording();
    hooks.feeds();
    hooks.bmoretgif();
    expect(asked).toEqual([FEEDS_JOB, BMORETGIF_JOB]);
    expect([FEEDS_JOB, BMORETGIF_JOB]).toEqual(["feeds", "bmoretgif"]);
  });

  it("the parts that name their own job pass it on as given, and what the gate says comes back as it was", () => {
    const { asked, hooks } = recording();
    for (const member of [hooks.pages, hooks.mirror, hooks.seatsReading, hooks.payments, hooks.failing]) {
      expect(member("job-x")).toBeNull();
      expect(member("held")).toBe("held elsewhere");
    }
    expect(asked).toEqual(["job-x", "held", "job-x", "held", "job-x", "held", "job-x", "held", "job-x", "held"]);
  });

  it("the answer of a job that is held elsewhere is the gate's own sentence, for the single-job members too", () => {
    const hooks = jobHookups((job) => (job === "feeds" ? "job-feeds: held by linuxbox" : null));
    expect(hooks.feeds()).toBe("job-feeds: held by linuxbox");
    expect(hooks.bmoretgif()).toBeNull();
  });
});

describe("main.ts hands each part its own member, and names no job", () => {
  it("`jobGate` is made once and is used only to make the hookups", () => {
    expect(main.match(/\bjobGate\b/g)).toHaveLength(2);
    expect(main).toMatch(/const hooks = jobHookups\(jobGate\);/);
    expect(main.match(/jobIdentity\(|jobBlock\(/g) ?? []).toHaveLength(2); // the two inside jobGate itself
  });

  it("the feeds' scheduler is given the feeds' hookup", () => {
    expect(blockAt("const feedScheduler = store.feedScheduler(")).toContain("hooks.feeds);");
  });

  it("the front page and its pages are given the pages' hookup", () => {
    expect(blockAt("const frontPages = new FrontPages({")).toContain("jobBlocked: hooks.pages,");
  });

  it("bmoreTGIF's mirror, its make's route, and the twin's two listeners are given bmoreTGIF's hookups", () => {
    expect(blockAt("const bmoretgifMirror = gatedMirror({")).toMatch(/\}, hooks\.mirror\);$/);
    expect(blockAt("    bmoretgif: {")).toContain("jobBlocked: hooks.bmoretgif,");
    expect(blockAt("runRequests = new RunRequests(")).toContain("jobBlocked: hooks.bmoretgif");
    expect(blockAt("sourcesRequests = new SourcesRequests({")).toContain("jobBlocked: hooks.bmoretgif,");
    expect(main.match(/jobBlocked: hooks\.bmoretgif/g)).toHaveLength(3);
  });

  it("the seats' reading and payments are given theirs, and QF1 asks by the job's name", () => {
    expect(blockAt("const seatsReading = new SeatsReadingGate(")).toContain("gate: hooks.seatsReading,");
    expect(blockAt("const paymentsJob = new PaymentsJob(")).toContain("gate: hooks.payments,");
    expect(blockAt("const failing = new Failing({")).toContain("hooks.failing(identity.slice(JOB_PREFIX.length))");
  });

  it("the hermes battery and its follower are given the readings job's hookup, and it asks `seats-reading`", () => {
    expect(blockAt("const battery = new BatteryScheduler({")).toContain("blocked: hooks.battery,");
    expect(main.match(/blocked: hooks\.battery,/g)).toHaveLength(2);
    const asked: string[] = [];
    jobHookups((job) => (asked.push(job), null)).battery();
    expect(asked).toEqual(["seats-reading"]);
  });

  it("every member of the hookups is used, and each by the part it is for", () => {
    for (const member of ["feeds", "pages", "bmoretgif", "mirror", "seatsReading", "payments", "battery", "failing"]) expect(main, member).toMatch(new RegExp(`hooks\\.${member}\\b`));
    expect(Object.keys(jobHookups(() => null)).sort()).toEqual(["battery", "bmoretgif", "failing", "feeds", "mirror", "pages", "payments", "seatsReading"]);
  });
});
