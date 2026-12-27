/**
 * M23's row on the dashboard, driven in jsdom.
 *
 * The owner looks at the dashboard to find out whether things are working,
 * so the poller belongs there beside the profiles rather than only on the page
 * it feeds. What is pinned here is what that row has to say when the answer is
 * *nothing yet* — which is the answer for as long as no feeds are configured.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";

const HTML = readFileSync("src/ui/index.html", "utf8");
const APP = readFileSync("src/ui/app.js", "utf8");

let dom: JSDOM;

/** Enough of a status document that the dashboard renders without throwing. */
const STATUS = {
  service: {
    version: "0.1.0",
    build: "abc1234",
    started_at: new Date().toISOString(),
    uptime_s: 60,
    bind: "127.0.0.1:7700",
    home_ip: "203.0.113.7",
  },
  quiet_until: null,
  attention: [],
  profiles: [],
  events: [],
};

function feed(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    url: "https://www.wired.com/feed/rss",
    profile: "wired",
    lastAt: null,
    lastStatus: null,
    nextAt: new Date(Date.now() + 60_000).toISOString(),
    failures: 0,
    items: 0,
    ...over,
  };
}

async function open(feedStatus: { status: number; body?: unknown }): Promise<JSDOM["window"]> {
  dom = new JSDOM(HTML, {
    url: "http://127.0.0.1:7700/ui/",
    pretendToBeVisual: true,
    runScripts: "outside-only",
  });
  const { window } = dom;
  window.HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  window.localStorage.setItem("onebrowser.token", "a-token");

  Object.defineProperty(window, "fetch", {
    configurable: true,
    value: async (path: string) => {
      if (path.startsWith("/api/feed/status")) {
        return {
          ok: feedStatus.status === 200,
          status: feedStatus.status,
          json: async () => feedStatus.body ?? {},
        };
      }
      if (path.startsWith("/api/config")) {
        return { ok: true, status: 200, json: async () => ({ file: "f", text: "", profiles: [] }) };
      }
      return { ok: true, status: 200, json: async () => STATUS };
    },
  });

  window.eval(APP);
  await new Promise((resolve) => setTimeout(resolve, 50));
  return window;
}

afterEach(() => dom?.window.close());

describe("the feeds row", () => {
  /**
   * **No feeds configured is not a fault and not a box.** The owner's live
   * config has none, so an empty section would be the first thing this feature
   * ever showed them — and a dashboard that grows an empty panel after an
   * update looks like something broke.
   */
  it("is absent entirely when nothing is configured", async () => {
    const window = await open({ status: 200, body: { lastTickAt: null, feeds: [] } });
    expect(window.document.getElementById("feeds-section")!.hidden).toBe(true);
  });

  /**
   * The UI ships from disk and the daemon does not, so between a UI change
   * landing and the next restart the dashboard is newer than the routes it
   * calls. It stays quiet rather than reporting a fault that is really a
   * version skew.
   */
  it("stays hidden on a daemon too old to have the route", async () => {
    const window = await open({ status: 404 });
    expect(window.document.getElementById("feeds-section")!.hidden).toBe(true);
  });

  it("shows a row per feed once there are any", async () => {
    const window = await open({
      status: 200,
      body: {
        lastTickAt: new Date().toISOString(),
        feeds: [
          feed(),
          feed({ url: "https://feeds.washingtonpost.com/rss/politics", profile: "washingtonpost" }),
        ],
      },
    });
    expect(window.document.getElementById("feeds-section")!.hidden).toBe(false);
    const rows = window.document.querySelectorAll("#feed-rows li");
    expect(rows).toHaveLength(2);
    expect(rows[0]!.querySelector(".row-title")!.textContent).toBe(
      "wired: www.wired.com/feed/rss",
    );
  });

  /**
   * **Four Washington Post section feeds share one host.** Naming the host
   * alone would print four identical rows, and the owner could not tell
   * which of them had gone quiet.
   */
  it("keeps the path, because four Post feeds differ only there", async () => {
    const window = await open({
      status: 200,
      body: {
        lastTickAt: null,
        feeds: ["politics", "national", "world", "local"].map((section) =>
          feed({
            url: `https://feeds.washingtonpost.com/rss/${section}`,
            profile: "washingtonpost",
          }),
        ),
      },
    });
    const titles = [...window.document.querySelectorAll("#feed-rows .row-title")].map(
      (el) => el.textContent,
    );
    expect(new Set(titles).size, "four rows, four names").toBe(4);
    expect(titles[0]).toContain("/rss/politics");
  });

  /**
   * **Never polled is a state, not a zero.** A feed the daemon has not reached
   * and a feed that answered with nothing both read "0 items", and they want
   * opposite reactions.
   */
  it("says never polled rather than showing a zero that means two things", async () => {
    const window = await open({
      status: 200,
      body: { lastTickAt: null, feeds: [feed({ lastAt: null, items: 0 })] },
    });
    const sub = window.document.querySelector("#feed-rows .row-sub")!.textContent!;
    expect(sub).toContain("never polled");
    expect(sub).toContain("0 items");
    expect(sub).toContain("next ");
  });

  it("names a run of failures, since one is noise and five is a problem", async () => {
    const window = await open({
      status: 200,
      body: {
        lastTickAt: new Date().toISOString(),
        feeds: [feed({ lastAt: new Date().toISOString(), lastStatus: 503, failures: 5 })],
      },
    });
    const sub = window.document.querySelector("#feed-rows .row-sub")!.textContent!;
    expect(sub).toContain("HTTP 503");
    expect(sub).toContain("5 failures in a row");
  });
});

describe("the link to the front page", () => {
  /**
   * Nothing else links to it and nobody types a URL on a tablet. Without this
   * the page the owner asked for by name is unreachable.
   */
  it("is on the dashboard, using a class that already existed", async () => {
    const window = await open({ status: 404 });
    // M30 (4 October 2026): the front page is the landing pages read by a model; the feed page is unlinked.
    const link = window.document.querySelector('a[href="./front.html"]') as HTMLAnchorElement;
    expect(link, "the front page is reachable from the dashboard").not.toBeNull();
    expect(link.className, "styled as the button beside it, no new CSS").toBe("button");
    expect(window.document.querySelector('a[href="./feed.html"]'), "the feed page is reachable but unlinked").toBeNull();
  });
});
