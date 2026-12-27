/**
 * What the daemon says it is doing, M13 Part 2.
 *
 * The owner asked to be able to tell from the machine itself whether the
 * daemon is working. Two surfaces read this — the idle page in each profile's
 * window, and the awareness panel — and they read the same log, so they cannot
 * disagree in the moment someone is standing at the keyboard trying to work out
 * which to believe.
 */
import { describe as suite, expect, it } from "vitest";
import { ActivityLog, describe as line, LINGER_MS } from "../src/policy/activity.ts";

suite("what is running", () => {
  const clock = () => {
    let now = 1_000_000;
    return { now: () => now, advance: (ms: number) => (now += ms) };
  };

  it("says nothing when nothing is happening", () => {
    const log = new ActivityLog();
    expect(log.lines()).toEqual([]);
    expect(log.busy()).toBe(false);
  });

  it("names what is running and for how long", () => {
    const c = clock();
    const log = new ActivityLog(c.now);
    log.begin("engine google_videos", "anon");
    c.advance(2100);
    expect(log.lines()).toEqual([
      { label: "engine google_videos", profile: "anon", seconds: 2.1, kind: "drive" },
    ]);
  });

  it("puts the longest-running first, which is the one worth reading", () => {
    const c = clock();
    const log = new ActivityLog(c.now);
    log.begin("reading nytimes.com", "pgcmls");
    c.advance(4000);
    log.begin("engine google", "anon");
    c.advance(500);
    expect(log.lines().map((l) => l.label)).toEqual(["reading nytimes.com", "engine google"]);
  });

  it("narrows to one profile, which is what an idle page shows", () => {
    const log = new ActivityLog();
    log.begin("engine google", "anon");
    log.begin("refresh pgcmls", "pgcmls");
    expect(log.lines("pgcmls").map((l) => l.label)).toEqual(["refresh pgcmls"]);
  });

  it("forgets work that has finished", () => {
    const log = new ActivityLog();
    const id = log.begin("keepalive pgcmls", "pgcmls");
    log.end(id);
    expect(log.lines()).toEqual([]);
  });

  it("does not confuse two runs of the same thing", () => {
    const log = new ActivityLog();
    const first = log.begin("engine google", "anon");
    log.begin("engine google", "anon");
    log.end(first);
    expect(log.lines()).toHaveLength(1);
  });

  /**
   * Consumer work arrives as a string of short runs. A panel that vanished
   * between them would be worse than no panel, so "busy" lingers.
   */
  it("stays busy for a moment after the last thing ends", () => {
    const c = clock();
    const log = new ActivityLog(c.now);
    const id = log.begin("engine google", "anon");
    log.end(id);
    expect(log.busy()).toBe(true);
    c.advance(LINGER_MS - 100);
    expect(log.busy()).toBe(true);
    c.advance(200);
    expect(log.busy()).toBe(false);
  });

  it("remembers when the last thing ended, for an idle page's last activity", () => {
    const c = clock();
    const log = new ActivityLog(c.now);
    const id = log.begin("engine google", "anon");
    c.advance(1000);
    log.end(id);
    expect(log.lastEndedAt).toBe(c.now());
  });

  it("ignores an end that names nothing, rather than moving the clock", () => {
    const log = new ActivityLog();
    log.end(999);
    expect(log.lastEndedAt).toBeNull();
  });

  it("prints a line the way the owner reads it", () => {
    expect(line({ label: "fetching tapesearch", profile: "tapesearch", seconds: 2.1, kind: "drive" }))
      .toBe("fetching tapesearch · 2.1 s");
  });
});

/**
 * Not restarting under a reader.
 *
 * On 7 September 2026 a restart landed while the owner was reading an
 * article through the reading proxy on their phone. The assets went 503 under
 * the page, and the article they tapped next was the first request a fresh
 * Chrome made to the site, which came back 403 and cost an afternoon. The
 * daemon knew it was busy and nobody asked it.
 */
suite("whether it is safe to stop", () => {
  const clock = () => {
    let now = 1_000_000;
    return { now: () => now, advance: (ms: number) => (now += ms) };
  };

  it("is quiet when nothing has ever happened", () => {
    expect(new ActivityLog().quietFor(60_000)).toBe(true);
  });

  it("is not quiet while something is running, however long it has run", () => {
    const c = clock();
    const log = new ActivityLog(c.now);
    log.begin("reading nytimes.com", "pgcmls");
    c.advance(10 * 60_000);
    expect(log.quietFor(60_000)).toBe(false);
  });

  /**
   * The minute matters. A reader who has just finished one article is about to
   * tap the next, and the daemon that restarts in that gap is the daemon that
   * hands them a cold Chrome.
   */
  it("stays unquiet for a minute after the last thing ended", () => {
    const c = clock();
    const log = new ActivityLog(c.now);
    const id = log.begin("reading nytimes.com", "pgcmls");
    log.end(id);
    expect(log.quietFor(60_000)).toBe(false);
    c.advance(59_000);
    expect(log.quietFor(60_000)).toBe(false);
    c.advance(2_000);
    expect(log.quietFor(60_000)).toBe(true);
  });

  it("answers about the window it was asked about, not a fixed one", () => {
    const c = clock();
    const log = new ActivityLog(c.now);
    log.end(log.begin("engine google", "anon"));
    c.advance(5_000);
    expect(log.quietFor(1_000)).toBe(true);
    expect(log.quietFor(60_000)).toBe(false);
  });
});
