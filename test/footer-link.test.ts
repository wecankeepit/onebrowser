/** The start page's foot (`footer_link` in the settings) and its question marks (src/ui/explain.js). */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { withFooterLink } from "../src/api/footer-link.ts";
import { parseConfig } from "../src/config/load.ts";
import { configYaml } from "./helpers.ts";

const HTML = readFileSync("src/ui/index.html", "utf8");
const LINK = { text: "made@example", url: "https://example.org/" };

describe("the link at the foot", () => {
  it("is there only where the settings have one, opens a new tab and doesn't say where it came from", () => {
    expect(parseConfig(configYaml()).footer_link).toBeNull();
    expect(withFooterLink(HTML, null)).toBe(HTML);
    expect(HTML).not.toContain("footer-link");
    const link = parseConfig(configYaml((doc: any) => (doc.footer_link = LINK))).footer_link;
    const a = new JSDOM(withFooterLink(HTML, link)).window.document.querySelector("footer > a#footer-link")!;
    expect(a.textContent).toBe(LINK.text);
    expect(a.getAttribute("href")).toBe(LINK.url);
    expect(a.getAttribute("target")).toBe("_blank");
    expect(a.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("puts its words in as text, and takes no address but https", () => {
    const text = '<img src=x onerror="a()">$&';
    const doc = new JSDOM(withFooterLink(HTML, { text, url: 'https://example.org/?a="><b>' })).window.document;
    expect(doc.querySelector("#footer-link")!.textContent).toBe(text);
    expect(doc.querySelector("footer img, footer b")).toBeNull();
    for (const url of ["javascript:alert(1)", "http://example.org/", "example.org"]) expect(() => parseConfig(configYaml((doc: any) => (doc.footer_link = { ...LINK, url }))), url).toThrow();
    expect(() => parseConfig(configYaml((doc: any) => (doc.footer_link = { ...LINK, more: 1 })))).toThrow();
  });
});

describe("the question marks", () => {
  const page = () => {
    const dom = new JSDOM(HTML, { runScripts: "outside-only" });
    dom.window.eval(readFileSync("src/ui/explain.js", "utf8"));
    const doc = dom.window.document;
    return { doc, control: doc.querySelector<HTMLButtonElement>("#explain")!, marks: [...doc.querySelectorAll<HTMLButtonElement>("h2 + .mark")], words: [...doc.querySelectorAll<HTMLElement>(".explains")] };
  };

  it("begin as one, which shows and hides one beside each part that has words", () => {
    const { control, marks, words } = page();
    expect(control.hidden).toBe(false);
    expect(marks.length).toBe(words.length);
    expect(words.map((w) => w.id)).toEqual(["attention", "not-working", "chromes", "places", "computers", "connect", "profiles", "seats"].map((k) => `explains-${k}`));
    expect(marks.every((m) => m.hidden) && words.every((w) => w.hidden)).toBe(true);
    control.click();
    expect(marks.every((m) => !m.hidden) && words.every((w) => w.hidden)).toBe(true);
    marks[3]!.click();
    expect(words.map((w) => !w.hidden)).toEqual([false, false, false, true, false, false, false, false]);
    expect(marks[3]!.getAttribute("aria-expanded")).toBe("true");
    expect(marks[3]!.getAttribute("aria-label")).toBe("What “Places” is");
    marks[3]!.click();
    expect(words[2]!.hidden).toBe(true);
    marks[4]!.click();
    control.click();
    expect(marks.every((m) => m.hidden) && words.every((w) => w.hidden)).toBe(true);
  });

  it("leave every heading as it was", () => {
    const { doc } = page();
    expect(doc.querySelector("#connect-section h2")!.textContent).toBe("Continue with onebrowser");
  });
});
