/**
 * Card AB1b4: a click is made only where the control is. The live run of 23 December clicked "Flip right" at a point where `elementFromPoint` found nothing.
 * Pure checks, the page scripts against a small DOM, the loan step with a click that is refused, and the probe's source. Nothing reaches archive.org.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { borrowStep, type Control, type LoanDriver, type LoanRecord, returnStep, withLoan } from "../src/iarchive/loan.ts";
import { clickTargetScript, fieldStateScript, heldLeaves, leafTarget, NEXT_POINT_SCRIPT, reachVerdict, SEARCH_POINT_SCRIPT } from "../src/iarchive/probe.ts";

const VIEW = { width: 1000, height: 800 };
const inside = { tag: "span", insideControl: true, controlLabel: "Flip right", viewport: VIEW };

describe("reachVerdict", () => {
  it("is ok only for a point in the viewport, on an element inside the control with the expected label", () => {
    expect(reachVerdict(inside, { x: 500, y: 400 }, { label: "Flip right" })).toEqual({ ok: true });
    expect(reachVerdict({ ...inside, controlLabel: "flip right page" }, { x: 5, y: 5 }, { label: "Flip right" })).toEqual({ ok: true });
  });

  it("refuses a point outside the viewport, whatever else is said (the live run's flip)", () => {
    for (const point of [{ x: 1200, y: 400 }, { x: 1000, y: 400 }, { x: 500, y: 800 }, { x: -1, y: 5 }, { x: 5, y: -3 }]) {
      const verdict = reachVerdict(inside, point, { label: "Flip right" });
      expect(verdict.ok, JSON.stringify(point)).toBe(false);
      expect((verdict as { why: string }).why).toMatch(/outside the viewport \(1000 x 800\)/);
    }
  });

  it("refuses where no element is, where the element is not in a control, and where another control is", () => {
    expect(reachVerdict({ none: true, viewport: VIEW }, { x: 5, y: 5 }, { label: "Flip right" })).toMatchObject({ ok: false, why: "no element is at the point" });
    expect(reachVerdict({ tag: "div", insideControl: false, viewport: VIEW }, { x: 5, y: 5 }, { label: "Flip right" })).toMatchObject({ ok: false, why: expect.stringContaining("not inside a control") });
    expect(reachVerdict({ ...inside, controlLabel: "Return now" }, { x: 5, y: 5 }, { label: "Borrow for 1 hour" })).toMatchObject({ ok: false, why: expect.stringContaining("another one (return now)") });
    expect(reachVerdict({ ...inside, controlLabel: null }, { x: 5, y: 5 }, { label: "Flip right" })).toMatchObject({ ok: false });
    expect(reachVerdict({ ...inside, controlLabel: "x" }, { x: 5, y: 5 }, { label: "" })).toMatchObject({ ok: false });
  });

  it("refuses when the page said nothing, and for a field only an input at the point is the field", () => {
    expect(reachVerdict(null, { x: 5, y: 5 }, { label: "x" }).ok).toBe(false);
    expect(reachVerdict(undefined, { x: 5, y: 5 }, { field: true }).ok).toBe(false);
    expect(reachVerdict({ tag: "input", viewport: VIEW }, { x: 5, y: 5 }, { field: true })).toEqual({ ok: true });
    expect(reachVerdict({ tag: "div", viewport: VIEW }, { x: 5, y: 5 }, { field: true })).toMatchObject({ ok: false, why: expect.stringContaining("not the field") });
    expect(reachVerdict({ tag: "input", viewport: VIEW }, { x: 5000, y: 5 }, { field: true }).ok).toBe(false);
  });
});

describe("the leaf to open by its address", () => {
  it("is one at least four away from the current leaf, the farthest held one if there is one", () => {
    expect(leafTarget(7, [5, 6, 7, 8, 9, 10])).toEqual({ index: 11, within: false });
    expect(leafTarget(7, [3, 5, 6, 7, 8, 9, 10, 11, 12])).toEqual({ index: 12, within: true });
    expect(leafTarget(7, [3, 5, 6, 7, 8, 9, 10, 11])).toEqual({ index: 3, within: true }); // 3 and 11 are both four away: the lower
    expect(leafTarget(7, [5, 6, 7, 8, 9, 10, 11, 12, 13])).toEqual({ index: 13, within: true });
    expect(leafTarget(2, [])).toEqual({ index: 6, within: false });
    expect(leafTarget(10, [6, 14])).toEqual({ index: 6, within: true });
  });
  it("refuses an index that is not plain, and reads the containers' list", () => {
    for (const index of [-1, 1.5, "7", null, undefined, 99999, Number.NaN]) expect(leafTarget(index, [1, 2]), String(index)).toBeNull();
    expect(heldLeaves("5,6, 7,x,-1,8.5")).toEqual([5, 6, 7]);
    expect(heldLeaves(null)).toEqual([]);
  });
});

function reader(boxes: Record<string, { left: number; top: number; width: number; height: number }>, html: string) {
  const dom = new JSDOM(`<!DOCTYPE html><body><div id="BookReader">${html}</div></body>`, { runScripts: "outside-only", url: "https://archive.org/details/bwb_X" });
  const view = { w: 1000, h: 800 };
  Object.defineProperty(dom.window, "innerWidth", { value: view.w, configurable: true });
  Object.defineProperty(dom.window, "innerHeight", { value: view.h, configurable: true });
  const scrolled: string[] = [];
  for (const [id, box] of Object.entries(boxes)) {
    const el = dom.window.document.getElementById(id) as any;
    let at = { ...box };
    el.getBoundingClientRect = () => ({ ...at });
    el.scrollIntoView = () => {
      scrolled.push(id);
      at = { left: 400, top: 300, width: box.width, height: box.height };
    };
  }
  return { dom, scrolled };
}

describe("the next-page and search points", () => {
  it("picks the flip control that is showing when there are two, and scrolls nothing", () => {
    const { dom, scrolled } = reader({ off: { left: 2000, top: 300, width: 40, height: 40 }, on: { left: 900, top: 300, width: 40, height: 40 } }, `<button id="off" aria-label="Flip right">x</button><button id="on" aria-label="Flip right">x</button>`);
    expect(dom.window.eval(NEXT_POINT_SCRIPT)).toMatchObject({ label: "Flip right", x: 920, y: 320, matching: 2, scrolled: false, viewport: { width: 1000, height: 800 } });
    expect(scrolled).toEqual([]);
  });

  it("brings a flip control into view when none shows, and says it did, with its rectangle and the viewport", () => {
    const { dom, scrolled } = reader({ off: { left: 2000, top: 300, width: 40, height: 40 } }, `<button id="off" aria-label="Flip right">x</button>`);
    const point = dom.window.eval(NEXT_POINT_SCRIPT);
    expect(scrolled).toEqual(["off"]);
    expect(point).toMatchObject({ label: "Flip right", x: 420, y: 320, scrolled: true, matching: 1, rect: { left: 400, top: 300, width: 40, height: 40 }, viewport: { width: 1000, height: 800 } });
  });

  it("brings the reader's search control into view too", () => {
    const { dom, scrolled } = reader({ s: { left: 0, top: 3000, width: 40, height: 40 } }, `<button id="s" aria-label="Search inside">x</button>`);
    expect(dom.window.eval(SEARCH_POINT_SCRIPT)).toMatchObject({ kind: "control", label: "Search inside", scrolled: true, x: 420, y: 320 });
    expect(scrolled).toEqual(["s"]);
  });

  it("reports the viewport with what is under a point, and none where nothing is", () => {
    const { dom } = reader({}, ``);
    (dom.window.document as any).elementFromPoint = () => null;
    expect(dom.window.eval(clickTargetScript(5000, 5))).toEqual({ none: true, viewport: { width: 1000, height: 800 } });
  });
});

describe("the field the probe typed into", () => {
  it("says where the keystrokes went and what the field holds, never its text", () => {
    const dom = new JSDOM(`<!DOCTYPE html><body><form><input id="q" type="search" name="query"></form><div id="d" tabindex="0"></div></body>`, { runScripts: "outside-only" });
    const document = dom.window.document;
    const q = document.getElementById("q") as HTMLInputElement;
    q.focus();
    expect(dom.window.eval(fieldStateScript("chapter"))).toMatchObject({ tag: "input", type: "search", name: "query", valueLength: 0, valueIsPhrase: false, inForm: true });
    q.value = "chapter";
    const typed = dom.window.eval(fieldStateScript("chapter"));
    expect(typed).toMatchObject({ valueLength: 7, valueIsPhrase: true });
    expect(JSON.stringify(typed)).not.toContain("chapter");
    (document.getElementById("d") as HTMLElement).focus();
    expect(dom.window.eval(fieldStateScript("chapter"))).toMatchObject({ tag: "div", valueLength: null, valueIsPhrase: null });
  });
  it("embeds the phrase as data, so a quote in it cannot end the string", () => {
    const dom = new JSDOM(`<!DOCTYPE html><body><input id="q"></body>`, { runScripts: "outside-only" });
    (dom.window.document.getElementById("q") as HTMLInputElement).focus();
    expect(() => dom.window.eval(fieldStateScript('a"b\'c`d'))).not.toThrow();
  });
});

const control = (label: string, where: Control["where"] = "actions"): Control => ({ label, where, x: 11, y: 20, disabled: false });

function driverWith(states: Record<string, Control[]>, refuse: (label: string) => boolean) {
  const clicks: string[] = [];
  const asked: string[] = [];
  const warnings: string[] = [];
  const driver: LoanDriver = {
    item: "bwb_ITEM",
    controls: async () => states["idle"]!,
    click: async (point) => {
      asked.push(point.label);
      if (refuse(point.label)) return false;
      clicks.push(point.label);
    },
    sleep: async () => {},
    mayGo: () => true,
    timer: async () => [],
    reload: async () => {},
    warn: (m) => warnings.push(m),
  };
  return { driver, clicks, asked, warnings };
}
const fresh = (): LoanRecord => ({ outcome: "not_borrowed", seen: [], refused: [], groupOpened: false, clicked: [], mayHaveLoan: false, returned: { needed: false } });

describe("the loan step and a control that cannot be reached", () => {
  it("a borrow control that is not reachable is not clicked, no loan is claimed, and nothing is returned", async () => {
    const sim = driverWith({ idle: [control("Borrow for 1 hour")] }, () => true);
    const record = fresh();
    await borrowStep(sim.driver, record);
    expect(record).toMatchObject({ outcome: "not_reachable", mayHaveLoan: false, clicked: [] });
    expect(sim.asked).toEqual(["Borrow for 1 hour"]);
    const whole = await withLoan(sim.driver, async () => { throw new Error("body must not run"); });
    expect(whole).toMatchObject({ outcome: "not_reachable", returned: { needed: false } });
    expect(sim.clicks).toEqual([]);
  });

  it("asks with the control's own label, so the probe can check it is that control under the point", async () => {
    const sim = driverWith({ idle: [control("Borrow for 1 hour")] }, () => false);
    await borrowStep(sim.driver, fresh());
    expect(sim.asked).toEqual(["Borrow for 1 hour"]);
  });

  it("a return control that is not reachable is said loudly, never confirmed", async () => {
    const sim = driverWith({ idle: [control("Return now")] }, () => true);
    const record: LoanRecord = { ...fresh(), mayHaveLoan: true };
    await returnStep(sim.driver, record);
    expect(record.returned).toMatchObject({ needed: true, confirmed: false, clicked: [] });
    expect(record.returned.loud).toMatch(/LOAN NOT CONFIRMED RETURNED: bwb_ITEM .*not reachable to press/);
    expect(sim.warnings.length).toBe(1);
  });
});

describe("the probe's source", () => {
  const script = readFileSync(new URL("../scripts/ia-probe.mjs", import.meta.url), "utf8");
  it("clicks only after a reach check: every click is made inside a branch that checked its point first", () => {
    expect(script.match(/await click\(/g)).toHaveLength(4);
    expect(script.match(/await reachCheck\(/g)!.length).toBeGreaterThanOrEqual(4);
    expect(script).toContain("reachVerdict(at, point, expected)");
    // The loan driver's click is the wrapper, and says `false` for a click it did not make.
    expect(script).toMatch(/click: async \(point\) => \{[\s\S]*?reachCheck\(point, \{ label: point\.label, exact: true \}\)[\s\S]*?return false;[\s\S]*?await click\(point\);\s*return true;/);
  });
  it("clicks the search control and the loan step's controls only when their reach check passed, and says so when it did not", () => {
    expect(script).toMatch(/if \(!reach\.verdict\.ok\) \{\s*step\.notReachable = reach\.verdict\.why;[\s\S]*?\} else \{\s*await click\(point\);\s*step\.clickedControl/);
    // Card AB1d: the loan step's click also needs equal labels, and a label the loan step may click.
    expect(script).toMatch(/if \(!allowed\) \{\s*unreachable\.push\(\{ step: "loan"[\s\S]*?return false;\s*\}\s*await click\(point\);/);
    expect(script).toMatch(/if \(fieldReach && !fieldReach\.verdict\.ok\) \{[\s\S]*?\} else if \(point\?\.kind === "input"\) \{[\s\S]*?await click\(point\);/);
  });
  it("does not press a key in place of a flip it could not reach, records the refusal, and lists every refused click", () => {
    expect(script).toContain("notReachable: reach.verdict.why");
    expect(script).toContain("record.notReachable = unreachable");
    expect(script).toMatch(/if \(reach\.verdict\.ok\) \{\s*await click\(next\);/);
  });
  it("records, for a search with no call, the field's state after the click, after typing and after the wait, how it was submitted and the requests seen", () => {
    for (const key of ["afterFieldClick", "afterTyping", "afterWait", "submitted", "requestsInWait", "waitedMs"]) expect(script).toContain(`step.${key}`);
  });
  it("sends no user agent, viewport or emulation override", () => {
    expect(script).not.toMatch(/setUserAgentOverride|setDeviceMetricsOverride|Emulation\./);
  });
});
