/**
 * Card NU5's box on the computer's own page (docs/api.md, "/api/home"): the shared web page's way inside "Ask from your phone too". The page is jsdom and the
 * routes are a stand-in; nothing is asked of any cloud.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

const HTML = readFileSync("src/ui/index.html", "utf8");
const PAGE = "https://example.org/ask";
const OFF = { state: "off", page: PAGE, browsers: 0, dropped: 0 };

let close = (): void => {};
afterEach(() => close());

async function open(answers: Record<string, unknown>, { url = "http://127.0.0.1:7700/ui/", parts = "home" }: { url?: string; parts?: string } = {}) {
  const dom = new JSDOM(HTML, { url, pretendToBeVisual: true });
  dom.window.document.head.insertAdjacentHTML("beforeend", `<meta name="onebrowser-parts" content="${parts}">`);
  dom.window.localStorage.setItem("onebrowser.token", "a-token");
  const calls: string[] = [];
  const globals = globalThis as unknown as Record<string, unknown>;
  const names = ["window", "document", "location", "localStorage", "fetch"];
  const before = names.map((name) => [name, Object.getOwnPropertyDescriptor(globals, name)] as const);
  const set = (name: string, value: unknown) => Object.defineProperty(globals, name, { configurable: true, writable: true, value });
  const confirms: string[] = [];
  const answer = { confirm: true };
  set("window", { confirm: (said: string) => (confirms.push(said), answer.confirm) });
  set("document", dom.window.document);
  set("location", dom.window.location);
  set("localStorage", dom.window.localStorage);
  set("fetch", async (path: string, init: { method: string; body?: string }) => {
    calls.push(`${init.method} ${path} ${init.body ?? ""}`.trim());
    const { refusedWith, ...body } = (answers[`${init.method} ${path}`] ?? {}) as { refusedWith?: number };
    return { status: refusedWith ?? 200, json: async () => body };
  });
  vi.resetModules();
  await import("../src/ui/home.js");
  const $ = <T = HTMLElement>(id: string) => dom.window.document.getElementById(id) as unknown as T;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  close = () => {
    dom.window.close();
    for (const [name, descriptor] of before) if (descriptor) Object.defineProperty(globals, name, descriptor);
    else delete globals[name];
    close = () => {};
  };
  await settle();
  const submit = async (code: string) => {
    $<HTMLInputElement>("home-code").value = code;
    $<HTMLFormElement>("home-form").dispatchEvent(new dom.window.Event("submit", { cancelable: true }));
    await settle();
  };
  return { $, calls, confirms, answer, settle, submit };
}

describe("the shared web page's box", () => {
  it("asks nothing where no shared page is set up, or away from the computer", async () => {
    const without = await open({}, { parts: "catalog" });
    expect(without.calls).toEqual([]);
    expect(without.$("home").hidden).toBe(true);
    close();
    const away = await open({}, { url: "https://computer.example-name.ts.net/ui/" });
    expect(away.calls).toEqual([]);
  });

  it("goes from the code to the question, with the name offered and sent as typed, and the account as text", async () => {
    const account = "<b>person</b>@example.com";
    const at = await open({
      "GET /api/home": OFF,
      "POST /api/home/code": { state: "confirm", asked: "mark-1", page: PAGE, account, browser: "Chrome on <i>Android</i>", name: "Mac", again: false, browsers: 0, dropped: 0 },
      "POST /api/home/answer": { state: "joined", page: PAGE, account, browsers: 1, dropped: 0, message: "Added." },
    });
    expect(at.$("home-form").hidden).toBe(true);
    at.$("home-open").click();
    expect(at.$("home-page").querySelector("a")!.href).toBe(PAGE);
    await at.submit(" 7kq4m 2xdab ");
    expect(at.calls[1]).toBe('POST /api/home/code {"code":"7kq4m 2xdab"}');
    // Who is asking, before any yes: the account and what its browser says it is, both as text.
    expect(at.$("home-who").textContent).toBe(`Let ${account} ask this computer? The browser asking says it is Chrome on <i>Android</i>.`);
    expect(at.$("home-who").querySelector("b, i")).toBeNull();
    expect(at.$<HTMLInputElement>("home-name").value).toBe("Mac");
    expect(at.$("home-form").hidden).toBe(true);
    at.$<HTMLInputElement>("home-name").value = "Kitchen Mac";
    // Card W5: the yes is asked once more by the browser itself, and a no there sends nothing.
    at.answer.confirm = false;
    at.$("home-yes").click();
    await at.settle();
    expect(at.calls).toHaveLength(2);
    expect(at.confirms).toEqual([expect.stringContaining(`Let ${account} ask this computer, "Kitchen Mac", from Chrome on <i>Android</i>?`)]);
    at.answer.confirm = true;
    at.$("home-yes").click();
    await at.settle();
    expect(at.calls[2]).toBe('POST /api/home/answer {"yes":true,"asked":"mark-1","name":"Kitchen Mac"}');
    expect(at.$("home-who").textContent).toContain(`This computer answers ${account}`);
    expect(at.$("home-message").textContent).toBe("Added.");
    // Another browser is added by another code, so the box stays.
    expect(at.$("home-form").hidden).toBe(false);
    expect(at.$("home-leave").hidden).toBe(false);
  });

  it("says why a yes did nothing, and keeps the question", async () => {
    const pending = { state: "confirm", page: PAGE, account: "person@example.com", browser: "Chrome", name: "Mac", again: false, browsers: 0, dropped: 0 };
    const at = await open({ "GET /api/home": pending, "POST /api/home/answer": { refusedWith: 403, error: "forbidden", no: "declined", message: "you didn't agree in the window, so nothing was done" } });
    at.$("home-yes").click();
    expect(at.$("home-message").textContent).toContain("small window");
    await at.settle();
    expect(at.$("home-message").textContent).toBe("You didn't agree in the window, so nothing was done.");
    expect(at.$("home-yes").hidden).toBe(false);
    expect(at.$("home-who").textContent).toContain("Let person@example.com ask this computer?");
  });

  it("lists the browsers that may ask, and removes the one pressed after a yes", async () => {
    const joined = { state: "joined", page: PAGE, account: "person@example.com", dropped: 0 };
    const one = { id: "b1", name: "Safari on <b>iPhone</b>", added: Date.parse("2026-12-01T12:00:00Z"), asked: null };
    const two = { id: "b2", name: "Firefox on Linux", added: Date.parse("2026-12-02T12:00:00Z"), asked: Date.parse("2026-12-03T12:00:00Z") };
    const at = await open({ "GET /api/home": { ...joined, browsers: 2, list: [one, two] }, "POST /api/home/remove": { ...joined, browsers: 1, list: [two] } });
    const rows = () => [...at.$("home-browsers").querySelectorAll("li")].map((li) => li.textContent);
    expect(at.$("home-listed").hidden).toBe(false);
    expect(rows()[0]).toContain("Safari on <b>iPhone</b>, added on ");
    expect(rows()[0]).toContain("has not asked yet");
    expect(rows()[1]).toContain("last asked ");
    expect(at.$("home-browsers").querySelector("b")).toBeNull();
    const remove = () => at.$("home-browsers").querySelector("button")!.click();
    at.answer.confirm = false;
    remove();
    await at.settle();
    expect(at.calls).toHaveLength(1);
    at.answer.confirm = true;
    remove();
    await at.settle();
    expect(at.calls[1]).toBe('POST /api/home/remove {"browser":"b1"}');
    expect(rows()).toHaveLength(1);
  });

  it("shows nothing for the state unset", async () => {
    const at = await open({ "GET /api/home": { state: "unset", browsers: 0, dropped: 0 } });
    expect(at.$("home").hidden).toBe(true);
  });
});
