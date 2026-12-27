/**
 * Card WR1 (25 December 2026, after R11, when wsj.com showed linuxbox a bot check): a scheduled check of a library pass meets the ladder (1 h, 6 h, then the
 * owner's look) like a consumer's request does. A wall of this node's own on the profile makes a due check wait, or be the ladder's try, or stop after two; a renewal
 * that is due or a pass within the hour of its end goes as the try; a wall that is only a copy never gates; a login is not a wall of this kind. Any recipe profile.
 * (The run itself, pressed by hand or scheduled, noting the try and sparing the breaker: recipe-run.test.ts.)
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { KeepaliveScheduler } from "../src/keepalive/index.ts";
import { MaintenanceScheduler } from "../src/schedule/maintenance.ts";
import { Registry } from "../src/registry/index.ts";
import { Store, type Challenge } from "../src/store/index.ts";
import { loadRecipes } from "../src/recipes/index.ts";
import { checkGate, noteCheckTry, ownWalls } from "../src/challenge/check-gate.ts";
import { WALL_LADDER_SEC, WALL_OWNER_SEC } from "../src/challenge/ladder.ts";
import { baseConfig, yaml, TEST_QUIET_FILE } from "./helpers.ts";

let runs: string[] = [];
vi.mock("../src/recipes/run.ts", () => ({
  runRefresh: async (_registry: Registry, profile: { id: string }) => {
    runs.push(profile.id);
    return { ok: true, result: { ok: true } };
  },
}));

await loadRecipes();

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-26T12:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const WSJ = "https://www.wsj.com/articles/x";
const PROFILES = [
  { id: "bcpl", class: "subs", cdp_port: 7721, domains: ["wsj.com"], login_urls: ["https://www.wsj.com/login*"], refresh: { recipe: "bcpl-wsj", margin: "6h", params: { catalog_url: "https://catalog.example/", validation_url: "https://catalog.example/v" } }, secrets: { library_card: "env:A", library_password: "env:B", wsj_email: "env:C", wsj_password: "env:D" } },
  { id: "pgcmls", class: "subs", cdp_port: 7711, domains: ["pgcmls.info", "nytimes.com"], login_urls: ["https://pgcmls.info/login*"], refresh: { recipe: "pgcmls-nytimes", margin: "2h", params: { catalog_url: "https://pgcmls.info/", news_suite_url: "https://pgcmls.info/news" } }, secrets: { library_card: "env:A", library_password: "env:B", nyt_email: "env:C", nyt_password: "env:D" } },
];

let store: Store;
let registry: Registry;
function build(): void {
  const doc = baseConfig() as any;
  doc.node = "mini";
  doc.profiles = [doc.profiles[0], ...PROFILES];
  store = new Store(":memory:");
  registry = new Registry({ config: parseConfig(yaml(doc)), store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
}
const scheduler = () => new KeepaliveScheduler({ registry, logger: { info() {}, warn() {}, error() {}, debug() {}, child: () => ({}) } as never });
/** The check of `id` is due, its pass ends `endsInMs` from now. */
const due = (id: string, endsInMs: number | null = 60 * HOUR) =>
  store.setKeepalive({ profile: id, mode: "recipe", last_at: iso(NOW - 6 * HOUR), last_result: "ok", next_at: iso(NOW - 60_000), expires_at: endsInMs === null ? null : iso(NOW + endsInMs) });
/** A wall met `agoMs` ago, on the pass's own site, with `probes` tries since. */
function wall(id: string, agoMs: number, over: { kind?: "captcha" | "rate_limit" | "login"; probes?: number; copiedFrom?: string; url?: string } = {}) {
  vi.setSystemTime(NOW - agoMs);
  const row = registry.raiseChallenge({ profile: id, kind: over.kind ?? "captcha", url: over.url ?? WSJ, reason: "a bot check", during: "refresh" });
  vi.setSystemTime(NOW);
  return row;
}
const types = () => store.recentEvents(200).map((e) => e.type);

beforeEach(() => {
  runs = [];
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  build();
});

describe("the gate, as a rule", () => {
  const row = (over: Record<string, unknown> = {}) => ({ id: "w1", kind: "captcha", url: WSJ, detected_at: iso(NOW - 2 * HOUR), probes: 0, probed_at: null, looked_at: null, copied_from: null, ...over }) as unknown as Challenge;

  it("lets a check go with no wall, and waits for the first hour of a wall just met", () => {
    expect(checkGate([], NOW, false)).toMatchObject({ go: true, early: false });
    const fresh = checkGate([row({ detected_at: iso(NOW - 20 * 60_000) })], NOW, false);
    expect(fresh).toMatchObject({ go: false, stop: false, untilMs: NOW + 40 * 60_000 });
  });
  it("is the try once its hour is due, and the second try six hours after the first", () => {
    expect(checkGate([row()], NOW, false)).toMatchObject({ go: true, early: false });
    const after = row({ probes: 1, probed_at: iso(NOW - 2 * HOUR) });
    expect(checkGate([after], NOW, false)).toMatchObject({ go: false, stop: false, untilMs: NOW + 4 * HOUR });
    expect(checkGate([row({ probes: 1, probed_at: iso(NOW - 7 * HOUR) })], NOW, false)).toMatchObject({ go: true });
  });
  it("goes early, as the try, for a renewal that is due or a pass within the hour of its end", () => {
    const fresh = row({ detected_at: iso(NOW - 20 * 60_000) });
    expect(checkGate([fresh], NOW, true)).toMatchObject({ go: true, early: true });
  });
  it("stops after two tries, for a pass about to end too, and until the owner looks", () => {
    const spent = row({ probes: WALL_LADDER_SEC.length, probed_at: iso(NOW - 7 * HOUR) });
    expect(checkGate([spent], NOW, false)).toMatchObject({ go: false, stop: true });
    expect(checkGate([spent], NOW, true)).toMatchObject({ go: false, stop: true });
    expect(checkGate([{ ...spent, looked_at: iso(NOW - 60_000) }], NOW, false)).toMatchObject({ go: true });
  });
  it("waits for the last of several walls, and one that is spent stops them all", () => {
    const a = row({ id: "a", detected_at: iso(NOW - 2 * HOUR) });
    const b = row({ id: "b", detected_at: iso(NOW - 10 * 60_000) });
    expect(checkGate([a, b], NOW, false)).toMatchObject({ go: false, stop: false, untilMs: NOW + 50 * 60_000 });
    expect(checkGate([a, row({ id: "c", probes: 2, probed_at: iso(NOW - 8 * HOUR) })], NOW, false)).toMatchObject({ go: false, stop: true });
  });
});

describe("which walls count", () => {
  it("a login is the sign-in's business and a copy from the other node says that node was refused, not this one", () => {
    const own = wall("bcpl", 2 * HOUR);
    const login = registry.raiseChallenge({ profile: "bcpl", kind: "login", url: "https://www.wsj.com/login", reason: "a sign-in", during: "keepalive" });
    const copy = registry.raiseChallenge({ profile: "bcpl", kind: "rate_limit", url: "https://www.wsj.com/other", reason: "copied", during: "refresh" });
    store.setCopiedFrom(copy.id, "linuxbox");
    expect(ownWalls(registry, "bcpl").map((r) => r.id)).toEqual([own.id]);
    expect(login.id).not.toBe(own.id);
  });
});

describe("a due check of a library pass, on either recipe profile", () => {
  for (const id of ["bcpl", "pgcmls"]) {
    describe(id, () => {
      it("waits for the ladder's try: not run, its next time is the ladder's, said once", async () => {
        due(id);
        wall(id, 20 * 60_000);
        await scheduler().tick(NOW);
        expect(runs).toEqual([]);
        expect(store.keepalive(id).next_at).toBe(iso(NOW + 40 * 60_000));
        expect(store.recentEvents(50).filter((e) => e.type === "refresh.waits_for_wall")).toHaveLength(1);
        // The same tick again: not due, nothing more said.
        await scheduler().tick(NOW + 60_000);
        expect(runs).toEqual([]);
        expect(store.recentEvents(50).filter((e) => e.type === "refresh.waits_for_wall")).toHaveLength(1);
      });

      it("is the ladder's try when its hour is due: it runs", async () => {
        due(id);
        wall(id, 2 * HOUR);
        await scheduler().tick(NOW);
        expect(runs).toEqual([id]);
      });

      it("runs without waiting for the hour when the pass ends within the hour, or has ended", async () => {
        for (const endsIn of [30 * 60_000, -2 * HOUR]) {
          runs = [];
          build();
          due(id, endsIn);
          wall(id, 20 * 60_000);
          await scheduler().tick(NOW);
          expect(runs, `ends in ${endsIn}`).toEqual([id]);
        }
      });

      it("never runs after two tries, a lapsing pass included, until the owner looks", async () => {
        due(id, 30 * 60_000);
        const row = wall(id, 20 * HOUR);
        store.noteWallProbe(row.id, WALL_LADDER_SEC.length, new Date(NOW - 7 * HOUR));
        await scheduler().tick(NOW);
        expect(runs).toEqual([]);
        expect(store.keepalive(id).next_at).toBe(iso(NOW + WALL_OWNER_SEC * 1000));
        expect(types()).toContain("refresh.stopped_by_wall");
        expect(store.recentEvents(50).filter((e) => e.type.startsWith("notify.") && e.msg.includes("a pass check is waiting on you")).length).toBe(1);
      });

      it("is not held by a copy of the other node's wall, nor by a login", async () => {
        due(id);
        const copy = wall(id, 20 * 60_000);
        store.setCopiedFrom(copy.id, "linuxbox");
        registry.raiseChallenge({ profile: id, kind: "login", url: "https://pgcmls.info/login", reason: "a sign-in", during: "keepalive" });
        await scheduler().tick(NOW);
        expect(runs).toEqual([id]);
      });
    });
  }
});

describe("the check does not sleep past the hour before the pass's end", () => {
  for (const id of ["bcpl", "pgcmls"]) {
    it(`${id}: a wall whose next try is 6 h away and a pass that ends in 4 h: the next time is the end less an hour, and then it runs as the try`, async () => {
      due(id, 4 * HOUR);
      const row = wall(id, 2 * HOUR);
      store.noteWallProbe(row.id, 1, new Date(NOW));
      await scheduler().tick(NOW);
      expect(runs).toEqual([]);
      expect(store.keepalive(id).next_at).toBe(iso(NOW + 3 * HOUR));
      // Not later than the ladder's own time when that is sooner.
      runs = [];
      build();
      due(id, 40 * HOUR);
      const other = wall(id, 20 * 60_000);
      await scheduler().tick(NOW);
      expect(store.keepalive(id).next_at).toBe(iso(NOW + 40 * 60_000));
      expect(other.id).toBeTruthy();
      // At the hour before the end the check goes, without waiting for the ladder.
      runs = [];
      build();
      due(id, 4 * HOUR);
      const again = wall(id, 2 * HOUR);
      store.noteWallProbe(again.id, 1, new Date(NOW));
      await scheduler().tick(NOW);
      vi.setSystemTime(NOW + 3 * HOUR + 1000);
      await scheduler().tick(NOW + 3 * HOUR + 1000);
      expect(runs.filter((run) => run === id)).toEqual([id]);
    });
  }
});

describe("the owner's look brings the put-off check forward, once, and only that time", () => {
  it("after the stop, a look (or the wall's close) makes the check due at once; an ordinary schedule is never shortened", async () => {
    due("bcpl");
    const row = wall("bcpl", 30 * HOUR);
    store.noteWallProbe(row.id, WALL_LADDER_SEC.length, new Date(NOW - 7 * HOUR));
    await scheduler().tick(NOW);
    expect(store.keepalive("bcpl").next_at).toBe(iso(NOW + WALL_OWNER_SEC * 1000));
    registry.acknowledgeAttention(row.id);
    expect(store.keepalive("bcpl").next_at).toBe(iso(NOW));
    expect(store.recentEvents(100).filter((e) => e.type === "refresh.released_by_look")).toHaveLength(1);
    // Once: a second look moves nothing.
    store.setKeepalive({ ...store.keepalive("bcpl"), next_at: iso(NOW + 5 * HOUR) });
    registry.acknowledgeAttention(row.id);
    expect(store.keepalive("bcpl").next_at).toBe(iso(NOW + 5 * HOUR));
  });

  it("a wait's time is brought forward by the wall closing, a time something else set is not", async () => {
    due("pgcmls");
    const row = wall("pgcmls", 20 * 60_000);
    await scheduler().tick(NOW);
    expect(store.keepalive("pgcmls").next_at).toBe(iso(NOW + 40 * 60_000));
    registry.resolveChallengeAs(row.id, "auto", "a page came through");
    expect(store.keepalive("pgcmls").next_at).toBe(iso(NOW));
    // The same, but the schedule moved after the gate set it (a run's own next time): the close leaves it alone.
    build();
    due("pgcmls");
    const second = wall("pgcmls", 20 * 60_000);
    await scheduler().tick(NOW);
    store.setKeepalive({ ...store.keepalive("pgcmls"), next_at: iso(NOW + 9 * HOUR) });
    registry.resolveChallengeAs(second.id, "auto", "a page came through");
    expect(store.keepalive("pgcmls").next_at).toBe(iso(NOW + 9 * HOUR));
  });

  it("a keep-alive's own schedule, with no gate in it, is never shortened by a look", () => {
    store.setKeepalive({ profile: "bcpl", mode: "recipe", last_at: iso(NOW - HOUR), last_result: "ok", next_at: iso(NOW + 4 * HOUR), expires_at: iso(NOW + 60 * HOUR) });
    const row = wall("bcpl", 30 * HOUR);
    registry.acknowledgeAttention(row.id);
    expect(store.keepalive("bcpl").next_at).toBe(iso(NOW + 4 * HOUR));
  });
});

describe("the day's sweep leaves the wall that stops a pass's check (repair 9)", () => {
  const sweep = async () => {
    const maintenance = new MaintenanceScheduler({ registry, logger: { info() {}, warn() {}, error() {}, debug() {}, child: () => ({}) } as never });
    return (await maintenance.tick(NOW)).challenges_abandoned;
  };

  it("an own captcha or rate limit of a recipe profile, both tries used, nobody has looked: kept, and the gate still stops the check", async () => {
    due("bcpl");
    const row = wall("bcpl", 30 * HOUR);
    store.noteWallProbe(row.id, WALL_LADDER_SEC.length, new Date(NOW - 7 * HOUR));
    expect(await sweep()).toEqual([]);
    expect(store.challenge(row.id)!.resolved_at).toBeNull();
    await scheduler().tick(NOW);
    expect(runs.filter((run) => run === "bcpl")).toEqual([]);
    expect(types()).toContain("refresh.stopped_by_wall");
  });

  it("a look the ladder no longer counts (two tries since) does not let it go: held again, as the ladder reads it", async () => {
    const row = wall("bcpl", 30 * HOUR);
    store.noteOwnerLooked(row.id, new Date(NOW - 20 * HOUR));
    store.noteWallProbe(row.id, WALL_LADDER_SEC.length, new Date(NOW - 7 * HOUR));
    expect(await sweep()).toEqual([]);
    expect(store.challenge(row.id)!.resolved_at).toBeNull();
    // A look after the last try is counted: the ladder takes one try at once, and the wall goes as any other.
    store.noteOwnerLooked(row.id, new Date(NOW - 2 * HOUR));
    expect(await sweep()).toContain(row.id);
  });

  it("any other wall goes as before: tries left, a look, a copy, a login, a profile with no recipe", async () => {
    const fewer = wall("bcpl", 30 * HOUR);
    store.noteWallProbe(fewer.id, 1, new Date(NOW - 7 * HOUR));
    const looked = wall("pgcmls", 30 * HOUR);
    store.noteWallProbe(looked.id, WALL_LADDER_SEC.length, new Date(NOW - 7 * HOUR));
    store.noteOwnerLooked(looked.id, new Date(NOW - 2 * HOUR));
    const copy = wall("bcpl", 30 * HOUR, { kind: "rate_limit", url: "https://www.wsj.com/other" });
    store.setCopiedFrom(copy.id, "linuxbox");
    store.noteWallProbe(copy.id, WALL_LADDER_SEC.length, new Date(NOW - 7 * HOUR));
    const login = wall("pgcmls", 30 * HOUR, { kind: "login", url: "https://pgcmls.info/login" });
    const abandoned = await sweep();
    for (const row of [fewer, looked, copy, login]) expect(abandoned, row.id).toContain(row.id);
  });
});

describe("the owner is told once per wall", () => {
  it("one notice for a wall however many days it stands, kept where a restart and a take-over find it", async () => {
    due("bcpl");
    const row = wall("bcpl", 30 * HOUR);
    store.noteWallProbe(row.id, WALL_LADDER_SEC.length, new Date(NOW - 7 * HOUR));
    await scheduler().tick(NOW);
    await new Promise((done) => setTimeout(done, 5));
    const subject = `wall-check:${row.id}`;
    // The test's notifier is switched off ("suppressed"): that is no notice told, but the stop's event is said, once.
    expect(store.noticesTold().has(subject)).toBe(false);
    expect(store.noticesTold().has(`wall-check-event:${row.id}`)).toBe(true);
    const stops = () => store.recentEvents(200).filter((e) => e.type === "refresh.stopped_by_wall").length;
    expect(stops()).toBe(1);
    // A day later, and after a restart (a new scheduler on the same store): the wall is still there, the event is not said again (the notice is tried again, being never sent).
    store.setKeepalive({ ...store.keepalive("bcpl"), next_at: iso(NOW - 1000) });
    await scheduler().tick(NOW + 25 * HOUR);
    expect(stops()).toBe(1);
    expect(runs).toEqual([]);
  });
  it("an end that cannot be true is no end in the stop's words and the wait's clamp (repair 13)", async () => {
    const spy = vi.spyOn(registry, "notify").mockResolvedValue("sent");
    due("bcpl", 8_760 * HOUR);
    const row = wall("bcpl", 30 * HOUR);
    store.noteWallProbe(row.id, WALL_LADDER_SEC.length, new Date(NOW - 7 * HOUR));
    await scheduler().tick(NOW);
    expect(JSON.stringify(spy.mock.calls[0])).toContain("When the pass ends is not known here");
    expect(store.recentEvents(200).find((e) => e.type === "refresh.stopped_by_wall")!.msg).toContain("when the pass ends is not known here");
  });
  for (const [answer, tries] of [["suppressed", 2], ["failed", 2], ["sent", 1]] as const) {
    it(`only a notice that was sent counts as told: notify says "${answer}", so it is tried ${tries} time(s) over two days`, async () => {
      const spy = vi.spyOn(registry, "notify").mockResolvedValue(answer);
      due("bcpl");
      const row = wall("bcpl", 30 * HOUR);
      store.noteWallProbe(row.id, WALL_LADDER_SEC.length, new Date(NOW - 7 * HOUR));
      await scheduler().tick(NOW);
      store.setKeepalive({ ...store.keepalive("bcpl"), next_at: iso(NOW - 1000) });
      await scheduler().tick(NOW + 25 * HOUR);
      expect(spy.mock.calls.length).toBe(tries);
      expect(store.recentEvents(200).filter((e) => e.type === "refresh.stopped_by_wall").length).toBe(1);
    });
  }
  it("and the try noted by the run takes a step on the row, an early one too, never past the last", () => {
    const row = wall("pgcmls", 20 * 60_000);
    expect(noteCheckTry(registry, "pgcmls", NOW)).toBe(true);
    expect(store.challenge(row.id)!.probes).toBe(1);
    noteCheckTry(registry, "pgcmls", NOW + HOUR);
    noteCheckTry(registry, "pgcmls", NOW + 2 * HOUR);
    expect(store.challenge(row.id)!.probes).toBe(WALL_LADDER_SEC.length);
    expect(noteCheckTry(registry, "bcpl", NOW)).toBe(false);
  });
});
