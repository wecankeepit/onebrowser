/**
 * The live view against a real Chrome and a real socket.
 *
 * The fixture is one big button that renames itself when clicked, so a tap sent
 * as a fraction of the canvas has to survive the whole path — socket, device
 * metrics, Input.dispatchMouseEvent — and land somewhere that can be checked
 * from the other side.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { pino } from "pino";
import { WebSocket } from "ws";
import type { Page } from "playwright-core";
import { buildApp, closeServer, listenOn } from "../src/api/server.ts";
import { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { NavigationWatcher } from "../src/policy/navigation-watch.ts";
import { ConfigStore } from "../src/config/store.ts";
import { parseConfig, type ResolvedProfile } from "../src/config/load.ts";
import { profileDataDir } from "../src/paths.ts";
import { Registry } from "../src/registry/index.ts";
import { idleUrl } from "../src/api/idle.ts";
import { Store } from "../src/store/index.ts";
import { DETACH_DEFERRAL_MS } from "../src/chrome/cdp-client.ts";
import type { EventRow, StatusDocument } from "../src/api/status.ts";
import { baseConfig, removeTestProfileDir, yaml, TEST_HEADLESS, refuseIfQuiet, TEST_QUIET_FILE } from "./helpers.ts";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { TEARDOWN_MS } from "./helpers.ts";

const PROFILE = "e2elive";
const CDP_PORT = 7923;
const DAEMON_PORT = 7960;
const TOKEN = "xxxx-e2e-token";

/**
 * Silent by default, and **turnable on**, because a harness that silences the
 * daemon cannot tell you why the daemon did nothing.
 *
 * Chasing the nine, the daemon's own explanation of a failed view — "live view
 * could not start", carrying the bounded call's name and elapsed time — was
 * being written to a logger set to `silent`, and I read its absence from the
 * captured output as evidence the bound had not fired. **An empty result is a
 * fact about the instrument first.** `E2E_LOG=debug pnpm vitest run …` now asks
 * the daemon what it thought was happening.
 */
/**
 * **Kept, not printed.** `silent` throws the daemon's own explanation away, and
 * `E2E_LOG=warn` prints it — but printing changes the timing of the very thing
 * being chased: this suite failed 9 times in 24 silent runs and 0 times in 4
 * with `E2E_LOG=warn`. A destination that appends to an array is cheaper than
 * one that writes to stdout, so the daemon can explain itself without the
 * explanation being the reason it stops happening. The failure message prints
 * the last few lines; a passing run prints nothing, exactly as before.
 */
const daemonSaid: Array<{ at: number; line: string }> = [];
const logger = pino(
  { level: process.env["E2E_LOG"] ?? "warn" },
  { write: (line: string) => {
      daemonSaid.push({ at: Date.now(), line: line.trim() });
      if (daemonSaid.length > 200) daemonSaid.shift();
      if (process.env["E2E_LOG"]) process.stdout.write(line);
    } },
);

const PAGE = `<!doctype html><html><head><title>Fixture</title>
<style>html,body{margin:0;height:100%}button{width:100vw;height:100vh;font-size:48px}</style>
</head><body>
<button id="target" onclick="this.textContent='clicked'">before</button>
<!-- Tall enough to scroll, M24. The button is still 100vh, so the tap test
     aims at the same place it always did. -->
<div id="tall" style="height:4000px"></div>
<!-- M25: the page says how wide it was laid out, so a test can read the
     viewport the remote Chrome actually composed at rather than infer it. -->
<div id="width"></div>
<script>
  const say = () => { document.getElementById('width').textContent = String(window.innerWidth); };
  say(); window.addEventListener('resize', say);
</script>
</body></html>`;

let fixture: Server;
let origin: string;
let store: Store;
let registry: Registry;
let supervisor: ChromeSupervisor;
let profile: ResolvedProfile;
let app: ReturnType<typeof buildApp>;
let httpServers: Awaited<ReturnType<typeof listenOn>> = [];
let configDir: string;
let page: Page;
let secondPage: Page;
let watcher: NavigationWatcher;

function configText(): string {
  const doc = baseConfig() as any;
  doc.daemon.port = DAEMON_PORT;
  doc.profiles = [{ id: PROFILE, class: "anon", cdp_port: CDP_PORT }];
  return yaml(doc);
}

/** A live-view client that records what the daemon sends it. */
class Viewer {
  readonly messages: Array<Record<string, unknown>> = [];
  #socket: WebSocket;

  /**
   * **Which socket this is, and when it existed.**
   *
   * A failure here used to print four `live.*` rows with no way to tell whether
   * the `live.opened` among them was *this* viewer's or the previous test's —
   * and those are two different defects with two different repairs. Nothing in
   * the protocol identifies a socket, and inventing an id the daemon echoes
   * back would be production surface added to serve a test. **A clock is
   * enough**: the rows carry `at`, the socket knows when it opened, and an
   * event before this viewer existed cannot be about it.
   */
  static #opened = 0;
  readonly n: number;
  readonly openedAt: number;
  /** A close the daemon sent us, which the message list cannot show. */
  #shut: { code: number; reason: string; at: number } | null = null;

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    Viewer.#opened += 1;
    this.n = Viewer.#opened;
    this.openedAt = Date.now();
    this.atConnect = { driver: claims().hasDriver(PROFILE), view: registry.hasLiveView(PROFILE) };
    socket.on("message", (data) => {
      try {
        this.messages.push(JSON.parse(String(data)));
      } catch {
        /* not our protocol */
      }
    });
    socket.on("close", (code: number, reason: Buffer) => {
      this.#shut ??= { code, reason: String(reason), at: Date.now() };
    });
  }

  /**
   * **Where the daemon had got to, sampled rather than inferred.**
   *
   * Two booleans, and between them they say which of the route's statements
   * ran. `liveViewAttached` is called inside `#openView` **before every await
   * and before anything is sent**, so `hasLiveView` false at any instant while
   * this viewer waits proves `#openView` never ran for it. `claimDriver` runs
   * one statement earlier still, in the route handler.
   *
   * Sampled at connect and on every poll, because a single reading at the end
   * cannot tell "nobody ever claimed" from "somebody claimed and left" — which
   * is exactly the ambiguity that made the last measurement stop short.
   */
  readonly atConnect: { driver: boolean; view: boolean };
  readonly samples: Array<{ at: number; driver: boolean; view: boolean }> = [];

  #sample(): void {
    const now = { driver: claims().hasDriver(PROFILE), view: registry.hasLiveView(PROFILE) };
    const last = this.samples.at(-1);
    if (last && last.driver === now.driver && last.view === now.view) return;
    this.samples.push({ at: Date.now() - this.openedAt, ...now });
  }

  /** What the socket itself is doing, in words rather than a number. */
  get state(): string {
    const named = ["CONNECTING", "OPEN", "CLOSING", "CLOSED"][this.#socket.readyState];
    return named ?? String(this.#socket.readyState);
  }

  /**
   * The socket takes a one-time ticket now, not the token. The exchange needs
   * the token in a header, which a WebSocket cannot carry and a fetch can —
   * which is the whole shape of the change.
   */
  static async ticket(profile = PROFILE): Promise<string> {
    const response = await fetch(`http://127.0.0.1:${DAEMON_PORT}/api/live/ticket`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ profile }),
    });
    if (!response.ok) throw new Error(`no ticket: ${response.status}`);
    return ((await response.json()) as { ticket: string }).ticket;
  }

  /**
   * `forChallenge` is what the attention row's link carries, M25 — a viewer
   * that came *for* a wall. A plain `open()` is every other reason somebody
   * connects, and must leave the profile where it is.
   */
  /**
   * `alongside` says *"I mean to be the second viewer"*.
   *
   * Without it, every viewer waits for the driver claim to be free first —
   * **in the harness, once, rather than in whichever test last got bitten.**
   * Every viewer in this file comes through here, so the hazard closes for all
   * of them, and the retry loop in "navigates away from the idle page" becomes
   * a guard that should never fire.
   *
   * The flag exists because the blanket version was wrong, and wrong in a way I
   * had already been wrong once today: an `afterEach` that waited for every
   * view to go failed the describe that deliberately holds one across its
   * lifetime, and this waited out its bound on the test whose entire purpose is
   * a second viewer being told it is read-only. **A guard that cannot tell
   * intent from accident is the same defect as a query that cannot tell what it
   * is looking for from what it is not** — the third sighting today, and the
   * fix is the same each time: make the intent sayable rather than guessing it.
   */
  static async open(forChallenge?: string, options: { alongside?: boolean } = {}): Promise<Viewer> {
    if (!options.alongside) await noDriver();
    const ticket = await Viewer.ticket();
    const came = forChallenge ? `&challenge=${encodeURIComponent(forChallenge)}` : "";
    const socket = new WebSocket(
      `ws://127.0.0.1:${DAEMON_PORT}/api/live/${PROFILE}?ticket=${encodeURIComponent(ticket)}${came}`,
    );
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("the live socket never opened")), 10_000);
      const settle = (fn: (value?: unknown) => void) => (arg?: unknown) => {
        clearTimeout(timer);
        fn(arg);
      };
      socket.once("open", settle(resolve as (value?: unknown) => void));
      socket.once("error", settle(reject as (value?: unknown) => void));
      socket.once("close", (code: number, reason: Buffer) =>
        settle(reject as (value?: unknown) => void)(
          new Error(`the live socket closed before opening: ${code} ${String(reason)}`),
        ),
      );
    });
    return new Viewer(socket);
  }

  send(message: unknown): void {
    this.#socket.send(JSON.stringify(message));
  }

  /** Wait for the first message of a type, or give up. */
  async waitFor(type: string, timeoutMs = 15_000): Promise<Record<string, unknown>> {
    return this.waitUntil(
      (m) => m["type"] === type,
      `a "${type}" message`,
      timeoutMs,
    );
  }

  /**
   * Wait for the message that settles the question, rather than for a clock.
   *
   * "keeps sending frames, marked static" used to sleep seven seconds and hope
   * a static frame had arrived by then. The daemon re-photographs a still page
   * every three seconds, so seven usually contains two — and under a full
   * parallel e2e run, sometimes it contained none, and the test failed for a
   * reason that had nothing to do with the behaviour it names. Waiting for the
   * event is both stricter and stabler: it cannot pass early, and a slow
   * machine costs it time instead of a failure.
   */
  async waitUntil(
    matches: (message: Record<string, unknown>) => boolean,
    describe: string,
    timeoutMs = 15_000,
  ): Promise<Record<string, unknown>> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      this.#sample();
      const found = this.messages.find(matches);
      if (found) return found;
      /**
       * **A closed socket is an answer, and waiting out the clock hides it.**
       *
       * Since the daemon tells a viewer why it is closing — `975d3bd` — the
       * close arrives at 8s carrying "no answer to Page.enable in 8000ms". This
       * loop watched only for messages, so it spent another seven seconds
       * waiting for one that could never come, and the reason it already had
       * sat in the tail of the failure text rather than at the front of it.
       *
       * Nothing that is going to arrive can arrive after the close: the daemon
       * sends through the same socket.
       */
      if (this.#shut) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    this.#sample();
    /**
     * **Say what the daemon recorded, not only what the socket received.**
     *
     * `saw ` being empty has at least three explanations — `start()` wedged on
     * a CDP call, `#send` dropping into a socket that is not `OPEN`, and
     * `#send` returning early because `stop()` already ran — and the message
     * stream cannot tell them apart, because in all three it is empty.
     *
     * **`live.opened` decides it**, and it is written by `registry.record` to
     * sqlite rather than to the logger: present means `start()` finished and
     * the failure is downstream of it; absent means it did not. That row has
     * been available all evening while this message said only that nothing
     * arrived — and the logger, which *was* consulted, is set to `silent` by
     * this very file. **A log line is a reconstruction somebody can switch
     * off; an event row is the artefact.**
     */
    let liveKept = 0;
    let wakeKept = 0;
    const recorded = await allEvents()
      .then((events) =>
        events
          /**
           * **Two quotas, not one list, because a count cuts by the wrong
           * axis.** The handler awaits `ensureAwake` before it ever constructs
           * a `LiveView`, and a wake writes `profile.waking` with the seconds
           * it took — but the retry loops in this suite can write a dozen
           * `live.*` rows inside two seconds, so a flat "most recent twelve"
           * silently drops a wake that began twenty seconds ago. That is
           * exactly the row that would settle this, and exactly the row the
           * first version of this filter could not show.
           */
          .filter((event) => {
            const live = event.type.startsWith("live.");
            const wake = event.type.startsWith("profile.");
            if (!live && !wake) return false;
            const kept = live ? liveKept++ : wakeKept++;
            return kept < (live ? 12 : 4);
          })
          .reverse()
          .map((event) => {
            /**
             * **Relative to this socket, because that is the whole question.**
             *
             * A negative offset happened before this viewer existed, so the row
             * is somebody else's — the previous test's viewer, usually, whose
             * close the server had not seen yet. A positive one is ours. Four
             * rows with absolute times could not say which, and the two stories
             * they hide need opposite repairs.
             */
            const delta = Date.parse(event.at) - this.openedAt;
            const when = `${delta < 0 ? "" : "+"}${(delta / 1000).toFixed(1)}s`;
            return `${when} ${event.type} (${event.msg})`;
          }),
      )
      .catch((error: unknown) => [`could not read the daemon's events: ${String(error)}`]);

    /**
     * **Did the daemon's handler ever run for this socket?**
     *
     * `claimDriver` happens in the route handler *before* `view.start()`, so
     * the claim separates "the handler ran and the view wedged" from "the
     * handler never ran at all" — and those need opposite repairs. The suite
     * can read it because `liveViews` is decorated onto the app, so this costs
     * no production surface.
     */
    const say = (s: { driver: boolean; view: boolean }) =>
      `claim ${s.driver ? "held" : "free"}, view ${s.view ? "attached" : "none"}`;
    const claimed =
      `at connect ${say(this.atConnect)}` +
      (this.samples.length
        ? `, then ${this.samples.map((s) => `${(s.at / 1000).toFixed(1)}s ${say(s)}`).join(" -> ")}`
        : ", never changed");

    /**
     * The daemon's own words for this window, which is where "live view could
     * not start" lives — with the bounded call's name and its elapsed time.
     */
    const said = daemonSaid
      .filter((entry) => entry.at >= this.openedAt - 2_000)
      .slice(-6)
      .map((entry) => {
        const parsed = JSON.parse(entry.line) as { msg?: string; err?: { message?: string } };
        const why = parsed.err?.message ? `: ${parsed.err.message}` : "";
        return `${((entry.at - this.openedAt) / 1000).toFixed(1)}s ${parsed.msg ?? "?"}${why}`;
      });

    const park = parked
      .slice(-4)
      .map((entry) => `${((entry.at - this.openedAt) / 1000).toFixed(1)}s ${entry.what}${entry.detail ? ` (${entry.detail})` : ""}`);

    const shut = this.#shut
      ? `; the daemon closed it ${((this.#shut.at - this.openedAt) / 1000).toFixed(1)}s in ` +
        `with ${this.#shut.code} ${this.#shut.reason || "(no reason)"}`
      : "";

    /**
     * The headline says what ended the wait, because "no hello in 15000ms" and
     * "the daemon closed us at 8s saying why" are different events and only one
     * of them is a mystery.
     */
    const ended = this.#shut
      ? `the daemon closed viewer #${this.n} after ${((this.#shut.at - this.openedAt) / 1000).toFixed(1)}s ` +
        `without sending ${describe}: ${this.#shut.reason || `code ${this.#shut.code}`}`
      : `no ${describe} arrived in ${timeoutMs}ms at viewer #${this.n}`;

    throw new Error(
      `${ended} (socket ${this.state}` +
        `, open ${((Date.now() - this.openedAt) / 1000).toFixed(1)}s; ${claimed})${shut}` +
        `; saw ${this.messages.map((m) => m["type"]).join(", ") || "nothing at all"}` +
        `; the park did ${park.length ? park.join(" | ") : "nothing"}` +
        `; the daemon said ${said.length ? said.join(" | ") : "nothing"}` +
        `; the daemon recorded, oldest first, relative to this socket opening: ` +
        `${recorded.length ? recorded.join(" | ") : "no live.* events at all"}`,
    );
  }

  close(): void {
    this.#socket.close();
  }
}

/**
 * The event log itself, rather than the fifty rows the status document carries.
 *
 * `/api/status` truncates to the last fifty, and this suite's retry loops write
 * `live.*` in bursts — a dozen inside two seconds. So a `profile.waking` row
 * from twenty seconds ago is *not in the document at all*, and no filter over
 * the document can bring it back. Two diagnostics in a row said "no wake
 * happened" when what they had measured was "the wake fell off the end".
 */
async function allEvents(limit = 500): Promise<EventRow[]> {
  const body = (
    await app.inject({
      method: "GET",
      url: `/api/events?limit=${limit}`,
      headers: { authorization: `Bearer ${TOKEN}` },
    })
  ).json() as { events?: EventRow[] };
  return body.events ?? [];
}

async function status(): Promise<StatusDocument> {
  return (
    await app.inject({
      method: "GET",
      url: "/api/status",
      headers: { authorization: `Bearer ${TOKEN}` },
    })
  ).json();
}

beforeAll(async () => {
  refuseIfQuiet();
  fixture = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" }).end(PAGE);
  });
  await new Promise<void>((r) => fixture.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(fixture.address() as AddressInfo).port}`;

  const config = parseConfig(configText());
  profile = config.profiles[0]!;
  store = new Store(":memory:");
  registry = new Registry({
    config,
    store,
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: DAEMON_PORT,
      quietFile: TEST_QUIET_FILE,
  });

  /**
   * With the idle page the daemon really gives it, M25.
   *
   * The sleeping tests below wake this profile through the live view, and what
   * it wakes onto is the thing the bug was about — a real URL that is the
   * daemon saying "nothing is open here". Leaving it out would test a wake onto
   * `about:blank`, which is a state the owner's daemon never produces.
   */
  supervisor = new ChromeSupervisor({
    profile,
    logger,
    windowIndex: 7,
    headless: TEST_HEADLESS,
    idlePageUrl: idleUrl(DAEMON_PORT, PROFILE),
    /**
     * And the registry told which tab that is — as `main.ts` does.
     *
     * Without it the navigation to the idle page is refused as
     * `daemon_origin`, which is enforcement working: the daemon's own origin is
     * off-limits in a tab nobody declared. The tab then stays `about:blank`,
     * and a test of the idle state would have been testing the blank state
     * wearing its name.
     */
    onIdleTarget: (targetId: string | null) => registry.setIdleTarget(PROFILE, targetId),
  });
  registry.attach(supervisor);
  await supervisor.start();

  /**
   * **This suite deliberately does not enforce the daemon-origin rule, and
   * saying so is the point of the argument being required.**
   *
   * Three tests here load `/ui/live/:profile` *inside the profile's own
   * browser* to check a stylesheet against `getComputedStyle` — which a real
   * profile never does, and which enforcement refuses outright: the daemon's
   * origin is off-limits in a tab nobody declared. With the real origin those
   * three would be refused before they could look at anything.
   *
   * It used to be omitted, which produced the same inert rule **without anybody
   * choosing it** — the suite ran for a milestone against enforcement that
   * could not answer this question, and nothing said so. An origin the
   * navigation can never match is the same behaviour, declared.
   */
  watcher = new NavigationWatcher({
    registry,
    profile,
    logger,
    daemonOrigin: () => ({ host: "127.0.0.1", port: 1, idleTargetId: null }),
  });
  await watcher.start(supervisor.cdp!);
  registry.attachWatcher(PROFILE, watcher);

  // Two tabs, the fixture opened second and then the first navigated again, so
  // creation order and last-used order disagree — which is the point.
  secondPage = await supervisor.browser!.contexts()[0]!.newPage();
  await secondPage.goto(`${origin}/other`, { waitUntil: "domcontentloaded" });
  page = await supervisor.browser!.contexts()[0]!.newPage();
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  await secondPage.goto(`${origin}/other-again`, { waitUntil: "domcontentloaded" });
  await page.goto(origin, { waitUntil: "domcontentloaded" });

  configDir = await mkdtemp(join(tmpdir(), "onebrowser-live-"));
  const file = join(configDir, "profiles.yaml");
  await writeFile(file, configText());
  const configStore = new ConfigStore(file);
  await configStore.load();

  app = buildApp({
    logger,
    configStore,
    registry,
    token: TOKEN,
    version: "0.1.0",
    build: "test",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: DAEMON_PORT,
  });
  httpServers = await listenOn(app, ["127.0.0.1"], DAEMON_PORT);
}, 90_000);

afterAll(async () => {
  await watcher?.stop();
  await Promise.all(httpServers.map(closeServer));
  await app?.close();
  await supervisor?.stop();
  store?.close();
  await closeServer(fixture!);
  await removeTestProfileDir(profileDataDir(PROFILE));
  if (configDir) await rm(configDir, { recursive: true, force: true });
}, 30_000);

describe("the live view page is served", () => {
  it("serves /ui/live/:profile for any profile", async () => {
    const response = await app.inject({ method: "GET", url: `/ui/live/${PROFILE}` });
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("onebrowser live view");
    expect(response.body).toContain('id="screen"');
  });

  /**
   * The rule the ticket exists for: `tailscale serve` fronts the daemon, so a
   * socket URL travels through a proxy, and a token in a URL is a token in
   * whatever wrote that URL down.
   */
  it("refuses the owner token in the socket's query string", async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${DAEMON_PORT}/api/live/${PROFILE}?token=${TOKEN}`);
    const code = await new Promise<number>((resolve) => {
      socket.once("close", (c) => resolve(c));
      socket.once("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0));
      socket.once("error", () => resolve(-1));
    });
    expect([401, 1006, -1]).toContain(code);
  }, 30_000);

  it("refuses a ticket that has already been spent", async () => {
    const ticket = await Viewer.ticket();
    const first = new WebSocket(`ws://127.0.0.1:${DAEMON_PORT}/api/live/${PROFILE}?ticket=${ticket}`);
    await new Promise<void>((resolve) => {
      first.once("open", () => resolve());
      first.once("error", () => resolve());
    });
    first.close();

    const second = new WebSocket(`ws://127.0.0.1:${DAEMON_PORT}/api/live/${PROFILE}?ticket=${ticket}`);
    const code = await new Promise<number>((resolve) => {
      second.once("close", (c) => resolve(c));
      second.once("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0));
      second.once("error", () => resolve(-1));
    });
    expect([401, 1006, -1]).toContain(code);
  }, 30_000);

  it("refuses a socket with nothing on it", async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${DAEMON_PORT}/api/live/${PROFILE}`);
    const code = await new Promise<number>((resolve) => {
      socket.once("close", (c) => resolve(c));
      socket.once("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0));
      socket.once("error", () => resolve(-1));
    });
    expect([401, 1006, -1]).toContain(code);
  });
}, TEARDOWN_MS);

describe("driving a profile from the live view", () => {
  let viewer: Viewer;

  beforeAll(async () => {
    viewer = await Viewer.open();
  }, 30_000);

  afterAll(() => viewer?.close());

  it("says hello with the tab list and the screencast settings", async () => {
    const hello = await viewer.waitFor("hello");
    expect(hello["profile"]).toBe(PROFILE);
    expect(hello["read_only"]).toBe(false);
    expect(hello["screencast"]).toMatchObject({ format: "jpeg", quality: 60, maxWidth: 1280 });

    const tabs = hello["tabs"] as Array<{ url: string; active: boolean }>;
    // It picked the tab navigated most recently, not the last one created and
    // not the about:blank Chrome opened with.
    const active = tabs.find((tab) => tab.active)!;
    expect(active.url).toBe(`${origin}/`);
    expect(tabs.filter((tab) => tab.url !== "about:blank").length).toBeGreaterThan(1);
  }, 30_000);

  it("sends frames with the device metrics the input needs", async () => {
    const frame = await viewer.waitFor("frame");
    expect(typeof frame["data"]).toBe("string");
    expect((frame["data"] as string).length).toBeGreaterThan(100);

    const metadata = frame["metadata"] as Record<string, number>;
    expect(metadata["deviceWidth"]).toBeGreaterThan(0);
    expect(metadata["deviceHeight"]).toBeGreaterThan(0);
  }, 30_000);

  it("turns a tap in the middle of the canvas into a real click on the page", async () => {
    expect(await page.textContent("#target")).toBe("before");

    viewer.send({ type: "mouse", event: "mousePressed", x: 0.5, y: 0.5, clickCount: 1 });
    viewer.send({ type: "mouse", event: "mouseReleased", x: 0.5, y: 0.5, clickCount: 1 });

    await page.waitForFunction(
      () => document.querySelector("#target")?.textContent === "clicked",
      undefined,
      { timeout: 15_000 },
    );
    expect(await page.textContent("#target")).toBe("clicked");
  }, 30_000);

  it("records that the view opened", async () => {
    const document = await status();
    const opened = document.events.find((e) => e.type === "live.opened");
    expect(opened).toBeDefined();
    expect(opened!.profile).toBe(PROFILE);
  });

  /**
   * The newest view drives, 3 October 2026: a phone tab the owner had
   * forgotten held the seat for twenty minutes against the tablet in their
   * hand. So a second viewer takes the seat, and the first is told and goes
   * read-only. Last in this describe, because it ends the first one's driving.
   */
  it("hands the seat to a second viewer, and the first is told and refused", async () => {
    // Deliberately the second viewer while the describe's first one drives.
    const second = await Viewer.open(undefined, { alongside: true });
    try {
      const hello = await second.waitFor("hello");
      expect(hello["read_only"]).toBe(false);
      const superseded = await viewer.waitFor("superseded");
      expect(superseded["read_only"]).toBe(true);
      expect(typeof superseded["driver_since"]).toBe("string");

      await page.evaluate(() => {
        const button = document.querySelector("#target");
        if (button) button.textContent = "before";
      });
      viewer.send({ type: "mouse", event: "mousePressed", x: 0.5, y: 0.5, clickCount: 1 });
      viewer.send({ type: "mouse", event: "mouseReleased", x: 0.5, y: 0.5, clickCount: 1 });

      const refusal = await viewer.waitFor("error");
      expect(String(refusal["message"])).toContain("read-only");
      expect(await page.textContent("#target")).toBe("before");
    } finally {
      second.close();
    }
  }, 30_000);
});

describe("a challenge whose page is gone", () => {
  /**
   * A restart takes a profile's tabs with it, and a challenge can outlive
   * several. On 6 September 2026 the owner opened the live view for a
   * rehearsal raised three restarts earlier and was shown about:blank — the
   * daemon had nothing else to show. The same would happen to a real sign-in
   * at three in the morning, which is exactly when nobody can work it out.
   */
  it("opens the page again, says so, and paints it", async () => {
    // A challenge about a page no tab is showing.
    const wanted = `${origin}/gone`;
    const raised = registry.raiseChallenge({
      profile: PROFILE,
      kind: "login",
      url: wanted,
      reason: "the page this challenge is about is not open",
    });

    // Came **for** this challenge, which is what the attention row's link says.
    const viewer = await Viewer.open(raised.id);
    try {
      const opening = await viewer.waitFor("opening");
      expect(opening["url"]).toBe(wanted);

      // And the owner sees the page rather than a blank canvas.
      const frame = await viewer.waitFor("frame");
      expect((frame["data"] as string).length).toBeGreaterThan(100);

      const tabs = (await viewer.waitFor("hello"))["tabs"] as Array<{ url: string }>;
      expect(tabs.some((tab) => tab.url.includes("/gone"))).toBe(true);
    } finally {
      viewer.close();
    }
  }, 40_000);

  /**
   * Page.startScreencast emits nothing until the page paints. A static page
   * leaves the viewer looking at nothing while the daemon reports itself
   * connected, which is the "connected, but no frames" the owner saw.
   */
  it("paints a first frame even on a page that never repaints", async () => {
    const viewer = await Viewer.open();
    try {
      const frame = await viewer.waitFor("frame");
      expect(typeof frame["data"]).toBe("string");
      expect((frame["data"] as string).length).toBeGreaterThan(100);
    } finally {
      viewer.close();
    }
  }, 40_000);
});

describe("what the daemon writes down about a session", () => {
  /**
   * live.opened used to say a viewer attached and nothing else. When the
   * owner was shown a blank canvas on 6 September 2026, their screenshot was
   * the only evidence of it: the daemon could say the session existed and not
   * what it showed. A log that cannot answer "what did they see" is a log that
   * makes the next hour guesswork.
   */
  it("says what it is showing, and what the session did", async () => {
    // Section 11: two people cannot drive at once, and a viewer closed a moment
    // ago may not have been released yet. A read-only view is refused input
    // before it is counted, so this test has to be the driver to mean anything.
    let viewer = await Viewer.open();
    for (let attempt = 0; attempt < 10; attempt += 1) {
      if ((await viewer.waitFor("hello"))["read_only"] === false) break;
      viewer.close();
      await new Promise((resolve) => setTimeout(resolve, 300));
      viewer = await Viewer.open();
    }
    expect((await viewer.waitFor("hello"))["read_only"]).toBe(false);

    await viewer.waitFor("frame");
    viewer.send({ type: "mouse", event: "mousePressed", x: 0.5, y: 0.5, clickCount: 1 });
    viewer.send({ type: "mouse", event: "mouseReleased", x: 0.5, y: 0.5, clickCount: 1 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    viewer.close();
    await new Promise((resolve) => setTimeout(resolve, 400));

    const events = registry.status().events;
    const opened = events.find((e) => e.type === "live.opened")!;
    const closed = events.find((e) => e.type === "live.closed")!;

    expect(opened.msg).toContain("showing");
    expect(opened.msg).toContain(origin.replace(/^http:\/\//, "").split(":")[0]!);
    expect(closed.msg).toMatch(/\d+ frame\(s\), \d+ input event\(s\)/);
    // It counted the taps rather than reporting zero.
    expect(closed.msg).not.toContain("0 input event");
  }, 40_000);
});

describe("closing the live view", () => {
  it("clears the profile's Google cookies only when the profile asks for it", async () => {
    // The flag is off in this config, so closing a view must not touch cookies.
    const viewer = await Viewer.open();
    await viewer.waitFor("hello");
    viewer.close();
    await new Promise((resolve) => setTimeout(resolve, 1000));

    const types = (await status()).events.map((e) => e.type);
    expect(types).not.toContain("policy.google_session_cleared");
  }, 30_000);

  it("records live.closed with how long it was open", async () => {
    const viewer = await Viewer.open();
    await viewer.waitFor("hello");
    viewer.close();

    const deadline = Date.now() + 15_000;
    let closed: StatusDocument["events"][number] | undefined;
    while (Date.now() < deadline && !closed) {
      closed = (await status()).events.find((e) => e.type === "live.closed");
      if (!closed) await new Promise((resolve) => setTimeout(resolve, 200));
    }

    expect(closed).toBeDefined();
    expect(closed!.msg).toMatch(/after \d+s/);
  }, 30_000);
});

/**
 * A profile with nothing open, and a picture that is still rather than stale.
 *
 * The owner opened the live view on pgcmls with no challenge pending; after
 * several restarts its only tab was about:blank, so the canvas was white and
 * the header read "connected, but no frames, last frame 18s ago". Accurate, and
 * no help at all: nothing was wrong, there was simply nothing open.
 */
describe("a profile sitting on about:blank", () => {
  /**
   * Earlier tests in this file navigate the profile's tab, so put it back.
   * Being idle is a property of the tab, and a suite that only proved it while
   * it happened to run first would not be proving much.
   */
  async function blankTheTab(): Promise<void> {
    const client = supervisor.cdp!;
    const { targetInfos } = (await client.send("Target.getTargets")) as {
      targetInfos: Array<{ targetId: string; type: string }>;
    };
    for (const target of targetInfos.filter((i) => i.type === "page")) {
      const attached = (await client.send("Target.attachToTarget", {
        targetId: target.targetId,
        flatten: true,
      })) as { sessionId?: string };
      if (!attached.sessionId) continue;
      await client.send("Page.enable", {}, attached.sessionId).catch(() => undefined);
      await client
        .send("Page.navigate", { url: "about:blank" }, attached.sessionId)
        .catch(() => undefined);
      await client
        .send("Target.detachFromTarget", { sessionId: attached.sessionId })
        .catch(() => undefined);
    }
    await new Promise((resolve) => setTimeout(resolve, 800));
  }

  beforeEach(async () => {
    await blankTheTab();
  });

  it("says it is idle rather than reporting a fault", async () => {
    const viewer = await Viewer.open();
    try {
      const idle = await viewer.waitFor("idle");
      expect(idle["message"]).toBe("no page open in this profile");
      expect(["blank", "no_tabs"]).toContain(idle["reason"]);
    } finally {
      viewer.close();
    }
  }, 40_000);

  it("opens what the owner types, and paints it", async () => {
    const viewer = await Viewer.open();
    try {
      await viewer.waitFor("idle");
      viewer.send({ type: "open", url: `${origin}/typed` });

      const opening = await viewer.waitFor("opening");
      expect(opening["url"]).toBe(`${origin}/typed`);

      const tabs = await viewer.waitFor("tabs");
      expect(
        (tabs["tabs"] as Array<{ url: string }>).some((tab) => tab.url.includes("/typed")),
      ).toBe(true);

      const frame = await viewer.waitFor("frame");
      expect((frame["data"] as string).length).toBeGreaterThan(100);
    } finally {
      viewer.close();
    }
  }, 40_000);

  it("adds a scheme when the owner does not type one", async () => {
    const viewer = await Viewer.open();
    try {
      await viewer.waitFor("idle");
      // No scheme: what a person actually types into an address field.
      viewer.send({ type: "open", url: `${origin.replace(/^https?:\/\//, "")}/bare` });
      const opening = await viewer.waitFor("opening");
      expect(opening["url"]).toBe(`https://${origin.replace(/^https?:\/\//, "")}/bare`);
    } finally {
      viewer.close();
    }
  }, 40_000);

  /**
   * The address field is the owner driving their own browser, and it is
   * still a navigation: section 7 applies to it like any other. "The owner
   * asked" has never been a reason to let a profile cross the class boundary.
   */
  it("refuses a boundary crossing with the reason, not silence", async () => {
    const subs = registry.allProfiles().find((p) => p.class === "subs");
    if (!subs) return; // this suite runs a single anon profile

    const viewer = await Viewer.open();
    try {
      await viewer.waitFor("idle");
      viewer.send({ type: "open", url: "https://www.google.com/" });
      const error = await viewer.waitFor("error");
      expect(String(error["message"])).toMatch(/google/i);
    } finally {
      viewer.close();
    }
  }, 40_000);
});

describe("a page that never repaints", () => {
  /**
   * One screenshot filled the first gap, and then nothing: a still page still
   * aged into "last frame 18s ago". The daemon now re-photographs it every
   * three seconds and marks the frame static, so a still page looks still.
   */
  it("keeps sending frames, marked static, while nothing moves", async () => {
    const viewer = await Viewer.open();
    try {
      await viewer.waitFor("frame");
      const first = viewer.messages.filter((m) => m["type"] === "frame").length;

      /**
       * Wait for the static frame itself, not for seven seconds and a hope.
       * The daemon re-photographs a still page every three seconds; a loaded
       * machine can push the second one past a fixed sleep, which is what
       * failed once in a full parallel run on 7 September 2026.
       */
      const still = await viewer.waitUntil(
        (m) => m["type"] === "frame" && m["static"] === true,
        "a frame marked static",
        25_000,
      );
      expect(still["static"]).toBe(true);

      // And it is a *further* frame, so a still page keeps being photographed
      // rather than the first one being relabelled.
      const frames = viewer.messages.filter((m) => m["type"] === "frame");
      expect(frames.length).toBeGreaterThan(first);
    } finally {
      viewer.close();
    }
  }, 60_000);
});

/**
 * Scrolling, M24, against a real page.
 *
 * There was none: the view dispatched `mousePressed`, `mouseMoved` and
 * `mouseReleased` and nothing else, so on the owner's Android tablet a
 * one-finger swipe selected text and the reader never got past the first
 * screenful of an article. The client turns that gesture into a wheel; this is
 * the other end, which has to move a real page.
 */
describe("scrolling the page from the live view", () => {
  it("moves the page, and by the fraction it was asked for", async () => {
    /**
     * Navigate first. The parking tests above leave every tab at about:blank —
     * which is their whole point — and a scroll test that ran against those
     * would pass or fail for reasons that have nothing to do with scrolling.
     * The viewer then attaches to the most recently navigated tab, which is
     * this one.
     */
    await page.goto(origin, { waitUntil: "domcontentloaded" });
    await page.evaluate(() => window.scrollTo(0, 0));
    const viewer = await Viewer.open();
    try {
      await viewer.waitFor("hello");
      expect(await page.evaluate(() => window.scrollY)).toBe(0);

      // The page really is tall enough to scroll, so a zero below would mean
      // the wheel did nothing rather than that there was nowhere to go.
      expect(await page.evaluate(() => document.body.scrollHeight)).toBeGreaterThan(2000);

      // A third of the viewport, the way a swipe arrives.
      viewer.send({ type: "wheel", x: 0.5, y: 0.5, dx: 0, dy: 1 / 3 });
      await page.waitForFunction(() => window.scrollY > 0, undefined, { timeout: 15_000 });

      const scrolled = await page.evaluate(() => ({
        y: window.scrollY,
        height: window.innerHeight,
      }));
      // Roughly a third of a screen. Generous bounds: Chrome applies its own
      // smoothing, and the assertion is "the page moved about that far", not a
      // pixel contract.
      expect(scrolled.y).toBeGreaterThan(scrolled.height * 0.2);
      expect(scrolled.y).toBeLessThan(scrolled.height * 0.5);
    } finally {
      viewer.close();
      await page.evaluate(() => window.scrollTo(0, 0));
    }
  }, 60_000);
});

/**
 * The viewport handoff, M25, against a real Chrome.
 *
 * M24 made the view scrollable and left the real problem standing: the mini's
 * Chrome laid every page out at 1280 CSS pixels and the tablet shrank the
 * picture, so an article arrived too small to read however well it scrolled.
 * The page had never been composed for the device looking at it.
 *
 * Read off the page itself rather than inferred from the frames: the fixture
 * reports its own `window.innerWidth`, so this is what the site sees.
 */
/**
 * What the page believes about the pointer driving it, asked live.
 *
 * Not mirrored into the DOM by a `resize` listener the way the width is: a
 * touch-emulation change fires no resize, so a page that only updated on resize
 * would report the old answer for ever — which is how the first version of
 * these tests failed. Media queries are live; ask them.
 */
async function pointerSeenByPage(): Promise<string> {
  return page.evaluate(
    () =>
      `${matchMedia("(pointer: coarse)").matches ? "coarse" : "fine"}/` +
      `${matchMedia("(hover: none)").matches ? "nohover" : "hover"}/` +
      `${navigator.maxTouchPoints}`,
  );
}

/**
 * The pixel dimensions a JPEG declares about itself.
 *
 * Read from the frame rather than from what the daemon says it asked for,
 * because the assertion is about what arrived. A test that checked the
 * `startScreencast` argument would pass with a Chrome that ignored it — and
 * ignoring part of it is exactly what Chrome does here.
 */
function jpegWidth(base64: string): number {
  const bytes = Buffer.from(base64, "base64");
  let at = 2; // past SOI
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) {
      at += 1;
      continue;
    }
    const marker = bytes[at + 1]!;
    // The SOF markers carry the size; C4/C8/CC share the range and do not.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return bytes.readUInt16BE(at + 7);
    }
    at += 2 + bytes.readUInt16BE(at + 2);
  }
  throw new Error("no SOF marker; this is not a JPEG");
}

/**
 * Wait for a frame of one kind or the other, and say what widths did turn up
 * if none satisfies `want`. The last widths seen are the whole diagnosis when
 * this fails — "still 1280" and "1604, not 1600" are different bugs.
 *
 * **The two kinds are genuinely different pictures, which is why they are not
 * interchangeable here.** A `moving` frame is the screencast, which emits CSS
 * pixels whatever the device ratio says. A `still` frame is the one-second
 * fallback, which is `Page.captureScreenshot` and does honour the ratio. A
 * first draft of these tests did not separate them, and passed with the
 * viewport handling deliberately broken: on a motionless page every frame it
 * measured was a screenshot, so it asserted the device metrics while claiming
 * to be about the screencast.
 */
async function frameWidth(
  viewer: Viewer,
  kind: "moving" | "still",
  want: (width: number) => boolean,
  timeoutMs = 20_000,
): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  const seen: number[] = [];
  let next = viewer.messages.length;
  while (Date.now() < deadline) {
    while (next < viewer.messages.length) {
      const message = viewer.messages[next++]!;
      if (message["type"] !== "frame" || typeof message["data"] !== "string") continue;
      if ((message["static"] === true) !== (kind === "still")) continue;
      const width = jpegWidth(message["data"]);
      if (seen.at(-1) !== width) seen.push(width);
      if (want(width)) return width;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`no ${kind} frame of the wanted width; widths seen: ${seen.join(", ") || "none"}`);
}

/** The daemon's own driver-claim registry, so a test waits on the fact. */
function claims(): { hasDriver(profile: string): boolean } {
  return (app as unknown as { liveViews: { hasDriver(profile: string): boolean } }).liveViews;
}

/**
 * Wait until nobody holds this profile's driver claim.
 *
 * **On the claim itself, not on a proxy for it, and not on a duration.** The
 * close is asynchronous on the daemon's side: closing a socket does not release
 * the claim, the server releasing it when it *sees* the close does. Until then
 * the next viewer attaches read-only, its `open` is refused, its taps go
 * nowhere, and it waits out its timeout for an `idle` that will never come —
 * `state=read-only` in the failure's own message.
 *
 * The first version of this waited on `registry.hasLiveView`, which is a
 * **different fact**: `liveViewDetached` runs in the view's close path while
 * the claim is released on the socket's `close` event. Close enough to look
 * right, and load-sensitive by construction, which is how a suite passes on a
 * quiet machine and fails on a busy one. A green run then says the race did not
 * fire, not that it was fixed.
 *
 * Bounded, because a wait that cannot fail is a hang; and the bound throws with
 * the reason rather than letting the next test inherit the problem and report
 * somebody else's symptom.
 */
async function noDriver(timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (claims().hasDriver(PROFILE)) {
    if (Date.now() >= deadline) {
      throw new Error(
        `the previous viewer still holds ${PROFILE}'s driver claim after ${timeoutMs}ms; ` +
          "the next viewer would attach read-only",
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/**
 * Run `body`, then `cleanup`, then the leak check — and **make a cleanup that
 * asserts over the body's failure unrepresentable**, rather than discouraged.
 *
 * `finally { await page.close(); await noLiveViewLeft(); }` reads as careful.
 * When the body throws and the `finally` throws too, **JavaScript discards the
 * body's exception and reports the cleanup's** — so on 16 September every
 * failure in this file said *"the previous viewer still holds the driver
 * claim"*, including the ones that failed for their own reasons. The real error
 * was never written down anywhere; keeping full output does not recover what
 * was never produced.
 *
 * The first repair was a `failed` flag at each site, which works and is a rule
 * three places have to keep. **This is the guarantee instead**: the ordering and
 * the check belong to the helper, and a caller has nowhere to put an assertion
 * that could overwrite a failure. *A guarantee about the structure rather than
 * a rule about ordering* — the same move as counting the live view on the
 * socket rather than on `start()` succeeding.
 *
 * The check stays after `cleanup` because it must run once the page is closed,
 * or it sees that page's own view.
 */
async function cleanly(
  body: () => Promise<void>,
  cleanup: () => Promise<void>,
  check: () => Promise<void> = noLiveViewLeft,
): Promise<void> {
  let failed = false;
  try {
    await body();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await cleanup();
    if (!failed) await check();
  }
}

/** And the view gone too, so a test that leaks one is named rather than its victim. */
async function noLiveViewLeft(timeoutMs = 15_000): Promise<void> {
  await noDriver(timeoutMs);
  const deadline = Date.now() + timeoutMs;
  while (registry.hasLiveView(PROFILE)) {
    if (Date.now() >= deadline) {
      throw new Error("this test left a live view behind; close every viewer it opens");
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** Make the page repaint, so there is a screencast rather than a still. */
async function keepPainting(page: Page): Promise<void> {
  await page.evaluate(() => {
    const mark = document.createElement("div");
    mark.style.cssText = "position:fixed;top:0;left:0;width:96px;height:96px";
    document.body.append(mark);
    (window as unknown as { __repaint?: number }).__repaint = window.setInterval(() => {
      mark.style.background = `hsl(${Date.now() % 360}deg 80% 50%)`;
    }, 80);
  });
}

async function stopPainting(page: Page): Promise<void> {
  await page.evaluate(() => {
    const window_ = window as unknown as { __repaint?: number };
    if (window_.__repaint) window.clearInterval(window_.__repaint);
  });
}

describe("laying the page out for the device looking at it", () => {
  it("composes at the viewer's width, not at 1280", async () => {
    await page.goto(origin, { waitUntil: "domcontentloaded" });
    const before = Number(await page.textContent("#width"));
    expect(before, "the fixture should start at the browser's own width").toBeGreaterThan(900);

    const viewer = await Viewer.open();
    try {
      await viewer.waitFor("hello");
      viewer.send({ type: "viewport", width: 800, height: 1180, dpr: 2 });
      await page.waitForFunction(
        () => Number(document.getElementById("width")?.textContent) === 800,
        undefined,
        { timeout: 15_000 },
      );
      expect(Number(await page.textContent("#width"))).toBe(800);
    } finally {
      viewer.close();
      // Wait for the clear rather than leaving the next test racing it. The
      // close *starts* the clear and nothing waits for it — fine in production,
      // where the next keep-alive is minutes away, and exactly the assumption a
      // test must not make.
      await page.waitForFunction(
        () => Number(document.getElementById("width")?.textContent) > 800,
        undefined,
        { timeout: 15_000 },
      );
    }
  }, 60_000);

  /**
   * And the frame's own pixels, which is the half of the handoff nothing was
   * checking — the encoding, not the layout.
   *
   * These are two different CDP calls. The layout comes from
   * `setDeviceMetricsOverride`; the encoding from a `startScreencast` restarted
   * at the new width, and only the first had an assertion. A `#screencast()`
   * left at the default `maxWidth: 1280` would have passed every other test in
   * this file: the page would compose correctly for the tablet and then be
   * downscaled on the way out, which is the soft text this milestone is about.
   * So the viewport here is deliberately wider than 1280 — at 800 the bug is
   * invisible, because 800 is under the cap either way.
   */
  it("sends a wide viewport's frames at its own width, not at 1280", async () => {
    await page.goto(origin, { waitUntil: "domcontentloaded" });
    await keepPainting(page);
    const viewer = await Viewer.open();
    try {
      await viewer.waitFor("hello");
      viewer.send({ type: "viewport", width: 1600, height: 900, dpr: 1 });
      // Slack of a few pixels for Chrome's rounding of the surface; the number
      // worth failing on is 1280, not an odd pixel either way.
      const width = await frameWidth(viewer, "moving", (w) => Math.abs(w - 1600) <= 8);
      expect(width).toBeGreaterThan(1280);
    } finally {
      await stopPainting(page);
      viewer.close();
      await page.waitForFunction(
        () => Number(document.getElementById("width")?.textContent) !== 1600,
        undefined,
        { timeout: 15_000 },
      );
    }
  }, 60_000);

  /**
   * And the device's *pixels* reach the picture by the other path.
   *
   * `Page.startScreencast` emits CSS pixels whatever the ratio says — measured
   * on the owner's own Chrome, an 800-wide viewport at `deviceScaleFactor:
   * 2` gives 800-wide frames — so the only thing that carries a 2x screen's
   * sharpness is the one-second still-page screenshot, which does honour it.
   *
   * Which makes this the assertion that the ratio is mirrored at all. If
   * `#applyViewport` stopped passing `deviceScaleFactor`, nothing else here
   * would notice: the layout would be right, the screencast would be
   * byte-for-byte identical, and the owner would simply have a page that
   * never sharpened when they stopped scrolling to read it.
   */
  it("takes the still-page frame at the device's pixels, not the layout's", async () => {
    await page.goto(origin, { waitUntil: "domcontentloaded" });
    const viewer = await Viewer.open();
    try {
      await viewer.waitFor("hello");
      viewer.send({ type: "viewport", width: 800, height: 1180, dpr: 2 });
      const still = await frameWidth(viewer, "still", (w) => Math.abs(w - 1600) <= 8);
      expect(still / 800).toBeGreaterThan(1.9);
    } finally {
      viewer.close();
      await page.waitForFunction(
        () => Number(document.getElementById("width")?.textContent) > 800,
        undefined,
        { timeout: 15_000 },
      );
    }
  }, 60_000);

  /**
   * And the profile gets its own shape back when the view closes — this is the
   * half that is not cosmetic.
   *
   * The override outlives the view unless something clears it. A keep-alive
   * running afterwards would visit the site at the tablet's width, get the
   * mobile layout, and look for a marker that is behind a hamburger there:
   * `unknown`, then a retired verification, then a profile that will not
   * sleep. The failure would appear hours later, on a different profile, with
   * nothing pointing back here.
   */
  it("gives the profile its own width back when the viewer leaves", async () => {
    await page.goto(origin, { waitUntil: "domcontentloaded" });
    const own = Number(await page.textContent("#width"));

    const viewer = await Viewer.open();
    await viewer.waitFor("hello");
    viewer.send({ type: "viewport", width: 800, height: 1180, dpr: 2 });
    await page.waitForFunction(
      () => Number(document.getElementById("width")?.textContent) === 800,
      undefined,
      { timeout: 15_000 },
    );
    viewer.close();

    await page.waitForFunction(
      (expected) => Number(document.getElementById("width")?.textContent) === expected,
      own,
      { timeout: 15_000 },
    );
    expect(Number(await page.textContent("#width"))).toBe(own);
  }, 60_000);

  /**
   * The pointer, mirrored from the client, M25.
   *
   * Read off the page itself: `(pointer: coarse)`, `(hover: none)` and
   * `maxTouchPoints` are what a site uses to choose touch-sized targets and to
   * stop hiding things behind hover, which is half of "read it without
   * pinching". Nothing here touches the user agent.
   */
  it("tells the page it is being driven by a finger, when it is", async () => {
    await page.goto(origin, { waitUntil: "domcontentloaded" });
    expect(await pointerSeenByPage()).toBe("fine/hover/0");

    const viewer = await Viewer.open();
    try {
      await viewer.waitFor("hello");
      viewer.send({
        type: "viewport",
        width: 800,
        height: 1180,
        dpr: 2,
        touchPoints: 5,
        coarsePointer: true,
      });
      await page.waitForFunction(
        () => matchMedia("(pointer: coarse)").matches && navigator.maxTouchPoints === 5,
        undefined,
        { timeout: 15_000 },
      );
      expect(await pointerSeenByPage()).toBe("coarse/nohover/5");
    } finally {
      viewer.close();
      await page.waitForFunction(
        () => !matchMedia("(pointer: coarse)").matches && navigator.maxTouchPoints === 0,
        undefined,
        { timeout: 15_000 },
      );
    }
  }, 60_000);

  /**
   * **The clear, asserted on its own** — the manager's requirement, and the
   * reason is the failure already met once with the viewport.
   *
   * A stale width makes a later keep-alive read a narrow page. A stale
   * `(hover: none)` can change what the site renders **at all**: a marker that
   * lives in a hover menu is simply not there, the visit answers `unknown`, the
   * verification retires, and the profile stops sleeping — hours later, on a
   * different profile, with nothing pointing back here. Two overrides, two
   * clears, two assertions.
   */
  it("gives the profile its own pointer back when the viewer leaves", async () => {
    await page.goto(origin, { waitUntil: "domcontentloaded" });
    const own = await pointerSeenByPage();

    const viewer = await Viewer.open();
    await viewer.waitFor("hello");
    viewer.send({
      type: "viewport",
      width: 800,
      height: 1180,
      dpr: 2,
      touchPoints: 5,
      coarsePointer: true,
    });
    await page.waitForFunction(
      () => matchMedia("(pointer: coarse)").matches && navigator.maxTouchPoints === 5,
      undefined,
      { timeout: 15_000 },
    );
    viewer.close();

    await page.waitForFunction(
      () => !matchMedia("(pointer: coarse)").matches && navigator.maxTouchPoints === 0,
      undefined,
      { timeout: 15_000 },
    );
    expect(await pointerSeenByPage()).toBe(own);
  }, 60_000);

  /**
   * A laptop driving the live view gets its hover back, without anybody
   * configuring anything. This is the whole argument for mirroring rather than
   * flagging: a touch laptop on its trackpad reports five touch points and a
   * fine pointer, and emulating touch for it would assert something untrue
   * about how it is being used.
   */
  it("leaves a fine pointer alone, however many touch points it claims", async () => {
    await page.goto(origin, { waitUntil: "domcontentloaded" });
    const viewer = await Viewer.open();
    try {
      await viewer.waitFor("hello");
      viewer.send({
        type: "viewport",
        width: 800,
        height: 1180,
        dpr: 1,
        touchPoints: 5,
        coarsePointer: false,
      });
      await page.waitForFunction(
        () => Number(document.getElementById("width")?.textContent) === 800,
        undefined,
        { timeout: 15_000 },
      );
      // The size was adopted; the pointer was not touched.
      expect(await pointerSeenByPage()).toBe("fine/hover/0");
    } finally {
      viewer.close();
      await page.waitForFunction(
        () => Number(document.getElementById("width")?.textContent) > 800,
        undefined,
        { timeout: 15_000 },
      );
    }
  }, 60_000);

  /**
   * A tap still lands where it looks like it lands, **with a 2x ratio set**.
   *
   * The risk this is for: `toDeviceCoordinates` multiplies by the screencast
   * metadata's `deviceWidth`, and `Input.dispatchMouseEvent` wants CSS pixels.
   * If the override made that metadata report *device* pixels, every tap would
   * land at twice its offset — off the bottom of the page for anything below
   * the fold — and nothing else in this file would notice, because every other
   * tap test runs with no viewport set at all.
   */
  it("still clicks where the finger went when a 2x ratio is set", async () => {
    await page.goto(origin, { waitUntil: "domcontentloaded" });
    await page.evaluate(() => {
      const button = document.querySelector("#target");
      if (button) button.textContent = "before";
    });

    const viewer = await Viewer.open();
    try {
      await viewer.waitFor("hello");
      viewer.send({ type: "viewport", width: 800, height: 1180, dpr: 2 });
      await page.waitForFunction(
        () => Number(document.getElementById("width")?.textContent) === 800,
        undefined,
        { timeout: 15_000 },
      );

      // The button is 100vw x 100vh, so the middle of the canvas is the middle
      // of the button — at 1x or at 2x, if the coordinates are honest.
      viewer.send({ type: "mouse", event: "mousePressed", x: 0.5, y: 0.5, clickCount: 1 });
      viewer.send({ type: "mouse", event: "mouseReleased", x: 0.5, y: 0.5, clickCount: 1 });
      await page.waitForFunction(
        () => document.querySelector("#target")?.textContent === "clicked",
        undefined,
        { timeout: 15_000 },
      );
      expect(await page.textContent("#target")).toBe("clicked");
    } finally {
      viewer.close();
      // Wait for the override to be cleared rather than leaving the next test
      // racing it. Closing the socket starts the clear; nothing waits for it,
      // which is fine in production — the next keep-alive is minutes away —
      // and is exactly the assumption a test must not make.
      await page.waitForFunction(
        () => Number(document.getElementById("width")?.textContent) > 800,
        undefined,
        { timeout: 15_000 },
      );
    }
  }, 60_000);

  /**
   * A viewport a device could not have is refused and changes nothing. These
   * numbers go straight into a CDP call on the owner's own browser.
   */
  it("ignores metrics that are not a device's", async () => {
    await page.goto(origin, { waitUntil: "domcontentloaded" });

    const viewer = await Viewer.open();
    try {
      await viewer.waitFor("hello");
      /**
       * Read **after** the viewer is up, and asserted as "unchanged" rather
       * than against a number remembered from before it.
       *
       * The first version captured the width before opening, and failed in the
       * full run and not alone: the test above it closes its viewer, which
       * starts an asynchronous clear that had not landed yet, so this read an
       * overridden 800 and then compared it against the restored 1280. The
       * assertion here is about the refusal, so it should not depend on any
       * particular number being in place when it starts.
       */
      const before = Number(await page.textContent("#width"));
      viewer.send({ type: "viewport", width: 0, height: 0, dpr: 1 });
      viewer.send({ type: "viewport", width: 999_999, height: 1180, dpr: 1 });
      await new Promise((resolve) => setTimeout(resolve, 1500));
      expect(Number(await page.textContent("#width"))).toBe(before);
    } finally {
      viewer.close();
    }
  }, 60_000);
});

/**
 * The daemon's own idle page is the daemon saying nothing is open, M25.
 *
 * The blocker the manager hit walking the acceptance test: wake a sleeping
 * profile from the live view and its only tab is
 * `http://127.0.0.1:<port>/ui/idle?profile=<id>`. `#isIdle` read that as
 * content — a real URL, not `about:blank` — so no `idle` message went out,
 * `ui.openForm` stayed hidden, and the owner was looking at a status card
 * with no way to reach wired.com. Nine of eleven profiles sit on that page, so
 * it was the first thing that happened on almost every live view they would
 * open.
 *
 * **Why this navigates rather than waking into it.** The supervisor opens the
 * idle page only when it is not headless — `if (this.#cdp &&
 * !this.#options.headless)` — and this suite is headless, so a woken profile
 * here lands on `about:blank` and a test built on the wake would pass on the
 * old branch while saying nothing about the fix. That is what the first
 * version of this test did. Arriving at the state is the supervisor's job and
 * is not what is under test; **reading** it is, and the tab below is a real
 * Chrome tab on the real URL.
 *
 * The registry is told which target it is first, exactly as `main.ts` does —
 * without that, enforcement refuses the daemon's own origin, which is
 * enforcement working.
 */
/**
 * Put a real tab on the daemon's idle page and wait until it is actually there.
 *
 * A fixed sleep was enough when this file ran alone and not when the suite ran
 * two workers against one machine — the test passed in isolation and timed out
 * in `pnpm check`, which is the least useful way for a test to fail. Waiting on
 * the condition is both faster and the only version that means anything.
 */
/**
 * Bound a step and name it when it does not finish.
 *
 * `waitFor` and `parkOnTheIdlePage` carry their own bounds and say what they
 * were waiting for; the raw `fetch` in `Viewer.ticket` and the CDP sends do
 * not, so a stall in either arrives as vitest's bare "Test timed out in
 * 120000ms" — the exact shape the README rule is about. A duration equal to the
 * ceiling is a hang, and a hang that cannot say where it is costs another run
 * to locate. This one has cost three.
 */
async function within<T>(what: string, ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const bound = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`stuck: ${what} did not finish in ${ms}ms`)), ms);
  });
  try {
    return await Promise.race([work, bound]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * **What the park did, and when.** Test-side and free: every value here is one
 * the harness already holds. The question it answers is whether the sessions
 * the watcher lost a tenth of a second before a failing viewer are *ours* —
 * the park detaching the session it attached — or a navigation replacing them,
 * and whether the navigation to the idle page had committed before the viewer
 * connected.
 */
const parked: Array<{ what: string; at: number; detail?: string }> = [];

async function parkOnTheIdlePage(): Promise<void> {
  const targets = (await supervisor.cdp!.send("Target.getTargets", {})) as {
    targetInfos?: Array<{ targetId: string; type: string; url: string }>;
  };
  const target = (targets.targetInfos ?? []).find((t) => t.type === "page" && t.url.startsWith(origin));
  expect(target, "no fixture tab to turn into an idle tab").toBeDefined();

  registry.setIdleTarget(PROFILE, target!.targetId);
  parked.push({ what: "park began", at: Date.now(), detail: `target ${target!.targetId} at ${target!.url}` });
  // Each send bounded and named: these are the calls with no timeout of their
  // own, and "the tab never reached the idle page" below can only report the
  // poll, never a send that never came back.
  const session = (await within(
    "Target.attachToTarget on the fixture tab",
    15_000,
    supervisor.cdp!.send("Target.attachToTarget", { targetId: target!.targetId, flatten: true }),
  )) as { sessionId: string };
  /**
   * Fired, not awaited — and that is the fix for a hang, not a way around one.
   *
   * `Page.navigate` resolves when the navigation commits, and this one goes to
   * the daemon's own `/ui/idle`, served by the very event loop the test is
   * running on. Under the full e2e set it stalled for ever in roughly one run
   * in three: the whole 120-second ceiling, reported by vitest as nothing but
   * the ceiling. Three runs went into narrowing it, which is what the bounds
   * above and below exist to prevent next time.
   *
   * The poll underneath is the actual check — *did the tab reach the idle
   * page* — and it has its own bound and its own sentence. Awaiting the send
   * added a second way to fail without adding anything to what is being
   * verified. If the navigation genuinely does not happen, the poll still says
   * so, and now says what the send did as well.
   */
  parked.push({ what: "park attached", at: Date.now(), detail: `session ${session.sessionId}` });
  let navigation = "still running";
  const navigated = supervisor
    .cdp!.send("Page.navigate", { url: idleUrl(DAEMON_PORT, PROFILE) }, session.sessionId)
    .then(() => {
      navigation = "resolved";
    })
    .catch((error: unknown) => {
      navigation = `rejected: ${String(error)}`;
    });
  void navigated;

  /**
   * **Detach after the commit, not before it.**
   *
   * This used to detach immediately, which orphaned the navigation it had just
   * fired: our own detach handling rejected the in-flight `Page.navigate`, the
   * watcher's next calls got "Session with given id not found", and a live view
   * attaching to that target afterwards was handed a session that never
   * answered — eight seconds of nothing, target alive. The harness was
   * manufacturing the condition it then failed on.
   *
   * The poll below is already the commit, so the detach simply moves after it.
   * The `finally` is safe now in a way it would not have been an hour ago:
   * `CdpClient` holds a detach back until the navigation on that session
   * settles, so even the give-up path cannot tear one down mid-flight.
   */
  try {
    for (let waited = 0; waited < 100; waited += 1) {
      const now = (await supervisor.cdp!.send("Target.getTargets", {})) as {
        targetInfos?: Array<{ targetId: string; url: string }>;
      };
      if ((now.targetInfos ?? []).some((t) => t.targetId === target!.targetId && t.url.includes("/ui/idle"))) {
        // The target's URL only moves on commit, so this poll succeeding *is*
        // the navigation having committed — which is the question, timestamped.
        parked.push({ what: "idle page committed", at: Date.now(), detail: `Page.navigate ${navigation}` });
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`the tab never reached the idle page; Page.navigate ${navigation}`);
  } finally {
    /**
     * **Bounded above the client's deferral, not below it.**
     *
     * `CdpClient` holds a detach until the `Page.navigate` on that session is
     * answered or `DETACH_DEFERRAL_MS` expires — and the navigate fired above is
     * frequently never answered at all, which is why it was fired rather than
     * awaited; committing is not replying. A fifteen-second bound here therefore
     * lost to a thirty-second deferral and **the harness failed on its own
     * repair**: `stuck: Target.detachFromTarget did not finish in 15000ms`, four
     * times in twenty-four runs.
     *
     * Written against the client's own constant rather than as a larger number,
     * because the rule is the relationship: **a harness bound below the
     * client's is a mismatch**, and one written as `45_000` would drift the day
     * the deferral changes. The margin is for the round trip once the deferral
     * releases it.
     *
     * Waited on rather than fired, because that is what the measurements
     * favoured: the configuration with no `Page.enable` wedge in twenty-four
     * runs is the one where the park does not return until the session is
     * really gone. The mechanism behind that is not settled and this is not
     * asserting one.
     */
    await within(
      "Target.detachFromTarget",
      DETACH_DEFERRAL_MS + 15_000,
      supervisor.cdp!.send("Target.detachFromTarget", { sessionId: session.sessionId }),
    );
    parked.push({ what: "park detached", at: Date.now(), detail: `session ${session.sessionId}` });
  }
}

describe("a tab showing the daemon's idle page", () => {
  it("counts as no page open, so the owner is given a way out", async () => {
    await parkOnTheIdlePage();

    const viewer = await Viewer.open();
    try {
      const hello = await viewer.waitFor("hello");
      const tabs = hello["tabs"] as Array<{ url: string; active: boolean }>;
      expect(
        tabs.some((tab) => tab.url.includes("/ui/idle")),
        `tabs were ${tabs.map((t) => t.url).join(", ")}`,
      ).toBe(true);

      const idle = await viewer.waitFor("idle");
      expect(idle["message"]).toBe("no page open in this profile");
    } finally {
      viewer.close();
      registry.setIdleTarget(PROFILE, null);
      await page.goto(origin, { waitUntil: "domcontentloaded" }).catch(() => {});
    }
  }, 60_000);

  /**
   * **And Open actually takes the tab somewhere**, M25.
   *
   * The path every operator hits every time and the one nothing covered. A
   * woken profile shows the daemon's own idle page, not `about:blank`, and that
   * tab is the one the daemon has *declared to enforcement as its own* through
   * `setIdleTarget` — so whether navigating that particular target works is a
   * real question, and nothing asked it before.
   *
   * **It was written as the reproduction of an owner failure, and there was
   * no such failure.** The account here was that the manager drove `#open` from
   * a blank tab over and over while the owner — eight sessions, 150-odd
   * input events — never once got off the idle page. The first half is true.
   * The second is an observation about where the profile sat, turned into a
   * claim that they had tried to leave it: their words were that they were
   * looking at a black signed-in screen with nothing rendering and could not
   * say whether it worked. They have never typed an address here.
   *
   * The test is worth keeping exactly as it is. It passed the first time it was
   * run, which was filed as a door closed on a mystery and was in fact this
   * feature working on the path that matters.
   */
  it("navigates away from the idle page when the owner types a URL", async () => {
    await within("parking the tab on the idle page", 30_000, parkOnTheIdlePage());

    /**
     * Wait for the driver claim, and **assert** we got it.
     *
     * This test hit its whole 120s bound under `pnpm check`'s two workers while
     * passing alone — stuck, not slow. The preceding describe closes its
     * viewers in a `finally`, but the server releases the claim when it *sees*
     * the close, so under load the next viewer connects **read-only** — and a
     * read-only viewer's `open` is refused, so waiting for `opening` waits for
     * ever.
     *
     * Retrying turns that into a pass; asserting turns any remaining case into
     * an instant, legible failure rather than a timeout that says nothing about
     * what went wrong.
     */
    let viewer = await within("the first viewer connecting", 30_000, Viewer.open());

    try {
      let hello = await viewer.waitFor("hello");
      for (let tries = 0; hello["read_only"] === true && tries < 20; tries += 1) {
        viewer.close();
        await new Promise((resolve) => setTimeout(resolve, 250));
        viewer = await within(`viewer attempt ${tries + 2} connecting`, 30_000, Viewer.open());
        hello = await viewer.waitFor("hello");
      }
      expect(
        hello["read_only"],
        "never got the driver claim; a previous viewer still holds it",
      ).toBe(false);

      await viewer.waitFor("idle");
      /**
       * **As a tablet does**: metrics first, then the URL.
       *
       * This is the one difference I can name between the manager's successful
       * runs and the owner's failures — every viewer the manager drove sent
       * no viewport at all, and a real tablet sends one on `hello`. The zero-
       * width reading they caught (`window.innerWidth === 0` on a loaded page)
       * is the shape an override would leave, so the override being live across
       * a navigation is the thing to exercise rather than assume.
       */
      viewer.send({ type: "viewport", width: 800, height: 1180, dpr: 2, touchPoints: 5, coarsePointer: true });
      await new Promise((resolve) => setTimeout(resolve, 800));
      viewer.send({ type: "open", url: `${origin}/typed-by-hand` });

      const opening = await viewer.waitFor("opening");
      expect(opening["url"]).toBe(`${origin}/typed-by-hand`);

      // The tab really went there — not "the daemon said it would".
      const tabs = (await viewer.waitFor("tabs"))["tabs"] as Array<{ url: string; active: boolean }>;
      expect(
        tabs.some((tab) => tab.url.includes("/typed-by-hand")),
        `tabs were ${tabs.map((t) => t.url).join(", ")}`,
      ).toBe(true);
    } finally {
      viewer.close();
      registry.setIdleTarget(PROFILE, null);
      await page.goto(origin, { waitUntil: "domcontentloaded" }).catch(() => {});
    }
    /**
     * Longer than its neighbours, and deliberately.
     *
     * It parks a tab on the idle page, waits for it to land, connects, waits
     * for `idle`, navigates and waits for the tab list — four real round trips
     * through a real Chrome. Sixty seconds was enough alone and not enough
     * under `pnpm check`'s two workers, which is the least useful way for a
     * test to fail. The waits are on conditions rather than clocks, so this
     * bound is a ceiling on a loaded machine rather than a sleep.
     */
  }, 120_000);
});

/**
 * Attaching to a profile must not perform an action nobody asked for, M25.
 *
 * The reopen fired on every attach, for any viewer, whatever brought them:
 * `#openChallengeIfMissing` read `pendingChallenge(profile)` and acted on it,
 * and nothing asked why this viewer was here. Opening a socket to check a
 * viewport navigated `anon` into a Condé Nast wall — and on a profile with an
 * open challenge, **every** connection yanked the owner to a page they had
 * not asked for. On `anon`, the general-purpose profile, that is every session.
 *
 * The comment defending the reopen is right about its case and was wrong about
 * its scope: an owner who tapped the attention row should not find an empty
 * browser, and that reasoning covers somebody who came *from the row*. It never
 * covered anyone else. So the row's link carries the id and a plain attach does
 * not.
 *
 * **This must stay before the sleeping describe**, which stops the browser.
 */
describe("a viewer who did not come for the challenge", () => {
  it("is shown what is there, and the profile is not navigated", async () => {
    await page.goto(origin, { waitUntil: "domcontentloaded" });
    /**
     * Raised on a host the fixture never serves, deliberately.
     *
     * Everything in this suite shares one origin, so a wall raised there is
     * retired by the next clean navigation to it — `autoResolve` doing its job
     * — and the first version of this test lost its challenge between raising
     * it and connecting. The assertion is "no `opening` message was sent",
     * which does not need the reopen's navigation to be able to succeed.
     */
    const wanted = "https://walled.example.invalid/somewhere-else";
    registry.raiseChallenge({
      profile: PROFILE,
      kind: "login",
      url: wanted,
      reason: "a wall nobody opened this view about",
    });

    /**
     * Assert the wall is really standing **before** connecting. Without this
     * the test passes when there is nothing to reopen, which is the shape of a
     * test that proves nothing — and on this fixture everything shares one
     * origin, so a challenge can be folded into an earlier one or retired by a
     * navigation between tests.
     */
    expect(
      registry.store.pendingChallenge(PROFILE),
      "no wall was standing, so this would have passed by having nothing to do",
    ).toBeTruthy();

    // No challenge id: this is somebody connecting for their own reasons.
    const viewer = await Viewer.open();
    try {
      const hello = await viewer.waitFor("hello");
      // The challenge is still open and still reported — it is not hidden.
      expect(hello["pending_challenge"]).toBeTruthy();

      // And nothing went to it, nor even tried to.
      await new Promise((resolve) => setTimeout(resolve, 1200));
      expect(
        viewer.messages.some((m) => m["type"] === "opening"),
        "the profile was navigated somewhere this viewer never asked for",
      ).toBe(false);
      const tabs = hello["tabs"] as Array<{ url: string }>;
      expect(tabs.some((tab) => tab.url.includes("walled.example"))).toBe(false);
    } finally {
      viewer.close();
    }
  }, 40_000);

  /**
   * And they can still navigate. `#isIdle` opened with
   * `if (pendingChallenge(profile)) return false`, so on a profile with **any**
   * open wall the box never appeared — on `anon`, which had one until noon,
   * that meant the owner could look at the idle page and had no way to leave
   * it. Same stale assumption as the reopen, one line above it: a fact about
   * the profile deciding something about a viewer.
   */
  it("is still told when there is no page open, even though a wall is standing", async () => {
    await parkOnTheIdlePage();

    registry.raiseChallenge({
      profile: PROFILE,
      kind: "login",
      url: "https://walled.example.invalid/still-standing",
      reason: "a wall nobody opened this view about",
    });
    expect(registry.store.pendingChallenge(PROFILE), "no wall standing to test against").toBeTruthy();

    const viewer = await Viewer.open();
    try {
      const idle = await viewer.waitFor("idle");
      expect(idle["message"]).toBe("no page open in this profile");
    } finally {
      viewer.close();
      registry.setIdleTarget(PROFILE, null);
      await page.goto(origin, { waitUntil: "domcontentloaded" }).catch(() => {});
    }
  }, 60_000);

  /**
   * And a viewer who *did* come for the wall is not told "nothing is open here"
   * while looking at it — the original point of the guard, kept.
   */
  it("does not tell someone who came for the wall that nothing is open", async () => {
    const wanted = `${origin}/for-this-viewer`;
    const raised = registry.raiseChallenge({
      profile: PROFILE,
      kind: "login",
      url: wanted,
      reason: "the page this challenge is about",
    });
    const viewer = await Viewer.open(raised.id);
    try {
      await viewer.waitFor("hello");
      await new Promise((resolve) => setTimeout(resolve, 1200));
      expect(viewer.messages.some((m) => m["type"] === "idle")).toBe(false);
    } finally {
      viewer.close();
    }
  }, 60_000);

  /**
   * And an id that is not the pending challenge's is not a licence either. The
   * id only selects *whether* to reopen; the URL always comes from the store,
   * so naming one cannot send the profile anywhere of the caller's choosing.
   */
  it("ignores an id that is not the challenge that is open", async () => {
    await page.goto(origin, { waitUntil: "domcontentloaded" });
    const viewer = await Viewer.open("ch_not_a_real_challenge");
    try {
      await viewer.waitFor("hello");
      await new Promise((resolve) => setTimeout(resolve, 1500));
      expect(viewer.messages.some((m) => m["type"] === "opening")).toBe(false);
    } finally {
      viewer.close();
    }
  }, 40_000);
});

/**
 * `hidden` actually hides, on every element of both pages, in a real browser.
 *
 * **The ninth of the family, and the one that invalidated two fixes.** The
 * `hidden` attribute does its work through one user-agent rule,
 * `[hidden] { display: none }`, and *any* author rule that sets `display` on
 * the same element outranks it. Neither stylesheet carried a `[hidden]` reset.
 * So `.token-prompt { display: grid }` and `.live-open { display: flex }` meant
 * that `ui.tokenForm.hidden = true` and `ui.openForm.hidden = true` had never
 * hidden anything, on any device, ever.
 *
 * That is why the owner's token panel was on screen beside a header reading
 * `driving`, and why the address box was on screen the whole time we believed
 * `drawFrame` was snatching it away. Both diagnoses were wrong and both tests
 * that "proved" them passed, because **a jsdom assertion on `element.hidden` is
 * true while the element is on screen**. It asserts the property we set, not
 * the thing the owner can see, and a stylesheet is allowed to revoke the
 * connection between them.
 *
 * Hence: a real browser, real stylesheets, and `getComputedStyle`. And every
 * element rather than the two known ones — the next author rule to collide with
 * `hidden` has not been written yet, and the whole lesson of this week is that
 * the guard has to fail on the thing itself rather than on today's instance.
 *
 * **Placed before the sleeping-profile describe on purpose.** That one ends by
 * stopping the profile for the owner, which takes Chrome with it and never
 * brings it back, so everything here reported `browser has been closed` while
 * passing perfectly well on its own. Anything needing a live browser belongs
 * above it.
 */
describe("the hidden attribute actually hides", () => {
  it("is not overridden by any author rule on either page", async () => {
    const uiPage = await supervisor.browser!.contexts()[0]!.newPage();
    /**
     * `failed` exists because **a cleanup block that asserts destroys the
     * evidence it was added to protect.**
     *
     * `finally { await uiPage.close(); await noLiveViewLeft(); }` reads as
     * careful. But when the body throws and the `finally` throws too,
     * JavaScript discards the body's exception and reports the cleanup's — so a
     * test that failed for its own reason is reported as *"the previous viewer
     * still holds the driver claim"*, and **the real error is never written
     * down anywhere.** Keeping the full output does not recover it; it was
     * never produced. Every failure in this file said the same sentence for
     * this reason, which is why nine of them looked like one cause.
     *
     * So the leak check runs only when the body succeeded. A test that failed
     * gets to say why; a test that passed is still held to leaving nothing
     * behind. The page closes either way, because that is cleanup, and cleanup
     * is all a `finally` should do.
     */
    await cleanly(
      async () => {
        for (const path of ["/ui/", `/ui/live/${PROFILE}`]) {
          await uiPage.goto(`http://127.0.0.1:${DAEMON_PORT}${path}`, {
            waitUntil: "domcontentloaded",
          });
          const defiant = await uiPage.evaluate(() => {
            const bad: string[] = [];
            for (const node of Array.from(document.body.querySelectorAll("*"))) {
              const element = node as HTMLElement;
              const wasHidden = element.hasAttribute("hidden");
              element.hidden = true;
              if (getComputedStyle(element).display !== "none") {
                bad.push(
                  element.id ||
                    (typeof element.className === "string" ? element.className : "") ||
                    element.tagName.toLowerCase(),
                );
              }
              // Put it back, so one element's check does not change the next.
              if (!wasHidden) element.hidden = false;
            }
            return bad;
          });
          expect(
            defiant,
            `${path}: these elements stay visible with the hidden attribute set`,
          ).toEqual([]);
        }
      },
      async () => {
        await uiPage.close();
      },
    );
  }, 60_000);

  /**
   * Switching tabs re-decides whether there is anything to look at.
   *
   * `start()` asked once per connection and `attach()` never asked at all, so a
   * viewer that moved to a blank tab got a white canvas, no open-a-page box and
   * no way off it. Invisible until now: `ui.openForm.hidden = true` had never
   * hidden anything, so the box was on screen regardless. Fixing the stylesheet
   * without fixing this would have turned a cosmetic untruth into a dead end.
   */
  it("says a blank tab is empty when the viewer switches to it", async () => {
    await page.goto(origin, { waitUntil: "domcontentloaded" });
    await secondPage.goto("about:blank");

    const viewer = await Viewer.open();
    await cleanly(
      async () => {
        const hello = await viewer.waitFor("hello");
        const tabs = hello["tabs"] as Array<{ target_id: string; url: string }>;
        const blank = tabs.find((tab) => tab.url === "about:blank");
        expect(blank, `no blank tab to switch to; saw ${tabs.map((t) => t.url).join(", ")}`)
          .toBeDefined();

        viewer.send({ type: "tab", target_id: blank!.target_id });
        const idle = await viewer.waitFor("idle");
        expect(idle["reason"]).toBe("blank");
      },
      async () => {
        viewer.close();
      },
    );
  }, 60_000);

  /**
   * The whole chain, in the only place that can exercise it: a real browser, a
   * real form, a real click.
   *
   * **Written to answer a question the owner never asked.** They were
   * reported as saying that typing an address did nothing; they had said they
   * were looking at a black signed-in screen with nothing rendering and could
   * not say whether it worked, and had never typed into the box at all. Two
   * theories were built on the misreading — that every frame took the box away,
   * then that a stale token panel sat on top of it — both from jsdom and
   * screenshots, and neither describing anything that happened.
   *
   * The test survives its motive. Nothing else drives this page with a real
   * pointer against real stylesheets, and the end of the chain — finger, form,
   * socket, daemon, navigation — had never been asserted anywhere.
   *
   * `state: "visible"` throughout rather than the `hidden` property, which is
   * the rule this week's bug wrote: assert what the owner can see.
   */
  it("opens a page when a real finger uses the address box", async () => {
    // The box is offered when the profile has nothing open, so put it there.
    await page.goto("about:blank");
    await secondPage.goto("about:blank");

    const uiPage = await supervisor.browser!.contexts()[0]!.newPage();
    await cleanly(
      async () => {
        // The live page takes a token from this origin's storage, exactly as the
        // owner's tablet does; without it the page would only offer the panel.
        await uiPage.addInitScript(
          ([key, value]: [string, string]) => window.localStorage.setItem(key, value),
          ["onebrowser.token", TOKEN] as [string, string],
        );
        // The page connects on load, so the claim must be free before it does —
        // the same guard `Viewer.open` takes, at the one other place a viewer is
        // created in this file.
        await noDriver();
        await uiPage.goto(`http://127.0.0.1:${DAEMON_PORT}/ui/live/${PROFILE}`, {
          waitUntil: "domcontentloaded",
        });

        // Signed in, so the panel is gone — which until the reset above it never
        // was, whatever the JavaScript had set.
        await uiPage.waitForSelector("#live-token-form", { state: "hidden", timeout: 20_000 });
        /**
         * Point the view at a tab with nothing in it, through the selector the
         * owner uses.
         *
         * `#isIdle` is a statement about the **attached tab**, not the profile —
         * and the viewer page is itself a tab in this browser, so the daemon
         * attaches to the viewer and quite correctly reports that something is
         * open. That is an artefact of driving a profile's browser from inside
         * it, which the owner never does: their tablet is not one of these
         * tabs. Switching tabs is the honest way to get where they already are.
         */
        await uiPage.selectOption("#tab-select", { label: "about:blank" });

        /**
         * And the box is genuinely on screen, not merely un-hidden in a property.
         *
         * Polled rather than `waitForSelector`, so a failure says what the page
         * was showing instead of only that twenty seconds passed. "It did not
         * appear" and "it did not appear, and the header says `driving` on a tab
         * called about:blank" are different reports.
         */
        const until = Date.now() + 20_000;
        let visible = false;
        let saw = "";
        while (Date.now() < until && !visible) {
          visible = await uiPage.isVisible("#live-open");
          if (visible) break;
          saw = await uiPage.evaluate(() => {
            const select = document.getElementById("tab-select") as HTMLSelectElement;
            const options = Array.from(select.options).map((option) => option.textContent);
            return (
              `state=${document.getElementById("live-state")?.textContent} ` +
              `tabs=[${options.join(" | ")}] selected=${select.selectedOptions[0]?.textContent}`
            );
          });
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        expect(visible, `the address box never appeared. The page showed: ${saw}`).toBe(true);

        await uiPage.fill("#open-url", origin);
        await uiPage.click("#open-go");

        // Somebody in this profile, other than the viewer itself, must arrive.
        const deadline = Date.now() + 20_000;
        let arrived = false;
        let where: string[] = [];
        while (Date.now() < deadline && !arrived) {
          where = supervisor
            .browser!.contexts()[0]!
            .pages()
            .filter((other) => other !== uiPage)
            .map((other) => other.url());
          arrived = where.some((url) => url.startsWith(origin));
          if (!arrived) await new Promise((resolve) => setTimeout(resolve, 200));
        }
        expect(
          arrived,
          `nothing in the profile went to ${origin}. Pages: ${where.join(", ")}. ` +
            `The viewer itself is at ${uiPage.url()} — if that is the address asked ` +
            `for, the daemon attached to the viewer's own tab.`,
        ).toBe(true);
      },
      async () => {
        await uiPage.close();
      },
    );
  }, 90_000);
});

/**
 * A sleeping profile can still be opened, M24.
 *
 * **This must stay the last describe in the file.** It sleeps the profile,
 * which stops the Chrome every test above is holding a Playwright handle to —
 * anything appended after it fails with "Target page, context or browser has
 * been closed", which is what happened to M25's tests the first time they were
 * written.
 *
 * M21 and M11 collided the evening nine of eleven profiles began sleeping at
 * boot: `sleepProfile` stops the supervisor, so `supervisor.cdp` was gone and
 * the handler refused `4001 that profile is not running` — for every profile
 * the owner would actually want to read. The check had been true since M11
 * only because nothing had ever stopped a profile.
 */
describe("opening the live view on a profile that is asleep", () => {
  it("wakes it and connects, rather than refusing", async () => {
    await registry.sleepProfile(PROFILE, "test");
    expect(registry.isSleeping(PROFILE)).toBe(true);
    expect(registry.supervisor(PROFILE)?.cdp, "asleep means no CDP to attach to").toBeFalsy();

    const viewer = await Viewer.open();
    try {
      const hello = await viewer.waitFor("hello");
      expect(hello["profile"]).toBe(PROFILE);
      // Awake, and no longer counted as asleep — so the idle timer and the
      // card agree with what the owner is looking at.
      expect(registry.isSleeping(PROFILE)).toBe(false);
      expect(registry.supervisor(PROFILE)?.state).toBe("running");
    } finally {
      viewer.close();
    }
  }, 60_000);

  /**
   * And the owner's own Stop still means stop. Sleeping and stopping both
   * leave a Chrome not running, and this is the one place that difference has
   * teeth: opening a view wakes the first and must not undo the second.
   */
  it("still refuses a profile the owner stopped by hand", async () => {
    await registry.stopProfileForOperator(PROFILE);
    try {
      const ticket = await Viewer.ticket();
      const socket = new WebSocket(
        `ws://127.0.0.1:${DAEMON_PORT}/api/live/${PROFILE}?ticket=${encodeURIComponent(ticket)}`,
      );
      const closed = await new Promise<{ code: number; reason: string }>((resolve, reject) => {
        socket.once("close", (code: number, reason: Buffer) =>
          resolve({ code, reason: String(reason) }),
        );
        socket.once("error", reject);
        setTimeout(() => reject(new Error("the socket neither opened usefully nor closed")), 20_000);
      });
      expect(closed.code).toBe(4001);
      expect(closed.reason).toContain("you stopped that profile");
    } finally {
      registry.clearOperatorStop(PROFILE);
    }
  }, 60_000);
});
