/**
 * Card AB1b2: the loan step of the probe (`scripts/ia-probe.mjs --loan`). A page is simulated as a small state machine of lending controls; the real
 * `withLoan` runs against it and every click is recorded. Nothing here reaches archive.org.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { borrowStep, type Control, LOAN_CONTROLS_SCRIPT, LOAN_TIMER_SCRIPT, type LoanDriver, loanVerdict, pageCounts, pickBorrow, returnOnly, returnStep, safeToReturn, scrubRecord, timerSeconds, withLoan, type LoanRecord } from "../src/iarchive/loan.ts";
import { clickTargetScript, leafUrl, SEARCH_PANEL_STATE_SCRIPT } from "../src/iarchive/probe.ts";

let n = 0;
const c = (label: string, where: Control["where"] = "actions"): Control => ({ label, where, x: 10 + ++n, y: 20, disabled: false });

/**
 * A page as a small state machine. `truth` is the loan's real state; `shown` is what the page presents. A click moves the truth; the page shows the new
 * truth at once only when `live` is set, else only after a reload: the real page of 23 December still said "Borrow" four seconds after a loan was taken.
 * `showAfter` makes a click show a state that is not the truth (a page that says "returned" while it is not).
 */
interface Scenario {
  states: Record<string, Control[]>;
  moves: Record<string, Record<string, string>>;
  start?: string;
  live?: boolean;
  showAfter?: Record<string, string>;
}

const TIMER = [{ tag: "button", id: "timer-counter", class: "hide", text: "0:59 - 3518 0:59 minutes left" }];

function simulate(scenario: Scenario, extra: Partial<LoanDriver> = {}) {
  let truth = scenario.start ?? "idle";
  let shown = truth;
  const clicks: string[] = [];
  const warnings: string[] = [];
  const counts = { reloads: 0 };
  const driver: LoanDriver = {
    item: "bwb_ITEM",
    controls: async () => scenario.states[shown]!,
    click: async (point) => {
      const control = scenario.states[shown]!.find((x) => x.x === point.x && x.y === point.y);
      if (!control) throw new Error("clicked where nothing is");
      clicks.push(control.label);
      truth = scenario.moves[truth]?.[control.label] ?? truth;
      if (scenario.showAfter?.[control.label]) shown = scenario.showAfter[control.label]!;
      else if (scenario.live) shown = truth;
    },
    sleep: async () => {},
    mayGo: () => true,
    timer: async () => TIMER,
    reload: async () => {
      counts.reloads += 1;
      shown = truth;
    },
    warn: (message) => warnings.push(message),
    ...extra,
  };
  return { driver, clicks, warnings, counts, truth: () => truth };
}

const lent = (live = false): Scenario => ({
  states: {
    idle: [c("Borrow for 1 hour"), c("Borrow for 14 days"), c("Download"), c("Join Waitlist"), c("My Loans", "other")],
    loaned: [c("Return now"), c("My Loans", "other")],
  },
  moves: { idle: { "Borrow for 1 hour": "loaned" }, loaned: { "Return now": "idle" } },
  live,
});

describe("what may be clicked to borrow", () => {
  it.each([
    ["Borrow for 1 hour", "choice"],
    ["Borrow 1 hour", "choice"],
    ["1 hour", "choice"],
    ["Borrow", "opener"],
    ["Borrow this book", "opener"],
    ["Borrow for 14 days", null],
    ["Borrow for 2 weeks", null],
    ["Borrow for 14 days (Adobe app)", null],
    ["Download", null],
    ["Download the LCP file", null],
    ["PDF", null],
    ["EPUB", null],
    ["Join Waitlist", null],
    ["Renew", null],
    ["Return now", null],
    ["Read now", null],
    ["Log in", null],
    ["", null],
    ["Browse", null],
  ])("%s -> %s", (label, allow) => {
    expect(loanVerdict(label).allow).toBe(allow);
  });

  it("names why each refused label was refused", () => {
    expect(loanVerdict("Borrow for 14 days").why).toBe("14-day");
    expect(loanVerdict("Download LCP").why).toBe("download");
    expect(loanVerdict("Join Waitlist").why).toBe("waitlist");
  });

  it("picks the 1-hour choice before a bare Borrow, opens the group once, and clicks only in the actions, only what is showing and enabled", () => {
    const oneHour = c("Borrow for 1 hour");
    const opener = c("Borrow");
    expect(pickBorrow([opener, oneHour], false)).toMatchObject({ action: "click", kind: "choice", control: oneHour });
    expect(pickBorrow([opener], false)).toMatchObject({ kind: "opener", control: opener });
    expect(pickBorrow([opener], true)).toEqual({ action: "none" });
    expect(pickBorrow([c("Borrow for 1 hour", "reader"), c("Borrow for 1 hour", "other")], false)).toEqual({ action: "none" });
    expect(pickBorrow([{ ...oneHour, x: null, y: null }], false)).toEqual({ action: "none" });
    expect(pickBorrow([{ ...oneHour, disabled: true }], false)).toEqual({ action: "none" });
  });

  it("returns only on 'Return', 'Return now' and the like, never 'Return to search results'", () => {
    for (const label of ["Return", "Return now", "Return book", "return this book", "Return now."]) expect(safeToReturn(label), label).toBe(true);
    for (const label of ["Return to search results", "Return to top", "Returns", "Return and renew", "Renew", "Borrow", "", "Return now and borrow again"]) expect(safeToReturn(label), label).toBe(false);
  });
});

describe("the loan, borrowed and returned", () => {
  it("borrows by the 1-hour control, returns by the return control, confirms after a reload, and clicks nothing else", async () => {
    for (const live of [true, false]) {
      const sim = simulate(lent(live));
      let ran = 0;
      const record = await withLoan(sim.driver, async () => {
        ran += 1;
      });
      expect(sim.clicks, `live ${live}`).toEqual(["Borrow for 1 hour", "Return now"]);
      expect(ran).toBe(1);
      expect(record, `live ${live}`).toMatchObject({ outcome: "borrowed", mayHaveLoan: true, timerSeconds: 3518, returned: { needed: true, confirmed: true } });
      expect(record.returned.how).toContain("after a reload");
      expect(sim.truth()).toBe("idle");
      expect(sim.warnings).toEqual([]);
    }
    const sim = simulate(lent());
    const record = await withLoan(sim.driver, async () => {});
    expect(record.refused.map((r) => [r.label, r.why])).toEqual([["Borrow for 14 days", "14-day"], ["Download", "download"], ["Join Waitlist", "waitlist"]]);
    expect(record.timer).toEqual(TIMER);
  });

  it("run 5 of 23 December: a bare Borrow that takes the loan at once, while the page keeps saying Borrow until a reload, is a loan, and is returned", async () => {
    const sim = simulate({ states: { idle: [c("Borrow")], loaned: [c("Return now")] }, moves: { idle: { Borrow: "loaned" }, loaned: { "Return now": "idle" } } });
    const record = await withLoan(sim.driver, async () => {});
    expect(sim.clicks).toEqual(["Borrow", "Return now"]);
    expect(record).toMatchObject({ outcome: "borrowed", mayHaveLoan: true, reloadedToLook: true, returned: { confirmed: true } });
    expect(sim.truth()).toBe("idle");
  });

  it("opens the Borrow group, then clicks the 1-hour choice in it", async () => {
    const sim = simulate({
      states: { idle: [c("Borrow")], group: [c("Borrow for 14 days"), c("Borrow for 1 hour"), c("Download LCP")], loaned: [c("Return now")] },
      moves: { idle: { Borrow: "group" }, group: { "Borrow for 1 hour": "loaned" }, loaned: { "Return now": "idle" } },
      live: true,
    });
    const record = await withLoan(sim.driver, async () => {});
    expect(sim.clicks).toEqual(["Borrow", "Borrow for 1 hour", "Return now"]);
    expect(record).toMatchObject({ outcome: "borrowed", groupOpened: true, returned: { confirmed: true } });
    expect(record.seen.map((x) => x.label)).toEqual(["Borrow for 14 days", "Borrow for 1 hour", "Download LCP"]);
  });

  it("ends without borrowing, with the labels seen, when there is no 1-hour control: no click at all, and nothing to return", async () => {
    const sim = simulate({ states: { idle: [c("Borrow for 14 days"), c("Download LCP"), c("Join Waitlist"), c("Download PDF"), c("Download EPUB")] }, moves: {} });
    let ran = false;
    const record = await withLoan(sim.driver, async () => {
      ran = true;
    });
    expect(sim.clicks).toEqual([]);
    expect(ran).toBe(false);
    expect(record).toMatchObject({ outcome: "not_borrowed", mayHaveLoan: false, returned: { needed: false } });
    expect(record.seen).toHaveLength(5);
    expect(record.refused).toHaveLength(5);
    expect(sim.counts.reloads).toBe(0);
  });

  it("opens the group, finds no 1-hour choice in it, and returns nothing it did not take: the only click is the group's", async () => {
    const sim = simulate({ states: { idle: [c("Borrow")], group: [c("Borrow for 14 days")] }, moves: { idle: { Borrow: "group" } }, live: true });
    const record = await withLoan(sim.driver, async () => {});
    expect(sim.clicks).toEqual(["Borrow"]);
    expect(record).toMatchObject({ outcome: "not_borrowed", returned: { needed: true, confirmed: true } });
  });

  it("does not borrow and does not return a loan that was already open", async () => {
    const sim = simulate({ states: { idle: [c("Return now"), c("Borrow for 1 hour")] }, moves: {} });
    const record = await withLoan(sim.driver, async () => {});
    expect(sim.clicks).toEqual([]);
    expect(record).toMatchObject({ outcome: "already_loaned", mayHaveLoan: false, returned: { needed: false } });
  });

  it("does not start when the budget says stop, and clicks nothing", async () => {
    const sim = simulate(lent(), { mayGo: () => false });
    const record = await withLoan(sim.driver, async () => {});
    expect(sim.clicks).toEqual([]);
    expect(record.outcome).toBe("skipped");
  });
});

describe("the timer gate: a loan that is not the hour we asked for is returned at once", () => {
  it("does no measuring, and returns, when the timer cannot be read or reads over an hour", async () => {
    for (const timer of [[], [{ tag: "div", id: "", class: "", text: "" }], [{ tag: "button", id: "t", class: "", text: "1:59 - 7190 1:59 minutes left" }], null]) {
      const sim = simulate(lent(), { timer: async () => timer });
      let ran = false;
      const record = await withLoan(sim.driver, async () => {
        ran = true;
      });
      expect(ran, JSON.stringify(timer)).toBe(false);
      expect(record.timerGate, JSON.stringify(timer)).toBeTruthy();
      expect(sim.clicks).toEqual(["Borrow for 1 hour", "Return now"]);
      expect(record.returned.confirmed).toBe(true);
    }
  });

  it("measures when the timer reads an hour or less", async () => {
    const sim = simulate(lent());
    let ran = false;
    await withLoan(sim.driver, async () => {
      ran = true;
    });
    expect(ran).toBe(true);
  });

  it("reads the live page's timer text, and an hours-and-minutes one, and nothing else", () => {
    expect(timerSeconds(TIMER)).toBe(3518);
    expect(timerSeconds([{ text: "" }, { text: "0:59 minutes left" }])).toBe(59 * 60);
    expect(timerSeconds([{ text: "1:00 minutes left" }])).toBe(3600);
    expect(timerSeconds([{ text: "garbage" }])).toBeNull();
    expect(timerSeconds([])).toBeNull();
    expect(timerSeconds(null)).toBeNull();
    expect(timerSeconds({ unread: "x" })).toBeNull();
  });
});

describe("the return, on every exit, and never confirmed without a reload", () => {
  it("returns after a body that throws", async () => {
    const sim = simulate(lent());
    const record = await withLoan(sim.driver, async () => {
      throw new Error("the page fell over");
    });
    expect(sim.clicks).toEqual(["Borrow for 1 hour", "Return now"]);
    expect(record.error).toBe("the page fell over");
    expect(record.returned).toMatchObject({ confirmed: true });
    expect(sim.truth()).toBe("idle");
  });

  it("returns when the budget stops after the borrow (the body ends itself on mayGo) and when a 429 does", async () => {
    for (const why of ["stop", "429"]) {
      let ended = false;
      const sim = simulate(lent(), { mayGo: () => !ended });
      const record = await withLoan(sim.driver, async () => {
        ended = true; // what the script's own `ended` does for a stop or a page-made 429
        if (!sim.driver.mayGo("search")) return;
        throw new Error(`${why}: not reached`);
      });
      expect(sim.clicks, why).toEqual(["Borrow for 1 hour", "Return now"]);
      expect(record.returned, why).toMatchObject({ confirmed: true });
    }
  });

  it("returns when a step after the borrow click throws (the settle, the read of the controls)", async () => {
    let sleeps = 0;
    const sim = simulate(lent(), {
      sleep: async () => {
        sleeps += 1;
        if (sleeps === 1) throw new Error("the connection dropped");
      },
    });
    const record = await withLoan(sim.driver, async () => {});
    expect(sim.clicks).toEqual(["Borrow for 1 hour", "Return now"]);
    expect(record.error).toBe("the connection dropped");
    expect(record.returned).toMatchObject({ needed: true, confirmed: true });
  });

  it("does not take a label that shows before a reload for proof: a page that says Borrow while the loan is still open ends loud, after three rounds", async () => {
    const sim = simulate({
      states: { idle: [c("Borrow for 1 hour")], loaned: [c("Return now")], looksReturned: [c("Borrow for 1 hour")] },
      moves: { idle: { "Borrow for 1 hour": "loaned" } },
      showAfter: { "Return now": "looksReturned" },
    });
    const record = await withLoan(sim.driver, async () => {});
    expect(sim.truth()).toBe("loaned");
    expect(sim.clicks).toEqual(["Borrow for 1 hour", "Return now", "Return now", "Return now"]);
    expect(record.returned.confirmed).toBe(false);
    expect(record.returned.loud).toContain("LOAN NOT CONFIRMED RETURNED: bwb_ITEM");
    expect(record.returned.loud).toContain("by hand");
    expect(sim.warnings).toEqual([record.returned.loud]);
  });

  it("finds a loan the page had not shown, after a reload, in a later round, and returns it", async () => {
    // Bare Borrow whose loan does not show until a reload; the borrow step's own reload finds it; the return then needs a round to press and a reload to see.
    const sim = simulate({ states: { idle: [c("Borrow")], loaned: [c("Return now")] }, moves: { idle: { Borrow: "loaned" }, loaned: { "Return now": "idle" } } });
    const record = await withLoan(sim.driver, async () => {});
    expect(record.returned).toMatchObject({ confirmed: true, clicked: ["Return now"] });
    expect(sim.counts.reloads).toBeGreaterThanOrEqual(2);
  });

  it("says so loudly when there is no return control it may click (only 'Return to search results'), after rounds of reloads", async () => {
    const sim = simulate({ states: { idle: [c("Borrow for 1 hour")], odd: [c("Return to search results"), c("Done")] }, moves: { idle: { "Borrow for 1 hour": "odd" } } });
    const record: LoanRecord = { outcome: "not_borrowed", seen: [], refused: [], groupOpened: false, clicked: [], mayHaveLoan: true, returned: { needed: false } };
    await borrowStep(sim.driver, record);
    await returnStep(sim.driver, record);
    expect(sim.clicks).toEqual(["Borrow for 1 hour"]);
    expect(record.returned.confirmed).toBe(false);
    expect(sim.warnings[0]).toContain("bwb_ITEM");
  });

  it("says so loudly when the return step itself throws", async () => {
    const sim = simulate(lent());
    let reads = 0;
    const driver: LoanDriver = {
      ...sim.driver,
      controls: async () => {
        reads += 1;
        if (reads > 8) throw new Error("the tab is gone");
        return sim.driver.controls();
      },
    };
    const record = await withLoan(driver, async () => {});
    expect(record.returned.confirmed).toBe(false);
    expect(sim.warnings.join(" ")).toContain("the tab is gone");
  });
});

describe("--return-only", () => {
  it("returns an open loan by the return control and confirms it after a reload, and clicks no borrow control", async () => {
    const sim = simulate({ ...lent(), start: "loaned" });
    const record = await returnOnly(sim.driver);
    expect(sim.clicks).toEqual(["Return now"]);
    expect(record).toMatchObject({ outcome: "return_only", returned: { needed: true, confirmed: true } });
    expect(sim.truth()).toBe("idle");
  });

  it("with no loan open clicks nothing, borrow controls showing or not, and says so after a reload", async () => {
    const sim = simulate(lent());
    const record = await returnOnly(sim.driver);
    expect(sim.clicks).toEqual([]);
    expect(record.returned).toMatchObject({ confirmed: true, clicked: [] });
    expect(record.returned.how).toContain("no return control was showing");
    expect(sim.counts.reloads).toBeGreaterThanOrEqual(1);
  });

  it("says so loudly when the loan stays open", async () => {
    const sim = simulate({ states: { loaned: [c("Return now")] }, moves: {}, start: "loaned" });
    const record = await returnOnly(sim.driver);
    expect(record.returned.confirmed).toBe(false);
    expect(sim.warnings).toHaveLength(1);
  });
});

describe("what is under a click, the search panel's state, and the next leaf's address", () => {
  it("names the element at a point, whether it is inside a control, and that control's label and rectangle", () => {
    const dom = new JSDOM(`<!DOCTYPE html><body><button id="flip" aria-label="Flip right"><span class="icon">&gt;</span></button><div id="page">x</div></body>`, { runScripts: "outside-only", url: "https://archive.org/details/bwb_X" });
    const document = dom.window.document;
    (document.getElementById("flip") as any).getBoundingClientRect = () => ({ left: 100, top: 50, width: 30, height: 20 });
    (document as any).elementFromPoint = (x: number) => (x === 110 ? document.querySelector(".icon") : document.getElementById("page"));
    expect(dom.window.eval(clickTargetScript(110, 60))).toMatchObject({ tag: "span", class: "icon", insideControl: true, controlLabel: "Flip right", controlRect: { left: 100, top: 50, width: 30, height: 20 } });
    expect(dom.window.eval(clickTargetScript(500, 60))).toMatchObject({ tag: "div", id: "page", insideControl: false, controlLabel: null, controlRect: null });
  });

  it("goes down through a shadow root to the element under the point", () => {
    const dom = new JSDOM(`<!DOCTYPE html><body><my-host id="host"></my-host></body>`, { runScripts: "outside-only", url: "https://archive.org/details/bwb_X" });
    const document = dom.window.document;
    const host = document.getElementById("host")!;
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `<button title="Search inside"><i class="glyph"></i></button>`;
    (root.querySelector("button") as any).getBoundingClientRect = () => ({ left: 1, top: 2, width: 3, height: 4 });
    (document as any).elementFromPoint = () => host;
    (root as any).elementFromPoint = () => root.querySelector(".glyph");
    expect(dom.window.eval(clickTargetScript(5, 5))).toMatchObject({ tag: "i", insideControl: true, controlLabel: "Search inside" });
  });

  it("says whether the search panel is already open, before a click that might only shut it", () => {
    const closed = new JSDOM(`<!DOCTYPE html><body><button aria-label="Search inside" aria-expanded="false">Search inside</button></body>`, { runScripts: "outside-only" });
    (closed.window.document.querySelector("button") as any).getBoundingClientRect = () => ({ left: 0, top: 0, width: 10, height: 10 });
    expect(closed.window.eval(SEARCH_PANEL_STATE_SCRIPT)).toMatchObject({ resultsHost: 0, openContent: 0, queryField: 0, controls: [{ label: "Search inside", ariaExpanded: "false", shown: true }] });
    const open = new JSDOM(`<!DOCTYPE html><body><ia-book-search-results id="r"></ia-book-search-results></body>`, { runScripts: "outside-only" });
    const root = open.window.document.getElementById("r")!.attachShadow({ mode: "open" });
    root.innerHTML = `<div class="content open"><input type="search" name="query"></div>`;
    for (const el of root.querySelectorAll("div,input")) (el as any).getBoundingClientRect = () => ({ left: 0, top: 0, width: 10, height: 10 });
    expect(open.window.eval(SEARCH_PANEL_STATE_SCRIPT)).toMatchObject({ resultsHost: 1, openContent: 1, queryField: 1 });
  });

  it("builds the next leaf's address from the item and the reader's own index, and refuses anything that is not plain", () => {
    expect(leafUrl("bwb_S0-AWP-108", 7)).toBe("https://archive.org/details/bwb_S0-AWP-108/page/n8/mode/2up");
    expect(leafUrl("x", 0)).toBe("https://archive.org/details/x/page/n1/mode/2up");
    for (const index of [-1, 1.5, "7", null, undefined, 20000, Number.NaN]) expect(leafUrl("x", index), String(index)).toBeNull();
    for (const item of ["", "a/b", "a b", "../x", "x?y=1", "-x", "x".repeat(101)]) expect(leafUrl(item, 3), item).toBeNull();
  });
});

describe("what the probe reads of the page while borrowed", () => {
  function page() {
    const dom = new JSDOM(`<!DOCTYPE html><body><header id="topnav"><a href="/x">Return to results</a></header>
      <ia-book-actions id="actions"></ia-book-actions><div id="BookReader"><button title="Return to the start">Return to the start</button></div></body>`, { runScripts: "outside-only", url: "https://archive.org/details/bwb_X" });
    const document = dom.window.document;
    const shadow = document.getElementById("actions")!.attachShadow({ mode: "open" });
    shadow.innerHTML = `<section><button>Borrow for 1 hour</button><button>Borrow for 14 days</button><button>Return now</button><button>Share</button><div class="loan-timer" id="t">59:58 left for someone@example.com</div><span class="x">hidden</span></section>`;
    for (const el of dom.window.document.querySelectorAll("button,a")) (el as any).getBoundingClientRect = () => ({ left: 5, top: 5, width: 30, height: 10 });
    for (const el of shadow.querySelectorAll("button")) (el as any).getBoundingClientRect = () => ({ left: 5, top: 5, width: 30, height: 10 });
    (shadow.querySelectorAll("button")[1] as any).getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0 });
    return dom;
  }

  it("lists the lending controls by where they sit, and the ones not showing have no point", () => {
    const controls = page().window.eval(LOAN_CONTROLS_SCRIPT) as Control[];
    const by = (label: string) => controls.find((x) => x.label === label)!;
    expect(by("Borrow for 1 hour")).toMatchObject({ where: "actions", disabled: false, x: 20, y: 10 });
    expect(by("Borrow for 14 days")).toMatchObject({ where: "actions", x: null, y: null });
    expect(by("Return now").where).toBe("actions");
    expect(by("Return to results").where).toBe("other");
    expect(by("Return to the start").where).toBe("reader");
    expect(controls.find((x) => x.label === "Share")).toBeUndefined();
  });

  it("clicks only what the allow-lists let through, from that fixture", () => {
    const controls = page().window.eval(LOAN_CONTROLS_SCRIPT) as Control[];
    expect(pickBorrow(controls, false)).toMatchObject({ action: "click", kind: "choice", control: { label: "Borrow for 1 hour" } });
  });

  it("reads the loan timer's structure, 40 characters at most, scrubbed once the record is kept", () => {
    const timer = page().window.eval(LOAN_TIMER_SCRIPT) as Array<Record<string, string>>;
    expect(timer).toHaveLength(1);
    expect(timer[0]).toMatchObject({ tag: "div", id: "t", class: "loan-timer" });
    expect(timer[0]!["text"]!.length).toBeLessThanOrEqual(40);
    expect(JSON.stringify(scrubRecord({ timer }))).not.toContain("someone@example.com");
  });

  it("keeps word counts of the pages, never their text", () => {
    const counts = pageCounts([
      { index: "7", pageNum: "n7", paragraphs: [["secret words here"]] },
      { index: "6", pageNum: "n6", paragraphs: [[]] },
    ]);
    expect(counts).toEqual([{ leaf: 6, words: 0 }, { leaf: 7, words: 3 }]);
    expect(JSON.stringify(counts)).not.toContain("secret");
    expect(pageCounts(null)).toEqual([]);
  });
});

describe("how the script uses it", () => {
  const script = readFileSync(new URL("../scripts/ia-probe.mjs", import.meta.url), "utf8");
  const loan = readFileSync(new URL("../src/iarchive/loan.ts", import.meta.url), "utf8");

  it("takes a loan only with --loan, never by default, and only with a phrase to search (it implies the turn)", () => {
    expect(script).toContain("let loan = false;");
    expect(script).toContain('arg === "--loan"');
    expect(script).toMatch(/\(loan && phrase === null\)/);
    expect(script).toContain("if (loan) turn = true;");
    expect(script.match(/withLoan\(/g)).toHaveLength(1);
    expect(script).toMatch(/\} else \{\s*record\.loan = scrubRecord\(await withLoan\(loanDriver, middle/);
  });

  it("starts no loan unless the profile shows him signed in and the run has not ended", () => {
    expect(script).toMatch(/else if \(ended \|\| record\.signedIn !== true\) \{\s*record\.loan = \{ outcome: "not_attempted"/);
  });

  it("clicks to borrow and to return in exactly two places in the loan module, each after its own check, and never foregrounds the tab", () => {
    expect(loan.match(/driver\.click\(/g)).toHaveLength(2);
    expect(loan).toMatch(/pickBorrow\([\s\S]*?driver\.click\(\{ x: pick\.control\.x/);
    expect(loan).toMatch(/returnControl\(before\);[\s\S]*?driver\.click\(\{ x: control\.x/);
    for (const text of [script, loan]) expect(text).not.toMatch(/bringToFront|activateTarget|setFocusEmulationEnabled/);
  });

  it("--return-only borrows nothing: it excludes --loan, --search and --turn, and calls only returnOnly", () => {
    expect(script).toContain('arg === "--return-only"');
    expect(script).toMatch(/\(returnOnlyMode && \(loan \|\| phrase !== null \|\| turn\)\)/);
    expect(script.match(/returnOnly\(/g)).toHaveLength(1);
    expect(script).toMatch(/if \(returnOnlyMode\) \{[\s\S]*?returnOnly\(loanDriver\)[\s\S]*?\} else if \(!loan\)/);
  });

  it("opens one leaf by its own address only with --turn, through leafUrl, and records what is under each click", () => {
    expect(script).toMatch(/const leafStep = async \(\) => \{\s*if \(!turn\) return;/);
    expect(script).toContain("leafUrl(item, chosen.index - 1)");
    expect(script).toContain("clickTargetScript(point.x, point.y)");
    expect(script).toContain("SEARCH_PANEL_STATE_SCRIPT");
  });

  it("says so on an interrupt while a loan may be open", () => {
    expect(script).toContain("INTERRUPTED");
    expect(script).toContain("may be open and was not returned");
  });
});
