/**
 * Card r2 (plans dc26764, 846ab77): a long run's report is gemini's report body alone, its links the sources lists' but
 * the one headed "not used" (the panel as the probe of 22:36Z, 17 November, found it); and a site's own limit on a long
 * run is held in the store, through any restart, until the owner acknowledges its row.
 */
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { fnv1a, snippetsFor, TURN_FNS } from "../src/seats/snippets.ts";
import { SITE_DRIVERS } from "../src/seats/sites.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const BODY = "Eiffel Tower\n\nCompleted in 1889, it stands 330 metres today.";
const PANEL = `<main><immersive-panel><deep-research-immersive-panel><div class="toolbar"><button>Contents</button><button>Share &amp; Export</button><button>Create</button></div><div class="container"><response-container><div class="response-container-content">
  <structured-content-container><h1>Eiffel Tower</h1><p>Completed in 1889, it stands 330 metres today.</p></structured-content-container>
  <deep-research-source-lists><div><h3>Sources used in the report</h3><a href="https://example.org/a">A</a><a href="https://example.org/b">B</a></div><div><h3>Sources read but not used in the report</h3><a href="https://example.org/x">X</a></div></deep-research-source-lists>
  <thinking-panel><button>Show thinking</button><a href="https://example.org/t">T</a></thinking-panel>
</div></response-container></div></deep-research-immersive-panel></immersive-panel></main>`;

describe("gemini's report read (card r2)", () => {
  // The page's code as a turn boots it: the slices read the report as its sum last read it.
  const S = snippetsFor(SITE_DRIVERS["gemini.google.com"], "__s_r2test", TURN_FNS);
  const page = () => {
    const dom = new JSDOM(`<!doctype html><body>${PANEL}</body>`, { runScripts: "outside-only" });
    // jsdom lays nothing out: its innerText is its text.
    Object.defineProperty(dom.window.HTMLElement.prototype, "innerText", { get(this: HTMLElement) { return this.textContent; } });
    // Card n4: the page's code takes the first shown match; every element here has a box.
    dom.window.Element.prototype.getClientRects = function () {
      return [{}] as unknown as DOMRectList;
    };
    dom.window.eval(S.boot!);
    return dom;
  };

  it("takes the report body alone: no toolbar labels, no thinking, no sources lists", () => {
    const dom = page();
    const sum = JSON.parse(dom.window.eval(S.reportSum) as string) as { len: number; fnv: number };
    const part = JSON.parse(dom.window.eval(S.report(0)) as string) as { part: string };
    expect(part.part).not.toMatch(/Contents|Share|Create|Show thinking|Sources/);
    expect(part.part).toContain("Completed in 1889");
    expect(sum).toEqual({ seat: "report_sum", len: part.part.length, fnv: fnv1a(part.part), n: 1 });
    void BODY;
  });

  it("takes its links from the sources lists, leaving out the one headed not used and the thinking's", () => {
    const dom = page();
    const links = JSON.parse(dom.window.eval(S.reportLinksCode) as string) as { items: [string, string][]; count: number };
    expect(links.items.map(([url]) => url)).toEqual(["https://example.org/a", "https://example.org/b"]);
    expect(links.count).toBe(2);
  });
});

describe("a site's limit on long runs, held for the owner (card r2)", () => {
  it("survives a restart in the store, shows as a row, and goes when the owner acknowledges it", () => {
    const store = new Store(":memory:");
    store.markSeatLongStop("gemini.google.com", new Date("2026-11-17T22:40:00Z"));
    store.markSeatLongStop("gemini.google.com", new Date("2026-11-17T22:50:00Z"));
    expect(store.seatLongStops()).toEqual([{ site: "gemini.google.com", stoppedAt: "2026-11-17T22:40:00.000Z" }]);
    const registry = new Registry({ config: parseConfig(configYaml()), store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const row = registry.status().attention.find((a) => a.id === "seat:long:gemini.google.com");
    expect(row).toMatchObject({ type: "seat", profile: "gemini.google.com", since: "2026-11-17T22:40:00.000Z", action: "acknowledge" });
    expect(registry.acknowledgeAttention("seat:long:gemini.google.com")).toBe(true);
    expect(store.seatLongStops()).toEqual([]);
    expect(registry.status().attention.some((a) => a.id === "seat:long:gemini.google.com")).toBe(false);
    expect(registry.acknowledgeAttention("seat:long:gemini.google.com")).toBe(false);
  });
});
