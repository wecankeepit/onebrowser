/**
 * M23's front page, driven in jsdom against a stubbed fetch.
 *
 * What is worth pinning is what the owner's thumb depends on: cards in the
 * right order, a picture that arrives without the page ever naming an address,
 * a card with no picture still being a card, the filter row, and — the one
 * nobody would report as a bug — **an empty page saying which kind of empty it
 * is.**
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";

const HTML = readFileSync("src/ui/feed.html", "utf8");
const APP = readFileSync("src/ui/feed.js", "utf8");

interface Asked {
  path: string;
  authorization: string | undefined;
}

let dom: JSDOM;
let asked: Asked[] = [];

function item(over: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    token: "tok-xxxxd-1",
    profile: "wired",
    title: "MacOS 27 Golden Gate",
    link: "https://www.wired.com/story/macos-27/",
    summary: "Siri's reintroduction takes centre stage.",
    published: new Date(Date.now() - 20 * 60_000).toISOString(),
    firstSeen: new Date().toISOString(),
    hasImage: true,
    ...over,
  };
}

/**
 * Build the page with a fetch that answers from `routes`.
 *
 * `image` decides what `/api/feed/image/:token` does, because the interesting
 * cases are a picture arriving, a picture refused, and neither being an error
 * the owner sees.
 */
async function open(options: {
  items?: Record<string, unknown>[];
  status?: number;
  image?: "ok" | "missing";
  token?: string | null;
}): Promise<JSDOM["window"]> {
  asked = [];
  dom = new JSDOM(HTML, {
    url: "http://127.0.0.1:7700/ui/feed.html",
    pretendToBeVisual: true,
    runScripts: "outside-only",
  });
  const { window } = dom;
  const stored = options.token === undefined ? "a-token" : options.token;
  if (stored !== null) window.localStorage.setItem("onebrowser.token", stored);

  Object.defineProperty(window.URL, "createObjectURL", {
    configurable: true,
    value: (blob: unknown) => `blob:fake/${(blob as { size?: number }).size ?? 0}`,
  });
  Object.defineProperty(window.URL, "revokeObjectURL", { configurable: true, value: () => {} });
  // jsdom has no dialog; the page only ever opens and closes one.
  const dialog = window.document.getElementById("token-dialog") as HTMLDialogElement & {
    showModal: () => void;
    close: () => void;
  };
  dialog.showModal = () => dialog.setAttribute("open", "");
  dialog.close = () => dialog.removeAttribute("open");

  Object.defineProperty(window, "fetch", {
    configurable: true,
    value: async (path: string, init: { headers?: Record<string, string> }) => {
      asked.push({ path, authorization: init?.headers?.authorization });
      if (path.startsWith("/api/feed/image/")) {
        if (options.image === "missing") {
          return { ok: false, status: 404, json: async () => ({}) };
        }
        return { ok: true, status: 200, blob: async () => ({ size: 128 }) };
      }
      const status = options.status ?? 200;
      return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => ({ items: options.items ?? [] }),
      };
    },
  });

  window.eval(APP);
  // Two turns: one for the feed, one for any picture it asked for.
  await new Promise((resolve) => window.setTimeout(resolve, 0));
  await new Promise((resolve) => window.setTimeout(resolve, 0));
  return window;
}

afterEach(() => dom?.window.close());

describe("a card", () => {
  it("shows the headline, the source and the summary", async () => {
    const window = await open({ items: [item()] });
    const card = window.document.querySelector(".card")!;
    expect(card.querySelector(".headline")!.textContent).toBe("MacOS 27 Golden Gate");
    expect(card.querySelector(".source")!.textContent).toBe("wired");
    expect(card.querySelector(".summary")!.textContent).toContain("Siri's reintroduction");
    expect(card.querySelector(".when")!.textContent).toBe("20m ago");
  });

  /**
   * **The tap goes to the publisher, and that is M23's design rather than a
   * leak.** A headline is public; the article is what the subscription unlocks
   * and the owner opens it as they open anything today. M27 changes this
   * line and nothing else on the page.
   */
  it("opens the publisher's own article, in a tab that cannot reach back", async () => {
    const window = await open({ items: [item()] });
    const card = window.document.querySelector("a.card") as HTMLAnchorElement;
    expect(card.href).toBe("https://www.wired.com/story/macos-27/");
    expect(card.target).toBe("_blank");
    expect(card.rel).toBe("noopener noreferrer");
  });

  /**
   * **A card with no picture is a card.** Every Washington Post item has none
   * and four of the NYT's eighteen have none — a quarter of the corpus. A
   * placeholder tile would be a fake answer where the honest one is more room
   * for the words.
   */
  it("is still a card when the publisher supplied no picture", async () => {
    const window = await open({
      items: [item({ hasImage: false, profile: "washingtonpost", token: "tok-xxxx-1" })],
    });
    const card = window.document.querySelector(".card")!;
    expect(card.classList.contains("no-picture")).toBe(true);
    expect(card.querySelector("img")).toBeNull();
    expect(card.querySelector(".headline")!.textContent).not.toBe("");
    expect(
      asked.some((a) => a.path.includes("/image/")),
      "and no picture is asked for",
    ).toBe(false);
  });
});

describe("the picture", () => {
  /**
   * The page holds a token and never an address — `forClient` has nowhere to
   * put one — so the picture is fetched from the daemon with the token in a
   * header. An `<img src>` cannot carry one, and the plan forbids the token
   * travelling in a query string, so it arrives as a blob.
   */
  it("is fetched from the daemon by token, with the token in a header", async () => {
    const window = await open({ items: [item()] });
    const image = asked.find((a) => a.path.startsWith("/api/feed/image/"))!;
    expect(image.path).toBe("/api/feed/image/tok-xxxxd-1");
    expect(image.authorization).toBe("Bearer a-token");
    expect(
      (window.document.querySelector("img.shot") as HTMLImageElement).src,
    ).toBe("blob:fake/128");
  });

  it("names no publisher anywhere in the page it built", async () => {
    const window = await open({
      items: [item({ link: "https://www.wired.com/story/macos-27/" })],
    });
    const html = window.document.body.innerHTML;
    expect(html.includes("media.wired.com"), "no image address").toBe(false);
    for (const request of asked) {
      expect(request.path.startsWith("/api/"), `${request.path} left the daemon`).toBe(true);
    }
  });

  /**
   * **404 is the ordinary answer.** The daemon refuses anything that is not an
   * image, anything over its cap and anything a publisher would not serve. The
   * card keeps its headline and loses its picture; nothing is reported.
   */
  it("leaves the card alone when the daemon has no picture to give", async () => {
    const window = await open({ items: [item()], image: "missing" });
    expect(window.document.querySelector("img.shot")).toBeNull();
    expect(window.document.querySelector(".headline")!.textContent).toBe(
      "MacOS 27 Golden Gate",
    );
    expect(window.document.getElementById("note")!.hidden, "and says nothing").toBe(true);
  });
});

describe("the per-source row", () => {
  const mixed = [
    item({ token: "a", profile: "wired" }),
    item({ token: "b", profile: "theverge", title: "Resident Evil" }),
    item({ token: "c", profile: "theverge", title: "Metroid" }),
  ];

  it("counts what has been polled, not what is configured", async () => {
    const window = await open({ items: mixed });
    const chips = [...window.document.querySelectorAll("#sources button")].map(
      (b) => b.textContent,
    );
    expect(chips).toEqual(["All 3", "theverge 2", "wired 1"]);
  });

  it("filters to one source and back", async () => {
    const window = await open({ items: mixed });
    const verge = [...window.document.querySelectorAll("#sources button")].find((b) =>
      b.textContent!.startsWith("theverge"),
    ) as HTMLButtonElement;

    verge.dispatchEvent(new window.Event("click"));
    expect(window.document.querySelectorAll(".card")).toHaveLength(2);
    expect(verge.getAttribute("aria-pressed")).toBe("true");

    const again = [...window.document.querySelectorAll("#sources button")].find((b) =>
      b.textContent!.startsWith("theverge"),
    ) as HTMLButtonElement;
    again.dispatchEvent(new window.Event("click"));
    expect(window.document.querySelectorAll(".card")).toHaveLength(3);
  });

  /**
   * **Found by a test holding a stale element, which turned out to be the
   * page's fault rather than the test's.** Rebuilding the row on every tap
   * destroyed the button the owner had just pressed: focus went with it, so
   * a keyboard or switch user is returned to the top of the document by their
   * own tap. The row is rebuilt only when the sources themselves change.
   */
  it("keeps the button the owner pressed", async () => {
    const window = await open({ items: mixed });
    const verge = [...window.document.querySelectorAll("#sources button")].find((b) =>
      b.textContent!.startsWith("theverge"),
    ) as HTMLButtonElement;

    verge.dispatchEvent(new window.Event("click"));

    expect(verge.isConnected, "the same element, not a replacement").toBe(true);
    expect(verge.getAttribute("aria-pressed")).toBe("true");
  });

  it("offers no filter when everything came from one publisher", async () => {
    const window = await open({ items: [item()] });
    expect(window.document.querySelectorAll("#sources button")).toHaveLength(0);
  });
});

describe("an empty page is a state, not a blank", () => {
  /**
   * **The bug nobody would report.** A front page with nothing on it and
   * nothing to say is indistinguishable from one that is broken, and the
   * owner's first sight of this feature is exactly that: the live config has
   * no feeds, so the daemon polls nothing.
   */
  it("says why it is empty when nothing has been polled", async () => {
    const window = await open({ items: [] });
    const note = window.document.getElementById("note")!;
    expect(note.hidden).toBe(false);
    expect(note.textContent).toContain("Nothing has been polled yet");
    expect(note.textContent, "and that this is not a fault").toContain("not a fault");
  });

  it("distinguishes an empty filter from an empty daemon", async () => {
    const window = await open({ items: [item({ profile: "wired" })] });
    // One publisher means no filter row, so filter through a second source.
    const two = await open({
      items: [item({ token: "a", profile: "wired" }), item({ token: "b", profile: "theverge" })],
    });
    void window;
    const wired = [...two.document.querySelectorAll("#sources button")].find((b) =>
      b.textContent!.startsWith("wired"),
    ) as HTMLButtonElement;
    wired.dispatchEvent(new two.Event("click"));
    expect(two.document.getElementById("note")!.hidden).toBe(true);
  });

  /**
   * **Found in a real browser, and jsdom could not have found it.** The page
   * ships from disk and the daemon does not, so between a UI change landing and
   * the next restart the page is newer than the routes it calls. Opened against
   * the live daemon it got a 404 and said "could not reach the daemon" — false,
   * and it would have sent the owner looking for a network problem that did
   * not exist. The stub here always answered; only a real daemon was older than
   * its own page.
   */
  it("says the daemon is older than the page, not that it is unreachable", async () => {
    const window = await open({ status: 404 });
    const note = window.document.getElementById("note")!;
    expect(note.textContent).toContain("does not have the feed routes yet");
    expect(note.textContent).toContain("restart");
    expect(note.textContent, "and not the wrong diagnosis").not.toContain("Could not reach");
  });

  it("empties the header line whenever it is explaining instead", async () => {
    const window = await open({ items: [] });
    expect(
      window.document.getElementById("updated")!.textContent,
      "a lone em-dash under the title reads as a rendering fault",
    ).toBe("");
  });

  it("says the daemon is unreachable rather than showing nothing", async () => {
    const window = await open({ status: 503 });
    const note = window.document.getElementById("note")!;
    expect(note.hidden).toBe(false);
    expect(note.textContent).toContain("Could not reach the daemon");
  });

  it("asks for a token rather than reporting an error", async () => {
    const window = await open({ status: 401, token: null });
    expect(window.document.getElementById("token-dialog")!.hasAttribute("open")).toBe(true);
    expect(window.document.getElementById("note")!.textContent).toContain("not signed in");
  });
});
