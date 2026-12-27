/**
 * One line per failed engine answer, saying which look decided it.
 *
 * On 13 September 2026 the same `ia_scholar` request answered `parse_failed` at
 * 02:36:49 and `challenge` at 02:38:22 — same URL, same daemon, ninety seconds
 * apart. The page is scholar.archive.org's ALTCHA check, and the classifier
 * recognises it every time it is handed the page offline. The log could not say
 * whether the classifier had been consulted and said nothing, or had not been
 * consulted at all: a control-flow answer and a page answer, wanting completely
 * different work.
 *
 * Rather than spend navigations walking back into a wall to reproduce something
 * that may be timing, the daemon keeps the evidence and the next natural
 * occurrence explains itself. That is the move that turned Google's four days
 * of zeros from a mystery into a dated break.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { loadEngines, engineFor } from "../src/engines/index.ts";
import { runEngine } from "../src/consumers/googlong/fetch.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

await loadEngines();

let registry: Registry;
let store: Store;

beforeEach(() => {
  store = new Store(":memory:");
  registry = new Registry({
    config: parseConfig(configYaml()),
    store,
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7700,
    quietFile: TEST_QUIET_FILE,
  });
});

const ask = (id = "ia_scholar") =>
  runEngine(registry, engineFor(id)!, { q: "semicolon history", page: 1, gl: null, hl: null, params: {} } as never, {
    patienceMs: 0,
  });

const verdicts = () => store.recentEvents(50).filter((e) => e.type === "engine.verdict");

describe("what the line says", () => {
  it("names the look that decided, and the engine and the code", async () => {
    await ask();
    expect(verdicts()).toHaveLength(1);
    const msg = verdicts()[0]!.msg;
    expect(msg).toContain("ia_scholar:");
    expect(msg).toContain("upstream");
    expect(msg).toContain("decided by the not running");
  });

  /**
   * The distinction the whole thing exists for. "The classifier said nothing"
   * and "the classifier was never asked" are two different bugs, and on
   * 13 September the log could not tell them apart.
   */
  it("distinguishes a classifier that was never reached from one that said nothing", async () => {
    await ask();
    expect(verdicts()[0]!.msg).toContain("classifier=not reached");
  });

  it("says which profile it was on, so a reader does not have to look it up", async () => {
    await ask();
    expect(verdicts()[0]!.profile).toBe("anon");
  });

  it("carries the recipe's own wall detector separately from the classifier", async () => {
    await ask();
    expect(verdicts()[0]!.msg).toContain("wall=not reached");
  });
});

describe("which look is named", () => {
  it("names the wall gate when the site is one we already know is walled", async () => {
    registry.raiseChallenge({
      profile: "anon",
      kind: "captcha",
      url: "https://scholar.archive.org/verify?next=/search",
      reason: "a bot check",
      during: "session",
    });
    await ask();
    expect(verdicts()[0]!.msg).toContain("decided by the wall gate");
  });

  it("names the breaker when the profile is resting", async () => {
    for (let i = 0; i < 3; i += 1) {
      registry.recordInterstitial({
        profile: "anon",
        kind: "captcha",
        // A different site, so the wall gate does not answer first and hide
        // the thing under test.
        url: "https://www.google.com/sorry/index",
        reason: "a bot check",
        during: "session",
      });
    }
    await ask();
    expect(verdicts()[0]!.msg).toContain("decided by the breaker");
  });
});

/**
 * A success cannot be hiding one of these. The classifier and the status check
 * both *end* the request when they decide, so an `ok` answer is precisely an
 * answer in which neither fired — and a line per search saying so would be one
 * line per search saying nothing.
 */
describe("what it stays quiet about", () => {
  it("writes nothing for an answer that succeeded", async () => {
    // Nothing here succeeds without a browser, so this pins the rule directly:
    // every recorded line belongs to a failure.
    await ask();
    await ask("quodb");
    for (const event of verdicts()) {
      expect(event.msg).not.toContain(": ok ");
    }
    expect(verdicts().length).toBe(2);
  });
});

/**
 * And the ordering the verdict line exposed on its first run.
 *
 * The breaker check sat below "is the profile running", so a profile that was
 * resting *and* not running reported only the second — and the verdict line
 * could not name the breaker at all on a daemon with no browser, because
 * nothing ever reached it. It now sits beside the wall gate, above the browser,
 * for the reason the wall gate is there: neither needs a browser, and
 * `challenge` with the seconds left is more actionable than `upstream`.
 */
describe("which refusal a consumer gets when two are true at once", () => {
  it("says resting rather than not running, with the time left", async () => {
    for (let i = 0; i < 3; i += 1) {
      registry.recordInterstitial({
        profile: "anon",
        kind: "captcha",
        url: "https://www.google.com/sorry/index",
        reason: "a bot check",
        during: "session",
      });
    }
    const envelope = (await ask()) as { error: { code: string; retryAfterSec?: number } };
    expect(envelope.error.code).toBe("challenge");
    expect(envelope.error.retryAfterSec).toBeGreaterThan(0);
  });
});
