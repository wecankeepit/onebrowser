/** The Places section's words and buttons, and the page that carries it. */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addedSays, BROWSER_MB, formNotes, refusal, removeQuestion, rowView } from "../src/ui/places-view.js";

const row = (state: string) => rowView({ domain: "example.com", state });

describe("a row", () => {
  it("offers to open only what somebody has signed in to, and never says signed in where nothing can tell", () => {
    expect(row("signed_in")).toMatchObject({ name: "example.com", text: "Signed in.", actions: ["open", "remove"] });
    expect(row("by_your_word").text).toContain("by your word");
    for (const state of ["asks", "check", "not_yet", "window"]) expect(row(state).actions, state).not.toContain("open");
    // Its window is open: nothing but saying you're done.
    expect(row("window").actions).toEqual(["done"]);
    // A link from an e-mail opens in the person's own browser, which signs that one in and not this window.
    expect(row("window").text).toContain("If the site emails you a link, copy it into that window's address bar.");
  });
});

describe("a row after a look that couldn't tell", () => {
  const SAW = "You pressed Done, and the sign-in form was still there.";

  it("shows what was seen and offers the person's own word", () => {
    const asked = rowView({ domain: "example.com", state: "asks", saw: SAW });
    expect(asked.text).toContain(SAW);
    expect(asked.actions).toEqual(["signin", "byword", "remove"]);
    expect(row("asks").actions).not.toContain("byword");
  });

  it("says by your word and the day of it from then on, never signed in", () => {
    const since = "2026-12-26T12:00:00.000Z";
    const text = (judges: boolean) => rowView({ domain: "example.com", state: "by_your_word", since, judges }).text;
    expect(text(false)).toBe(`Signed in by your word, ${new Date(since).toLocaleDateString()}. onebrowser can't tell when this one lapses.`);
    expect(text(true)).toContain("still asks when it can see you were signed out");
  });

  it("says it can't tell, with the person's own word beside it", () => {
    expect(row("cant_tell")).toMatchObject({ text: "Can't tell whether you're signed in.", actions: ["byword", "signin", "remove"] });
  });

  it("says a form that is gone is only that", () => {
    expect(row("no_form")).toMatchObject({ text: "No sign-in form on the page.", actions: ["open", "signin", "remove"] });
  });
});

describe("what the form says before the press", () => {
  const words = (over: Partial<{ others: boolean; memory_short: boolean }> = {}) => formNotes({ others: false, memory_short: false, ...over }).join(" ");

  it("says what a place is for", () => {
    expect(words()).toContain("Open shows the page again, and its row says when the site has signed you out, where onebrowser can tell.");
  });

  it("says after Add when the first look failed, and nothing when all went as said", () => {
    expect(addedSays({ window: true })).toBe("");
    expect(addedSays({ window: false })).toBe("It was added. Press Sign in when you're ready.");
    expect(addedSays({ window: true, look: "failed" })).toBe("It was added, but the first look at the site failed, so onebrowser can't tell whether you're signed in there.");
    expect(addedSays({ window: false, look: "failed" })).toContain("signed in there. Press Sign in when you're ready.");
    expect(addedSays({ window: false, why: "Chrome didn't start at /made-up/chrome." })).toBe("It was added. Chrome didn't start at /made-up/chrome.");
  });

  it("says what doesn't work yet", () => {
    expect(words()).toContain("Signing in with Google doesn't work here yet.");
    expect(words()).toContain("Ask doesn't read these places yet.");
    expect(words()).not.toMatch(/refused|Memory/);
  });

  it("warns of the programs that would be refused, only where there are some", () => {
    expect(words({ others: true })).toContain("Programs that read this site through onebrowser will be refused from then on.");
  });

  it("gives the measured figure when memory is short", () => {
    expect(words({ memory_short: true })).toContain(`at least ${BROWSER_MB} MB`);
  });

  it("repeats onebrowser's own refusal, or says none came", () => {
    expect(refusal({ status: 409, body: { message: "this site has been added already" } })).toBe("this site has been added already");
    expect(refusal({ status: 0, body: null })).toContain("didn't answer");
    expect(removeQuestion("example.com", "/made-up/data/place-example-com")).toBe("Take example.com away? onebrowser stops using this sign-in. Its data stays on this computer, in /made-up/data/place-example-com.");
  });
});

describe("the page", () => {
  it("has the section, hidden until the daemon answers, and loads its script", () => {
    const html = readFileSync(new URL("../src/ui/index.html", import.meta.url), "utf8");
    expect(html).toContain('<section id="places-section" hidden>');
    expect(html).toContain('<script src="./places.js" type="module"></script>');
    for (const id of ["places-rows", "places-form", "places-address", "places-add", "places-say", "places-notes"]) expect(html).toContain(`id="${id}"`);
  });
});

/** The section's own script over its own markup, with a made-up daemon. */
describe("when the page asks for places", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("asks nothing before there is a key, asks at once after Save, and not again at a refused key", async () => {
    const html = readFileSync(new URL("../src/ui/index.html", import.meta.url), "utf8");
    const section = /<section id="places-section" hidden>[\s\S]*?<\/section>/.exec(html)![0];
    const { window } = new JSDOM(section, { url: "http://127.0.0.1:7700/ui/" });
    const view = { places: [], memory_short: false, others: false };
    let status = 200;
    const asked = vi.fn(async () => new Response(JSON.stringify(view), { status }));
    let held = false;
    Object.assign(window, { onebrowserCanAsk: () => held });
    for (const [name, value] of Object.entries({ window, document: window.document, location: window.location, localStorage: window.localStorage, fetch: asked })) vi.stubGlobal(name, value);
    vi.useFakeTimers();
    // @ts-expect-error a page script with no declarations: only what it does to the page is looked at
    await import("../src/ui/places.js");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked).not.toHaveBeenCalled();

    const save = () => window.dispatchEvent(new window.Event("onebrowser:key"));
    held = true;
    save();
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(window.document.getElementById("places-section")!.hidden).toBe(false);

    status = 401;
    save();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked).toHaveBeenCalledTimes(2);
    // Which the key dialog tells it of.
    expect(readFileSync(new URL("../src/ui/app.js", import.meta.url), "utf8")).toContain('window.dispatchEvent(new Event("onebrowser:key"));');
  });
});
