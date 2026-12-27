/**
 * Does starting a profile bring its window forward? M21, measured.
 *
 * Handing the keyboard back inside the start fixed the *fault* — the monitor no
 * longer finds a window frontmost with nothing running, and `focus.taken_back`
 * has been zero across every restart since. What it did not fix is the raise
 * itself: the live trail still shows "starting wired took focus 0.4s in; handed
 * it back", several times per restart, and profiles now sleep and wake many
 * times a day. Half a second of stolen keyboard on a timer is still the daemon
 * interrupting the owner, and M13's rule is that it does not.
 *
 * **This file is a measurement first.** It runs headed, samples the frontmost
 * application every 100 ms through the same helper the focus monitor uses, and
 * prints what it saw. The assertion is opt-in, `ONEBROWSER_RAISE_MUST_HOLD=1`:
 * "this is fixed, fail if it is not". Since 4 October 2026 it holds (below), so
 * run it with the assertion on after any change to how Chrome is launched.
 *
 * Run it with:
 *   ONEBROWSER_HEADED=1 ONEBROWSER_RAISE_MUST_HOLD=1 npx vitest run test/start-does-not-raise.e2e.test.ts
 *
 * It skips unless headed: a headless Chrome has no window to raise, so running
 * it that way would prove nothing while passing.
 *
 * ## What it measured on 15 September, and what that does not prove
 *
 * A single start, on a **fresh** profile directory, serving a page that
 * actually paints: the daemon's Chrome was frontmost in **0 of 85 samples**
 * over ten seconds. The control passed in the same run — a deliberate
 * `activatePid` was seen in 18 of 18 — so the harness can see a raise and did
 * not see one.
 *
 * The live daemon raises anyway. At 20:14:50 that day, waking
 * `social-linkedin` logged "starting social-linkedin took focus 0.5s in". A
 * single start, the same code path, and the opposite result.
 *
 * So on that day this file did not reproduce the thing it is named for. The
 * difference it pointed at was the profile directory: the live profiles have
 * window and session state that Chrome restores at launch, and this one is
 * created empty for every run.
 *
 * ## What settled it, 4 October 2026
 *
 * A 50 ms watch of the frontmost application beside one live start of `wired`
 * (old code): Chrome came forward about 0.43 s after `open -g`, before CDP was
 * up and before the daemon had done anything to it, and held the keyboard about
 * 300 ms until the guard handed it back. A scratch Chrome launched `open -g -j`
 * raised at +449 ms too. So the raise was Chrome opening its own first window;
 * neither `-g` nor `-j` stops it, and the guard's rows without "N s in" were the
 * same raise caught only by its end-of-operation check, between two of the
 * monitor's 500 ms samples.
 *
 * The fix is `--no-startup-window` after all (flags.ts) with the supervisor
 * opening the first window itself over CDP, `background: true`, at the park
 * rectangle (window.ts, `openFirstWindow`; a529334). Measured the same evening,
 * with the owner at the machine:
 *
 *   - the restart that shipped it: 0 of 3 relaunches raised (801 samples at
 *     50 ms; no `focus.guard_returned` rows), where every earlier restart that
 *     day had 3 of 3;
 *   - this file, headed, with the assertion on: 0 of 87 (fresh profile) and
 *     0 of 86 (profile with a window to restore), controls 18 of 18 each;
 *   - one live `wired` start: 0 of 600 samples.
 *
 * The "window to restore" case below is the one that discriminates: it is what
 * the live profiles have, and it is what raised before.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { pino } from "pino";
import { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { profileDataDir } from "../src/paths.ts";
import { parseConfig, type ResolvedProfile } from "../src/config/load.ts";
import { activatePid, frontmost, type Front } from "../src/policy/focus.ts";
import { baseConfig, refuseIfQuiet, removeTestProfileDir, yaml } from "./helpers.ts";
import { TEARDOWN_MS } from "./helpers.ts";
import { closeServer } from "../src/api/server.ts";

const PROFILE = "e2eraise";
const CDP_PORT = 7932;
const logger = pino({ level: "silent" });

/** How long to watch after the start returns, and how often to look. */
const WATCH_MS = 10_000;
const SAMPLE_MS = 100;

/** Only fail on a raise when somebody has said they expect it to be fixed. */
const MUST_HOLD = process.env["ONEBROWSER_RAISE_MUST_HOLD"] === "1";
const HEADED = process.env["ONEBROWSER_HEADED"] === "1";

let profile: ResolvedProfile;
let supervisor: ChromeSupervisor;
let fixture: Server;
let origin: string;

function configText(): string {
  const doc = baseConfig() as Record<string, unknown>;
  doc["profiles"] = [
    (doc["profiles"] as unknown[])[0],
    // `subs`, because exactly one `anon` is allowed and the base config has it.
    // The class is irrelevant here: what is being measured is what a window
    // does when Chrome starts, which is the same for every profile.
    { id: PROFILE, class: "subs", cdp_port: CDP_PORT, domains: ["raise.localhost"] },
  ];
  return yaml(doc);
}

beforeAll(async () => {
  refuseIfQuiet();
  profile = parseConfig(configText()).profiles.find((p) => p.id === PROFILE)!;

  /**
   * A page of our own, which paints.
   *
   * The first version pointed the idle page at the live daemon for a profile
   * that daemon has never heard of, so nothing rendered — and the suspicion
   * being tested is that the raise comes with the first paint. A harness whose
   * page fails to load measures a start the daemon never performs and reports
   * zero for the wrong reason.
   */
  fixture = createServer((_request, response) => {
    response
      .writeHead(200, { "content-type": "text/html; charset=utf-8" })
      .end("<!doctype html><title>idle</title><h1>idle</h1>");
  });
  await new Promise<void>((resolve) => fixture.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(fixture.address() as AddressInfo).port}`;
});

/**
 * Between cases, not only at the end. The second case is about what a profile
 * directory carries into a start, so it has to begin from a directory it
 * controls rather than from whatever the first case left behind.
 */
afterEach(async () => {
  await supervisor?.stop().catch(() => undefined);
  await removeTestProfileDir(profileDataDir(PROFILE)).catch(() => undefined);
}, TEARDOWN_MS);

afterAll(async () => {
  await closeServer(fixture!);
}, TEARDOWN_MS);

/**
 * Sample the frontmost application while something happens.
 *
 * Through `frontmost()` rather than a screenshot or a CDP query, because that
 * is the same helper the focus monitor uses to decide: if this cannot see the
 * raise, neither can the thing that acts on it, and a measurement the daemon
 * cannot reproduce is not evidence about the daemon.
 */
async function watchFrontmost(
  during: () => Promise<void>,
  forMs = WATCH_MS,
): Promise<{ samples: Front[]; ours: Front[] }> {
  const samples: Front[] = [];
  let stop = false;
  const sampling = (async () => {
    const until = Date.now() + forMs;
    while (!stop && Date.now() < until) {
      const front = await frontmost().catch(() => null);
      if (front) samples.push(front);
      await new Promise((r) => setTimeout(r, SAMPLE_MS));
    }
  })();

  await during();
  // Keep watching after the start returns: the raise this is about happens when
  // the first page finishes painting, which is after `start()` resolves.
  await sampling;
  stop = true;

  const pid = supervisor?.pid ?? -1;
  return { samples, ours: samples.filter((s) => s.pid === pid) };
}

/**
 * `describe.skipIf(!HEADED)` skipped with `HEADED` true, in this version of
 * vitest, which is a suite that passes by never running — the failure mode this
 * file is otherwise careful about. A plain conditional says what it means.
 */
const suite = HEADED ? describe : describe.skip;

suite("starting a profile with another application frontmost", () => {
  it("records whether the daemon's Chrome ever comes forward", async () => {
    const before = await frontmost();
    expect(before, "no frontmost application; is a window server available?").not.toBeNull();

    /**
     * **With an idle page**, because that is what the daemon does and the
     * suspicion is that the raise comes with the first paint rather than with
     * the launch. A harness that starts a Chrome which never navigates is
     * measuring a start the daemon never performs, and would report zero for
     * the wrong reason — which is the shape of the two harnesses that disagreed
     * about focus on 7 September.
     */
    supervisor = new ChromeSupervisor({
      profile,
      logger,
      windowIndex: 13,
      headless: false,
      idlePageUrl: `${origin}/idle`,
    });
    const { samples, ours } = await watchFrontmost(async () => {
      await supervisor.start();
    });

    /**
     * Printed, always. Two ad-hoc harnesses disagreed about focus on 7
     * September and the one that would not reproduce was the one nobody had
     * written down; this file exists partly so the next disagreement has a
     * number in it.
     */
    const heldMs = ours.length * SAMPLE_MS;
    // eslint-disable-next-line no-console
    console.log(
      `[raise] ${samples.length} samples over ${WATCH_MS}ms; the daemon's chrome was frontmost ` +
        `in ${ours.length} of them (~${heldMs}ms). Before: ${before!.name}. ` +
        `Frontmost seen: ${[...new Set(samples.map((s) => s.name))].join(", ")}`,
    );

    /**
     * The positive control, and the reason this file is worth anything.
     *
     * A run that sees no raise proves nothing unless the harness can be shown
     * to see one. So: deliberately activate the Chrome that was just started,
     * and check that the sampler notices. If it cannot see focus being taken on
     * purpose, it could not have seen it being taken by accident, and "zero
     * raises" means "this harness is blind" — which is a different sentence and
     * has to be said instead.
     *
     * Two ad-hoc harnesses disagreed about focus on 7 September and the one
     * that would not reproduce had no control in it.
     */
    const activated = await activatePid(supervisor.pid!);
    const after = await watchFrontmost(async () => {}, 2000);
    const sawItDeliberately = after.ours.length > 0;
    // eslint-disable-next-line no-console
    console.log(
      `[raise] control: activatePid returned ${activated}; the sampler ` +
        `${sawItDeliberately ? "saw" : "DID NOT SEE"} our chrome frontmost afterwards ` +
        `(${after.ours.length} of ${after.samples.length} samples)`,
    );

    expect(
      sawItDeliberately,
      "the harness could not see focus being taken on purpose, so it cannot be trusted to have " +
        "seen it taken by accident — the zero above means blind, not clean",
    ).toBe(true);

    if (MUST_HOLD) {
      expect(ours, `the daemon's chrome came forward for about ${heldMs}ms during a start`).toEqual(
        [],
      );
    }
  }, 120_000);

  /**
   * The same start, on a profile that has a window to restore.
   *
   * This is the difference the first case could not see. A fresh profile
   * directory has no `browser.window_placement` in `Default/Preferences`; every
   * live profile does — `anon`'s reads
   * `{left: -1140, top: 1260, right: -40, bottom: 2080}` right now. Chrome
   * restoring a window is a likelier thing to bring forward than Chrome opening
   * a new one, and it is the only difference left between this harness and the
   * daemon.
   *
   * **Seeded rather than copied.** The manager suggested copying `anon`'s
   * directory, and the placement keys alone are both safer and better evidence:
   * 195 MB of somebody's browsing history is not needed to answer this, and a
   * whole-directory copy that raised would leave "which part of it mattered"
   * unanswered. This changes exactly one thing.
   */
  it("records whether a profile with a window to restore comes forward", async () => {
    const before = await frontmost();
    expect(before).not.toBeNull();

    /**
     * Written before the first start, into this test's own profile directory
     * and nowhere else. The coordinates are `anon`'s as of 15 September, so the
     * window lands where a real one would.
     */
    const dir = profileDataDir(PROFILE);
    mkdirSync(join(dir, "Default"), { recursive: true });
    writeFileSync(
      join(dir, "Default", "Preferences"),
      JSON.stringify({
        browser: {
          window_placement: {
            bottom: 2080,
            left: -1140,
            maximized: false,
            right: -40,
            top: 1260,
            work_area_bottom: 1440,
            work_area_left: 0,
            work_area_right: 2560,
            work_area_top: 30,
          },
        },
      }),
    );

    supervisor = new ChromeSupervisor({
      profile,
      logger,
      windowIndex: 13,
      headless: false,
      idlePageUrl: `${origin}/idle`,
    });
    const { samples, ours } = await watchFrontmost(async () => {
      await supervisor.start();
    });

    const heldMs = ours.length * SAMPLE_MS;
    // eslint-disable-next-line no-console
    console.log(
      `[raise/restored] ${samples.length} samples; ours frontmost in ${ours.length} ` +
        `(~${heldMs}ms). Before: ${before!.name}. Seen: ${[...new Set(samples.map((s) => s.name))].join(", ")}`,
    );

    const activated = await activatePid(supervisor.pid!);
    const after = await watchFrontmost(async () => {}, 2000);
    // eslint-disable-next-line no-console
    console.log(
      `[raise/restored] control: activatePid ${activated}; seen in ${after.ours.length} of ${after.samples.length}`,
    );
    expect(
      after.ours.length > 0,
      "the harness could not see focus taken on purpose, so the number above means blind",
    ).toBe(true);

    if (MUST_HOLD) expect(ours).toEqual([]);
  }, 120_000);
});
