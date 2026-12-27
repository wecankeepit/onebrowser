/**
 * A consumer's tab is made in the background, and found by its own id.
 *
 * On 29 September 2026 every consumer `fetch` took the owner's keyboard for
 * up to half a second — ten `focus.guard_returned` rows in two minutes — because
 * the route opened its tab with `newPage()`, a foreground `createTarget`. These
 * tests record every CDP method `openBackgroundPage` sends and hold it to one
 * that asks for the background and none that raise.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { openBackgroundPage } from "../src/chrome/background-page.ts";

interface Sent {
  method: string;
  params: unknown;
}

/**
 * Just enough of Playwright for the function: a browser session that records
 * what it is asked, and a context whose pages each carry a target id.
 */
function fakes(options: { others?: string[]; attachesEarly?: boolean; never?: boolean } = {}) {
  const sent: Sent[] = [];
  const pages: Page[] = [];
  const ids = new Map<Page, string>();
  const listeners: ((page: Page) => Promise<boolean> | boolean)[] = [];
  let resolveWaiter: ((page: Page) => void) | null = null;
  let rejectWaiter: ((error: Error) => void) | null = null;

  const makePage = (id: string): Page => {
    const page = { id } as unknown as Page;
    ids.set(page, id);
    return page;
  };
  const arrive = async (page: Page) => {
    pages.push(page);
    for (const test of listeners) {
      if (await test(page)) resolveWaiter?.(page);
    }
  };

  const context = {
    pages: () => [...pages],
    newCDPSession: async (page: Page) => ({
      send: async () => ({ targetInfo: { targetId: ids.get(page) } }),
      detach: async () => {},
    }),
    waitForEvent: (_event: string, opts: { predicate: (page: Page) => Promise<boolean> | boolean }) => {
      listeners.push(opts.predicate);
      return new Promise<Page>((resolve, reject) => {
        resolveWaiter = resolve;
        rejectWaiter = reject;
        if (options.never) setTimeout(() => reject(new Error("Timeout 10000ms exceeded")), 5);
      });
    },
  } as unknown as BrowserContext;

  const browser = {
    newBrowserCDPSession: async () => ({
      send: async (method: string, params: unknown) => {
        sent.push({ method, params });
        if (method !== "Target.createTarget") return {};
        const wanted = "T-ours";
        // Somebody else's tab arrives first on a busy profile.
        for (const other of options.others ?? []) await arrive(makePage(other));
        if (options.attachesEarly) pages.push(makePage(wanted));
        else if (!options.never) setTimeout(() => void arrive(makePage(wanted)), 1);
        return { targetId: wanted };
      },
      detach: async () => {},
    }),
  } as unknown as Browser;

  return { browser, context, sent, ids, reject: () => rejectWaiter };
}

describe("opening a consumer's tab", () => {
  it("asks Chrome for a background tab, and sends nothing that raises", async () => {
    const f = fakes();
    const page = await openBackgroundPage(f.browser, f.context);
    expect(f.ids.get(page)).toBe("T-ours");
    expect(f.sent).toEqual([
      { method: "Target.createTarget", params: { url: "about:blank", background: true } },
    ]);
    for (const { method } of f.sent) {
      expect(method).not.toMatch(/activate|bringToFront|focus/i);
    }
  });

  it("returns its own tab when somebody else's arrives first", async () => {
    const f = fakes({ others: ["T-someone-else"] });
    const page = await openBackgroundPage(f.browser, f.context);
    expect(f.ids.get(page)).toBe("T-ours");
  });

  it("finds its tab when Playwright attached it before createTarget answered", async () => {
    const f = fakes({ attachesEarly: true });
    const page = await openBackgroundPage(f.browser, f.context);
    expect(f.ids.get(page)).toBe("T-ours");
  });

  it("closes the tab it made when Playwright never picks it up", async () => {
    const f = fakes({ never: true });
    await expect(openBackgroundPage(f.browser, f.context)).rejects.toThrow(/Timeout/);
    expect(f.sent.map((s) => s.method)).toEqual(["Target.createTarget", "Target.closeTarget"]);
    expect(f.sent[1]!.params).toEqual({ targetId: "T-ours" });
  });
});

/**
 * Every tab the daemon opens goes through the helper. Read as source, which is
 * cheaper than a headed browser — and a headed browser is the owner's
 * screen. The helper's own doc comment names what it replaces, so it is the
 * one file excepted.
 */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".ts"))
    .map((f) => join(dir, f));
}

it("no tab under src/ is opened with newPage()", () => {
  const callers = sourceFiles("src")
    .filter((f) => f !== join("src", "chrome", "background-page.ts"))
    .filter((f) => /\.newPage\(\)/.test(readFileSync(f, "utf8")));
  expect(callers).toEqual([]);
});

it("the consumer fetch route opens its tab through the helper", () => {
  expect(readFileSync("src/consumers/googlong/fetch-page.ts", "utf8")).toContain("openBackgroundPage(browser, context)");
});
