/**
 * The reading viewer, against **a real rrweb 2.1.4 recording**.
 *
 * `test/fixtures/rrweb-article.json` was captured from a real page in a real
 * Chrome and run through the real scrubber. Every earlier test of this path
 * used hand-constructed events, which is how a day of assumptions went
 * unchallenged until the recorder was finally installed and the first event of
 * every recording turned out to name a URL.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import {
  MirrorNotSandboxed,
  NEUTRALISED,
  REQUIRED_SANDBOX,
  mountMirror,
  neutraliseRefreshes,
} from "../src/ui/reading.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const EVENTS = JSON.parse(
  readFileSync(join(HERE, "fixtures", "rrweb-article.json"), "utf8"),
) as unknown[];
const RRWEB = readFileSync(
  join(HERE, "..", "node_modules", "rrweb", "dist", "rrweb.umd.cjs"),
  "utf8",
);

describe("a real recording, before the viewer touches it", () => {
  /**
   * The precondition, asserted rather than assumed. If the fixture stopped
   * carrying a refresh, every test below would pass while checking nothing —
   * which is the shape this file exists downstream of.
   */
  it("carries a meta refresh, so the neutralisation has something to do", () => {
    expect(JSON.stringify(EVENTS)).toContain("refresh");
  });

  it("carries no publisher address, because the scrub already ran", () => {
    expect(JSON.stringify(EVENTS)).not.toContain("127.0.0.1:");
  });

  /** The Meta event's href is our root — the `<base>` ruling, on a real stream. */
  it("names our root as the mirror's base rather than an item id", () => {
    const meta = EVENTS.find((e) => (e as { type: number }).type === 4) as {
      data: { href: string };
    };
    expect(meta.data.href).toBe("/");
  });
});

describe("neutralising a navigation nobody clicked", () => {
  it("renames the pair that does the navigating, on the real events", () => {
    const before = JSON.stringify(EVENTS);
    const after = JSON.stringify(neutraliseRefreshes(EVENTS));

    expect(before, "the fixture had one").toContain('"http-equiv"');
    expect(after, "and the mirror does not").not.toContain('"http-equiv"');
    expect(after, "renamed, so a reader can find it").toContain(NEUTRALISED);
  });

  it("leaves the caller's events untouched, so a stream can be replayed twice", () => {
    const original = JSON.stringify(EVENTS);
    neutraliseRefreshes(EVENTS);
    expect(JSON.stringify(EVENTS)).toBe(original);
  });

  it("does not disturb a meta that is not a refresh", () => {
    const charset = [
      { type: 2, data: { node: { tagName: "meta", attributes: { charset: "utf-8" } } } },
    ];
    expect(neutraliseRefreshes(charset)).toEqual(charset);
  });
});

/**
 * The mount, in a DOM, with the real replayer loaded.
 *
 * jsdom rather than a real browser because the assertion is about **an
 * attribute rrweb sets on an element it creates**, which is DOM bookkeeping
 * rather than layout or paint. What jsdom cannot tell us is whether the article
 * *looks* right; that belongs to an e2e and is not what this file claims.
 */
function withReplayer(): { window: JSDOM["window"]; root: HTMLElement } {
  const dom = new JSDOM("<!doctype html><html><body><div id='m'></div></body></html>", {
    runScripts: "dangerously",
    url: "http://127.0.0.1:7700/ui/reading/abc",
  });
  const script = dom.window.document.createElement("script");
  script.textContent = RRWEB;
  dom.window.document.head.appendChild(script);
  const root = dom.window.document.getElementById("m") as HTMLElement | null;
  if (!root) throw new Error("the mount point is missing from the test document");
  return { window: dom.window, root };
}

describe("the mirror is sandboxed, read off what was rendered", () => {
  it("mounts a real recording and the iframe carries exactly allow-same-origin", () => {
    const { window, root } = withReplayer();
    const saved = (globalThis as Record<string, unknown>)["rrweb"];
    (globalThis as Record<string, unknown>)["rrweb"] = (window as Record<string, unknown>)["rrweb"];
    try {
      const replayer = mountMirror(EVENTS, root);
      /**
       * Exactly, not "contains". `allow-same-origin allow-scripts` contains
       * `allow-same-origin`, and that string is the one this refuses.
       */
      expect(replayer.iframe.getAttribute("sandbox")).toBe(REQUIRED_SANDBOX);
      expect(replayer.iframe.getAttribute("sandbox")).not.toContain("allow-scripts");
    } finally {
      (globalThis as Record<string, unknown>)["rrweb"] = saved;
      window.close();
    }
  });

  /**
   * The assertion has to be able to fail, or it is a claim about a test. A
   * replayer that renders the wrong sandbox is refused and torn down — the
   * mirror is not shown, because a page running a publisher's scripts on the
   * owner's tablet is worse than a page that does not render.
   */
  it("refuses a mirror that rendered with scripts allowed, and tears it down", () => {
    const { window, root } = withReplayer();
    const saved = (globalThis as Record<string, unknown>)["rrweb"];
    (globalThis as Record<string, unknown>)["rrweb"] = {
      Replayer: class {
        iframe: HTMLIFrameElement;
        constructor() {
          this.iframe = window.document.createElement("iframe");
          this.iframe.setAttribute("sandbox", "allow-same-origin allow-scripts");
          root.appendChild(this.iframe);
        }
      },
    };
    try {
      expect(() => mountMirror(EVENTS, root)).toThrow(MirrorNotSandboxed);
      expect(root.querySelector("iframe"), "torn down, not left on screen").toBeNull();
    } finally {
      (globalThis as Record<string, unknown>)["rrweb"] = saved;
      window.close();
    }
  });
});
