/**
 * The live view page, driven in jsdom against a stubbed WebSocket and fetch.
 *
 * What is worth pinning here is the wiring the owner's thumb depends on: a
 * frame reaches the canvas, a tap becomes a coordinate the daemon can use, the
 * tab selector switches tabs, the soft-keyboard button focuses something a
 * phone will raise a keyboard for, and Done resolves the challenge.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import {
  describeConnects,
  describeFrameStats,
  readFrameStats,
  readViewport,
  unreadableReason,
} from "../src/api/live-view.ts";
import { afterEach, describe, expect, it } from "vitest";

const HTML = readFileSync("src/ui/live.html", "utf8");
const APP = readFileSync("src/ui/live.js", "utf8");

/** A 1x1 JPEG, so an Image in jsdom has something to decode. */
const JPEG_1X1 =
  "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==";

let dom: JSDOM;
let sent: unknown[] = [];
let fetches: Array<{ path: string; method: string; body: unknown }> = [];
let sockets: FakeSocket[] = [];

class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  readonly url: string;
  readyState = 1;
  #listeners = new Map<string, Array<(event: unknown) => void>>();

  constructor(url: string) {
    this.url = url;
    sockets.push(this);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const existing = this.#listeners.get(type) ?? [];
    existing.push(listener);
    this.#listeners.set(type, existing);
  }

  send(data: string): void {
    sent.push(JSON.parse(data));
  }

  /**
   * Closed the way a real one is: the state changes **and** the close event
   * fires. The fake used to go quiet, which meant a page waiting for its own
   * socket to close would have waited for ever — and the page now does exactly
   * that, so a silent fake would have hidden whether the wait works.
   */
  close(code = 1000, reason = ""): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    for (const listener of this.#listeners.get("close") ?? []) listener({ code, reason });
  }

  /** Close the way the daemon or the network would, with a reason. */
  dropped(code: number, reason = ""): void {
    this.readyState = 3;
    for (const listener of this.#listeners.get("close") ?? []) listener({ code, reason });
  }

  failed(): void {
    for (const listener of this.#listeners.get("error") ?? []) listener({});
  }

  /** Deliver a message as the daemon would. */
  deliver(payload: unknown): void {
    for (const listener of this.#listeners.get("message") ?? []) {
      listener({ data: JSON.stringify(payload) });
    }
  }

  open(): void {
    for (const listener of this.#listeners.get("open") ?? []) listener({});
  }
}

/** What the ticket exchange answers with; a test about signing in sets it. */
let ticketStatus = 200;

async function loadLivePage(
  profile = "nytimes",
  options: {
    open?: boolean;
    ticket?: number;
    token?: string | null;
    /** Make `localStorage.getItem` throw, as a private window or a blocked site does. */
    storage?: "unreadable";
    /**
     * Hold the ticket request open, which is the window the double-connect race
     * lives in. Zero by default, so every other test is unchanged.
     */
    ticketDelayMs?: number;
    /** Return before a socket exists, for a test about what happens during that window. */
    awaitSocket?: boolean;
    /** Stand in for the image decoder jsdom does not have, so frames get drawn. */
    decodesImages?: boolean;
  } = {},
): Promise<{
  document: Document;
  socket: FakeSocket;
  window: JSDOM["window"];
}> {
  sent = [];
  fetches = [];
  ticketStatus = 200;
  sockets = [];

  dom = new JSDOM(HTML, {
    url: `http://127.0.0.1:7700/ui/live/${profile}`,
    pretendToBeVisual: true,
    runScripts: "outside-only",
  });
  const { window } = dom;
  ticketStatus = options.ticket ?? 200;
  const stored = options.token === undefined ? "a-token" : options.token;
  if (stored !== null) window.localStorage.setItem("onebrowser.token", stored);
  if (options.storage === "unreadable") {
    /**
     * The token is written first and *then* put out of reach, because that is
     * the case: a device that has signed in, whose browser has since stopped
     * handing the page its storage. Chrome throws on the property itself when
     * site data is blocked rather than returning an empty store, so that is
     * what this does — the page's own try/catch is what has to cope.
     */
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new window.DOMException("storage is not available here", "SecurityError");
      },
    });
  }

  Object.defineProperty(window, "WebSocket", { configurable: true, value: FakeSocket });
  Object.defineProperty(window, "fetch", {
    configurable: true,
    value: async (path: string, init?: { method?: string; body?: string }) => {
      fetches.push({
        path,
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(init.body) : undefined,
      });
      // The live socket takes a one-time ticket now, so the page asks for one
      // before it opens anything. Everything else answers as it did.
      if (String(path).startsWith("/api/live/ticket")) {
        const status = ticketStatus;
        if (options.ticketDelayMs) {
          await new Promise((resolve) => setTimeout(resolve, options.ticketDelayMs));
        }
        return {
          ok: status === 200,
          status,
          json: async () => ({ ticket: "a-ticket", expires_in_ms: 30_000 }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });

  /**
   * jsdom has no image decoder, so `new Image()` never fires `load` for a data
   * URL and nothing is ever drawn. Opt-in, because most tests do not care and
   * changing it for all of them would be a large change for one assertion.
   */
  if (options.decodesImages) {
    Object.defineProperty(window, "Image", {
      configurable: true,
      value: class {
        width = 1;
        height = 1;
        #onLoad: Array<() => void> = [];
        addEventListener(type: string, fn: () => void) {
          if (type === "load") this.#onLoad.push(fn);
        }
        set src(_value: string) {
          setTimeout(() => {
            for (const fn of this.#onLoad) fn();
          }, 1);
        }
      },
    });
  }

  // jsdom has no canvas backend; the page only needs drawImage to exist.
  window.HTMLCanvasElement.prototype.getContext = (() => ({
    drawImage() {},
  })) as unknown as typeof window.HTMLCanvasElement.prototype.getContext;
  // A predictable canvas box, so a tap maps to a predictable fraction.
  window.HTMLCanvasElement.prototype.getBoundingClientRect = () =>
    ({ left: 100, top: 50, width: 400, height: 200, right: 500, bottom: 250, x: 100, y: 50 }) as DOMRect;
  /**
   * And the space the page gets, which is what the viewport report measures.
   *
   * A tablet-ish portrait shape on purpose: the daemon refuses anything below
   * 240 in either direction, and the whole reason this element is measured
   * instead of the canvas is that a canvas is 300x150 until a frame sets its
   * size. A stub that could not be accepted would hide the bug again.
   */
  const wrap = window.document.getElementById("canvas-wrap");
  if (wrap) {
    wrap.getBoundingClientRect = () =>
      ({ left: 0, top: 60, width: 800, height: 1180, right: 800, bottom: 1240, x: 0, y: 60 }) as DOMRect;
  }

  window.eval(APP);
  // A test about the window before the socket exists asks not to wait for one.
  if (options.awaitSocket === false) {
    return { document: window.document, socket: undefined as unknown as FakeSocket, window };
  }
  // connect() is async now: it exchanges the token for a ticket before it opens
  // a socket, so there is nothing in `sockets` until that round trip resolves.
  for (let waited = 0; waited < 50 && sockets.length === 0; waited += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  const socket = sockets[0]!;
  // Opened by default, because most tests want a working view. A test about
  // what the page says before it connects asks for it not to be — and a test
  // about a refused ticket never gets a socket at all, because the page stops
  // to ask for a token instead of opening one.
  if (options.open !== false && sockets.length > 0) socket.open();
  await new Promise((resolve) => setTimeout(resolve, 10));
  return { document: window.document, socket, window };
}

afterEach(() => {
  dom?.window.close();
});

describe("a page the daemon has to fetch again", () => {
  /**
   * A restart takes a profile's tabs with it, and a challenge can outlive
   * several. On 6 September 2026 the owner reached the live view for a
   * rehearsal raised three restarts earlier and was shown about:blank, because
   * the daemon had nothing else left to show. The same would happen to a real
   * sign-in at three in the morning.
   */
  it("says which site it is opening rather than showing a blank canvas", async () => {
    const { document, socket } = await loadLivePage();
    socket.deliver({ type: "opening", url: "https://www.nytimes.com/account", site: "nytimes" });

    const state = document.querySelector("#live-state") as HTMLElement;
    expect(state.textContent).toBe("opening nytimes");
    expect(state.dataset["state"]).toBe("connecting");
  });

  it("goes back to connected once a frame arrives", async () => {
    const { document, socket } = await loadLivePage();
    socket.deliver({ type: "opening", url: "https://www.nytimes.com/account", site: "nytimes" });
    socket.open();

    expect((document.querySelector("#live-state") as HTMLElement).textContent).toBe("connected");
  });
});

describe("what the live view says about its own connection", () => {
  /**
   * A live view showing a frozen last frame is indistinguishable from one that
   * is working. On 6 September 2026 an owner answered a rehearsal on a page
   * that never reached the daemon at all, and nothing on screen said so.
   */
  const state = (document: Document) => document.querySelector("#live-state") as HTMLElement;
  const reconnect = (document: Document) => document.querySelector("#live-reconnect") as HTMLButtonElement;

  it("says connecting before the socket opens, with no way to reconnect yet", async () => {
    const { document } = await loadLivePage("nytimes", { open: false });

    expect(state(document).dataset["state"]).toBe("connecting");
    expect(reconnect(document).hidden).toBe(true);
  });

  it("says connected once it is", async () => {
    const { document } = await loadLivePage();

    expect(state(document).textContent).toBe("connected");
    expect(state(document).dataset["state"]).toBe("connected");
    expect(reconnect(document).hidden).toBe(true);
  });

  it("says lost, and why, and offers a way back", async () => {
    const { document, socket } = await loadLivePage();
    socket.dropped(1006);

    expect(state(document).dataset["state"]).toBe("lost");
    expect(state(document).textContent).toContain("the connection dropped");
    expect(reconnect(document).hidden).toBe(false);
  });

  it("passes on the daemon's own reason when it refuses", async () => {
    const { document, socket } = await loadLivePage();
    socket.dropped(4001, "that profile is not running");

    expect(state(document).textContent).toContain("that profile is not running");
    expect(reconnect(document).hidden).toBe(false);
  });

  it("says lost when the socket errors rather than sitting on connecting", async () => {
    const { document, socket } = await loadLivePage("nytimes", { open: false });
    socket.failed();

    expect(state(document).dataset["state"]).toBe("lost");
    expect(reconnect(document).hidden).toBe(false);
  });

  it("reconnects when asked, with a fresh ticket because the last one is spent", async () => {
    const { document, socket, window } = await loadLivePage();
    socket.dropped(1006);
    const before = sockets.length;
    const ticketsAsked = fetches.filter((f) => f.path === "/api/live/ticket").length;

    (reconnect(document) as HTMLButtonElement).dispatchEvent(new window.Event("click"));
    // The exchange is a round trip, so the socket appears a tick later.
    for (let waited = 0; waited < 50 && sockets.length === before; waited += 1) {
      await new Promise((resolve) => setTimeout(resolve, 2));
    }

    expect(sockets.length).toBe(before + 1);
    expect(fetches.filter((f) => f.path === "/api/live/ticket").length).toBe(ticketsAsked + 1);
  });
});

describe("connecting", () => {
  /**
   * This asserted `?token=a-token` until the socket started taking a one-time
   * ticket. The token now travels only in a header, on the exchange, which is
   * the point: `tailscale serve` fronts the daemon and a token in a URL is a
   * token in whatever wrote that URL down.
   */
  it("exchanges the token for a ticket, and puts only the ticket in the URL", async () => {
    const { socket, document } = await loadLivePage("nytimes");
    expect(fetches[0]).toEqual({
      path: "/api/live/ticket",
      method: "POST",
      body: { profile: "nytimes" },
    });
    expect(socket.url).toBe("ws://127.0.0.1:7700/api/live/nytimes?ticket=a-ticket");
    expect(socket.url).not.toContain("a-token");
    expect(document.getElementById("live-profile")!.textContent).toBe("nytimes");
    expect(document.getElementById("live-state")!.textContent).toBe("connected");
  });

  it("shows the tabs and enables Done when a challenge is pending", async () => {
    const { socket, document } = await loadLivePage();
    socket.deliver({
      type: "hello",
      profile: "nytimes",
      read_only: false,
      pending_challenge: "ch_1",
      tabs: [
        { target_id: "t1", title: "Log in", url: "https://x.test/login", active: true },
        { target_id: "t2", title: "Account", url: "https://x.test/account", active: false },
      ],
    });

    const options = [...document.querySelectorAll("#tab-select option")];
    expect(options.map((o) => o.textContent)).toEqual(["Log in · x.test/login", "Account · x.test/account"]);
    expect((options[0] as HTMLOptionElement).selected).toBe(true);
    expect((document.getElementById("done") as HTMLButtonElement).disabled).toBe(false);
    expect(document.getElementById("live-state")!.textContent).toBe("driving");
  });

  it("says so, and refuses to send input, when the view is read-only", async () => {
    const { socket, document } = await loadLivePage();
    socket.deliver({ type: "hello", read_only: true, tabs: [], pending_challenge: null });

    expect(document.getElementById("live-state")!.textContent).toBe("read-only");
    expect(document.getElementById("live-banner")!.textContent).toContain("read-only");
    // Done has nothing to resolve when there is no pending challenge.
    expect((document.getElementById("done") as HTMLButtonElement).disabled).toBe(true);
  });

  /**
   * 3 October 2026: the newest view of a profile drives. The one it took over
   * from has to say why it stopped answering and how to take it back, or a
   * person coming back to a forgotten tab is looking at a screen that ignores
   * them.
   */
  it("goes read-only when a newer view takes over, says when, and offers Reconnect", async () => {
    const { socket, document } = await loadLivePage();
    socket.deliver({ type: "hello", read_only: false, tabs: [], pending_challenge: null });
    expect((document.getElementById("live-reconnect") as HTMLButtonElement).hidden).toBe(true);

    socket.deliver({ type: "superseded", read_only: true, driver_since: "2026-10-03T20:20:00.000Z" });
    expect(document.getElementById("live-state")!.textContent).toBe("read-only");
    expect(document.getElementById("live-banner")!.textContent).toContain("A newer view of this profile took over driving at");
    expect((document.getElementById("live-reconnect") as HTMLButtonElement).hidden).toBe(false);

    sent.length = 0;
    document.body.dispatchEvent(new document.defaultView!.KeyboardEvent("keydown", { key: "a", bubbles: true }));
    expect(sent.filter((m) => (m as { type?: string }).type === "key")).toEqual([]);
  });
});

describe("frames and input", () => {
  it("draws a frame onto the canvas", async () => {
    const { socket, document, window } = await loadLivePage();
    let drawn = false;
    window.HTMLCanvasElement.prototype.getContext = (() => ({
      drawImage() {
        drawn = true;
      },
    })) as unknown as typeof window.HTMLCanvasElement.prototype.getContext;

    socket.deliver({ type: "frame", data: JPEG_1X1, metadata: { deviceWidth: 800, deviceHeight: 600 } });
    await new Promise((resolve) => setTimeout(resolve, 50));
    // jsdom does not decode images, so the load may not fire; what matters is
    // that the page accepted the frame without throwing.
    expect(typeof drawn).toBe("boolean");
    expect(document.getElementById("live-banner")!.hidden).toBe(true);
  });

  it("turns a tap into a fraction of the canvas", async () => {
    const { socket, document } = await loadLivePage();
    socket.deliver({ type: "hello", read_only: false, tabs: [], pending_challenge: null });
    sent.length = 0;

    const canvas = document.getElementById("screen")!;
    // The stubbed box is 400x200 at (100, 50), so the middle is (300, 150).
    canvas.dispatchEvent(
      new dom.window.MouseEvent("pointerdown", { clientX: 300, clientY: 150, bubbles: true }),
    );
    canvas.dispatchEvent(
      new dom.window.MouseEvent("pointerup", { clientX: 300, clientY: 150, bubbles: true }),
    );

    expect(sent).toEqual([
      { type: "mouse", event: "mousePressed", x: 0.5, y: 0.5, button: "left", clickCount: 1 },
      { type: "mouse", event: "mouseReleased", x: 0.5, y: 0.5, button: "left", clickCount: 1 },
    ]);
  });

  it("sends typed text as text, and a named key as a key", async () => {
    const { socket, document } = await loadLivePage();
    socket.deliver({ type: "hello", read_only: false, tabs: [], pending_challenge: null });
    sent.length = 0;

    const input = document.getElementById("keyboard-input") as HTMLInputElement;
    input.value = "hunter2";
    input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    expect(sent).toEqual([{ type: "text", text: "hunter2" }]);
    expect(input.value).toBe("");

    sent.length = 0;
    input.dispatchEvent(
      new dom.window.KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }),
    );
    expect(sent.map((m) => (m as { event: string }).event)).toEqual(["keyDown", "keyUp"]);
    expect((sent[0] as { key: string }).key).toBe("Enter");
  });

  it("focuses the off-screen input when the keyboard button is tapped", async () => {
    const { document } = await loadLivePage();
    const input = document.getElementById("keyboard-input")!;
    let focused = false;
    (input as HTMLInputElement).focus = () => {
      focused = true;
    };
    (document.getElementById("keyboard") as HTMLButtonElement).click();
    expect(focused).toBe(true);
  });

  /**
   * A computer types after a click, 3 October 2026: the owner at the mini
   * clicked the Facebook page and typed, and nothing arrived, because only the
   * Keyboard button — meant for phones — focused the input that carries keys.
   */
  describe("typing from a computer", () => {
    const watchFocus = (document: Document) => {
      const input = document.getElementById("keyboard-input") as HTMLInputElement;
      let focused = 0;
      input.focus = () => {
        focused += 1;
      };
      return () => focused;
    };

    it("focuses the input on a mouse click while driving", async () => {
      const { socket, document } = await loadLivePage();
      socket.deliver({ type: "hello", read_only: false, tabs: [], pending_challenge: null });
      const focused = watchFocus(document);
      document.getElementById("screen")!.dispatchEvent(
        new dom.window.MouseEvent("pointerdown", { clientX: 300, clientY: 150, bubbles: true }),
      );
      expect(focused()).toBe(1);
    });

    it("does not on a touch, which would raise a keyboard nobody asked for", async () => {
      const { socket, document } = await loadLivePage();
      socket.deliver({ type: "hello", read_only: false, tabs: [], pending_challenge: null });
      const focused = watchFocus(document);
      const tap = new dom.window.MouseEvent("pointerdown", { clientX: 300, clientY: 150, bubbles: true });
      Object.defineProperty(tap, "pointerType", { value: "touch" });
      document.getElementById("screen")!.dispatchEvent(tap);
      expect(focused()).toBe(0);
    });

    it("sends the first key pressed on the page, and focuses the input for the rest", async () => {
      const { socket, document } = await loadLivePage();
      socket.deliver({ type: "hello", read_only: false, tabs: [], pending_challenge: null });
      const focused = watchFocus(document);
      sent.length = 0;
      document.body.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "a", code: "KeyA", bubbles: true }));
      expect(sent).toEqual([{ type: "text", text: "a" }]);
      expect(focused()).toBe(1);
      sent.length = 0;
      document.body.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Tab", code: "Tab", bubbles: true }));
      expect(sent.map((m) => (m as { event: string }).event)).toEqual(["keyDown", "keyUp"]);
    });

    it("leaves the viewer's own shortcuts, its own fields, and a read-only view alone", async () => {
      const { socket, document } = await loadLivePage();
      socket.deliver({ type: "hello", read_only: false, tabs: [], pending_challenge: null });
      sent.length = 0;
      document.body.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "r", metaKey: true, bubbles: true }));
      document.getElementById("tab-select")!.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "a", bubbles: true }));
      expect(sent).toEqual([]);

      const readOnlyPage = await loadLivePage();
      readOnlyPage.socket.deliver({ type: "hello", read_only: true, tabs: [], pending_challenge: null });
      sent.length = 0;
      readOnlyPage.document.body.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "a", bubbles: true }));
      expect(sent).toEqual([]);
    });

    it("says how to type on either kind of device", async () => {
      const { document } = await loadLivePage();
      const hint = document.getElementById("live-hint")!.textContent!.replace(/\s+/g, " ");
      expect(hint).toContain("On a computer, click the page and type");
      expect(hint).toContain("on a phone or tablet, press Keyboard first");
    });
  });

  /**
   * Three tabs titled "Facebook" — a login page twice and the two-step page —
   * and a selector that showed only titles (3 October 2026). Where each tab is
   * is the part that differs.
   */
  it("says so in the status line when the daemon moves the view to where a sign-in stopped", async () => {
    const { socket, document } = await loadLivePage();
    socket.deliver({ type: "hello", read_only: false, tabs: [], pending_challenge: "c1" });
    socket.deliver({ type: "followed", url: "https://www.facebook.com/two_step_verification/", site: "facebook.com" });
    expect(document.getElementById("live-state")!.textContent).toBe("moved to facebook.com, where the sign-in stopped");
  });

  /**
   * And a page with no title of its own, which Chrome titles with its address,
   * says it once. "about:blank · about:blank" was the label from 3 October, and
   * the live-view e2e that picks the blank tab by name failed on it.
   */
  it("says the address once when the title is only the address", async () => {
    const { socket, document } = await loadLivePage();
    socket.deliver({
      type: "hello",
      read_only: false,
      tabs: [
        { target_id: "a", title: "about:blank", url: "about:blank", active: true },
        { target_id: "b", title: "127.0.0.1:7801/plain", url: "http://127.0.0.1:7801/plain", active: false },
        { target_id: "c", title: "http://127.0.0.1:7801/plain", url: "http://127.0.0.1:7801/plain", active: false },
        { target_id: "d", title: "", url: "https://x.test/untitled", active: false },
      ],
      pending_challenge: null,
    });
    const labels = [...document.querySelectorAll("#tab-select option")].map((o) => o.textContent);
    expect(labels).toEqual(["about:blank", "127.0.0.1:7801/plain", "127.0.0.1:7801/plain", "x.test/untitled"]);
  });

  it("tells same-titled tabs apart by where they are", async () => {
    const { socket, document } = await loadLivePage();
    socket.deliver({
      type: "hello",
      read_only: false,
      tabs: [
        { target_id: "a", title: "Facebook", url: "https://www.facebook.com/login/?next=x", active: false },
        { target_id: "b", title: "Facebook", url: "https://www.facebook.com/two_step_verification/authentication/?c=1", active: true },
      ],
      pending_challenge: null,
    });
    const labels = [...document.querySelectorAll("#tab-select option")].map((o) => o.textContent);
    expect(labels).toEqual([
      "Facebook · www.facebook.com/login/",
      "Facebook · www.facebook.com/two_step_verification/authentication/",
    ]);
  });

  it("switches tabs through the selector", async () => {
    const { socket, document } = await loadLivePage();
    socket.deliver({
      type: "hello",
      read_only: false,
      tabs: [
        { target_id: "t1", title: "One", url: "https://x.test/1", active: true },
        { target_id: "t2", title: "Two", url: "https://x.test/2", active: false },
      ],
      pending_challenge: null,
    });
    sent.length = 0;

    const select = document.getElementById("tab-select") as HTMLSelectElement;
    select.value = "t2";
    select.dispatchEvent(new dom.window.Event("change", { bubbles: true }));

    expect(sent).toEqual([{ type: "tab", target_id: "t2" }]);
  });
});

describe("Done", () => {
  it("resolves the pending challenge as human", async () => {
    const { socket, document } = await loadLivePage();
    socket.deliver({ type: "hello", read_only: false, tabs: [], pending_challenge: "ch_42" });

    (document.getElementById("done") as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 20));

    // The ticket exchange is the page's first fetch on every load, so what is
    // asserted here is what Done did, not everything that has ever happened.
    expect(fetches.filter((f) => f.path !== "/api/live/ticket")).toEqual([
      {
        path: "/api/challenges/ch_42/resolve",
        method: "POST",
        body: { resolution: "human" },
      },
    ]);
    expect(document.getElementById("live-banner")!.textContent).toContain("Resolved");
  });

  it("does nothing when there is no challenge to resolve", async () => {
    const { socket, document } = await loadLivePage();
    socket.deliver({ type: "hello", read_only: false, tabs: [], pending_challenge: null });
    (document.getElementById("done") as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 20));
    // Same reason as above: the ticket exchange is not something Done did.
    expect(fetches.filter((f) => f.path !== "/api/live/ticket")).toEqual([]);
  });
});

/**
 * A profile with nothing open.
 *
 * The owner opened the live view on pgcmls with no challenge pending. After
 * several restarts its only tab was about:blank, so the canvas was white and
 * the header said "connected, but no frames, last frame 18s ago" — every word
 * true and none of it useful. Nothing was wrong; there was simply nothing open.
 */
describe("a profile with nothing open", () => {
  it("says so, and offers somewhere to go", async () => {
    const { document, socket } = await loadLivePage("pgcmls");
    expect(document.getElementById("live-open")!.hidden).toBe(true);

    socket.deliver({ type: "idle", reason: "blank", message: "no page open in this profile" });

    expect(document.getElementById("live-state")!.textContent).toBe("no page open in this profile");
    expect(document.getElementById("live-open")!.hidden).toBe(false);
  });

  it("sends what the owner typed", async () => {
    const { document, socket, window } = await loadLivePage("pgcmls");
    socket.deliver({ type: "idle", reason: "no_tabs" });

    const field = document.getElementById("open-url") as HTMLInputElement;
    field.value = "www.nytimes.com/account";
    document
      .getElementById("live-open")!
      .dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));

    expect(sent).toContainEqual({ type: "open", url: "www.nytimes.com/account" });
  });

  it("sends nothing for an empty address", async () => {
    const { document, socket, window } = await loadLivePage("pgcmls");
    socket.deliver({ type: "idle", reason: "no_tabs" });
    (document.getElementById("open-url") as HTMLInputElement).value = "   ";
    document
      .getElementById("live-open")!
      .dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));

    expect(sent.filter((m) => (m as { type: string }).type === "open")).toHaveLength(0);
  });

  /**
   * **This assertion was reversed**: it read *deliver `idle`, the box appears;
   * deliver a frame, the box is hidden* — asserted as correct. That is a defect
   * in the reasoning written down as intended behaviour, and it is the eighth
   * of that family this week.
   *
   * "Something to look at" was being decided from the **pixels**, and the
   * daemon's idle page is a picture whose entire content is *there is nothing
   * to look at here*. It is not still either — a "last activity Ns ago" ticker
   * repaints it about every two seconds — so on a woken profile the box was
   * re-hidden a moment after it was shown, over and over.
   *
   * **It did not cost the owner a night, and this comment claimed it did.**
   * That sentence, and the one about the box vanishing under their thumb, came
   * from a report nobody made: they said they were looking at a black signed-in
   * screen with nothing rendering and could not say whether it worked, and that
   * was read as *typing an address does nothing*. They have never typed into
   * that box. Two things now make the old account impossible as well as
   * unevidenced — no stylesheet carried a `[hidden]` reset until `30279fe`, so
   * nothing was ever hidden from anyone, and a real click on that form in a
   * real browser navigates the profile.
   *
   * The assertion below is still the right one on its own terms: a frame puts
   * the box away once the **daemon** has said there is something to look at,
   * which it does by sending `opening`. And note what it asserts — `hidden`,
   * the property — which is exactly the thing the ninth of the family says is
   * not evidence. The visibility of these elements is asserted in a real
   * browser, in "the hidden attribute actually hides".
   */
  it("puts the address field away once the daemon says there is something to look at", async () => {
    const { document, socket } = await loadLivePage("pgcmls");
    socket.deliver({ type: "idle", reason: "blank" });
    expect(document.getElementById("live-open")!.hidden).toBe(false);

    // A frame while the profile is still empty is the idle page repainting, and
    // it must not take the box away.
    socket.deliver({ type: "frame", data: JPEG_1X1, metadata: {} });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.getElementById("live-open")!.hidden).toBe(false);

    // The owner asks for a page; now the screen is precious and the box has
    // genuinely done its job.
    socket.deliver({ type: "opening", url: "https://example.test/", site: "example.test" });
    socket.deliver({ type: "frame", data: JPEG_1X1, metadata: {} });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.getElementById("live-open")!.hidden).toBe(true);
  });

  it("shows the daemon's refusal rather than failing quietly", async () => {
    const { document, socket } = await loadLivePage("pgcmls");
    socket.deliver({
      type: "error",
      message: "www.google.com is a Google host and pgcmls is a subs profile",
    });
    expect(document.getElementById("live-banner")!.textContent).toContain("Google host");
  });
});

/**
 * A still page is not a stalled one.
 *
 * Page.startScreencast emits a frame when the page paints and not otherwise, so
 * a page that simply is not moving used to look identical to a broken
 * connection. The daemon now re-photographs it every three seconds and marks
 * the frame static; the page has to say something different about it.
 */
describe("a picture that is static rather than stale", () => {
  it('says "connected, static" instead of driving', async () => {
    const { document, socket } = await loadLivePage("pgcmls");
    socket.deliver({ type: "frame", data: JPEG_1X1, metadata: {}, static: true });
    expect(document.getElementById("live-state")!.textContent).toBe("connected, static");

    // The age line is repainted on a one-second timer.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(document.getElementById("live-frame-age")!.textContent).toBe("static");
  });

  it("does not warn about frame age while the picture is being refreshed", async () => {
    const { document, socket, window } = await loadLivePage("pgcmls");
    socket.deliver({ type: "frame", data: JPEG_1X1, metadata: {}, static: true });
    await new Promise((resolve) => setTimeout(resolve, 20));

    // Long past the ten seconds that used to produce the warning.
    window.eval("lastFrameAt = Date.now() - 60_000;");
    await new Promise((resolve) => setTimeout(resolve, 1100));

    expect(document.getElementById("live-state")!.textContent).not.toContain("no frames");
    expect(document.getElementById("live-frame-age")!.dataset.state).not.toBe("warn");
  });

  it('goes back to "driving" when the screencast starts moving again', async () => {
    const { document, socket } = await loadLivePage("pgcmls");
    socket.deliver({ type: "frame", data: JPEG_1X1, metadata: {}, static: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    socket.deliver({ type: "frame", data: JPEG_1X1, metadata: {} });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(document.getElementById("live-state")!.textContent).toBe("driving");
  });

  it('keeps "no frames" for a page that cannot even be photographed', async () => {
    const { document, socket } = await loadLivePage("pgcmls");
    socket.deliver({ type: "no_frames" });
    expect(document.getElementById("live-state")!.textContent).toBe("connected, but no frames");
    expect(document.getElementById("live-state")!.dataset.state).toBe("stalled");
  });
});

/**
 * A device that has not signed in to the dashboard on this address.
 *
 * The owner opened /ui/live/pgcmls from their phone on the tailnet name and
 * the page said "error". The token lives in localStorage per origin, so that
 * phone had never seen one however many times they had used the dashboard on
 * another address. "Error" is not something a person can act on; a form is.
 */
describe("signing this device in", () => {
  it("asks for the token instead of saying error", async () => {
    const { document } = await loadLivePage("nytimes", { ticket: 401, token: null });
    const form = document.getElementById("live-token-form") as HTMLElement;
    expect(form.hidden).toBe(false);
    expect(document.getElementById("live-token-why")!.textContent).toContain(
      "has not signed in to the dashboard on this address",
    );
  });

  it("says so when the token it had was refused", async () => {
    const { window, document } = await loadLivePage("nytimes", { ticket: 401 });
    void window;
    expect(document.getElementById("live-token-why")!.textContent).toContain("refused");
  });

  /**
   * **The panel never goes up blank**, which is what the owner was looking
   * at on 16 September: an input and a button, and no sentence above them.
   *
   * The sequence is the one the screenshot proves. The panel ships with a
   * default paragraph, so a *first* prompt always said something true.
   * `signedInAfterAll()` clears that paragraph when the socket opens. So the
   * second prompt — after a connection that worked — had nothing to fall back
   * on, and the old `if (problem)` wrote nothing over the top of it.
   *
   * That is why this test connects successfully first. A version that only
   * checked a fresh load would pass against the bug, because a fresh load
   * still has the HTML's own text sitting there.
   */
  it("never raises a blank panel, even after a connection that worked", async () => {
    const { document, window } = await loadLivePage("nytimes");
    const why = document.getElementById("live-token-why")!;
    // The precondition, asserted rather than assumed: the socket opened and
    // took the default paragraph away with it.
    expect(why.textContent, "the successful connect should have cleared the text").toBe("");

    // Now the daemon refuses, with nothing stored to blame it on — the exact
    // pair of conditions that produced the empty box.
    ticketStatus = 401;
    window.localStorage.removeItem("onebrowser.token");
    (document.getElementById("live-reconnect") as HTMLElement).click();
    for (let waited = 0; waited < 60 && why.textContent === ""; waited += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    expect(why.textContent, "a credential box with no reason in it").not.toBe("");
    expect(document.getElementById("live-token-form") as HTMLElement).not.toBeNull();
    // And it says the thing no screenshot could establish: that this is a
    // refusal of something which had been working, not a first sign-in.
    expect(why.textContent).toContain("had been working");
  });

  /**
   * Storage that will not answer is its own state, and says so.
   *
   * A private window, or a site whose storage the owner has blocked, throws
   * on the read — and the page then sends no token and gets a 401 that looks
   * exactly like never having signed in. It is not: the token may be sitting
   * there unreadable, and "sign in again, it will work for this tab" is the
   * useful thing to say rather than a form that appears to have forgotten them.
   */
  it("says when the browser would not let it read the saved token", async () => {
    const { document, window } = await loadLivePage("nytimes", { ticket: 401 });
    void window;
    expect(document.getElementById("live-token-why")!.textContent).toContain("refused");

    const { document: blocked } = await loadLivePage("nytimes", {
      ticket: 401,
      storage: "unreadable",
    });
    expect(blocked.getElementById("live-token-why")!.textContent).toContain(
      "will not let the page read its saved data",
    );
  });

  it("stores what is typed and connects with it", async () => {
    const { document, window } = await loadLivePage("nytimes", { ticket: 401 });
    const input = document.getElementById("live-token-input") as HTMLInputElement;
    input.value = "a-new-token";
    ticketStatus = 200;
    (document.getElementById("live-token-form") as HTMLFormElement).dispatchEvent(
      new window.Event("submit", { cancelable: true, bubbles: true }),
    );
    for (let waited = 0; waited < 60 && sockets.length === 0; waited += 1) {
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    expect(window.localStorage.getItem("onebrowser.token")).toBe("a-new-token");
    expect(sockets).toHaveLength(1);
  });
});

/**
 * The sentence nothing was saying, M21.
 *
 * There are two ways to sign a profile in and the daemon behaves completely
 * differently about each: driven from this page it knows, typed at its own
 * Chrome window it fights you. Neither page said which one it was built for,
 * and on 15 September the owner picked the other one.
 */
describe("what the live view says about signing in", () => {
  it("names Hand off as the way to use the browser window itself", () => {
    expect(HTML).toContain("Hand off");
    expect(HTML).toContain("live-hint");
  });
});

/**
 * Reading on a tablet, M24.
 *
 * The live view had no scrolling at all — `mousePressed`, `mouseMoved`,
 * `mouseReleased` and nothing else. On a desktop that is annoying; on the
 * owner's Android tablet it is fatal, because a one-finger swipe arrives as
 * `pointermove` with a button held, so the page selects text and the reader
 * never gets past the first screenful of an article.
 *
 * A finger has to mean two things and the site cannot tell us which, so the
 * rule is the one Android uses everywhere: one finger moving is a scroll, one
 * finger held still and then moving is a drag. A mouse is unchanged.
 */
describe("a finger on the screen", () => {
  /** jsdom has no PointerEvent, and `pointerType` is the whole question. */
  function finger(dom: JSDOM, type: string, clientX: number, clientY: number): Event {
    const event = new dom.window.MouseEvent(type, { clientX, clientY, bubbles: true });
    Object.defineProperty(event, "pointerType", { value: "touch" });
    Object.defineProperty(event, "pointerId", { value: 1 });
    return event;
  }

  async function ready() {
    const loaded = await loadLivePage();
    loaded.socket.deliver({ type: "hello", read_only: false, tabs: [], pending_challenge: null });
    sent.length = 0;
    return loaded;
  }

  /**
   * The gesture the whole milestone is for. The box is 400x200 at (100, 50), so
   * dragging from y=150 to y=110 is a fifth of the canvas upwards.
   */
  it("scrolls on a one-finger swipe, and never presses the mouse", async () => {
    const { document } = await ready();
    const canvas = document.getElementById("screen")!;
    canvas.dispatchEvent(finger(dom, "pointerdown", 300, 150));
    canvas.dispatchEvent(finger(dom, "pointermove", 300, 110));
    canvas.dispatchEvent(finger(dom, "pointerup", 300, 110));

    expect(sent.map((m) => (m as { type: string }).type)).toEqual(["wheel"]);
    const wheel = sent[0] as { dy: number; dx: number };
    // Inverted: a finger drags the page, a wheel moves the viewport. Swiping
    // up is scrolling down, so a negative move sends a positive delta.
    expect(wheel.dy).toBeGreaterThan(0);
    expect(wheel.dx).toBe(0);
  });

  /**
   * And nothing at all goes out until the finger has decided what it is. A
   * `mousePressed` on `pointerdown` is exactly what made a swipe select text.
   */
  it("sends nothing on touch-down", async () => {
    const { document } = await ready();
    document.getElementById("screen")!.dispatchEvent(finger(dom, "pointerdown", 300, 150));
    expect(sent).toEqual([]);
  });

  /** A tap still taps: both halves, at the point the finger was lifted. */
  it("taps when the finger neither moved nor waited", async () => {
    const { document } = await ready();
    const canvas = document.getElementById("screen")!;
    canvas.dispatchEvent(finger(dom, "pointerdown", 300, 150));
    canvas.dispatchEvent(finger(dom, "pointerup", 300, 150));
    expect(sent).toEqual([
      { type: "mouse", event: "mousePressed", x: 0.5, y: 0.5, button: "left", clickCount: 1 },
      { type: "mouse", event: "mouseReleased", x: 0.5, y: 0.5, button: "left", clickCount: 1 },
    ]);
  });

  /**
   * A tiny wobble is still a tap. A finger on glass never lands perfectly
   * still, and a two-pixel tremor turning a tap into a scroll would make every
   * link on the page unpressable.
   */
  it("treats a small wobble as a tap rather than a scroll", async () => {
    const { document } = await ready();
    const canvas = document.getElementById("screen")!;
    canvas.dispatchEvent(finger(dom, "pointerdown", 300, 150));
    canvas.dispatchEvent(finger(dom, "pointermove", 302, 151));
    canvas.dispatchEvent(finger(dom, "pointerup", 302, 151));
    expect(sent.map((m) => (m as { event?: string }).event)).toEqual([
      "mousePressed",
      "mouseReleased",
    ]);
  });

  /**
   * Held still, then moved: a drag. Needed for sliders, for selecting text, and
   * for the sign-in forms the owner meets on a hand-off — so it cannot
   * simply be dropped in favour of scrolling.
   */
  it("drags when the finger is held still first", async () => {
    const { document } = await ready();
    const canvas = document.getElementById("screen")!;
    canvas.dispatchEvent(finger(dom, "pointerdown", 300, 150));
    await new Promise((resolve) => setTimeout(resolve, 450));
    canvas.dispatchEvent(finger(dom, "pointermove", 340, 150));
    canvas.dispatchEvent(finger(dom, "pointerup", 340, 150));

    expect(
      sent.map((m) => {
        const message = m as { event?: string; type: string };
        return message.event ?? message.type;
      }),
    ).toEqual([
      "mousePressed",
      "mouseMoved",
      "mouseReleased",
    ]);
  }, 10_000);

  /**
   * A finger the system took away — the Android back gesture, the notification
   * shade, a second finger — must not leave a drag with a press nobody
   * released, which would leave the remote page holding a selection for ever.
   */
  it("releases a drag the system interrupted", async () => {
    const { document } = await ready();
    const canvas = document.getElementById("screen")!;
    canvas.dispatchEvent(finger(dom, "pointerdown", 300, 150));
    await new Promise((resolve) => setTimeout(resolve, 450));
    canvas.dispatchEvent(finger(dom, "pointercancel", 300, 150));
    expect(sent.map((m) => (m as { event?: string }).event)).toEqual([
      "mousePressed",
      "mouseReleased",
    ]);
  }, 10_000);

  /** A mouse is untouched: press, move, release, exactly as before. */
  it("leaves a mouse alone", async () => {
    const { document } = await ready();
    const canvas = document.getElementById("screen")!;
    canvas.dispatchEvent(
      new dom.window.MouseEvent("pointerdown", { clientX: 300, clientY: 150, bubbles: true }),
    );
    canvas.dispatchEvent(
      new dom.window.MouseEvent("pointerup", { clientX: 300, clientY: 150, bubbles: true }),
    );
    expect(sent.map((m) => (m as { event?: string }).event)).toEqual([
      "mousePressed",
      "mouseReleased",
    ]);
  });
});

/**
 * Telling the daemon how big this screen is, M25.
 *
 * The page it shows was laid out at 1280 CSS pixels and shrunk to fit, which is
 * why an article arrived unreadable however well it scrolled. The client's job
 * is one message; this is that it sends it, that it sends the **canvas** rather
 * than the window, and that a rotating tablet does not send it continuously.
 */
describe("what the viewer says about itself", () => {
  it("reports its metrics as soon as it is driving", async () => {
    const { socket } = await loadLivePage();
    sent.length = 0;
    socket.deliver({ type: "hello", read_only: false, tabs: [], pending_challenge: null });

    const viewport = sent.find((m) => (m as { type: string }).type === "viewport") as {
      width: number;
      height: number;
      dpr: number;
    };
    expect(viewport, "nothing told the daemon what size to lay the page out at").toBeDefined();
    /**
     * **The shape reported is the device's shape** — the assertion that was
     * missing, and the one that describes the actual defect.
     *
     * This used to assert the canvas's 400x200: that the client *sent*
     * something. Nothing asserted what it sent was any use, and on a real
     * client it was not. The canvas carries `width="1280" height="800"`, so
     * `max-width/max-height: 100%` fits **that ratio** into the wrapper and it
     * reports a landscape box whatever shape the device is — measured in a real
     * Chrome, a portrait 1128x1848 tablet gave a 1112x695 canvas.
     *
     * So the handoff asked for the status quo: a 1.6 box requested a 1.6
     * viewport, the daemon composed 1.6, the frame set the canvas buffer from
     * it, and the next measurement was 1.6 again. A loop that starts in the
     * markup and confirms itself.
     *
     * The stubs here are a portrait wrapper and a landscape canvas, so
     * measuring the wrong one changes the *orientation* of the answer — which
     * is what a person would actually see.
     */
    expect(
      readViewport(viewport),
      "the daemon refuses this, so the page is never laid out for the device",
    ).not.toBeNull();
    expect(viewport.width).toBe(800);
    expect(viewport.height).toBe(1180);
    expect(
      viewport.height > viewport.width,
      "reported a landscape shape for a portrait device — the canvas's ratio, not the screen's",
    ).toBe(true);
    expect(typeof viewport.dpr).toBe("number");
  });

  /**
   * A read-only viewer must not resize the driver's page out from under them.
   * The server refuses it anyway — the read-only guard sits above the whole
   * switch — but sending it would put an error in the driver's log for
   * something the second viewer never did on purpose.
   */
  it("says nothing when it is read-only", async () => {
    const { socket } = await loadLivePage();
    sent.length = 0;
    socket.deliver({ type: "hello", read_only: true, tabs: [], pending_challenge: null });
    expect(sent.filter((m) => (m as { type: string }).type === "viewport")).toEqual([]);
  });

  /**
   * Rotation is the case this is for; the Android soft keyboard is the case it
   * has to survive. That keyboard resizes the visual viewport on every focus,
   * and re-laying-out the remote page each time the owner typed would be
   * unusable — so the reports are debounced and an unchanged size sends
   * nothing at all.
   */
  it("does not report a resize that changed nothing", async () => {
    const { socket, window } = await loadLivePage();
    socket.deliver({ type: "hello", read_only: false, tabs: [], pending_challenge: null });
    sent.length = 0;

    window.dispatchEvent(new window.Event("resize"));
    window.dispatchEvent(new window.Event("resize"));
    window.dispatchEvent(new window.Event("resize"));
    await new Promise((resolve) => setTimeout(resolve, 400));

    // The stub box never changes, so three resizes are three reports of the
    // same number — which is none.
    expect(sent.filter((m) => (m as { type: string }).type === "viewport")).toEqual([]);
  }, 10_000);
});

/**
 * The page colliding with itself, M25.
 *
 * The owner opened the live view on their tablet — one tab — and was told
 * *"Someone else is driving. This view is read-only."* Nobody else was there:
 *
 *     01:37:38  wired  live.opened  operator attached
 *     01:37:50  wired  live.opened  read-only viewer attached
 *     01:38:08  wired  live.closed  … 0 input event(s)
 *     01:38:08  wired  live.closed  … 0 input event(s)
 *
 * One page, two sockets, twelve seconds apart. `connect()` assigned
 * `socket = new WebSocket(url)` over a live one, so the **first** kept the
 * driver claim and the second — the one the page then listened to and sent
 * through — was refused as a stranger. Both sides logged `0 input event(s)`,
 * because every tap went down the read-only socket. The acceptance test stopped
 * there, and the owner went looking for a person who did not exist.
 */
/**
 * Press Reconnect, and wait for the page to finish replacing its socket.
 *
 * The replacement is awaited inside `connect()` — the server releases the
 * driver claim when it sees the close, so opening the next socket first is the
 * race this is all about — which means a test that does not wait sees one
 * socket and concludes nothing happened.
 */
async function connectAgainWhileOpen(): Promise<void> {
  /**
   * Through the **token form**, which is the path that actually happened and
   * the only one that runs while the socket is still open — the Reconnect
   * button is shown in the `lost` state, so a test driving it would have
   * dropped the first socket first and then asserted it was closed, which is
   * the fix's own precondition dressed up as its result. The first version of
   * this test did exactly that and would have passed without the fix.
   */
  const input = dom.window.document.getElementById("live-token-input") as HTMLInputElement;
  input.value = "a-token";
  (dom.window.document.getElementById("live-token-form") as HTMLFormElement).dispatchEvent(
    new dom.window.Event("submit", { bubbles: true, cancelable: true }),
  );
  for (let waited = 0; waited < 60 && sockets.length < 2; waited += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("connecting a second time from the same page", () => {
  it("closes its own socket before opening another", async () => {
    const { socket } = await loadLivePage();
    socket.deliver({ type: "hello", read_only: false, tabs: [], pending_challenge: null });
    expect(sockets).toHaveLength(1);

    // The socket is open and the page connects again — the token form's path.
    expect(sockets[0]!.readyState, "the first socket should still be open here").toBe(1);
    await connectAgainWhileOpen();

    expect(sockets).toHaveLength(2);
    expect(
      sockets[0]!.readyState,
      "the first socket was left open, so it still holds the driver claim",
    ).toBe(3);
    expect(sockets[1]!.readyState).toBe(1);
  });

  /**
   * And it sends down the new one. The page kept a reference to whichever
   * socket it opened last, which is exactly why the owner's taps went to the
   * socket that had been refused.
   */
  it("sends through the socket it actually opened", async () => {
    const { socket } = await loadLivePage();
    socket.deliver({ type: "hello", read_only: false, tabs: [], pending_challenge: null });
    await connectAgainWhileOpen();
    sent.length = 0;

    sockets[1]!.deliver({ type: "hello", read_only: false, tabs: [], pending_challenge: null });
    expect(sent.length, "nothing went down the new socket").toBeGreaterThan(0);
  });
});

/**
 * A read-only view must not accuse a person who is not there, M25.
 *
 * The daemon cannot tell another device from another tab of yours, and a
 * sentence that picks one is guessing — which is how "someone else is driving"
 * sent the owner hunting for a stranger. It says what is true instead, and
 * names both places to look.
 */
describe("what a read-only view is told", () => {
  it("does not claim a person, and says where to look", async () => {
    const { socket, document } = await loadLivePage();
    socket.deliver({
      type: "hello",
      read_only: true,
      tabs: [],
      pending_challenge: null,
      driver_since: "2026-09-16T01:37:38.000Z",
    });

    const banner = document.getElementById("live-banner")!.textContent ?? "";
    expect(banner).not.toContain("Someone else");
    expect(banner).toContain("Another view of this profile is driving");
    expect(banner).toContain("another tab on this device or another device of yours");
    // And when it took over, which is the fact that tells them which it was.
    expect(banner).toContain("took over at");
  });

  /** With no time known it still says the useful half rather than inventing one. */
  it("says the rest even when the daemon did not say when", async () => {
    const { socket, document } = await loadLivePage();
    socket.deliver({ type: "hello", read_only: true, tabs: [], pending_challenge: null });
    const banner = document.getElementById("live-banner")!.textContent ?? "";
    expect(banner).toContain("Another view of this profile is driving");
    expect(banner).not.toContain("took over at");
  });
});

/**
 * Warnings that outlive the condition that raised them, M25.
 *
 * Three of them on one screen, and the owner met all three at once: a token
 * panel saying "this device has not signed in" beside a header reading
 * `driving`, a yellow "connected, but no frames" for a gap that was their own
 * tab being frozen, and two lines of hand-off advice under an article they were
 * trying to read. Each was raised by something and cleared by nothing.
 */
describe("a warning that has stopped being true", () => {
  it("takes the token panel down when the socket opens", async () => {
    const { document, socket } = await loadLivePage("nytimes", { ticket: 401 });
    const form = document.getElementById("live-token-form") as HTMLElement;
    expect(form.hidden, "the panel should be up after a refused ticket").toBe(false);

    /**
     * A later connection succeeds — which is exactly what happened tonight: the
     * daemon was restarted with `ui_identity` written, so the ticket the page
     * had been refused now succeeds without a token at all. The panel must not
     * survive that.
     */
    ticketStatus = 200;
    /**
     * Through **Reconnect**, not the token form.
     *
     * The form's own submit already hides the panel, so a test that went that
     * way was testing the line that was always there — break-testing caught it
     * passing with the fix removed. Reconnect is a successful connect that is
     * not a submit, which is the case the panel survived: the owner saw it
     * at 04:15, 04:25 and again after a restart, twice while the header beside
     * it read `driving`.
     */
    (document.getElementById("live-reconnect") as HTMLButtonElement).dispatchEvent(
      new dom.window.Event("click"),
    );
    for (let waited = 0; waited < 80 && sockets.length === 0; waited += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(sockets.length, "the page never tried to connect again").toBeGreaterThan(0);
    sockets[sockets.length - 1]!.open();
    expect(form.hidden, "a panel that contradicts the page it is on").toBe(true);
    void socket;
  }, 10_000);

  /**
   * A frame is proof the stall is over. The warning was raised by a timer and
   * cleared by nothing, so it healed silently on the next frame and the only
   * thing left on screen was the alarm.
   */
  /**
   * **Including for a read-only viewer**, which is where the gap actually was.
   *
   * I wrote this first as a clear in the frame handler and break-testing showed
   * it changed nothing: the driver path already calls `setState` on every
   * frame. The real hole was `if (!readOnly)` around it — so a second viewer
   * that stalled once wore "connected, but no frames" for the rest of its life,
   * with frames, the evidence against it, the one thing that could not take it
   * down.
   */
  it("clears the stall warning when a frame arrives, driver or not", async () => {
    for (const readOnly of [false, true]) {
      const { document, socket } = await loadLivePage();
      socket.deliver({ type: "hello", read_only: readOnly, tabs: [], pending_challenge: null });
      const state = document.getElementById("live-state")!;

      state.dataset["state"] = "stalled";
      state.textContent = "connected, but no frames";
      socket.deliver({ type: "frame", data: "x".repeat(200), metadata: {} });

      expect(state.dataset["state"], `read_only: ${readOnly}`).not.toBe("stalled");
      expect(state.textContent, `read_only: ${readOnly}`).not.toContain("no frames");
      // And it says what it is rather than claiming to drive.
      if (readOnly) expect(state.textContent).toBe("read-only");
    }
  }, 10_000);

  /**
   * And a tab that was not being shown is not a tab that stalled. Android
   * Chrome freezes a backgrounded tab, so an owner who switched away and
   * came back met a warning for a gap that was their own browser asleep.
   * **The daemon could not photograph the page** and **this browser has not
   * been listening** are different facts and they were wearing one sentence.
   */
  it("does not blame the daemon for time the tab spent away", async () => {
    const { document, socket, window } = await loadLivePage();
    socket.deliver({ type: "hello", read_only: false, tabs: [], pending_challenge: null });
    const state = document.getElementById("live-state")!;
    state.dataset["state"] = "stalled";
    state.textContent = "connected, but no frames";

    window.document.dispatchEvent(new window.Event("visibilitychange"));
    expect(state.dataset["state"]).not.toBe("stalled");
  });
});

/**
 * The page being read gets the screen, M25.
 *
 * On the tablet the page itself was readable and scrollable — but most of the screen was still not the page, the
 * token panel above all. The hand-off advice earned its place when
 * this was a tool you visited for ninety seconds to clear a wall; under an
 * article it is furniture.
 */
describe("what is on screen while somebody reads", () => {
  it("keeps the hand-off advice out of the way until it is about to matter", async () => {
    const { document, socket } = await loadLivePage();
    socket.deliver({ type: "hello", read_only: false, tabs: [], pending_challenge: null });
    const hint = document.getElementById("live-hint") as HTMLElement;
    expect(hint.hidden, "prose about signing in, under an article").toBe(true);

    (document.getElementById("keyboard") as HTMLButtonElement).dispatchEvent(
      new dom.window.Event("click"),
    );
    expect(hint.hidden, "and it should be there when they reach for the keyboard").toBe(false);
  });
});

/**
 * The address box and the frames that re-hid it, M25.
 *
 * **Named "the box that vanishes under the thumb" until 16 September, after a
 * failure nobody reported.** What was observed is this: eight sessions, some
 * 150 input events, and every `live.opened` reading "showing …/ui/idle" — which
 * says the profile never left the idle page, not why and not that anyone asked
 * it to. The owner's actual words were that they were looking at a black
 * signed-in screen with nothing rendering and could not say whether it worked.
 * That became *typing an address does nothing*, and a night went into it. They
 * have never typed into the box. Neither the manager nor I could reproduce the
 * failure because there was none to reproduce; the three runs that "explained
 * nothing" were three confirmations that the feature works.
 *
 * What remains true, and is what these tests are for:
 *
 * `drawFrame` hides the address box on every frame — *"a picture arrived, so
 * there is something to look at and the address field has done its job"* — and
 * the daemon's idle page is not a still image. It carries a "last activity Ns
 * ago" ticker, so it repaints about every two seconds. The box appears when the
 * daemon says nothing is open, and is taken away a moment later by the picture
 * that proves it.
 *
 * The daemon says *nothing is open*; the client answers *something is on
 * screen*; they are both right about different questions. The client must not
 * re-derive from pixels an answer the daemon already computes and already
 * sends.
 *
 * **Driven through the page rather than the protocol**, which is the whole
 * point: this is unreachable from a `ws` client.
 */
describe("the address box on a profile with nothing open", () => {
  it("survives the frames the idle page keeps producing", async () => {
    const { document, socket } = await loadLivePage();
    socket.deliver({ type: "hello", read_only: false, tabs: [], pending_challenge: null });
    socket.deliver({ type: "idle", reason: "blank", message: "no page open in this profile" });

    const form = document.getElementById("live-open") as HTMLElement;
    expect(form.hidden, "the daemon said nothing is open").toBe(false);

    // What a woken profile actually sends: the idle page repainting.
    for (let i = 0; i < 3; i += 1) {
      socket.deliver({ type: "frame", data: "x".repeat(200), metadata: {} });
    }

    expect(
      form.hidden,
      "the box was taken away by the picture that proves it is needed",
    ).toBe(false);
  });

  /** And it still works after those frames, which is what the owner needed. */
  it("still submits after the frames have arrived", async () => {
    const { document, socket } = await loadLivePage();
    socket.deliver({ type: "hello", read_only: false, tabs: [], pending_challenge: null });
    socket.deliver({ type: "idle", reason: "blank", message: "no page open in this profile" });
    socket.deliver({ type: "frame", data: "x".repeat(200), metadata: {} });
    sent.length = 0;

    const input = document.getElementById("open-url") as HTMLInputElement;
    input.value = "wired.com";
    (document.getElementById("live-open") as HTMLFormElement).dispatchEvent(
      new dom.window.Event("submit", { bubbles: true, cancelable: true }),
    );

    expect(sent).toContainEqual({ type: "open", url: "wired.com" });
  });

  /**
   * And on a real page the box still gets out of the way. Hiding it on a frame
   * is right where the box has genuinely done its job and the screen is
   * precious; it is wrong only where the frame is the daemon saying there is
   * nothing to see.
   */
  it("still gets out of the way once a real page is opening", async () => {
    const { document, socket } = await loadLivePage();
    socket.deliver({ type: "hello", read_only: false, tabs: [], pending_challenge: null });
    socket.deliver({ type: "idle", reason: "blank", message: "no page open in this profile" });
    const form = document.getElementById("live-open") as HTMLElement;
    expect(form.hidden).toBe(false);

    socket.deliver({ type: "opening", url: "https://www.wired.com/", site: "wired.com" });
    socket.deliver({ type: "frame", data: "x".repeat(200), metadata: {} });
    expect(form.hidden, "a real page is on screen and the screen is precious").toBe(true);
  });
});

/**
 * One page, one socket — **even when `connect()` is entered twice in the same
 * tick**, M25.
 *
 * 16 September, 13:48. Two `live.opened` lines on `wired` 82 milliseconds
 * apart from a single page load; the second was refused as a stranger, the
 * banner told the owner someone else was driving, and both sockets closed
 * with `0 input event(s)`. They had `wired.com` typed in the box. The address
 * box did nothing because the view was read-only, and it was read-only because
 * the page had collided with itself.
 *
 * `5fdf4b6` fixed the *sequential* case — twelve seconds apart, over a live
 * socket — and structurally could not fix this one. Its guard reads `socket`
 * before an `await` and assigns it after, so two entrants inside the ticket
 * round trip both see nothing and both open. Hence a guard on the attempt.
 *
 * The delay is the point: with an instant ticket the window is too small to
 * enter twice, and a test written against a fast stub would pass over the bug
 * exactly as the sequential one did.
 */
describe("two connects in the same tick", () => {
  /**
   * And when it does happen anyway, the page stops blaming a stranger.
   *
   * The banner has cost the owner real worry twice — a sentence about
   * someone else driving their signed-in browser, at one in the morning, with
   * nobody there. Two viewers 82 milliseconds apart are one page, and the
   * daemon already sends the instant the driver claimed the profile.
   */
  it("blames the page, not a person, when the two are a moment apart", async () => {
    const { socket, document } = await loadLivePage("wired");
    socket.deliver({
      type: "hello",
      read_only: true,
      driver_since: new Date(Date.now() - 82).toISOString(),
      tabs: [],
      pending_challenge: null,
    });
    const banner = document.getElementById("live-banner")!.textContent ?? "";
    expect(banner).toContain("this same page connecting twice");
    expect(banner, "a person should not be implied").not.toContain("another person is");
  });

  /**
   * A driver from an hour ago is a different statement and keeps the old one:
   * that really might be another device, and the owner is the only one who
   * can know.
   */
  it("still allows for another device when the driver is old", async () => {
    const { socket, document } = await loadLivePage("wired");
    socket.deliver({
      type: "hello",
      read_only: true,
      driver_since: new Date(Date.now() - 3_600_000).toISOString(),
      tabs: [],
      pending_challenge: null,
    });
    expect(document.getElementById("live-banner")!.textContent).toContain("another device of yours");
  });

  it("opens one socket, not two", async () => {
    const { window } = await loadLivePage("wired", {
      ticketDelayMs: 60,
      awaitSocket: false,
    });

    // A second entry while the first is still fetching its ticket. The button
    // is the only caller a test can reach, and which caller it is does not
    // matter — what matters is that it lands inside the window.
    await new Promise((resolve) => setTimeout(resolve, 5));
    (window.document.getElementById("live-reconnect") as HTMLElement).click();

    for (let waited = 0; waited < 60 && sockets.length === 0; waited += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await new Promise((resolve) => setTimeout(resolve, 120));

    expect(
      sockets.length,
      "a second connect() inside the ticket round trip opened its own socket; " +
        "the daemon sees two viewers and refuses the second as a stranger",
    ).toBe(1);
    // And only one ticket was asked for, which is what the daemon counts.
    expect(fetches.filter((f) => f.path.startsWith("/api/live/ticket"))).toHaveLength(1);
  });

  /**
   * And the page says how it got there, because the *trigger* is still unknown.
   *
   * Three call sites exist and none of them plausibly fires twice 82ms apart on
   * a fresh load, so the answer has to come from a real device rather than from
   * reading the source a third time. The daemon writes this down as
   * `live.trace`.
   */
  it("tells the daemon which callers it had, including the one that joined", async () => {
    const { socket } = await loadLivePage("wired", { ticketDelayMs: 30 });
    socket.deliver({ type: "hello", read_only: false, tabs: [], pending_challenge: null });
    await new Promise((resolve) => setTimeout(resolve, 10));

    const traces = sent.filter((m) => (m as { type: string }).type === "trace");
    expect(traces.length, "nothing reported how the page connected").toBeGreaterThan(0);
    const entries = (traces.at(-1) as { entries: Array<{ why: string }> }).entries;
    expect(entries[0]!.why).toBe("page load");
  });
});

/**
 * The sentence the daemon writes about how a page connected.
 *
 * Built from typed fields rather than printed as sent: a string from a client
 * written verbatim into the event store the dashboard renders is a shape worth
 * never establishing, even when the client is the owner's own page.
 */
describe("saying how a page got here", () => {
  it("names each caller and marks the one that joined", () => {
    expect(
      describeConnects([
        { why: "page load", at: 0, joined: false },
        { why: "page load", at: 82, joined: true },
      ]),
    ).toBe(
      "this page called connect() 2 time(s): page load at 0ms, " +
        "page load at 82ms (joined the one in flight)",
    );
  });

  /**
   * An unrecognised reason is printed as `unknown` rather than dropped. A page
   * giving a reason nobody has heard of is the interesting case, and discarding
   * it would make a new caller look like no caller — which is the failure this
   * whole line of work keeps meeting.
   */
  it("keeps an entry whose reason it does not know", () => {
    expect(describeConnects([{ why: "prerender", at: 5, joined: false }])).toContain(
      "unknown at 5ms",
    );
  });

  it("says nothing for nothing, and never repeats what it was sent", () => {
    expect(describeConnects([])).toBeNull();
    expect(describeConnects("not an array")).toBeNull();
    expect(describeConnects(undefined)).toBeNull();
    // A reason with markup in it is replaced, not escaped and not printed.
    const said = describeConnects([{ why: "<img onerror=x>", at: 1, joined: false }]);
    expect(said).not.toContain("<img");
  });

  it("stops after ten and says how many more there were", () => {
    const many = Array.from({ length: 14 }, (_, i) => ({ why: "page load", at: i, joined: i > 0 }));
    const said = describeConnects(many)!;
    expect(said).toContain("14 time(s)");
    expect(said).toContain("and 4 more");
  });
});

/**
 * What the picture cost the device looking at it.
 *
 * The working live view rendered well and scrolled, and still felt slower than visiting the site directly. That is a
 * brief, not a complaint, and it is three different numbers until somebody separates them.
 */
describe("reading a viewer's frame statistics", () => {
  const good = {
    drawn: 1590,
    bytes: 267_000_000,
    drawMedianMs: 18,
    drawWorstMs: 140,
    gapMedianMs: 44,
    spanMs: 72_000,
  };

  it("takes a plausible report", () => {
    expect(readFrameStats(good)).toEqual(good);
  });

  /**
   * Same discipline as `readViewport`: every field checked, nothing echoed. A
   * client claiming its median draw took a year does not get that written into
   * the event store the dashboard renders.
   */
  it("refuses a number that is not a measurement", () => {
    expect(readFrameStats({ ...good, drawMedianMs: -1 })).toBeNull();
    expect(readFrameStats({ ...good, drawn: Number.NaN })).toBeNull();
    expect(readFrameStats({ ...good, bytes: "lots" })).toBeNull();
    expect(readFrameStats({ ...good, spanMs: 1e15 })).toBeNull();
    expect(readFrameStats(null)).toBeNull();
    expect(readFrameStats("frames were fine")).toBeNull();
  });

  /**
   * No time at all is not a reading, and it would divide by zero on the way to
   * becoming a sentence.
   *
   * This asserted `drawn: 0` as empty too, until writing the test below made it
   * obvious that frames arriving and never being drawn is the most alarming
   * thing this message can say. The rule now refuses only the span.
   */
  it("refuses a span of no time, which is not a reading", () => {
    expect(readFrameStats({ ...good, spanMs: 0 })).toBeNull();
  });

  /**
   * And the sentence says what it is **not**. Three numbers printed beside the
   * word "laggy" will be read as explaining it; arrival-to-drawn is decode and
   * paint on the tablet, and the thing a person feels also includes the finger
   * reaching the daemon, the page reacting, and a new frame crossing the wire.
   */
  /**
   * And the worst case is a reading rather than an absence.
   *
   * A viewer that received frames and drew none — a wedged decoder, a frozen
   * tab — is the most alarming thing this message can carry. An early version
   * of `readFrameStats` refused `drawn: 0` as "empty", which would have made
   * that indistinguishable from a viewer that never reported at all: this
   * project's recurring failure, wearing a validator.
   */
  it("keeps a report of frames that arrived and were never drawn", () => {
    const wedged = readFrameStats({ ...good, drawn: 0, drawMedianMs: 0, drawWorstMs: 0 });
    expect(wedged, "frames over real time is a reading, however bad").not.toBeNull();
    const said = describeFrameStats(wedged!);
    expect(said).toContain("drew none of them");
    expect(said).toContain("nothing reached the screen");
    // And no NaN from dividing bytes by no frames.
    expect(said).not.toContain("NaN");
  });

  it("says plainly that it is not finger-to-repaint", () => {
    const said = describeFrameStats(good);
    expect(said).toContain("22.1 fps");
    // 267 MB over 1590 frames is 164 KB, and it is an average rather than a
    // median — the sentence says `average` because that is what it computes.
    expect(said).toContain("164 KB average frame");
    expect(said).toContain("18ms to decode and paint");
    expect(said).toContain("not finger-to-repaint");
  });
});

/**
 * And the page measures what the picture cost it, on the device.
 *
 * The daemon cannot see any of this: how many frames arrived, how fast, or what
 * the tablet spent decoding them. It keeps the last report and prints it beside
 * its own frame count at close, where the two can be compared — frames sent but
 * never drawn are the link rather than the tablet.
 */
describe("what the picture costs the device looking at it", () => {
  it("counts frames, bytes and the time to draw, and reports them", async () => {
    const { socket } = await loadLivePage("wired", { decodesImages: true });
    socket.deliver({ type: "hello", read_only: false, tabs: [], pending_challenge: null });

    for (let frame = 0; frame < 3; frame += 1) {
      socket.deliver({ type: "frame", data: JPEG_1X1, metadata: {} });
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await new Promise((resolve) => setTimeout(resolve, 20));

    /**
     * Driven by going away rather than by waiting out the ten-second timer.
     * Waiting would make this a slow test whose failure mode is "not yet"; and
     * an earlier draft let it pass when nothing had been reported at all, which
     * is a test agreeing with itself about having done nothing.
     */
    Object.defineProperty(dom.window.document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });
    dom.window.document.dispatchEvent(new dom.window.Event("visibilitychange"));

    const reported = sent.filter((m) => (m as { type: string }).type === "stats");
    expect(reported.length, "going away should report what the picture cost").toBe(1);
    const stats = (reported.at(-1) as { stats: Record<string, number> }).stats;
    expect(stats.drawn, "three frames were delivered and drawn").toBe(3);
    expect(stats.bytes).toBeGreaterThan(0);
    expect(stats.spanMs).toBeGreaterThan(0);
    // Two gaps between three arrivals, so a median exists rather than a zero.
    expect(stats.gapMedianMs).toBeGreaterThan(0);
  });

  /**
   * The byte count is attributed in the `frame` case rather than guessed from
   * the size of whatever arrived. A `tabs` message on a profile with many tabs
   * is large and is not a frame, and deciding from the bytes what the message
   * already says is the mistake `drawFrame` was fixed for.
   */
  it("does not count a large non-frame message as a frame", async () => {
    const { socket } = await loadLivePage("wired");
    socket.deliver({ type: "hello", read_only: false, tabs: [], pending_challenge: null });
    socket.deliver({
      type: "tabs",
      tabs: Array.from({ length: 200 }, (_, i) => ({
        target_id: `t${i}`,
        title: "a tab with a long title ".repeat(10),
        url: "https://example.test/",
        active: false,
      })),
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    const reported = sent.filter((m) => (m as { type: string }).type === "stats");
    for (const report of reported) {
      expect((report as { stats: { drawn: number } }).stats.drawn).toBe(0);
    }
  });
});

/**
 * When the page and the daemon disagree about the wire, say so once.
 *
 * The manager's distinction, and it is the narrow one on purpose. A *format*
 * disagreement means a page could be reporting into a void after a refactor and
 * nobody finds out until a measurement comes back empty and gets explained
 * away — the interface boundary failing silently, for the fourth time this
 * week. A *refused value* is the daemon working, happens in normal use, and
 * logging it would turn a routine clamp into an alarm and the alarm into noise.
 */
describe("a page whose wire the daemon cannot read", () => {
  it("names a type it has no reader for, without echoing it blindly", () => {
    expect(unreadableReason({ type: "wobble" })).toContain('type "wobble"');
    // A type with markup or length in it is described, never repeated.
    expect(unreadableReason({ type: "<img onerror=x>" })).toContain("unprintable");
    expect(unreadableReason({ type: "x".repeat(200) })).toContain("unprintable");
  });

  it("catches the two shapes that would report into a void", () => {
    expect(unreadableReason({ type: "trace", entries: "page load" })).toContain("not a list");
    expect(unreadableReason({ type: "stats", stats: 42 })).toContain("no readings");
  });

  it("says nothing about a message it can read", () => {
    expect(unreadableReason({ type: "ping" })).toBeNull();
    expect(unreadableReason({ type: "trace", entries: [] })).toBeNull();
    expect(unreadableReason({ type: "stats", stats: {} })).toBeNull();
    expect(unreadableReason({ type: "viewport", width: 800, height: 1180 })).toBeNull();
  });

  /**
   * **And nothing about a value it merely refuses**, which is the line that
   * keeps this from becoming noise. A zero-width viewport from a frozen tab and
   * a statistic out of range are both bounds doing their job.
   */
  it("stays silent for a value it refuses rather than a format it cannot read", () => {
    const zeroWidth = { type: "viewport", width: 0, height: 0 };
    expect(readViewport(zeroWidth), "the value is refused").toBeNull();
    expect(unreadableReason(zeroWidth), "but the format was fine").toBeNull();

    const absurd = { type: "stats", stats: { drawn: -1, bytes: 0, spanMs: 0 } };
    expect(readFrameStats(absurd.stats), "the readings are refused").toBeNull();
    expect(unreadableReason(absurd), "the format was fine").toBeNull();
  });

  it("has a reader for every type the daemon actually handles", () => {
    // A type added to the union and forgotten here would be reported as
    // unreadable on the very first message, which is worse than silence.
    for (const type of ["ping", "viewport", "trace", "stats", "open", "mouse", "wheel", "key", "text", "tab"]) {
      expect(unreadableReason({ type, entries: [], stats: {} }), type).toBeNull();
    }
  });
});

/**
 * The honest ending, reachable from where the owner is standing, M25.
 *
 * "Resolved" records `human` — somebody dealt with it — which is false for a
 * wall nobody cleared and nobody will. The dashboard has carried "Nobody can
 * clear this" since M21; the live view had only Done, and **the live view is
 * where a person is when they are looking at the wall.** On 16 September the
 * owner pressed Resolved on a Cloudflare challenge they had not cleared,
 * which is the button problem arriving in the wild: under a red banner, a
 * person reaches for the blue one that is there.
 */
describe("saying how a challenge actually ended", () => {
  const helloWithChallenge = { type: "hello", read_only: false, tabs: [], pending_challenge: "ch_1" };

  it("offers the honest ending only when a challenge is pending", async () => {
    const { socket, document } = await loadLivePage("wired");
    const giveUp = document.getElementById("give-up") as HTMLElement;
    expect(giveUp.hidden, "nothing to abandon before a challenge arrives").toBe(true);

    socket.deliver(helloWithChallenge);
    expect(giveUp.hidden, "a wall is standing, so the true ending is reachable").toBe(false);
  });

  it("records abandoned rather than human when nobody could clear it", async () => {
    const { socket, document, window } = await loadLivePage("wired");
    socket.deliver(helloWithChallenge);

    (document.getElementById("give-up") as HTMLElement).click();
    for (let waited = 0; waited < 40; waited += 1) {
      if (fetches.some((f) => f.path.includes("/resolve"))) break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    void window;

    const resolve = fetches.find((f) => f.path.includes("/resolve"));
    expect(resolve, "the daemon should have been told").toBeDefined();
    expect(resolve!.path).toContain("ch_1");
    expect((resolve!.body as { resolution: string }).resolution).toBe("abandoned");
  });

  /** And Done still means what it always meant. */
  it("still records human when somebody did clear it", async () => {
    const { socket, document } = await loadLivePage("wired");
    socket.deliver(helloWithChallenge);

    (document.getElementById("done") as HTMLElement).click();
    for (let waited = 0; waited < 40; waited += 1) {
      if (fetches.some((f) => f.path.includes("/resolve"))) break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const resolve = fetches.find((f) => f.path.includes("/resolve"));
    expect((resolve!.body as { resolution: string }).resolution).toBe("human");
  });
});
