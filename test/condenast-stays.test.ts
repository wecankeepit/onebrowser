/**
 * The condenast recipe on a page that stays (6 December 2026): wired's front page, signed out, never went to
 * id.condenast.com's select-account page. The recipe pressed nothing and answered `ok`, and the run closed the open
 * `login` challenge as "cleared by a successful refresh". Now it hands over. This is the unit form of the e2e case
 * (which needs a real Chrome and is not part of check:fast).
 */
import { describe, expect, it } from "vitest";
import { pino } from "pino";
import { condeNastContinue } from "../src/recipes/condenast.ts";
import type { RecipeContext } from "../src/recipes/index.ts";

function stayingPage(url: string) {
  return {
    goto: async () => null,
    isClosed: () => false,
    waitForURL: async () => {
      throw new Error("timeout: never went to select-account");
    },
    url: () => url,
    locator: () => ({ count: async () => 0 }),
  };
}

describe("the condenast recipe when the site does not send the visit to select-account", () => {
  it("hands over and says nothing was pressed, instead of calling the lapse fixed", async () => {
    const steps: string[] = [];
    const context = {
      page: stayingPage("https://www.wired.com/"),
      params: {},
      secrets: {},
      classify: () => null,
      logger: pino({ level: "silent" }),
      step: (name: string) => steps.push(name),
      focusStolen: () => {},
      stepTimeoutMs: 50,
    } as unknown as RecipeContext;
    const result = await condeNastContinue().run(context);
    expect(result).toMatchObject({ ok: false, reason: "login_required", step: "check", detail: expect.stringMatching(/stayed at www\.wired\.com\/.*nothing was pressed/) });
    expect(steps).toEqual(["check"]);
  });
});
