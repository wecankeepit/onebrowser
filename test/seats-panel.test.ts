/**
 * Card u1: the dashboard's bloomwinnow panel, in jsdom against stubbed seat routes. The bridge's states and its last
 * heartbeat, each site's catalog with a refused reading to accept, and Pair: its code shown large with its expiry
 * counting down, cleared when it is used, expires, is replaced or anything fails, and never put in the page's
 * storage, its address, its title or a console line.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";

const HTML = readFileSync("src/ui/index.html", "utf8");
const APP = readFileSync("src/ui/app.js", "utf8");
const CODE = "QX7-4KP-9WM";

/** Enough of a status document that the dashboard renders without throwing. */
const STATUS = {
  service: { version: "0.1.0", build: "abc1234", started_at: new Date().toISOString(), uptime_s: 60, bind: "127.0.0.1:7700", home_ip: "203.0.113.7" },
  quiet_until: null,
  attention: [],
  profiles: [],
  events: [],
};

type Answer = { status: number; body?: unknown };
type Routes = Record<string, (body?: unknown) => Answer>;

let dom: JSDOM | null = null;
let calls: { method: string; path: string; body?: unknown }[] = [];
let logged: unknown[][] = [];
let confirms: string[] = [];
afterEach(() => dom?.window.close());

const BRIDGE = (over: Record<string, unknown> = {}) => ({ status: 200, body: { configured: true, state: "unpaired", paired: false, pairedAt: null, pairingUntil: null, ...over } });
const CATALOG = (sites: unknown[], reading = false) => ({ status: 200, body: { reading, sites } });
const site = (over: Record<string, unknown>) => ({ site: "chatgpt.com", readAt: null, drivable: false, check: null, dropped: null, catalog: null, ...over });

async function open(routes: Routes, answerConfirm = true, stamped?: string) {
  calls = [];
  logged = [];
  confirms = [];
  dom = new JSDOM(HTML, { url: "http://127.0.0.1:7700/ui/", pretendToBeVisual: true, runScripts: "outside-only" });
  const { window } = dom;
  if (stamped !== undefined) window.document.head.insertAdjacentHTML("beforeend", `<meta name="onebrowser-parts" content="${stamped}">`);
  window.HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  window.localStorage.setItem("onebrowser.token", "a-token");
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    Object.defineProperty(window.console, level, { configurable: true, value: (...args: unknown[]) => logged.push(args) });
  }
  Object.defineProperty(window, "confirm", { configurable: true, value: (said: string) => (confirms.push(said), answerConfirm) });
  Object.defineProperty(window, "fetch", {
    configurable: true,
    value: async (path: string, init: { method?: string; body?: string } = {}) => {
      const method = init.method ?? "GET";
      const body = init.body ? JSON.parse(init.body) : undefined;
      calls.push({ method, path, ...(body ? { body } : {}) });
      const route = routes[`${method} ${path}`];
      if (route) {
        const answer = route(body);
        return { ok: answer.status < 300, status: answer.status, json: async () => answer.body ?? {} };
      }
      if (path.startsWith("/api/config")) return { ok: true, status: 200, json: async () => ({ file: "f", text: "", profiles: [] }) };
      return { ok: true, status: 200, json: async () => STATUS };
    },
  });
  window.eval(APP);
  await settle(window);
  return window;
}
const settle = async (window: JSDOM["window"], ms = 30) => {
  await new Promise((resolve) => window.setTimeout(resolve, ms));
};
const text = (window: JSDOM["window"], id: string) => window.document.getElementById(id)!.textContent;
const shown = (window: JSDOM["window"], id: string) => !window.document.getElementById(id)!.hidden;

describe("seat parts that are not set up (card NU3)", () => {
  const asked = () => calls.map((c) => c.path).filter((path) => path.startsWith("/api/seats/"));

  it("asks for neither and shows nothing where neither is set up", async () => {
    const window = await open({}, true, "");
    expect(asked()).toEqual([]);
    expect(shown(window, "seats-section")).toBe(false);
  });

  it("asks only for the part that is set up", async () => {
    const window = await open({ "GET /api/seats/catalog": () => CATALOG([]) }, true, "catalog");
    expect(asked()).toEqual(["/api/seats/catalog"]);
    expect(shown(window, "seats-section")).toBe(true);
    expect(text(window, "seats-state")).toBe("not connected");
  });

  it("asks for both where both are", async () => {
    await open({ "GET /api/seats/bridge": () => BRIDGE(), "GET /api/seats/catalog": () => CATALOG([]) }, true, "bridge catalog");
    expect(asked().sort()).toEqual(["/api/seats/bridge", "/api/seats/catalog"]);
  });
});

describe("connecting where nothing is set up", () => {
  const until = () => new Date(Date.now() + 600_000).toISOString();
  it("says what it allows, connects and shows the code on one press; and disconnects", async () => {
    const window = await open({
      "GET /api/seats/bridge": () => BRIDGE(),
      "POST /api/seats/bridge/connect": () => BRIDGE(),
      "POST /api/seats/bridge/pair": () => ({ status: 200, body: { code: CODE, expiresAt: until() } }),
      "POST /api/seats/bridge/disconnect": () => ({ status: 200, body: { disconnected: true, told: true } }),
    }, true, "");
    expect(text(window, "seats-state")).toBe("not connected");
    expect(text(window, "connect")).toMatch(/uses your plan[\s\S]*none of your files, runs no command[\s\S]*Nothing is connected until you press this/);
    expect(shown(window, "connect-end")).toBe(false);
    window.document.getElementById("connect-press")!.click();
    await settle(window);
    expect(calls.filter((c) => c.method === "POST").map((c) => c.path)).toEqual(["/api/seats/bridge/connect", "/api/seats/bridge/pair"]);
    expect(text(window, "seats-code-value")).toBe(CODE);
    expect(shown(window, "connect")).toBe(false);
    window.document.getElementById("connect-end")!.click();
    await settle(window);
    expect(confirms).toHaveLength(1);
    expect(shown(window, "seats-code")).toBe(false);
    expect(shown(window, "connect")).toBe(true);
    expect(text(window, "seats-note")).toMatch(/^Disconnected\./);
  });

  it("says why where it couldn't, and stays unconnected", async () => {
    const window = await open({ "POST /api/seats/bridge/connect": () => ({ status: 502, body: { error: "bridge_failed", message: "its page could not be read" } }) }, true, "");
    window.document.getElementById("connect-press")!.click();
    await settle(window);
    expect(text(window, "seats-note")).toBe("bloomwinnow did not answer: its page could not be read");
    expect(shown(window, "connect")).toBe(true);
  });

  it("says so where the settings lend the programs' tools", async () => {
    expect(text(await open({}, true, "lends-tools"), "connect-lends")).toContain("read this computer's files and run commands");
  });
});

describe("where no key could be sent or taken from this page", () => {
  it("says so before the first code, with the way to Tailscale beside it", async () => {
    const why = "This computer can't show a window to confirm in <b>yet</b>.";
    const window = await open({ "GET /api/seats/bridge": () => BRIDGE(), "GET /api/seats/catalog": () => CATALOG([]), "GET /api/node-keys/press": () => ({ status: 200, body: { mayPress: false, no: "window", why } }) });
    expect(shown(window, "seats-keys")).toBe(true);
    expect(text(window, "seats-keys")).toBe(`${why} Set up Tailscale`);
    const links = [...window.document.getElementById("seats-keys")!.querySelectorAll("a, b")].map((one) => [one.tagName, one.getAttribute("href")]);
    expect(links).toEqual([["A", "#phone-section"]]);
    expect(window.document.getElementById("phone-section")).not.toBeNull();
  });
});

describe("the question before the first pairing code (card lw-third-computer)", () => {
  const opened = async () => {
    const until = new Date(Date.now() + 600_000).toISOString();
    const window = await open({
      "GET /api/seats/bridge": () => BRIDGE(), "GET /api/seats/catalog": () => CATALOG([]),
      "POST /api/seats/bridge/pair": (body) => (typeof (body as { another?: unknown } | undefined)?.another === "boolean" ? { status: 200, body: { code: CODE, expiresAt: until } } : { status: 409, body: { error: "another_computer", message: "say first" } }),
    });
    const press = async (id: string) => { window.document.getElementById(id)!.click(); await settle(window); };
    return { window, press, sent: () => calls.filter((c) => c.path === "/api/seats/bridge/pair").map((c) => c.body) };
  };

  it("stands there only once the daemon asks, and no code is shown until it is answered", async () => {
    const { window, press } = await opened();
    expect(shown(window, "seats-another")).toBe(false);
    await press("seats-pair");
    expect(shown(window, "seats-another")).toBe(true);
    expect(shown(window, "seats-code")).toBe(false);
    expect(text(window, "seats-another")).toContain("already run on another computer with this account?");
    expect(text(window, "seats-another")).toContain("so that two computers don't do the same work twice");
    expect(shown(window, "seats-note")).toBe(false);
  });

  it.each([["seats-another-yes", true], ["seats-another-no", false]] as const)("%s sends that answer, and the code takes its place", async (id, another) => {
    const { window, press, sent } = await opened();
    await press("seats-pair");
    await press(id);
    expect(sent()).toEqual([undefined, { another }]);
    expect(shown(window, "seats-another")).toBe(false);
    expect(text(window, "seats-code-value")).toBe(CODE);
  });
});

describe("the bloomwinnow panel (card u1)", () => {
  it("sits under the profiles, and says not set up when the daemon has no seats block", async () => {
    const window = await open({ "GET /api/seats/bridge": () => ({ status: 503, body: { error: "not_configured" } }), "GET /api/seats/catalog": () => ({ status: 503, body: { error: "not_configured" } }) });
    const doc = window.document;
    expect(doc.getElementById("profiles-section")!.nextElementSibling!.id).toBe("seats-section");
    expect(doc.querySelector("#connect-section h2")!.textContent).toBe("Continue with onebrowser");
    expect(text(window, "seats-state")).toBe("not connected");
    expect(doc.getElementById("seats-dot")!.dataset.state).toBe("stopped");
    expect(shown(window, "seats-pair")).toBe(false);
    expect(shown(window, "seats-heartbeat")).toBe(false);
    expect(text(window, "seats-sites")).toBe("not set up");
  });

  it("says the bridge's state, since when, and its last heartbeat only when given", async () => {
    const paired = await open({ "GET /api/seats/bridge": () => BRIDGE({ state: "paired", paired: true, pairedAt: "2026-11-11T17:20:00.000Z", heartbeatAt: new Date(Date.now() - 12_000).toISOString() }), "GET /api/seats/catalog": () => CATALOG([]) });
    expect(text(paired, "seats-state")).toMatch(/^connected since /);
    expect(paired.document.getElementById("seats-dot")!.dataset.state).toBe("running");
    expect(text(paired, "seats-heartbeat")).toMatch(/^last heartbeat 1[2-3] s ago$/);
    expect(text(paired, "seats-pair")).toBe("Show a new code");
    const cases: [Record<string, unknown>, string | RegExp, string][] = [
      [{ state: "unpaired" }, "not connected yet", "starting"],
      [{ state: "pairing", pairingUntil: "2026-11-11T17:25:00.000Z" }, /^waiting for you to type the code \(until .+\)$/, "starting"],
      [{ state: "lost" }, "the connection was lost; press Show a code to connect again", "crashed"],
    ];
    for (const [over, said, dot] of cases) {
      const window = await open({ "GET /api/seats/bridge": () => BRIDGE(over), "GET /api/seats/catalog": () => CATALOG([]) });
      expect(text(window, "seats-state")).toMatch(said);
      expect(window.document.getElementById("seats-dot")!.dataset.state).toBe(dot);
      // No heartbeat field (or null): no line.
      expect(shown(window, "seats-heartbeat")).toBe(false);
      expect(text(window, "seats-pair")).toBe("Show a code");
    }
    // A bridge that says it is not configured offers no Pair.
    const unconfigured = await open({ "GET /api/seats/bridge": () => BRIDGE({ configured: false }), "GET /api/seats/catalog": () => CATALOG([]) });
    expect(shown(unconfigured, "seats-pair")).toBe(false);
    const nullBeat = await open({ "GET /api/seats/bridge": () => BRIDGE({ state: "paired", heartbeatAt: null }), "GET /api/seats/catalog": () => CATALOG([]) });
    expect(shown(nullBeat, "seats-heartbeat")).toBe(false);
  });

  it("lists each site: when read, drivable or why not, and a refused reading to accept by confirm", async () => {
    let accepted = 0;
    const window = await open({
      "GET /api/seats/bridge": () => BRIDGE(),
      "GET /api/seats/catalog": () =>
        CATALOG([
          site({ site: "chatgpt.com", readAt: "2026-11-11T09:16:02.000Z", drivable: true, check: { box: true, send: true, modelButton: true, temporaryOn: false } }),
          site({ site: "gemini.google.com", readAt: "2026-11-11T09:20:00.000Z", drivable: false, why: "the owner's Chrome is not running", refused: { readAt: "2026-11-11T09:21:00.000Z", why: "it lacks a mode the stored catalog holds" } }),
          site({ site: "claude.ai", readAt: "2026-11-11T09:25:00.000Z", drivable: false, check: { box: false, send: false, modelButton: false, temporaryOn: false } }),
          site({ site: "other.test", drivable: false }),
        ]),
      "POST /api/seats/accept": () => (accepted++, { status: 200, body: { accepted: true } }),
    });
    const rows = [...window.document.querySelectorAll("#seats-sites > li")];
    expect(rows.map((li) => li.querySelector(".row-title")!.textContent)).toEqual(["chatgpt.com", "gemini.google.com", "claude.ai", "other.test"]);
    expect(rows[0]!.querySelector(".row-sub")!.textContent).toMatch(/^read .+ · drivable$/);
    expect(rows[1]!.querySelectorAll(".row-sub")[0]!.textContent).toMatch(/ · not drivable: the owner's Chrome is not running$/);
    expect(rows[1]!.querySelectorAll(".row-sub")[1]!.textContent).toMatch(/^a reading at .+ was refused: it lacks a mode the stored catalog holds$/);
    expect(rows[2]!.querySelector(".row-sub")!.textContent).toMatch(/ · not drivable: no prompt box, no model button$/);
    expect(rows[3]!.querySelector(".row-sub")!.textContent).toBe("not read yet · not drivable");
    expect(rows.map((li) => li.querySelector("button")?.textContent ?? null)).toEqual([null, "Accept", null, null]);
    (rows[1]!.querySelector("button") as HTMLButtonElement).click();
    await settle(window);
    expect(confirms).toEqual(["Make this reading the catalog for gemini.google.com?"]);
    expect(calls.filter((c) => c.method === "POST")).toEqual([{ method: "POST", path: "/api/seats/accept", body: { site: "gemini.google.com" } }]);
    expect(accepted).toBe(1);
    expect(text(window, "seats-note")).toBe("The reading is gemini.google.com's catalog now.");
    // A reading under way says so on every row.
    const reading = await open({ "GET /api/seats/bridge": () => BRIDGE(), "GET /api/seats/catalog": () => CATALOG([site({ readAt: "2026-11-11T09:16:02.000Z", drivable: true })], true) });
    expect(reading.document.querySelector("#seats-sites .row-sub")!.textContent).toBe("reading… · drivable");
  });

  it("asks before accepting, and says a refusal: declined, gone, or not from here", async () => {
    const refusedSite = site({ site: "claude.ai", refused: { readAt: "2026-11-11T09:21:00.000Z", why: "x" } });
    const declined = await open({ "GET /api/seats/bridge": () => BRIDGE(), "GET /api/seats/catalog": () => CATALOG([refusedSite]) }, false);
    (declined.document.querySelector("#seats-sites button") as HTMLButtonElement).click();
    await settle(declined);
    expect(calls.filter((c) => c.method === "POST")).toEqual([]);
    for (const [answer, said] of [
      [{ status: 404, body: { error: "not_found" } }, "That reading is gone."],
      [{ status: 403, body: { error: "forbidden" } }, "Accepting is only from the owner's own login or on this computer itself."],
    ] as const) {
      const window = await open({ "GET /api/seats/bridge": () => BRIDGE(), "GET /api/seats/catalog": () => CATALOG([refusedSite]), "POST /api/seats/accept": () => answer });
      (window.document.querySelector("#seats-sites button") as HTMLButtonElement).click();
      await settle(window);
      expect(text(window, "seats-note")).toBe(said);
    }
  });

  it("pairs: the code large with its expiry counting down and the line, gone once the bridge is paired, and nowhere else", async () => {
    let state = "unpaired";
    const window = await open({
      "GET /api/seats/bridge": () => BRIDGE({ state, ...(state === "paired" ? { paired: true, pairedAt: new Date().toISOString() } : {}) }),
      "GET /api/seats/catalog": () => CATALOG([]),
      "POST /api/seats/bridge/pair": () => ((state = "pairing"), { status: 200, body: { code: CODE, expiresAt: new Date(Date.now() + 300_000).toISOString() } }),
    });
    const doc = window.document;
    (doc.getElementById("seats-pair") as HTMLButtonElement).click();
    await settle(window);
    expect(confirms).toEqual([]);
    expect(calls.filter((c) => c.method === "POST")).toEqual([{ method: "POST", path: "/api/seats/bridge/pair" }]);
    expect(shown(window, "seats-code")).toBe(true);
    expect(text(window, "seats-code-value")).toBe(CODE);
    expect(text(window, "seats-code-expiry")).toMatch(/^expires in [45]:\d\d$/);
    expect(doc.getElementById("seats-code")!.textContent).toContain("Whoever you allow can send this computer requests.");
    const nowhere = () => {
      const stored = [window.localStorage, window.sessionStorage].flatMap((s) => Object.keys(s).map((k) => `${k}=${s.getItem(k)}`)).join(" ");
      expect(stored).not.toContain(CODE);
      expect(window.location.href).not.toContain(CODE);
      expect(doc.title).not.toContain(CODE);
      expect(JSON.stringify(logged)).not.toContain(CODE);
    };
    nowhere();
    expect(text(window, "seats-state")).toMatch(/^waiting for you to type the code/);
    // Typed on bloomwinnow: the next 3 s read of the bridge says paired, and the code is gone.
    state = "paired";
    await settle(window, 3_200);
    expect(shown(window, "seats-code")).toBe(false);
    expect(doc.body.textContent).not.toContain(CODE);
    expect(text(window, "seats-note")).toBe("Connected. You can go back to the website you came from.");
    expect(text(window, "seats-state")).toMatch(/^connected since /);
    nowhere();
  }, 10_000);

  it("shows a claim with its two buttons, and each sends its answer (card OS1)", async () => {
    for (const [button, allow, said] of [["seats-allow", true, "Connected. You can go back to the website you came from."], ["seats-refuse", false, "Refused, so nothing is connected. If you want to connect, press Show a code."]] as const) {
      const claim = { at: new Date().toISOString(), until: new Date(Date.now() + 600_000).toISOString() };
      let state = "claimed";
      const window = await open({
        "GET /api/seats/bridge": () => BRIDGE({ state, claim: state === "claimed" ? claim : null }),
        "GET /api/seats/catalog": () => CATALOG([]),
        "POST /api/seats/bridge/confirm": () => ((state = allow ? "paired" : "unpaired"), { status: 200, body: {} }),
      });
      expect(shown(window, "seats-claim")).toBe(true);
      expect(text(window, "seats-claim-words")).toContain("An account used your code");
    expect(text(window, "seats-claim-words")).toContain("Allow it only if that was you");
      expect(text(window, "seats-state")).toBe("waiting for your yes");
      // Card W5: the yes is asked once more by the browser itself, and a no there sends nothing; refusing needs no second question.
      let yes = true;
      Object.defineProperty(window, "confirm", { configurable: true, value: (said: string) => (confirms.push(said), yes) });
      if (allow) {
        yes = false;
        (window.document.getElementById(button) as HTMLButtonElement).click();
        await settle(window);
        expect(calls.filter((c) => c.method === "POST")).toEqual([]);
        expect(confirms).toEqual([expect.stringContaining("an account that gave no name")]);
        yes = true;
        confirms = [];
      }
      (window.document.getElementById(button) as HTMLButtonElement).click();
      expect(confirms).toHaveLength(allow ? 1 : 0);
      await settle(window);
      expect(calls.filter((c) => c.method === "POST").at(-1)).toEqual({ method: "POST", path: "/api/seats/bridge/confirm", body: allow ? { allow, at: claim.at } : { allow } });
      expect(shown(window, "seats-claim")).toBe(false);
      expect(text(window, "seats-note")).toBe(said);
    }
  });

  it("clears the code when it expires, and on any error; asks before replacing a pairing", async () => {
    const expiring = await open({
      "GET /api/seats/bridge": () => BRIDGE({ state: "pairing" }),
      "GET /api/seats/catalog": () => CATALOG([]),
      "POST /api/seats/bridge/pair": () => ({ status: 200, body: { code: CODE, expiresAt: new Date(Date.now() + 1_500).toISOString() } }),
    });
    (expiring.document.getElementById("seats-pair") as HTMLButtonElement).click();
    await settle(expiring);
    expect(text(expiring, "seats-code-value")).toBe(CODE);
    // Counted down each second: gone by the tick after it expires.
    await settle(expiring, 2_400);
    expect(shown(expiring, "seats-code")).toBe(false);
    expect(expiring.document.body.textContent).not.toContain(CODE);
    expect(text(expiring, "seats-note")).toBe("The code expired; press Show a code for another.");
    // The bridge cannot be read while a code is out, or its block is gone: the code goes.
    for (const failure of [{ status: 500, body: {} }, { status: 503, body: { error: "not_configured" } }]) {
      let broken = false;
      const failing = await open({
        "GET /api/seats/bridge": () => (broken ? failure : BRIDGE()),
        "GET /api/seats/catalog": () => CATALOG([]),
        "POST /api/seats/bridge/pair": () => ({ status: 200, body: { code: CODE, expiresAt: new Date(Date.now() + 300_000).toISOString() } }),
      });
      (failing.document.getElementById("seats-pair") as HTMLButtonElement).click();
      await settle(failing);
      expect(text(failing, "seats-code-value")).toBe(CODE);
      broken = true;
      await settle(failing, 3_200);
      expect(shown(failing, "seats-code")).toBe(false);
      expect(failing.document.body.textContent).not.toContain(CODE);
    }
    // Paired already: "Show a new code" asks first, and a no sends nothing.
    const paired = await open({ "GET /api/seats/bridge": () => BRIDGE({ state: "paired", pairedAt: "2026-11-11T17:20:00.000Z" }), "GET /api/seats/catalog": () => CATALOG([]) }, false);
    (paired.document.getElementById("seats-pair") as HTMLButtonElement).click();
    await settle(paired);
    expect(confirms).toEqual(["Show a new code? The current connection ends as soon as the code is used, even before anyone says yes here. After a no, or no answer, this computer has to be connected anew."]);
    expect(calls.filter((c) => c.method === "POST")).toEqual([]);
  }, 20_000);

  it("says why a pairing did not go: not from here, bloomwinnow silent, or not set up; no code shown", async () => {
    for (const [answer, said] of [
      [{ status: 403, body: { error: "forbidden" } }, "Asking for a code is only from the owner's own login or on this computer itself."],
      [{ status: 502, body: { error: "bridge_failed", message: "bridgeHello answered 500" } }, "bloomwinnow did not answer: bridgeHello answered 500"],
      [{ status: 503, body: { error: "not_configured" } }, "This computer isn't connected to anything."],
      [{ status: 200, body: { code: CODE, expiresAt: "not a time" } }, "The daemon answered no code."],
    ] as const) {
      const window = await open({ "GET /api/seats/bridge": () => BRIDGE(), "GET /api/seats/catalog": () => CATALOG([]), "POST /api/seats/bridge/pair": () => answer });
      (window.document.getElementById("seats-pair") as HTMLButtonElement).click();
      await settle(window);
      expect(text(window, "seats-note")).toBe(said);
      expect(shown(window, "seats-code")).toBe(false);
      expect(window.document.body.textContent).not.toContain(CODE);
    }
  });
});
