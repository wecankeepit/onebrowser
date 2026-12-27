/**
 * The awareness panel's data, M13 Part 2.
 *
 * The owner sits at the mini while the daemon works on the display beside
 * them. This is the list that says what is happening, and it has to be right at
 * a glance rather than complete — a panel that is studied is a panel that
 * failed.
 */
import { describe, expect, it } from "vitest";
import { doingLine, sitesLine, sortRows, type AwarenessRow } from "../src/api/awareness.ts";
import { panelArgs } from "../src/api/awareness-panel.ts";

const row = (over: Partial<AwarenessRow>): AwarenessRow => ({
  profile: "anon",
  state: "running",
  doing: null,
  challenge: null,
  liveUrl: "/ui/live/anon",
  sites: null,
  ...over,
});

describe("the order rows are read in", () => {
  /** A panel is glanced at, so the row that needs a person goes where the eye lands. */
  it("puts a waiting challenge above everything", () => {
    const rows = sortRows([
      row({ profile: "anon", doing: "engine google · 1.0 s" }),
      row({ profile: "pgcmls", challenge: "login — the owner is needed" }),
      row({ profile: "tapesearch" }),
    ]);
    expect(rows.map((r) => r.profile)).toEqual(["pgcmls", "anon", "tapesearch"]);
  });

  it("puts working profiles above idle ones", () => {
    const rows = sortRows([row({ profile: "z" }), row({ profile: "a", doing: "reading x · 2.0 s" })]);
    expect(rows.map((r) => r.profile)).toEqual(["a", "z"]);
  });

  it("falls back to the name, so the list does not shuffle while it is read", () => {
    const rows = sortRows([row({ profile: "tapesearch" }), row({ profile: "anon" }), row({ profile: "pgcmls" })]);
    expect(rows.map((r) => r.profile)).toEqual(["anon", "pgcmls", "tapesearch"]);
  });
});

describe("what a row says it is doing", () => {
  it("says nothing when nothing is running", () => {
    expect(doingLine([])).toBeNull();
  });

  it("names the longest-running thing with its seconds", () => {
    expect(doingLine([{ label: "reading nytimes.com", profile: "pgcmls", seconds: 2.1, kind: "drive" }]))
      .toBe("reading nytimes.com · 2.1 s");
  });

  /** One row per profile, so a profile doing three things counts the rest. */
  it("counts the others rather than growing the row", () => {
    expect(
      doingLine([
        { label: "reading nytimes.com", profile: "pgcmls", seconds: 4, kind: "drive" },
        { label: "live view · pgcmls", profile: "pgcmls", seconds: 1, kind: "live" },
      ]),
    ).toBe("reading nytimes.com · 4.0 s (+1)");
  });
});

describe("how the panel is launched", () => {
  const settings = {
    enabled: true,
    mode: "activity" as const,
    corner: "top-right" as const,
    width: 360,
    display: "main" as const,
  };

  it("points the helper at loopback, never the tailnet", () => {
    expect(panelArgs(settings, 7700)).toContain("http://127.0.0.1:7700/api/awareness");
  });

  it("passes the owner's choices through", () => {
    const args = panelArgs({ ...settings, mode: "always", corner: "bottom-left", width: 420, display: 1 }, 7700);
    expect(args).toEqual(
      expect.arrayContaining(["--mode", "always", "--corner", "bottom-left", "--width", "420", "--display", "1"]),
    );
  });

  /**
   * The windows are parked on the *non*-main display on purpose, so a panel
   * that followed them would be a status light in the room the owner is not
   * in. It goes where they are working.
   */
  it("sits on the display the owner works at, not the one the windows are parked on", () => {
    expect(panelArgs(settings, 7700)).toEqual(expect.arrayContaining(["--display", "main"]));
    expect(panelArgs({ ...settings, display: "last" }, 7700)).toEqual(
      expect.arrayContaining(["--display", "last"]),
    );
  });

  /**
   * The token goes in the environment, never in argv. `ps` is readable by
   * anything on the machine, and this is the token that drives the browser.
   */
  it("never puts the token on the command line", () => {
    expect(panelArgs(settings, 7700).join(" ")).not.toContain("token");
  });
});

/**
 * The sites count on a profile's row, M22.
 *
 * A count and not rows. The panel's one promise is that it scales — the
 * owner expects many more profiles than three — and a `google` profile with
 * 55 sites getting 55 lines on the desktop would destroy the thing rather than
 * extend it. What somebody standing at the machine needs is whether anything
 * needs them; which site is a question for the dashboard.
 */
describe("the sites line on a shared-session profile's row", () => {
  it("says nothing at all for a profile with no sites", () => {
    expect(sitesLine(undefined)).toBeNull();
    expect(sitesLine([])).toBeNull();
  });

  it("counts them, and counts the signed-out ones separately", () => {
    expect(sitesLine([{ last_result: "ok" }])).toBe("1 site");
    expect(sitesLine([{ last_result: "ok" }, { last_result: "ok" }])).toBe("2 sites");
    expect(
      sitesLine([{ last_result: "ok" }, { last_result: "login_required" }, { last_result: null }]),
    ).toBe("3 sites, 1 signed out");
  });

  /**
   * `unknown` is not signed out.
   *
   * An uncalibrated site answers `unknown` on every visit for ever, and
   * counting those as signed out would put a permanent "3 signed out" on the
   * panel for three sites nobody has written a marker for — an alarm that is
   * always on, which is an alarm nobody reads.
   */
  it("does not count an uncalibrated site as signed out", () => {
    expect(sitesLine([{ last_result: "unknown" }, { last_result: "error" }])).toBe("2 sites");
  });
});
