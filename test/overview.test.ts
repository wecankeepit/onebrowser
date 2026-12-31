import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error -- plain browser JavaScript, like the page's other words
import { accountsWords, computersWords, joiningNow, lacksChrome, needsWords, paymentsWords, secretsWords } from "../src/ui/overview-view.js";

const sites = [{ id: "a", name: "Site A" }, { id: "b", name: "Site B" }];
const chrome = (a: string, b: string) => ({ sites: { a: { is: a }, b: { is: b } } });
const one = (node: string, chromes: unknown[], alive = true) => ({ node, alive, chromes });

describe("the overview's words", () => {
  it("counts what needs the person, and says where it is", () => {
    expect(needsWords(0)).toEqual({ text: "Nothing now" });
    expect(needsWords(2, ["Secrets"])).toEqual({ text: "2 above; look under Secrets", tone: "warn" });
  });

  it("says a sign-out before anything else, and none of a computer that is off or of a second Chrome that is in", () => {
    expect(accountsWords({ sites, computers: [one("one", [chrome("own", "in")]), one("two", [chrome("own", "never")])] }, null)).toEqual({ text: "AI sites: signed in, on one and two" });
    expect(accountsWords({ sites, computers: [one("one", [chrome("out", "own"), chrome("own", "never")]), one("two", [chrome("out", "out")], false)] }, null)).toEqual({ text: "AI sites: signed in, on one" });
    expect(accountsWords({ sites, computers: [one("one", [chrome("out", "other")])] }, null)).toEqual({ text: "Site A is signed out on one; Site B has a different account on one", tone: "warn" });
    expect(accountsWords({ sites, computers: [one("one", [chrome("out", "other")])] }, { places: [{ domain: "example.com", state: "asks" }] })).toEqual({ text: "Site A is signed out on one, and 2 more", tone: "warn" });
    expect(accountsWords(null, { places: [{ domain: "example.com", state: "signed_in" }] })).toEqual({ text: "1 place" });
    expect(accountsWords(null, null)).toBeNull();
  });

  it("offers the guide for Chrome only where no Chrome of this computer has had the extension", () => {
    const self = (chromes: unknown[]) => ({ sites, computers: [{ ...one("one", chromes), self: true }, one("two", [])] });
    expect([lacksChrome(self([])), lacksChrome(self([chrome("own", "own")])), lacksChrome(null)]).toEqual([true, false, false]);
  });

  it("gives plans, keys and computers in numbers and names, and no key's name", () => {
    expect(paymentsWords({ plans: [1, 2], payg: [1], needsYou: [{ severity: "info" }] })).toEqual({ text: "2 plans, 1 key" });
    expect(paymentsWords({ plans: [1], payg: [], needsYou: [{ severity: "act" }] })).toEqual({ text: "1 plan, 0 keys; 1 thing to do", tone: "warn" });
    expect(paymentsWords(null)).toBeNull();
    const names = [{ name: "MADE_UP", here: true }, { name: "OTHER", here: false }];
    expect(secretsWords({ names, peers: [{ node: "two", state: "confirmed" }] })).toEqual({ text: "1 on this computer" });
    expect(secretsWords({ names, peers: [{ node: "two", state: "unconfirmed" }] })).toEqual({ text: "Compare the code with two", tone: "warn" });
    expect(secretsWords({ names, peers: [{ node: "two", state: "changed" }] }).tone).toBe("warn");
    expect(computersWords({ self: "one", nodes: [{ node: "two", alive: true }] }, null)).toEqual({ text: "one and two are on" });
    expect(computersWords({ self: "one", nodes: [{ node: "two", alive: false }] }, null)).toEqual({ text: "one is on; two is off or out of reach" });
    expect(computersWords({ self: "one", nodes: [] }, null)).toBeNull();
    expect([joiningNow({ is: "waiting" }), joiningNow({ is: "keeper", coming: { phase: "opened" } }), joiningNow({ is: "single", showing: null }), joiningNow(null)]).toEqual([true, true, false, false]);
  });
});

describe("the overview on the page", () => {
  const wait = (ms = 20) => new Promise((done) => setTimeout(done, ms));
  let asked: string[] = [];
  async function open(answers: Record<string, unknown> = {}, hash = "") {
    asked = [];
    const { window } = new JSDOM(readFileSync(new URL("../src/ui/index.html", import.meta.url), "utf8"), { url: `http://127.0.0.1:7700/ui/${hash}`, pretendToBeVisual: true });
    vi.stubGlobal("document", window.document);
    vi.stubGlobal("location", window.location);
    vi.stubGlobal("localStorage", window.localStorage);
    vi.stubGlobal("MutationObserver", window.MutationObserver);
    vi.stubGlobal("addEventListener", window.addEventListener.bind(window));
    vi.stubGlobal("fetch", async (path: string) => (asked.push(path), { ok: path in answers, json: async () => answers[path] }));
    vi.resetModules();
    // @ts-expect-error -- plain browser JavaScript
    await import("../src/ui/overview.js");
    await wait();
    const $ = (id: string) => window.document.getElementById(id)!;
    const part = (name: string) => window.document.querySelector(`[data-part="${name}"]`) as HTMLElement;
    return { window, $, part, line: (name: string) => part(name).querySelector("button")! };
  }
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the order the owner chose, leaves out a part with nothing to show, and opens one at a press", async () => {
    const { window, $, part, line } = await open();
    expect([...window.document.querySelectorAll(".part:not(#part-chrome) .part-name")].map((n) => n.textContent)).toEqual(["What needs you", "Accounts and sign-ins", "Plans and payments", "Secrets", "Computers", "Ask", "Front page", "bmoreTGIF"]);
    expect(part("ask").hidden).toBe(true);
    $("ask-section").hidden = false;
    await wait();
    expect([part("ask").hidden, part("ask").hasAttribute("data-closed"), line("ask").getAttribute("aria-expanded")]).toEqual([false, true, "false"]);
    line("ask").click();
    expect([part("ask").hasAttribute("data-closed"), line("ask").getAttribute("aria-expanded")]).toEqual([false, "true"]);
    line("ask").click();
    expect(part("ask").hasAttribute("data-closed")).toBe(true);
  });

  it("leads to the guide for Chrome where this computer's Chrome hasn't got the extension", async () => {
    const seen = async (chromes: unknown[]) => (await open({ "/api/accounts": { sites, computers: [{ ...one("one", chromes), self: true }] } })).$("part-chrome").hidden;
    expect([await seen([]), await seen([chrome("own", "own")])]).toEqual([false, true]);
  });

  it("counts what stands above as it is shown", async () => {
    const { window, $ } = await open({ "/api/payments/overview": { plans: [1], payg: [], needsYou: [{ severity: "act" }] } });
    expect($("part-needs").textContent).toBe("Look under Plans and payments");
    $("attention-rows").append(window.document.createElement("li"), window.document.createElement("li"));
    $("attention-section").hidden = false;
    await wait();
    expect($("part-needs").textContent).toBe("2 above; look under Plans and payments");
  });

  it("opens the part an address names, and the computers' while one is being connected", async () => {
    const named = await open({}, "#phone-section");
    expect([named.part("computers").hasAttribute("data-closed"), named.part("ask").hasAttribute("data-closed")]).toEqual([false, true]);
    const joining = await open({ "/api/joining": { is: "keeper", showing: null, coming: { phase: "opened" } } });
    expect(joining.part("computers").hasAttribute("data-closed")).toBe(false);
    expect(joining.$("part-computers").textContent).toBe("A computer is being connected");
  });

  it("asks nothing of a page that isn't set up", async () => {
    const { window } = await open();
    expect(asked).toContain("/api/node-keys");
    const html = window.document;
    html.getElementById("link-keys")!.hidden = true;
    asked = [];
    vi.resetModules();
    // @ts-expect-error -- plain browser JavaScript
    await import("../src/ui/overview.js");
    await wait();
    expect(asked).toContain("/api/payments/overview");
    expect(asked).not.toContain("/api/node-keys");
  });
});
