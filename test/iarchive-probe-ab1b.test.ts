/**
 * Card AB1b: the read-only probe of a lending item. The page it asks questions of is a fixture built from what the design read measured on an
 * anonymous view (the BookReader containers and text layer, `<ia-book-actions>` empty in the light DOM) and the loan buttons the Help Center names,
 * in a shadow root. Nothing here reaches archive.org.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { FACTS_SCRIPT, MARK_INPUTS_SCRIPT, NEW_INPUT_SCRIPT, NEXT_POINT_SCRIPT, READER_STATE_SCRIPT, safeToClick, safeToTurn, scrubText, SEARCH_POINT_SCRIPT, stopSeconds, summariseSearch, TEXT_BUDGET } from "../src/iarchive/probe.ts";

const LONG = "Lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua ut enim ad minim veniam quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat duis aute irure dolor in reprehenderit in voluptate velit esse cillum dolore eu fugiat nulla pariatur";

function page(options: { signedIn?: boolean; labels?: string[]; layer?: "filled" | "empty"; search?: boolean; topSearch?: boolean } = {}) {
  const { signedIn = true, labels = ["Borrow for 1 hour", "Join Waitlist"], layer = "filled", search = true, topSearch = true } = options;
  const metadata = JSON.stringify({ metadata: { identifier: "bwb_X", mediatype: "texts", "access-restricted-item": "true", imagecount: "330", collection: ["inlibrary"], uploader: "someone@example.com", creator: "A. Writer" } });
  const words = layer === "filled" ? LONG.split(" ").map((w) => `<span class="BRwordElement">${w}</span><span class="BRspace"> </span>`).join("") : "";
  const dom = new JSDOM(`<!DOCTYPE html><title>The gentle infidel : Free Download, Borrow, and Streaming : Internet Archive</title><body>
    <input class="js-ia-metadata" type="hidden" value='${metadata.replace(/'/g, "&#39;")}'>
    <header id="nav">${signedIn ? '<a href="/account/index.php">My account</a><a href="/account/loans">My Loans</a><a href="/account/logout">Log out</a><a href="/details/@someone">someone</a>' : '<a href="https://archive.org/account/login">Log in</a>'}
      ${topSearch ? '<button aria-label="Search the Archive">Search</button>' : ""}</header>
    <ia-book-actions id="actions"></ia-book-actions>
    <div id="BookReader"><div class="BRcontainer">
      <div class="BRpagecontainer pagediv5 protected" data-index="5" data-page-num="n5"><img class="BRpageimage" src="blob:https://archive.org/abc"><div class="BRtextLayer"></div></div>
      <div class="BRpagecontainer pagediv6 protected" data-index="6" data-page-num="n6"><img class="BRpageimage" src="blob:https://archive.org/def"><div class="BRtextLayer"><p class="BRparagraphElement"><span class="BRlineElement">${words}</span></p></div></div>
      ${search ? '<div class="BRtoolbar"><button class="BRbutton" title="Search inside">Search</button></div>' : ""}
    </div></div></body>`, { runScripts: "outside-only", url: "https://archive.org/details/bwb_X" });
  const host = dom.window.document.getElementById("actions")!;
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `<section class="lending"><div class="primary">${labels.map((l) => `<button class="ia-button primary" type="button">${l}</button>`).join("")}</div><a class="help" href="/help?x=1">How it works</a></section>`;
  return dom;
}

const facts = (dom: JSDOM) => dom.window.eval(FACTS_SCRIPT) as any;

describe("what the facts script reads of a lending page", () => {
  it("reports signed in from the account links, signed out from the log-in link, and reads no account name", () => {
    const signed = facts(page({ signedIn: true }));
    expect(signed.signIn).toEqual({ loginLinkPresent: false, logOutLinkPresent: true, myLoansLinkPresent: true });
    const out = facts(page({ signedIn: false }));
    expect(out.signIn).toEqual({ loginLinkPresent: true, logOutLinkPresent: false, myLoansLinkPresent: false });
    expect(JSON.stringify(signed)).not.toMatch(/someone|example\.com|A\. Writer/);
  });

  it("reads the loan buttons' labels out of the shadow root, names only", () => {
    const f = facts(page({ labels: ["Borrow for 1 hour", "Borrow for 14 days", "Return now"] }));
    expect(f.actions.hosts).toBe(1);
    expect(f.actions.shadowRoots).toBe(1);
    expect(f.actions.labels).toEqual(["Borrow for 1 hour", "Borrow for 14 days", "Return now", "How it works"]);
    expect(f.actions.lendingLabels).toEqual(expect.arrayContaining(["Borrow for 1 hour", "Borrow for 14 days", "Return now"]));
    expect(JSON.stringify(f.actions.tree)).not.toContain("/help?x=1");
    expect(f.actions.tree[0][0]).toMatchObject({ tag: "section", children: [{ tag: "div" }, { tag: "a", label: "How it works" }] });
  });

  it("says whether each page container's text layer is filled, and keeps only the whitelisted metadata", () => {
    const f = facts(page({ layer: "filled" }));
    expect(f.reader).toMatchObject({ present: true, containers: 2, filled: 1 });
    expect(f.reader.pages).toEqual([
      { index: "5", pageNum: "n5", protectedClass: true, image: true, words: 0 },
      { index: "6", pageNum: "n6", protectedClass: true, image: true, words: expect.any(Number) },
    ]);
    expect(f.reader.pages[1].words).toBeGreaterThan(30);
    expect(f.metadata).toEqual({ identifier: "bwb_X", mediatype: "texts", "access-restricted-item": "true", imagecount: "330", collection: ["inlibrary"] });
    expect(facts(page({ layer: "empty" })).reader.filled).toBe(0);
  });

  it("keeps at most 200 characters of page text in the sample, and no image source", () => {
    const f = facts(page({ layer: "filled" }));
    const text = new JSDOM(`<body>${f.sample}</body>`).window.document.body.textContent!.replace(/\s+/g, " ").trim();
    expect(text.length).toBeLessThanOrEqual(TEXT_BUDGET);
    expect(text.length).toBeGreaterThan(100);
    expect(f.sample).not.toContain("blob:");
    expect(f.sample).toContain("BRwordElement");
    // The whole result keeps no more text than that from the page.
    expect(JSON.stringify(f)).not.toContain("exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat duis aute");
  });

  it("lists the search inputs and controls it found, by names", () => {
    const f = facts(page({ search: true }));
    expect(f.search.controls).toEqual(expect.arrayContaining(["Search inside"]));
  });
});

describe("where the reader's search is, and what may be clicked", () => {
  const withBoxes = (dom: JSDOM) => {
    for (const el of dom.window.document.querySelectorAll("button, input")) {
      (el as any).getBoundingClientRect = () => ({ left: 10, top: 20, width: 40, height: 20 });
    }
    return dom;
  };

  it("points at the reader's own search control, never the site's top-bar search", () => {
    const point = withBoxes(page({ topSearch: true, search: true })).window.eval(SEARCH_POINT_SCRIPT) as any;
    expect(point).toMatchObject({ kind: "control", label: "Search inside", x: 30, y: 30 });
    // With no reader search control the top bar's does not stand in for it.
    expect(withBoxes(page({ topSearch: true, search: false })).window.eval(SEARCH_POINT_SCRIPT)).toBeNull();
  });

  it("clicks nothing that could take, return, renew or leave a loan, or sign anything", () => {
    for (const ok of ["Search inside", "Search", "search inside this book"]) expect(safeToClick(ok), ok).toBe(true);
    for (const no of ["Borrow for 1 hour", "Borrow for 14 days", "Return now", "Join Waitlist", "Renew loan", "Download", "Log in", "Log out", "Sign up", "Read now", "Search & borrow", "Share", "Donate", "", "x".repeat(200)]) expect(safeToClick(no), no).toBe(false);
  });
});

describe("what is kept of a search-inside answer", () => {
  it("a result is reduced to its shape, with a few characters of the first hit and no box coordinates", () => {
    const body = JSON.stringify({ ia: "bwb_X", q: "infidel", matches: [{ text: "the {{{infidel}}} said to the chief of the long village near the river", par: [{ page: 12, boxes: [{ l: 1, r: 2, t: 3, b: 4, page: 12 }] }] }, { text: "x", par: [] }] });
    expect(summariseSearch(200, body)).toEqual({
      status: 200,
      json: true,
      keys: ["ia", "matches", "q"],
      matches: 2,
      firstMatchKeys: ["par", "text"],
      firstSnippet: "the {{{infidel}}} said to the chief of the long village near the river",
      firstParKeys: ["boxes", "page"],
      firstPage: 12,
      firstBoxes: 1,
    });
  });

  it("an error answer, a body that is not JSON, and a long snippet", () => {
    expect(summariseSearch(200, JSON.stringify({ error: "no access", matches: [] }))).toMatchObject({ error: "no access", matches: 0 });
    expect(summariseSearch(403, "<html>Forbidden  for someone@example.com</html>")).toEqual({ status: 403, json: false, bytes: 47, head: "<html>Forbidden for <email></html>" });
    expect((summariseSearch(200, JSON.stringify({ matches: [{ text: "w ".repeat(100), par: [] }] })) as any).firstSnippet.length).toBeLessThanOrEqual(80);
  });
});

describe("how long a 429 the probe sees should stop the budget", () => {
  const NOW = Date.UTC(2026, 11, 22, 18, 0, 0);
  it("is the Archive's Retry-After where it asks for more than the hour, else the hour, at most a day", () => {
    expect(stopSeconds("7200", NOW)).toBe(7_200);
    expect(stopSeconds(new Date(NOW + 5_400_000).toUTCString(), NOW)).toBe(5_400);
    for (const header of ["30", "", undefined, null, "nonsense", "-5"]) expect(stopSeconds(header as string, NOW), String(header)).toBe(3_600);
    expect(stopSeconds("9999999", NOW)).toBe(86_400);
  });

  it("is read from the response headers of any archive.org request in whatever case, and reported with the record", () => {
    const source = readFileSync(new URL("../scripts/ia-probe.mjs", import.meta.url), "utf8");
    expect(source).toMatch(/name\.toLowerCase\(\) === "retry-after"/);
    expect(source).toContain("record.retryAfterSec = retryAfterSec");
    expect(source).toMatch(/NOT stopped by it/);
  });
});

describe("scrubbing", () => {
  it("takes out addresses, handles and identifiers", () => {
    expect(scrubText("mail a.b+c@example.org now")).toBe("mail <email> now");
    expect(scrubText("by @someone_1 and @x")).toBe("by <handle> and <handle>");
    expect(scrubText("id 123e4567-e89b-12d3-a456-426614174000 and " + "ab".repeat(20))).toBe("id <uuid> and <hex>");
    expect(scrubText("ordinary text, a/b and 1.5")).toBe("ordinary text, a/b and 1.5");
  });
});

describe("the probe script does not borrow", () => {
  const source = readFileSync(new URL("../scripts/ia-probe.mjs", import.meta.url), "utf8");
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  const facts = readFileSync(new URL("../src/iarchive/probe.ts", import.meta.url), "utf8");

  it("has no loan, borrow, return or download call in its code, and only the safeToClick-guarded search click", () => {
    expect(code).not.toMatch(/services\/loans|borrow_book|return_loan|browse_book|action=|\/download\/|\.click\(\)/i);
    // One mouse press, in the `click` helper; each call of it is after a label check (the search control, the new field, the next-page control).
    const presses = code.split("\n").filter((line) => /mousePressed/.test(line)).length;
    expect(presses).toBe(1);
    const calls = [...code.matchAll(/await click\(/g)].map((m) => m.index!);
    // Card AB1b4: a fourth, the loan driver's, which is the same press after its own reach check.
    expect(calls).toHaveLength(4);
    const between = (from: number, to: number) => code.slice(from, to);
    expect(between(0, calls[0]!)).toContain("safeToClick(point.label)");
    expect(between(calls[0]!, calls[1]!)).toContain("fresh?.found");
    expect(between(calls[1]!, calls[2]!)).toContain("safeToTurn(next.label)");
    expect(between(calls[2]!, calls[3]!)).toContain("reachCheck(point, { label: point.label, exact: true })");
    // And each press is after a reach check of its own point (card AB1b4).
    for (const at of calls) expect(between(Math.max(0, at - 700), at)).toMatch(/reach(Check|\.verdict)|fieldReach/);
  });

  it("types no password and drives no sign-in", () => {
    expect(code).not.toMatch(/password|passkey|log ?in\b.*click|\/account\/login/i);
    // The only text it inserts is the phrase it was given.
    expect([...code.matchAll(/insertText[^\n]*/g)].map((m) => m[0])).toEqual(["insertText\", { text: phrase }, sessionId);"]);
    expect(facts).not.toMatch(/\.click\(|dispatchEvent\(/);
  });

  it("reads the stop before each step and refuses a probe on a node that does not hold the one budget", () => {
    expect(code).toContain("homeArchivePause()");
    expect(code).toMatch(/mayGo\("open"\)/);
    expect(code).toMatch(/mayGo\("search"\)/);
    expect(code).toMatch(/mayGo\("turn"\)/);
    expect(code).toMatch(/home-archive/);
  });
});

/** The reader as the first live look found it: two "Search inside" controls, the site's own top-bar Search and the Wayback box, and no field until the click. */
function reader(options: { panel?: "shadow" | "light" | "none"; panelType?: string; flip?: string[] } = {}) {
  const { panel = "shadow", panelType = "text", flip = ["Flip right"] } = options;
  const dom = new JSDOM(`<!DOCTYPE html><body>
    <header id="nav"><input type="text" placeholder="Search" class=""><wayback-search id="wb"></wayback-search></header>
    <div id="BookReader"><div class="BRtoolbar">
      <button class="BRbutton" title="Search inside">Search inside</button>
      <input type="text" placeholder="Go to page" class="BRpagenum">
      ${flip.map((label) => `<button class="BRicon book_right" title="${label}">${label}</button>`).join("")}
      <button class="BRbutton" title="Borrow for 1 hour">Borrow for 1 hour</button>
    </div><div id="slot"></div></div></body>`, { runScripts: "outside-only", url: "https://archive.org/details/bwb_X" });
  const document = dom.window.document;
  const wayback = document.getElementById("wb")!.attachShadow({ mode: "open" });
  wayback.innerHTML = `<input type="text" placeholder="enter URL or keywords" class="style-scope wayback-search">`;
  const boxes = () => {
    for (const el of dom.window.document.querySelectorAll("button, input")) (el as any).getBoundingClientRect = () => ({ left: 10, top: 20, width: 40, height: 20 });
    for (const el of wayback.querySelectorAll("input")) (el as any).getBoundingClientRect = () => ({ left: 1, top: 2, width: 40, height: 20 });
  };
  /** What the click on "Search inside" brings up. */
  const open = () => {
    const slot = document.getElementById("slot")!;
    if (panel === "light") slot.innerHTML = `<div class="BRsearch"><input type="${panelType}" placeholder="Search inside this book"></div>`;
    if (panel === "shadow") {
      const host = document.createElement("ia-bookreader-search");
      slot.appendChild(host);
      host.attachShadow({ mode: "open" }).innerHTML = `<form><input type="${panelType}" placeholder="Search inside"><button>Search inside</button></form>`;
      for (const el of host.shadowRoot!.querySelectorAll("input,button")) (el as any).getBoundingClientRect = () => ({ left: 100, top: 200, width: 80, height: 20 });
    }
    boxes();
  };
  boxes();
  return { dom, open };
}

describe("the field the reader's search click brings up (probe fix 1)", () => {
  it("is the one input that was not there before the click, in a shadow root or not, and never the site's own Search or the Wayback box", () => {
    for (const panel of ["shadow", "light"] as const) {
      const { dom, open } = reader({ panel });
      expect(dom.window.eval(MARK_INPUTS_SCRIPT)).toBe(3);
      // Before the click there is nothing new to type into.
      expect(dom.window.eval(NEW_INPUT_SCRIPT)).toMatchObject({ none: true });
      open();
      const found = dom.window.eval(NEW_INPUT_SCRIPT) as any;
      expect(found, panel).toMatchObject({ found: true, structure: { type: "text", isNew: true } });
      expect(found.structure.placeholder).toContain("Search inside");
      expect([found.x, found.y]).toEqual(panel === "shadow" ? [140, 210] : [30, 30]);
    }
  });

  it("types into nothing when no new field appeared, and says what every visible input is, by structure, so the next run can be fixed", () => {
    const { dom } = reader({ panel: "none" });
    dom.window.eval(MARK_INPUTS_SCRIPT);
    const none = dom.window.eval(NEW_INPUT_SCRIPT) as any;
    expect(none.none).toBe(true);
    expect(none.inputs).toHaveLength(3);
    expect(none.inputs.map((i: any) => i.placeholder).sort()).toEqual(["Go to page", "Search", "enter URL or keywords"]);
    expect(none.inputs.every((i: any) => i.isNew === false)).toBe(true);
    expect(JSON.stringify(none)).not.toMatch(/value/);
  });

  it("never takes a password, hidden or checkbox field for the search box", () => {
    for (const panelType of ["password", "hidden", "checkbox", "file", "email"]) {
      const { dom, open } = reader({ panel: "light", panelType });
      dom.window.eval(MARK_INPUTS_SCRIPT);
      open();
      expect((dom.window.eval(NEW_INPUT_SCRIPT) as any).found, panelType).toBeUndefined();
    }
  });

  it("does not take a field that appears in the site's top bar", () => {
    const { dom } = reader({ panel: "none" });
    dom.window.eval(MARK_INPUTS_SCRIPT);
    const header = dom.window.document.getElementById("nav")!;
    header.insertAdjacentHTML("beforeend", `<input type="text" placeholder="Search again">`);
    for (const el of header.querySelectorAll("input")) (el as any).getBoundingClientRect = () => ({ left: 1, top: 1, width: 40, height: 20 });
    expect((dom.window.eval(NEW_INPUT_SCRIPT) as any).found).toBeUndefined();
  });
});

describe("the reader's own next-page control (probe fix 2)", () => {
  const boxed = (dom: JSDOM) => dom;
  it("points at the flip-right control by its label, and not at a loan button, the last page or a search", () => {
    const { dom } = reader({ flip: ["Flip right"] });
    expect(boxed(dom).window.eval(NEXT_POINT_SCRIPT)).toMatchObject({ label: "Flip right", x: 30, y: 30 });
    const none = reader({ flip: ["Last page", "Go to last page"] }).dom.window.eval(NEXT_POINT_SCRIPT) as any;
    expect(none.label).toBeUndefined();
    expect(none.candidates).toEqual(expect.arrayContaining(["Last page", "Borrow for 1 hour", "Search inside"]));
  });

  it("may press only a next-page label, never one that could take, return, renew or leave a loan, or leave the book", () => {
    for (const ok of ["Flip right", "Next page", "next", "Turn page"]) expect(safeToTurn(ok), ok).toBe(true);
    for (const no of ["Borrow for 1 hour", "Return now", "Join Waitlist", "Renew loan", "Download", "Log out", "Sign up", "Last page", "Flip left", "Previous page", "First page", "Search inside", "Search next page", "Zoom in", "Share", "", "x".repeat(80)]) expect(safeToTurn(no), no).toBe(false);
  });
});

describe("the probe script uses them", () => {
  const source = readFileSync(new URL("../scripts/ia-probe.mjs", import.meta.url), "utf8");
  it("marks the inputs before the click, types only into a field that is new, and records what was there when none is", () => {
    expect(source.indexOf("MARK_INPUTS_SCRIPT)")).toBeLessThan(source.search(/await click\(point\);\s*step\.clickedControl/));
    expect(source).toContain("NEW_INPUT_SCRIPT");
    expect(source).toContain("step.noNewField");
    expect(source).toMatch(/if \(safeToClick\(point\.label\)\)/);
  });
  it("turns with the reader's own control when it is label-checked, and otherwise focuses the reader before the arrow key", () => {
    expect(source).toMatch(/safeToTurn\(next\.label\)/);
    expect(source).toContain('how = { control: next.label }');
    expect(source).toContain('el.focus()');
    expect(source).toContain("turnCandidates");
  });
});

describe("the field of the second live run, and the places it must not type (probe run 2)", () => {
  /** The panel as the second run found it: `form < ia-book-search-results < div.selected-menu < section < div.content.open`, under ancestors whose classes carry words of the site's bars. */
  function live(extra: (document: Document) => void = () => {}) {
    const dom = new JSDOM(`<!DOCTYPE html><body class="topnav-open nav-search wayback primary-nav">
      <primary-nav class="primary-nav"><ia-dropdown-search-bar><ia-clearable-text-input id="search-input"></ia-clearable-text-input></ia-dropdown-search-bar></primary-nav>
      <div class="donate-later-container"><form id="donate_reminder_form"><input type="text" name="first_name"></form></div>
      <ia-bookreader id="reader" class="nav-search topnav"><book-navigator class="primary-nav"><div id="BookReader"><div class="BRtoolbar"><button class="BRbutton" title="Search inside">Search inside</button></div><div id="slot"></div></div></book-navigator></ia-bookreader>
      </body>`, { runScripts: "outside-only", url: "https://archive.org/details/bwb_X/page/n7/mode/2up" });
    const document = dom.window.document;
    const box = (el: Element, left: number) => ((el as any).getBoundingClientRect = () => ({ left, top: 10, width: 60, height: 20 }));
    const bar = document.querySelector("ia-clearable-text-input")!.attachShadow({ mode: "open" });
    bar.innerHTML = `<div id="container"><input type="text" placeholder="Search"></div>`;
    for (const el of bar.querySelectorAll("input")) box(el, 1);
    for (const el of document.querySelectorAll("input,button")) box(el, 5);
    const open = () => {
      const host = document.createElement("ia-book-search-results");
      document.getElementById("slot")!.appendChild(host);
      host.attachShadow({ mode: "open" }).innerHTML = `<div class="selected-menu"><section><div class="content open"><form><input type="search" name="query"></form></div></section></div>`;
      for (const el of host.shadowRoot!.querySelectorAll("input")) box(el, 200);
    };
    extra(document);
    return { dom, open, box };
  }

  it("takes the new search field in the reader's own chain, whatever words the ancestors' classes carry", () => {
    const { dom, open } = live();
    expect(dom.window.eval(MARK_INPUTS_SCRIPT)).toBe(2);
    open();
    const found = dom.window.eval(NEW_INPUT_SCRIPT) as any;
    expect(found).toMatchObject({ found: true, x: 230, y: 20, structure: { type: "search", name: "query", isNew: true, inReader: true, refusedBy: null } });
    expect(found.structure.within.join(" ")).toContain("ia-book-search-results");
  });

  it("never types into the donation form or the site's bar, new or not, and says which ancestor refused each", () => {
    const { dom, box } = live();
    dom.window.eval(MARK_INPUTS_SCRIPT);
    // Later: the donation dropdown opens with new fields, and the top bar's own input is new to the marking.
    const document = dom.window.document;
    document.querySelector("form")!.insertAdjacentHTML("beforeend", `<input type="email" name="email"><input type="text" name="last_name">`);
    document.body.insertAdjacentHTML("beforeend", `<donation-form-section><label><input type="text"></label></donation-form-section>`);
    for (const el of document.querySelectorAll("input")) box(el, 5);
    const none = dom.window.eval(NEW_INPUT_SCRIPT) as any;
    expect(none.found).toBeUndefined();
    const refused = none.inputs.filter((i: any) => i.isNew);
    expect(refused).toHaveLength(3);
    expect(refused.map((i: any) => i.refusedBy).sort()).toEqual(["donation-form-section", "form#donate_reminder_form", "form#donate_reminder_form"]);
    expect(none.inputs.find((i: any) => i.placeholder === "Search")).toMatchObject({ isNew: false, refusedBy: "ia-dropdown-search-bar" });
  });

  it("when the panel's field is the only new one among refused ones, takes it", () => {
    const { dom, open, box } = live();
    dom.window.eval(MARK_INPUTS_SCRIPT);
    dom.window.document.querySelector("form")!.insertAdjacentHTML("beforeend", `<input type="text" name="late">`);
    for (const el of dom.window.document.querySelectorAll("input")) box(el, 5);
    open();
    expect((dom.window.eval(NEW_INPUT_SCRIPT) as any).structure).toMatchObject({ name: "query" });
  });
});

describe("the panel inside a nav element (probe run 3)", () => {
  /** Run 3: the reader's field was found, in the reader's chain, and refused because an ancestor of it is a `nav` tag. */
  function nested(inner: string) {
    const dom = new JSDOM(`<!DOCTYPE html><body><header id="topnav"><input type="text" name="site_search"></header>
      <ia-bookreader><book-navigator><div id="BookReader"><nav id="menu"><div id="slot"></div></nav></div></book-navigator></ia-bookreader></body>`, { runScripts: "outside-only", url: "https://archive.org/details/bwb_X/page/n7/mode/2up" });
    const document = dom.window.document;
    const box = (el: Element) => ((el as any).getBoundingClientRect = () => ({ left: 5, top: 5, width: 40, height: 20 }));
    for (const el of document.querySelectorAll("input")) box(el);
    dom.window.eval(MARK_INPUTS_SCRIPT);
    document.getElementById("slot")!.innerHTML = inner;
    for (const el of document.querySelectorAll("input")) box(el);
    return dom;
  }

  it("takes the reader's field although a nav tag is among its ancestors", () => {
    const found = nested(`<form><input type="search" name="query"></form>`).window.eval(NEW_INPUT_SCRIPT) as any;
    expect(found).toMatchObject({ found: true, structure: { name: "query", inReader: true, refusedBy: null } });
  });

  it("still refuses the donation form, in the reader's chain or not", () => {
    const dom = nested(`<form id="donate_reminder_form"><input type="text" name="first_name"></form><donation-form-section><input type="text"></donation-form-section>`);
    const result = dom.window.eval(NEW_INPUT_SCRIPT) as any;
    expect(result.none).toBe(true);
    expect(result.inputs.map((i: any) => [i.name, i.inReader, i.refusedBy])).toEqual(expect.arrayContaining([["first_name", true, "form#donate_reminder_form"]]));
    expect(result.inputs.every((i: any) => i.isNew === false || i.refusedBy !== null)).toBe(true);
  });

  it("still refuses a site bar field that is not in the reader's chain, nav or header", () => {
    const dom = nested(``);
    dom.window.document.getElementById("topnav")!.insertAdjacentHTML("beforeend", `<input type="search" name="later">`);
    for (const el of dom.window.document.querySelectorAll("input")) (el as any).getBoundingClientRect = () => ({ left: 5, top: 5, width: 40, height: 20 });
    const result = dom.window.eval(NEW_INPUT_SCRIPT) as any;
    expect(result.none).toBe(true);
    expect(result.inputs.find((i: any) => i.name === "later")).toMatchObject({ inReader: false, refusedBy: "header#topnav" });
  });
});

describe("which of several new fields (probe run 2)", () => {
  it("prefers the one in the reader's own chain over an earlier new field elsewhere on the page", () => {
    const { dom, box } = (() => {
      const dom = new JSDOM(`<body><input type="text" name="stray" id="stray"><div id="BookReader"><div id="slot"></div></div></body>`, { runScripts: "outside-only", url: "https://archive.org/details/x" });
      return { dom, box: (el: Element) => ((el as any).getBoundingClientRect = () => ({ left: 5, top: 5, width: 20, height: 20 })) };
    })();
    dom.window.eval("window.__probeInputsBefore = new Set()");
    const document = dom.window.document;
    document.getElementById("slot")!.innerHTML = `<input type="search" name="query">`;
    for (const el of document.querySelectorAll("input")) box(el);
    expect((dom.window.eval(NEW_INPUT_SCRIPT) as any).structure).toMatchObject({ name: "query", inReader: true });
  });
});

describe("what the reader says of its own place (probe run 2)", () => {
  it("reads the address's page, BookReader's current index, the containers, and whether the tab is visible or focused", () => {
    const dom = new JSDOM(`<body><div class="BRpagecontainer" data-index="5"></div><div class="BRpagecontainer" data-index="6"></div></body>`, { runScripts: "outside-only", url: "https://archive.org/details/bwb_X/page/n7/mode/2up" });
    Object.defineProperty(dom.window.document, "visibilityState", { value: "hidden" });
    (dom.window as any).br = { currentIndex: () => 6 };
    expect(dom.window.eval(READER_STATE_SCRIPT)).toEqual({ visibility: "hidden", hasFocus: false, path: "n7", index: 6, containers: "5,6" });
    const bare = new JSDOM(`<body></body>`, { runScripts: "outside-only", url: "https://archive.org/details/x" });
    expect(bare.window.eval(READER_STATE_SCRIPT)).toMatchObject({ path: null, index: null, containers: "" });
  });

  it("the probe reads it for the turn, over several seconds, and never brings the tab to the front", () => {
    const source = readFileSync(new URL("../scripts/ia-probe.mjs", import.meta.url), "utf8");
    expect(source).toContain("READER_STATE_SCRIPT");
    expect(source).toMatch(/for \(let n = 0; n < 8; n \+= 1\)/);
    expect(source).toContain("tab: { visibility");
    expect(source).not.toMatch(/bringToFront|Target\.activateTarget|setFocusEmulationEnabled/);
  });
});
