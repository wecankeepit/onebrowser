/** Card LC3: the address on the card of a page a refresh could not open. (The hold: refresh-hold-lc4.test.ts; the one more run: recipe-run.test.ts.) */
import { describe, expect, it } from "vitest";
import { couldNotOpen, openable } from "../src/recipes/index.ts";
import { reachOf } from "../src/policy/reach.ts";

describe("a page that did not open", () => {
  const error = (url: string, word = "net::ERR_NAME_NOT_RESOLVED") => new Error(`page.goto: ${word} at ${url}\nCall log:\n  - navigating to "${url}", waiting until "domcontentloaded"\n`);

  it("is said with the address that was asked for, on the card and in the words, and the words still tell a name that was not found", () => {
    const url = "https://catalog.library.example/polaris/logon.aspx?ctx=1.1033";
    const said = couldNotOpen("catalog-login", url, error(url));
    expect(said).toEqual({ ok: false, reason: "step_failed", step: "catalog-login", url, detail: `could not open ${url}: page.goto: net::ERR_NAME_NOT_RESOLVED at ${url}` });
    expect(reachOf((said as { detail: string }).detail)).toBe("never_reached");
    expect(reachOf((couldNotOpen("s", url, error(url, "net::ERR_CONNECTION_RESET")) as { detail: string }).detail)).toBe("ambiguous");
  });
  it("never carries a code, in a path, a query or a nested address", () => {
    const partner = "https://partner.wsj.example/p/abc123/enter-redemption-code/RC9X7Y5Z3W?x=1";
    expect(openable(partner)).toBe("https://partner.wsj.example/p/abc123/enter-redemption-code/");
    const gift = "https://www.nytimes.example/redeem?gift_code=0a1b2c3d4e&campaign=x";
    const nested = `https://my.nytimes.example/login?redirect_uri=${encodeURIComponent("https://www.nytimes.example/activate?access_code=9f8e7d6c5b")}`;
    for (const [url, code] of [[partner, "RC9X7Y5Z3W"], [gift, "0a1b2c3d4e"], [nested, "9f8e7d6c5b"]] as const) {
      const said = JSON.stringify([couldNotOpen("s", url, error(url)), couldNotOpen("s", url, error(url), "could not follow the link")]);
      expect(said, url).not.toContain(code);
      expect(said).toContain("ERR_NAME_NOT_RESOLVED");
    }
  });
  it("has no address when what it was given is none", () => {
    expect(couldNotOpen("s", "not an address", "gone")).toEqual({ ok: false, reason: "step_failed", step: "s", detail: "could not open the page: gone" });
  });
});
