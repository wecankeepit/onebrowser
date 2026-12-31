// @vitest-environment jsdom
/**
 * Cards NU4 and NU5: the page a new user sees first (hosting-app/), on its stand-in. No network, no Firebase, no process: the screens are
 * plain functions, and one click-through drives the page's own wiring in jsdom.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { buildFront, readSettings, wrongProject } from "../scripts/build-home-pages.mjs";
import { afterAll, describe, expect, it, vi } from "vitest";
import * as askSide from "../hosting-app/ask-views.js";
import * as connectSide from "../hosting-app/connect-views.js";
import * as frontSide from "../hosting-app/front-views.js";
import { RECORDING_SAYS } from "../hosting-app/front-views.js";
import { KEY, startRecording, TO } from "../hosting-app/recording.js";
import { mount } from "../hosting-app/draw.js";
import { ASK_SCREENS, browserName, detectSystem, DOWNLOADS, HEARD_MS, localPage, ONE_ACCOUNT, PUBLISHER, screenOf, sideOf, TAILSCALE } from "../hosting-app/screens.js";
import { ANSWER, CODE, EXAMPLE_SOURCE, NAME, PERSON, preset, PROGRAM, QUESTION, standIn, STATES } from "../hosting-app/stand-in.js";

// visit.js is shared with other sites and tested where it is shared: here it is a stand-in, so that what decides about it can be held.
const watcher = vi.hoisted(() => ({ watched: [] as { options: unknown; say: (message: unknown) => void }[], hand: null as null | ((part: object, leaving: boolean) => void) }));
vi.mock("../hosting-app/visit.js", () => ({
  visitWatch: (say: (message: unknown) => void, options: unknown) => void watcher.watched.push({ options, say }),
  visitRecorder: (hand: (part: object, leaving: boolean) => void) => {
    watcher.hand = hand;
    return { take() {}, count() {} };
  },
}));

const NOW = Date.parse("2026-12-26T12:00:00Z");
/** Where the stand-in's second address sends somebody who wants Tailscale: the first. */
const TO_TAILSCALE = "./front.html#tailscale";

interface Spec {
  tag: string;
  attrs: Record<string, string>;
  children: (Spec | string)[];
  value?: string;
}
const walk = (spec: Spec, visit: (node: Spec, marks: { pub: boolean; priv: boolean }) => void, marks = { pub: false, priv: false }): void => {
  const here = { pub: marks.pub || "data-public" in spec.attrs, priv: marks.priv || "data-private" in spec.attrs };
  visit(spec, here);
  for (const child of spec.children) if (typeof child !== "string") walk(child, visit, here);
};
const all = (tree: Spec) => {
  const nodes: Spec[] = [];
  walk(tree, (node) => nodes.push(node));
  return nodes;
};
const words = (spec: Spec): string => spec.children.map((c) => (typeof c === "string" ? c : words(c))).join(" ");
const view = (data: any, ui: any, now: number) => (sideOf(screenOf(data, ui, now)) === "ask" ? askSide : connectSide).view(data, ui, now);
const SCREEN_NAMES = [...connectSide.SCREEN_NAMES, ...askSide.SCREEN_NAMES];
const shown = (state: string, system = "mac") => {
  const { data, ui } = preset(state, system, NOW);
  return view(data, ui, NOW);
};

describe("who may ask", () => {
  it.each([
    ["Mozilla/5.0 (Linux; Android 14; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Mobile Safari/537.36", "Chrome on Android"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1", "Safari on iPhone"],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36 Edg/141.0", "Edge on Windows"],
    ["Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0", "Firefox on Linux"],
    ["something else", "A browser"],
  ])("a browser is called what it says it is (%#)", (userAgent, name) => expect(browserName(userAgent)).toBe(name));

  it("lists each browser on the computers screen with its dates and its own Remove, its name marked as the person's", () => {
    const nodes = all(shown("computers").tree as Spec);
    expect(nodes.filter((n) => n.attrs["data-action"] === "removeBrowser").map((n) => n.attrs["data-index"])).toEqual(["0", "1"]);
    const said = words(shown("computers").tree as Spec);
    for (const word of ["Browsers that may ask", "Safari on iPhone", "Chrome on Android", "added on", "last asked", "has not asked yet", "This one"]) expect(said).toContain(word);
    expect(nodes.filter((n) => "data-private" in n.attrs && words(n) === "Chrome on Android")).toHaveLength(1);
    expect(words(shown("remove-browser").tree as Spec)).toContain("Chrome on Android");
  });

  it("asks a person not to show the code", () => {
    expect(words(shown("code").tree as Spec)).toContain("Don't show this code to anyone.");
  });
});

describe("every state is reached by its address", () => {
  it.each(STATES)("?state=%s shows that screen", (state) => {
    expect(shown(state).screen).toBe(state);
  });

  it("has an address for every screen there is", () => {
    expect([...STATES].sort()).toEqual([...SCREEN_NAMES].sort());
  });

  it.each(STATES)("%s: one heading and at most one thing marked as the thing to press", (state) => {
    const nodes = all(shown(state).tree as Spec);
    expect(nodes.filter((n) => n.tag === "h1")).toHaveLength(1);
    expect(nodes.filter((n) => n.attrs["class"] === "primary").length).toBeLessThanOrEqual(1);
  });

  it.each(STATES)("%s: says none of the words that stay in the code", (state) => {
    expect(words(shown(state).tree as Spec)).not.toMatch(/\b(seat|node|hold|lease|client|consumer|profile|daemon)s?\b/i);
  });
});

describe("the system it is opened on", () => {
  it("is read from the browser", () => {
    expect(detectSystem("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe("mac");
    expect(detectSystem("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 5)).toBe("phone");
    expect(detectSystem("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("windows");
    expect(detectSystem("Mozilla/5.0 (X11; Linux x86_64)")).toBe("linux");
    expect(detectSystem("Mozilla/5.0 (X11; CrOS x86_64 15000.0.0)")).toBe("unknown");
    expect(detectSystem("Mozilla/5.0 (Linux; Android 16; Pixel 9 Pro Fold)")).toBe("phone");
    expect(detectSystem("")).toBe("unknown");
  });

  it("offers a download only for this computer, and only where there is one, with the source beside it", () => {
    expect(DOWNLOADS).toEqual({ mac: true, windows: false, linux: false });
    const labels = (system: string, picked: string | null = null) => {
      const { data, ui } = preset("add-computer", "mac", NOW);
      data.system = system;
      ui.system = picked;
      const seen = view(data, ui, NOW);
      return [seen.screen, all(seen.tree as Spec).filter((n) => n.attrs["data-action"] === "download").length];
    };
    expect(labels("mac")).toEqual(["add-computer", 1]);
    expect(labels("windows")).toEqual(["no-download", 0]);
    expect(labels("linux")).toEqual(["no-download", 0]);
    expect(labels("unknown")).toEqual(["no-download", 0]);
    expect(labels("phone")).toEqual(["open-there", 0]);
    expect(labels("phone", "mac")).toEqual(["open-there", 0]);
    expect(labels("phone", "windows")).toEqual(["no-download", 0]);
    expect(labels("windows", "mac")).toEqual(["open-there", 0]);
    expect(labels("mac", "windows")).toEqual(["no-download", 0]);
    const beside = all(shown("add-computer").tree as Spec).find((n) => n.attrs["class"] === "get")!;
    expect(words(beside)).toBe("Get onebrowser for Mac Read the source");
  });

  it("lets somebody who already has it ask for a code, from a phone too", () => {
    for (const state of ["add-computer", "open-there", "no-download"]) expect(all(shown(state, "phone").tree as Spec).filter((n) => n.attrs["data-action"] === "newCode"), state).toHaveLength(1);
  });

  it("shows no source link unless the publisher gives one", () => {
    const { data, ui } = preset("add-computer", "mac", NOW);
    delete data.source;
    expect(all(view(data, ui, NOW).tree as Spec).filter((n) => n.tag === "a")).toHaveLength(0);
  });

  it("says in one sentence that a browser which can't lock questions can't be used, and points to Tailscale", () => {
    const nodes = all(shown("old-browser").tree as Spec);
    expect(nodes.filter((n) => n.tag === "button")).toHaveLength(0);
    expect(nodes.filter((n) => n.tag === "a").map((n) => n.attrs["href"])).toEqual([TO_TAILSCALE]);
    const said = nodes.filter((n) => n.tag === "p").flatMap((n) => n.children.filter((c) => typeof c === "string"));
    expect(said).toEqual(["This browser can't lock your questions, so this page can't be used in it; a current Chrome, Safari, Firefox or Edge can."]);
  });

  it("says what the publisher could do, word for word, before signing in and where questions are asked", () => {
    expect(PUBLISHER).toBe("As published, this page can't show us your questions or answers. You do rely on us not to change it. If you'd rather not, use Tailscale: then nothing passes through us.");
    for (const state of ["signed-out", "connected"]) expect(words(shown(state).tree as Spec), state).toContain(PUBLISHER);
  });

  it("says at sign-in that Google keeps the address, and leads back to the other way in", () => {
    const tree = shown("signed-out").tree as Spec;
    expect(words(tree)).toContain("Google's sign-in keeps your e-mail address with your account until you delete it.");
    expect(all(tree).filter((n) => n.tag === "a").map((n) => n.attrs["href"])).toEqual([TO_TAILSCALE]);
  });

  it("says looking while a computer hasn't answered yet, and connected once it has", () => {
    const { data, ui } = preset("connected", "mac", NOW);
    data.computers[0].there = null;
    expect(words(view(data, ui, NOW).tree as Spec)).toContain("Looking for your computer");
    data.computers[0].there = "closed";
    expect(view(data, ui, NOW).screen).toBe("asleep");
    expect(words(view(data, ui, NOW).tree as Spec)).toContain("was closed there");
  });

  it("says in words that there is none for Windows or Linux", () => {
    expect(words(shown("no-download", "windows").tree as Spec)).toContain("There is no package for Windows.");
    expect(words(shown("no-download", "linux").tree as Spec)).toContain("There is no package for Linux.");
  });
});

/** Everything that stands for the person's own: none of it may stand where a recorder reads. */
const THEIRS = [PERSON.email, CODE, CODE.slice(0, 5), CODE.slice(5), NAME, PROGRAM, QUESTION, ANSWER.answer, ANSWER.links[0]!.url, ANSWER.links[0]!.title, "The program stopped", "Install Antigravity", "example.org"];

describe("marks for a recorder that reads only our labels", () => {
  it.each(STATES)("%s: every word is marked ours or theirs, and nothing of theirs is in ours or in an attribute", (state) => {
    const { data, ui } = preset(state, "mac", NOW);
    ui.draft = QUESTION;
    const tree = view(data, ui, NOW).tree as Spec;
    walk(tree, (node, marks) => {
      for (const child of node.children) if (typeof child === "string") expect(marks.pub !== marks.priv, `${state}: "${child}" is marked neither or both`).toBe(true);
      if (marks.pub) for (const secret of THEIRS) expect(words(node), `${state} public`).not.toContain(secret);
      for (const [name, value] of Object.entries(node.attrs)) {
        // A link's address is theirs, and stands on an element marked private.
        if (name === "href") expect(marks.priv || value === EXAMPLE_SOURCE || value === TO_TAILSCALE).toBe(true);
        else for (const secret of THEIRS) expect(value, `${state} ${name}`).not.toContain(secret);
        expect(["title", "aria-label"]).not.toContain(name);
      }
      // What is typed sits in a private element, and never in an attribute or a child.
      if (node.value !== undefined) expect(marks.priv).toBe(true);
    });
  });

  it("shows a link that is not http or https as words only", () => {
    const { data, ui } = preset("answer", "mac", NOW);
    data.question!.links = [{ url: "javascript:alert(1)", title: "x" }];
    expect(all(view(data, ui, NOW).tree as Spec).filter((n) => "href" in n.attrs)).toHaveLength(0);
  });
});

describe("the stand-in's computer and clock", () => {
  const at = (state: string) => {
    const queued: (() => void)[] = [];
    const cloud = standIn({ state, clock: () => NOW, later: (fn: () => void) => queued.push(fn) });
    const screen = () => view(cloud.data, cloud.ui, cloud.now()).screen;
    return { cloud, screen, run: () => queued.splice(0).forEach((fn) => fn()) };
  };

  it("says it has heard nothing after five minutes, and shows a new code on request", () => {
    const t = at("add-computer");
    t.cloud.do("download");
    expect(t.screen()).toBe("install");
    t.cloud.do("newCode");
    expect(t.screen()).toBe("code");
    t.cloud.happen("5 minutes pass");
    expect(t.screen()).toBe("nothing-heard");
    expect(HEARD_MS).toBe(5 * 60_000);
    t.cloud.do("newCode");
    expect(t.screen()).toBe("code");
  });

  it("lets a code run out after ten minutes, and takes nothing typed after that", () => {
    const t = at("code");
    t.cloud.happen("10 minutes pass");
    expect(t.screen()).toBe("code-expired");
    t.cloud.happen("The computer takes the code");
    expect(t.cloud.data.computers).toHaveLength(0);
    t.cloud.do("stopCode");
    expect(t.screen()).toBe("add-computer");
  });

  it("adds nothing when the computer says no", () => {
    const t = at("code");
    t.cloud.happen("The computer says no");
    expect(t.screen()).toBe("not-added");
    expect(words(view(t.cloud.data, t.cloud.ui, t.cloud.now()).tree as Spec)).toContain("said no");
    expect(t.cloud.data.computers).toHaveLength(0);
  });

  it("asks whether the computer shows the word, and adds it only on a yes", () => {
    const t = at("code");
    t.cloud.happen("The computer takes the code");
    expect(t.screen()).toBe("word");
    const said = words(view(t.cloud.data, t.cloud.ui, t.cloud.now()).tree as Spec);
    expect(said).toContain("Does it show this word?");
    expect(said).toContain(t.cloud.data.join.ask.word);
    expect(t.cloud.data.computers).toHaveLength(0);
    t.cloud.do("otherWord");
    expect(t.screen()).toBe("not-added");
    expect(words(view(t.cloud.data, t.cloud.ui, t.cloud.now()).tree as Spec)).toContain("wasn't your computer");
    expect(t.cloud.data.computers).toHaveLength(0);
  });

  it("lets a second browser ask the computer the account already has, without adding it twice", () => {
    const t = at("new-browser");
    t.cloud.do("newCode");
    t.cloud.happen("The computer takes the code");
    expect(t.screen()).toBe("word");
    t.cloud.do("sameWord");
    expect(t.screen()).toBe("connected");
    expect(t.cloud.data.computers).toHaveLength(1);
  });

  it("keeps a question while the computer sleeps and answers it when it wakes", () => {
    const t = at("connected");
    t.cloud.happen("The computer sleeps");
    expect(t.screen()).toBe("asleep");
    t.cloud.do("ask", { text: QUESTION });
    t.run();
    expect(t.screen()).toBe("asleep");
    t.cloud.happen("The computer wakes");
    t.run();
    expect(t.screen()).toBe("answer");
  });

  it("says no program is ready, and goes on once one is", () => {
    const t = at("connected");
    t.cloud.happen("No program is ready");
    expect(t.screen()).toBe("no-program");
    t.cloud.do("checkAgain");
    expect(t.screen()).toBe("connected");
  });

  it("removes a computer and is back at adding one", () => {
    const t = at("remove");
    t.cloud.do("confirmRemove");
    expect(t.cloud.data.computers).toHaveLength(0);
    expect(t.screen()).toBe("add-computer");
  });
});

const first = (page: string, system = "mac", over: Record<string, unknown> = {}) =>
  frontSide.view({ system, app: "https://app.example.org/", source: EXAMPLE_SOURCE, packages: { mac: "https://example.org/get" }, ...over }, { page }).tree as Spec;

describe("the first address", () => {
  it.each(["home", "tailscale"])("%s: one heading, our own words only, none that stay in the code", (page) => {
    for (const system of ["mac", "windows", "linux", "phone", "unknown"]) {
      const tree = first(page, system);
      expect(all(tree).filter((n) => n.tag === "h1")).toHaveLength(1);
      walk(tree, (node, marks) => {
        for (const child of node.children) if (typeof child === "string") expect([marks.pub, marks.priv], child).toEqual([true, false]);
      });
      expect(words(tree)).not.toMatch(/\b(seat|node|hold|lease|client|consumer|profile|daemon)s?\b/i);
    }
  });

  it("offers the two ways in as equals, and asks for no sign-in", () => {
    const nodes = all(first("home"));
    expect(nodes.filter((n) => n.attrs["class"] === "primary")).toHaveLength(0);
    expect(nodes.filter((n) => n.tag === "h2").map(words)).toEqual(["Use the shared page", "Or connect your own devices"]);
    expect(nodes.filter((n) => n.tag === "button").map((n) => n.attrs["data-action"])).toEqual(["tailscale"]);
    expect(nodes.filter((n) => n.attrs["href"] === "https://app.example.org/")).toHaveLength(1);
    expect(words(first("home"))).toContain(PUBLISHER);
  });

  it("says before the download that the computer should be one person's, as its own line", () => {
    for (const page of ["home", "tailscale"]) {
      const line = all(first(page, "mac")).filter((n) => words(n) === ONE_ACCOUNT);
      expect(line.map((n) => n.tag), page).toEqual(["p"]);
      expect(line[0]!.attrs["class"], page).toBeUndefined();
    }
  });

  it("tells whoever takes Tailscale what that means, word for word", () => {
    expect(TAILSCALE).toBe("You don't sign in here, and your questions never pass through us. Tailscale is a company with its own account and sees which devices you have.");
    for (const system of ["mac", "windows", "linux", "phone"]) {
      const nodes = all(first("tailscale", system));
      expect(words(first("tailscale", system))).toContain(TAILSCALE);
      expect(words(first("tailscale", system))).toContain("Set up with Tailscale");
      // The computer's own page is linked only from a computer.
      expect(nodes.filter((n) => n.attrs["href"] === "http://127.0.0.1:7700/ui/"), system).toHaveLength(system === "phone" ? 0 : 1);
      // And beside it, what to do when nothing opens.
      expect(words(first("tailscale", system)).includes("onebrowser isn't running on this computer, or you're on another device"), system).toBe(system !== "phone");
    }
  });

  it("links the computer's own page at the port the settings give", () => {
    expect(localPage()).toBe("http://127.0.0.1:7700/ui/");
    expect(all(first("tailscale", "mac", { port: 7800 })).filter((n) => n.attrs["href"] === "http://127.0.0.1:7800/ui/")).toHaveLength(1);
  });

  it("says on both screens what is recorded, with one press against it, and nothing while there is no recorder", () => {
    for (const page of ["home", "tailscale"]) {
      expect(words(first(page))).not.toMatch(/record/i);
      for (const [recording, presses] of [["on", 1], ["off", 0], ["asked", 0]] as const) {
        const tree = first(page, "mac", { recording });
        expect(words(tree)).toContain(RECORDING_SAYS[recording]);
        expect(all(tree).filter((n) => n.attrs["data-action"] === "noRecord"), `${page} ${recording}`).toHaveLength(presses);
      }
    }
  });

  it("starts its recorder only where the publisher's settings say so, and they say no unless written", () => {
    expect(readFileSync(join(PAGE_DIR, "site.js"), "utf8")).toContain("export const VISITS = false;");
    expect(JSON.parse(readFileSync(join(PAGE_DIR, "settings.example.json"), "utf8")).visits).toBe(false);
    expect(readFileSync(join(PAGE_DIR, "front.js"), "utf8")).toContain("const recorder = VISITS ? startRecording({ data }) : null;");
  });

  it("gives a download only where there is a package and an address for it", () => {
    const links = (tree: Spec) => all(tree).filter((n) => n.attrs["href"] === "https://example.org/get");
    expect(links(first("home"))).toHaveLength(1);
    expect(links(first("home", "windows"))).toHaveLength(0);
    expect(words(first("home", "mac", { packages: {} }))).toContain("isn't published here yet");
    expect(links(first("home", "mac", { packages: {} }))).toHaveLength(0);
  });
});

describe("something to type on the computer", () => {
  const stuck = (command: unknown, system = "mac") => {
    const { data, ui } = preset("no-program", system, NOW);
    data.computers[0].next = { text: "Open a terminal, type the line below and follow it.", command };
    return view(data, ui, NOW).tree as Spec;
  };

  it("is shown as words with a button to copy them, and never as a link", () => {
    const nodes = all(stuck("claude /login"));
    expect(nodes.filter((n) => n.tag === "pre").map(words)).toEqual(["claude /login"]);
    expect(nodes.filter((n) => n.attrs["data-action"] === "copyCommand").map(words)).toEqual(["Copy"]);
    expect(nodes.filter((n) => n.tag === "a")).toHaveLength(0);
    walk(stuck("claude /login"), (node, marks) => {
      if (marks.pub) expect(words(node)).not.toContain("claude /login");
      for (const value of Object.values(node.attrs)) expect(value).not.toContain("claude /login");
    });
  });

  it("says on a phone which computer to type it on", () => {
    expect(words(stuck("claude /login", "phone"))).toContain(`On your computer  ${NAME}`);
    expect(words(stuck("claude /login"))).not.toContain("On your computer ");
  });

  it("shows nothing to copy when there is no command, or one too long to be real", () => {
    for (const command of [undefined, "x".repeat(201), 7]) expect(all(stuck(command)).filter((n) => n.tag === "pre" || n.attrs["data-action"] === "copyCommand"), String(command).slice(0, 8)).toHaveLength(0);
  });

  it("copies the line that is shown", async () => {
    const written: string[] = [];
    vi.stubGlobal("navigator", { clipboard: { writeText: async (text: string) => void written.push(text) } });
    try {
      document.body.innerHTML = '<main id="app"></main>';
      const { data, ui } = preset("no-program", "mac", NOW);
      data.computers[0].next = { text: "Type the line below.", command: "claude /login" };
      mount({ cloud: { data, ui, now: () => NOW, keep() {}, do() {}, subscribe() {}, tick() {}, events: [] }, view: askSide.view, side: "ask", other: "./" });
      const copy = [...document.querySelectorAll("button")].find((b) => b.textContent === "Copy")!;
      copy.click();
      await vi.waitFor(() => expect(copy.textContent).toBe("Copied"));
      expect(written).toEqual(["claude /login"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("how long a question is kept", () => {
  it("says so where one is asked, with what happens when the computer is off", () => {
    const { data, ui } = preset("connected", "mac", NOW);
    const said = words(view(data, ui, NOW).tree as Spec);
    expect(said).toContain("Deleted after a day. If your computer is off then, it happens when it's next on or when you open this page.");
    // And what stays on the device, where it is not sealed.
    expect(said).toContain("This tab keeps your question and what you type here in plain words, on this device, until you close it or sign out.");
  });
});

describe("delete everything about me", () => {
  it("is offered wherever a signed-in person has something of their own to delete", () => {
    for (const state of ["add-computer", "no-download", "open-there", "install", "computers"]) expect(all(shown(state, "phone").tree as Spec).filter((n) => n.attrs["data-action"] === "askDelete"), state).toHaveLength(1);
  });

  it("says what is deleted and what stays on the computer, asks once, and leaves nothing", () => {
    const said = words(shown("delete").tree as Spec);
    expect(said).toContain("your list of computers, and your questions and answers");
    expect(said).toContain("What is on your computers stays there");
    const cloud = standIn({ state: "delete", clock: () => NOW, later: () => {} });
    cloud.do("deleteAll");
    expect(cloud.data).toMatchObject({ user: null, computers: [], question: null, join: null });
    expect(view(cloud.data, cloud.ui, NOW).screen).toBe("signed-out");
    expect(words(view(cloud.data, cloud.ui, NOW).tree as Spec)).toContain("Everything about you was deleted");
  });
});

const PAGE_DIR = join(import.meta.dirname, "..", "hosting-app");
/** Every script a page loads: what its HTML names, and what those import, followed to the end. */
const loads = (html: string): string[] => {
  const text = readFileSync(join(PAGE_DIR, html), "utf8");
  const tags = [...text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
  for (const [, attrs, body] of tags) expect([/\bsrc="\.\//.test(attrs!), body!.trim()], `${html}: a script of its own, from here`).toEqual([true, ""]);
  const seen = new Set<string>();
  const follow = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    const code = readFileSync(file, "utf8");
    // Nothing is fetched by a name worked out while running, so the list below is the whole of it.
    expect(code, file).not.toMatch(/\bimport\s*\(|\bimportScripts\b|createElement\(["']script|<script/);
    for (const [, bare, named] of code.matchAll(/^\s*import\s+["']([^"']+)["']|^\s*(?:import|export)\s+(?:\{[^}]*\}|\*(?:\s+as\s+\w+)?|\w+)\s+from\s+["']([^"']+)["']/gm)) {
      const from = (bare ?? named)!;
      expect(from.startsWith("."), `${file} imports ${from}`).toBe(true);
      follow(resolve(dirname(file), from));
    }
  };
  for (const [, attrs] of tags) follow(join(PAGE_DIR, /src="([^"]+)"/.exec(attrs!)![1]!));
  return [...seen].map((file) => relative(PAGE_DIR, file)).sort();
};

describe("the two halves are kept apart", () => {
  it("the page that asks loads its own list of scripts and no other", () => {
    expect(loads("ask.html")).toEqual(["../src/home/seal.js", "ask-app.js", "ask-views.js", "boot.js", "draw.js", "screens.js", "site.js", "stand-in.js"]);
    expect(readFileSync(join(PAGE_DIR, "ask.html"), "utf8")).toContain("script-src 'self'");
  });

  it("the page that connects does not load the views that ask", () => {
    expect(loads("index.html")).toEqual(["../src/home/seal.js", "app.js", "boot.js", "connect-views.js", "draw.js", "screens.js", "site.js", "stand-in.js"]);
  });

  it("each screen belongs to one half", () => {
    expect([...askSide.SCREEN_NAMES].sort()).toEqual([...ASK_SCREENS].sort());
    for (const name of connectSide.SCREEN_NAMES) expect(sideOf(name)).toBe("connect");
  });

  it("the first address loads nothing that signs in, holds a key or reaches a cloud", () => {
    expect(loads("front.html")).toEqual(["draw.js", "front-views.js", "front.js", "recording.js", "screens.js", "site.js", "visit.js"]);
    for (const file of ["front.html", ...loads("front.html")]) expect(readFileSync(join(PAGE_DIR, file), "utf8"), file).not.toMatch(/firebase|googleapis|apiKey|signIn\(/i);
  });

  it("serves exactly the files the pages ask for", () => {
    const served = readFileSync(join(PAGE_DIR, "serve.mjs"), "utf8");
    for (const file of [...loads("front.html"), ...loads("index.html"), ...loads("ask.html")]) expect(served, file).toContain(file.replace("../", "/"));
  });
});

const HOSTING = JSON.parse(readFileSync(join(PAGE_DIR, "..", "firebase.home.json"), "utf8"));
/** A policy as its directives. */
const policy = (csp: string) => Object.fromEntries(csp.split(";").map((part) => part.trim().split(/\s+/)).map(([name, ...sources]) => [name!, sources]));
const served = (target: string) => policy(HOSTING.hosting.find((h: any) => h.target === target).headers[0].headers.find((h: any) => h.key === "Content-Security-Policy").value);
const written = (html: string) => policy(/http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(readFileSync(join(PAGE_DIR, html), "utf8"))![1]!);

/** The first address's policy as its page is in the source, with no recorder switched on: it talks to nobody. */
const SILENT = { "default-src": ["'none'"], "script-src": ["'self'"], "style-src": ["'self'"], "object-src": ["'none'"], "base-uri": ["'none'"], "form-action": ["'none'"], "frame-ancestors": ["'none'"] };

describe("what each address may load and reach", () => {
  it("the second: its own scripts and Google's sign-in, and the three services of its project", () => {
    expect(served("shared")).toEqual({
      "default-src": ["'none'"],
      "script-src": ["'self'", "https://apis.google.com"],
      "style-src": ["'self'"],
      "connect-src": ["https://identitytoolkit.googleapis.com", "https://securetoken.googleapis.com", "https://firestore.googleapis.com"],
      "frame-src": ["'self'"],
      "object-src": ["'none'"],
      "base-uri": ["'none'"],
      "form-action": ["'none'"],
      "frame-ancestors": ["'none'"],
    });
  });

  it("the first: its own scripts, and nobody to talk to but its own host; the page itself says nobody", () => {
    expect(served("front")).toEqual({ ...SILENT, "connect-src": ["'self'"] });
    const { "frame-ancestors": _header, ...rest } = SILENT;
    expect(written("front.html")).toEqual(rest);
  });

  it("each page carries its address's policy itself too (all but the part only a header can say)", () => {
    const { "frame-ancestors": _header, ...rest } = served("shared");
    expect(written("index.html")).toEqual(rest);
  });

  it("the page with the questions and answers takes less: no script and no frame but its own, Google's sign-in helper not either", () => {
    const { "frame-ancestors": _header, "frame-src": _frames, ...rest } = served("shared");
    expect(written("ask.html")).toEqual({ ...rest, "script-src": ["'self'"] });
  });

  it("lays its policy on every file of the second address, and not on the sign-in pages Firebase serves there by itself", () => {
    const [rule, ...more] = HOSTING.hosting.find((h: any) => h.target === "shared").headers;
    expect(more).toEqual([]);
    for (const path of ["/", "/index.html", "/ask.html", "/app.js", "/chunk-ABC.js", "/a/b", "/nothing-here"]) expect(new RegExp(rule.regex).test(path), path).toBe(true);
    // Google's sign-in works through a frame from here, which "frame-ancestors 'none'" and "script-src 'self'" would stop.
    for (const path of ["/__/auth/iframe", "/__/auth/handler", "/__/firebase/init.json"]) expect(new RegExp(rule.regex).test(path), path).toBe(false);
  });

  it("no page has a script or a style written into it", () => {
    for (const html of ["index.html", "ask.html", "front.html"]) expect(readFileSync(join(PAGE_DIR, html), "utf8"), html).not.toMatch(/<style|\sstyle=|\son[a-z]+=/i);
  });
});

describe("a publishing command that forgets its project", () => {
  const config = (name: string) => JSON.parse(readFileSync(join(PAGE_DIR, "..", name), "utf8"));
  const parts = (name: string) => ["hosting", "firestore", "functions"].flatMap((kind) => config(name)[kind] ?? []);

  it("finds none of the front page's targets in the shared page's", () => {
    const names = (name: string) => config(name).hosting.map((h: any) => h.target);
    expect(names("firebase.home.json")).toEqual(["front", "shared"]);
    expect(names("firebase.json").filter((name: string) => names("firebase.home.json").includes(name))).toEqual([]);
  });

  it("is stopped before anything goes out, the database's rules too, by a look at the project it would use", () => {
    for (const name of ["firebase.home.json", "firebase.visits.json"]) for (const part of parts(name)) expect(part.predeploy, name).toEqual(['node "$PROJECT_DIR/scripts/home-project.mjs"']);
    const settings = { firebase: { projectId: "the-shared-page" } };
    expect(wrongProject("the-shared-page", settings)).toBeNull();
    for (const project of ["another", "", undefined]) expect(wrongProject(project, settings)).toMatch(/^nothing was published: .*Add --project the-shared-page$/);
  });

  it("is looked at however the folder is reached, through a link too, and stopped where the settings are missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "ob-home-project-"));
    try {
      const real = join(dir, "real");
      for (const name of ["scripts", "hosting-app"]) mkdirSync(join(real, name), { recursive: true });
      for (const name of ["home-project.mjs", "build-home-pages.mjs"]) copyFileSync(join(PAGE_DIR, "..", "scripts", name), join(real, "scripts", name));
      symlinkSync(real, join(dir, "link"));
      const started = (at: string, project: string) => {
        const { status, stderr } = spawnSync(process.execPath, [join(dir, at, "scripts", "home-project.mjs")], { env: { GCLOUD_PROJECT: project }, encoding: "utf8" });
        return [status, stderr.slice(0, 21)];
      };
      const stopped = [1, "nothing was published"];
      for (const at of ["real", "link"]) expect(started(at, "the-shared-page"), at).toEqual(stopped);
      const settings = { front: "https://one.example.org", app: "https://two.example.org", firebase: { projectId: "the-shared-page", appId: "a", apiKey: "k" } };
      writeFileSync(join(real, "hosting-app", "settings.json"), JSON.stringify(settings));
      for (const at of ["real", "link"]) expect([started(at, "another"), started(at, "the-shared-page")], at).toEqual([stopped, [0, ""]]);
      // The project a forgotten --project leads to is no shared page's, also when the settings name it by a slip.
      const falls = (to: string) => writeFileSync(join(real, ".firebaserc"), JSON.stringify({ projects: { default: to } }));
      falls("the-front-page");
      expect([started("real", "the-front-page"), started("real", "the-shared-page")]).toEqual([stopped, [0, ""]]);
      falls("the-shared-page");
      expect(started("real", "the-shared-page")).toEqual(stopped);
      writeFileSync(join(real, ".firebaserc"), "not to be read");
      expect(started("real", "the-shared-page")).toEqual(stopped);
      // The build through a link builds, rather than ending well with nothing done: here it gets as far as asking for the first file.
      const built = spawnSync(process.execPath, [join(dir, "link", "scripts", "build-home-pages.mjs"), "--out", join(dir, "out")], { env: {}, encoding: "utf8" });
      expect([built.status, built.stderr]).toEqual([1, expect.stringContaining("front.js")]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("building the first address", () => {
  it("writes the publisher's addresses into it and nothing of the project", () => {
    const out = mkdtempSync(join(tmpdir(), "ob-front-"));
    try {
      const settings = { front: "https://one.example.org", app: "https://two.example.org", source: "", packages: { mac: "" }, firebase: { projectId: "made-up-project", appId: "made-up-app", apiKey: "made-up-xxxxe" } };
      buildFront(settings, out);
      expect(readdirSync(out).sort()).toEqual(["app.css", "draw.js", "front-views.js", "front.js", "index.html", "recording.js", "screens.js", "site.js", "visit.js"]);
      expect(readFileSync(join(out, "site.js"), "utf8")).toContain("export const VISITS = false;");
      expect(readFileSync(join(out, "index.html"), "utf8")).not.toContain("connect-src");
      const all = readdirSync(out).map((name) => readFileSync(join(out, name), "utf8")).join("\n");
      expect(all).toContain('export const APP = "https://two.example.org"');
      expect(all).toContain("export const LOCAL_PORT = 7700;");
      expect(all).not.toMatch(/made-up|apiKey|firebase/i);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  it("lets the page talk to its own host, and starts the recorder, only when the settings switch visits on", () => {
    const out = mkdtempSync(join(tmpdir(), "ob-front-"));
    const settings = { front: "https://one.example.org", app: "https://two.example.org", firebase: { projectId: "made-up-project", appId: "made-up-app", apiKey: "made-up-vxxxx" } };
    try {
      buildFront({ ...settings, visits: true }, out);
      expect(readFileSync(join(out, "site.js"), "utf8")).toContain("export const VISITS = true;");
      const page = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(readFileSync(join(out, "index.html"), "utf8"))![1]!;
      const { "frame-ancestors": _header, ...rest } = served("front");
      expect(policy(page)).toEqual(rest);
      const file = join(out, "settings.json");
      writeFileSync(file, JSON.stringify({ ...settings, visits: "false" }));
      expect(() => readSettings(file)).toThrow(/"visits" must be true or false/);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  it("can wait: without its address the settings hold, and the shared page has no link to it", () => {
    const dir = mkdtempSync(join(tmpdir(), "ob-front-"));
    try {
      const file = join(dir, "settings.json");
      writeFileSync(file, JSON.stringify({ front: "", app: "https://two.example.org", firebase: { projectId: "p", appId: "a", apiKey: "k" } }));
      expect(readSettings(file).app).toBe("https://two.example.org");
      const { data, ui } = preset("signed-out", "mac", NOW);
      const links = () => all(connectSide.view({ ...data, front: data.front }, ui, NOW).tree as Spec).filter((n) => n.tag === "a").length;
      const before = links();
      data.front = "";
      expect([before, links()]).toEqual([1, 0]);
      writeFileSync(file, JSON.stringify({ front: "https://two.example.org/x", app: "https://two.example.org", firebase: { projectId: "p", appId: "a", apiKey: "k" } }));
      expect(() => readSettings(file)).toThrow(/one origin/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses settings that are missing, or give both halves one origin", () => {
    expect(() => readSettings(join(tmpdir(), "ob-no-such-settings.json"))).toThrow(/settings\.example\.json/);
    expect(() => readSettings(join(PAGE_DIR, "settings.example.json"))).toThrow(/firebase\.apiKey/);
  });
});

/** Names of the owner's own stand in a file that no public copy carries; where it is absent, only the general shapes are looked for. */
function namesNobodyMayFind(): RegExp {
  const own = resolve(import.meta.dirname, "../docs/public-copy/own-names.json");
  const names = existsSync(own) ? (JSON.parse(readFileSync(own, "utf8")) as { "shared-page": string[] })["shared-page"] : [];
  // A home folder, a machine's own address, an address of mail other than an example's.
  const shapes = ["(?<![\\w.])/(Users|home)/[a-z][a-z0-9._-]*", "\\b100\\.(6[4-9]|[7-9]\\d|1[01]\\d|12[0-7])\\.(?!0\\.0\\b)\\d+\\.\\d+\\b", "(?<![a-z0-9.-])(?!([a-z0-9-]+\\.)*example\\.ts\\.net)([a-z0-9-]+\\.)+ts\\.net\\b", "[a-z0-9._%+-]+@(?!example\\.)[a-z0-9-]+\\.(com|org|net)\\b"];
  return new RegExp([...names, ...shapes].join("|"), "i");
}

describe("nothing in the page or its rules names anybody", () => {
  it("has no name of a person, an account or another project in it", () => {
    const forbidden = namesNobodyMayFind();
    const files = [...new Set(["front.html", "index.html", "ask.html", "app.css", ...loads("front.html"), ...loads("index.html"), ...loads("ask.html"), "link.js", "config.js", "settings.example.json"]), "../firestore.home.rules", "../firebase.home.json", "../firebase.visits.json", "../firestore.home.indexes.json"];
    for (const file of files) {
      expect(existsSync(join(PAGE_DIR, file)), file).toBe(true);
      // The two collections are named by the shared recorder's own name; that name stands nowhere else.
      expect(readFileSync(join(PAGE_DIR, file), "utf8").replace(/\bwikiware(Visits|Days|-asked)\b/g, ""), file).not.toMatch(forbidden);
    }
  });
});

describe("the page's own wiring, clicked through", () => {
  afterAll(() => vi.useRealTimers());

  it("goes to Tailscale and back on the first address, with nothing of the stand-in there", () => {
    const html = readFileSync(join(PAGE_DIR, "front.html"), "utf8");
    document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(html)![1]!;
    mount({ cloud: { data: { system: "mac", app: "./", packages: {} }, ui: { page: "home" }, now: () => NOW, keep() {}, do() {}, subscribe() {}, tick() {}, events: [] }, view: frontSide.view, side: "connect", other: "./" });
    const heading = () => document.querySelector("h1")!.textContent;
    const press = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === label)!.click();
    press("Use Tailscale");
    expect(heading()).toBe("Connect your own devices");
    press("Back");
    expect(heading()).toBe("onebrowser");
  });

  it("goes from signed out to an answer by pressing what is on the screen, across the two pages", () => {
    vi.useFakeTimers({ now: NOW });
    window.history.replaceState(null, "", "/?state=signed-out&system=mac");
    window.sessionStorage.clear();
    const went: string[] = [];
    /** What a browser does on going to a page: its body, and its entry's one call. */
    const open = (address: string, state: string | null = null) => {
      const side = address.includes("ask.html") ? "ask" : "connect";
      const html = readFileSync(join(PAGE_DIR, side === "ask" ? "ask.html" : "index.html"), "utf8");
      document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(html)![1]!;
      const cloud = standIn({ state, system: "mac", storage: window.sessionStorage });
      mount({ cloud, view: side === "ask" ? askSide.view : connectSide.view, side, other: side === "ask" ? "./" : "./ask.html", go: (to: string) => went.push(to) });
    };
    const app = () => document.getElementById("app")!;
    const heading = () => app().querySelector("h1")!.textContent;
    const press = (label: string) => {
      const found = [...document.querySelectorAll("button")].find((b) => b.textContent === label);
      expect(found, `a button "${label}" on "${heading()}"`).toBeDefined();
      found!.click();
    };
    const follow = () => {
      expect(went).toHaveLength(1);
      open(went.pop()!);
    };

    open("./", "signed-out");
    expect(document.getElementById("stand-in")!.hidden).toBe(false);
    press("Sign in with Google");
    expect(heading()).toBe("Add your computer");
    press("Windows");
    expect(heading()).toBe("Nothing to get for Windows yet");
    press("Mac");
    press("Get onebrowser for Mac");
    expect(heading()).toBe("Install it, then come back");
    press("Show a code");
    expect(app().querySelector(".code")!.textContent).toBe(`${CODE.slice(0, 5)}-${CODE.slice(5)}`);
    press("The computer takes the code");
    expect(heading()).toBe("Is this your computer?");
    press("Yes, it shows it");
    follow();
    expect(heading()).toBe("Your computer is connected");

    const box = app().querySelector("textarea")!;
    box.value = "  What time is it?  ";
    box.dispatchEvent(new Event("input", { bubbles: true }));
    // Time passing does not wipe what was typed.
    vi.advanceTimersByTime(30_000);
    expect(app().querySelector("textarea")!.value).toBe("  What time is it?  ");
    press("Ask");
    expect(heading()).toBe("Your computer is working on it");
    expect(app().querySelector("blockquote")!.textContent).toBe("What time is it?");
    vi.advanceTimersByTime(2_000);
    expect(heading()).toBe("Answer");
    press("Ask another question");
    expect(app().querySelector("textarea")!.value).toBe("");
    expect(app().querySelector("label")!.textContent).toBe("Ask a question");

    press("Computers");
    follow();
    expect(heading()).toBe("Computers");
    press("Remove");
    expect(heading()).toBe("Remove this computer?");
    press("Remove it");
    expect(heading()).toBe("Add your computer");

    press("Delete everything about me");
    expect(heading()).toBe("Delete everything about me?");
    press("Delete everything");
    expect(heading()).toBe("Home");
    expect(went).toHaveLength(0);
  });
});

describe("the recorder stands on the explaining page and nowhere else", () => {
  const ROOT = join(PAGE_DIR, "..");
  const sources = (folder: string): string[] =>
    readdirSync(join(ROOT, folder), { withFileTypes: true }).flatMap((entry) => {
      const path = `${folder}/${entry.name}`;
      if (entry.isDirectory()) return /node_modules|dist$/.test(entry.name) ? [] : sources(path);
      return /\.(html|js|mjs|ts)$/.test(entry.name) && !entry.name.endsWith(".d.ts") ? [path] : [];
    });

  it("is named by no page or script but the explaining page's own, going through every one", () => {
    const every = ["src", "hosting", "hosting-app"].flatMap(sources);
    expect(every.filter((path) => path.endsWith(".html")).length).toBeGreaterThan(5);
    // By the recorder's functions anywhere, and by its file names where those names are its own (the program has a recording of its own, of something else).
    const named = (path: string) => (path.startsWith("src/") ? /visitWatch|visitRecorder|hosting-app\/(visit|recording)\b/ : /visitWatch|visitRecorder|startRecording|["'/](visit|recording)\.js["']/);
    const naming = every.filter((path) => named(path).test(readFileSync(join(ROOT, path), "utf8")));
    // serve.mjs lists file names for clicking through on this machine; it loads none of them.
    expect(naming.sort()).toEqual(["hosting-app/front.js", "hosting-app/recording.js", "hosting-app/serve.mjs", "hosting-app/visit.js"]);
  });

  it.each(["index.html", "ask.html"])("%s: the page after the sign-in loads none of it", (html) => {
    expect(loads(html).filter((file) => /visit|recording/.test(file))).toEqual([]);
  });
});

describe("when the recorder runs, and when anything leaves", () => {
  /** A browser, as much of it as recording.js asks about. */
  const browser = (navigator: Record<string, unknown> = {}, kept = new Map<string, string>()) => {
    const events = new EventTarget();
    const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
    return Object.assign(events, { navigator, document, localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }, kept });
  };
  const started = (win = browser()) => {
    watcher.watched.length = 0;
    watcher.hand = null;
    const data: { recording?: string } = {};
    const sent: string[] = [];
    const recorder = startRecording({ data, win, post: (body) => void sent.push(body) });
    const hide = () => {
      win.document.visibilityState = "hidden";
      win.document.dispatchEvent(new Event("visibilitychange"));
    };
    return { data, sent, recorder, win, hide };
  };

  it("watches words only in what is marked ours, and sends nothing while the visitor is on the page", () => {
    const t = started();
    expect(t.data.recording).toBe("on");
    expect(watcher.watched.map((w) => w.options)).toEqual([{ words: "public" }]);
    watcher.hand!({ n: 1 }, false);
    watcher.hand!({ n: 2 }, false);
    expect(t.sent).toEqual([]);
    t.hide();
    expect(t.sent.map((body) => JSON.parse(body))).toEqual([{ visit: { n: 1 } }, { visit: { n: 2 } }]);
    watcher.hand!({ n: 3 }, true);
    t.win.dispatchEvent(new Event("pagehide"));
    expect(t.sent).toHaveLength(3);
    expect(TO).toBe("/visit");
  });

  it("throws everything away on one press, and stays away in this browser", () => {
    const t = started();
    watcher.hand!({ n: 1 }, false);
    t.recorder.do("noRecord");
    watcher.hand!({ n: 2 }, true);
    t.hide();
    t.win.dispatchEvent(new Event("pagehide"));
    expect(t.sent).toEqual([]);
    expect(t.data.recording).toBe("off");
    expect([...t.win.kept.keys()]).toEqual([KEY]);
    const again = started(t.win);
    expect(again.data.recording).toBe("off");
    expect(watcher.watched).toEqual([]);
    expect(watcher.hand).toBeNull();
  });

  it.each([{ doNotTrack: "1" }, { doNotTrack: "yes" }, { globalPrivacyControl: true }])("never starts for a browser that says %o", (navigator) => {
    const t = started(browser(navigator));
    expect(t.data.recording).toBe("asked");
    expect(watcher.watched).toEqual([]);
    expect(watcher.hand).toBeNull();
  });

  it("holds the press while the page is open where the browser keeps nothing", () => {
    const win = browser();
    win.localStorage = { getItem: () => { throw new Error("none"); }, setItem: () => { throw new Error("none"); } };
    const t = started(win);
    expect(t.data.recording).toBe("on");
    watcher.hand!({ n: 1 }, false);
    t.recorder.do("noRecord");
    t.hide();
    expect([t.data.recording, t.sent]).toEqual(["off", []]);
  });
});
