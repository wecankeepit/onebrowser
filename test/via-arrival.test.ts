/**
 * Where a via read came from, and whether to fetch it or ask.
 *
 * The device cookie was `SameSite=Strict` on the reasoning that a share-sheet
 * open or a home-screen shortcut is a direct navigation and would carry it. On
 * Chrome for Android it is not — a navigation beginning in another app is not
 * same-site — and the owner was told "This device is not signed in" seconds
 * after their device row had been read. The cookie is Lax now, and what Strict
 * was protecting moved here, where it can ask instead of failing silently.
 */
import { describe, expect, it } from "vitest";
import { arrivalFor, looksLikeBrowser } from "../src/via/arrival.ts";

const ANDROID =
  "Mozilla/5.0 (Linux; Android 16; Pixel Fold) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Mobile Safari/537.36";

describe("how a via read arrived", () => {
  /** The address bar, a bookmark, a home-screen shortcut, the share sheet. */
  it("fetches what the owner started themselves", () => {
    expect(arrivalFor("none", ANDROID)).toBe("fetch");
  });

  it("fetches a link inside a via page", () => {
    expect(arrivalFor("same-origin", ANDROID)).toBe("fetch");
  });

  /**
   * The case Strict was there for: a link on somebody else's page, spending
   * pacing inside a signed-in profile on a tap nobody knew was a fetch.
   */
  it("asks before following a link from somebody else's page", () => {
    expect(arrivalFor("cross-site", ANDROID)).toBe("confirm");
  });

  it("asks for a foreign origin on the same site too", () => {
    expect(arrivalFor("same-site", ANDROID)).toBe("confirm");
  });

  it("does not care about the case the browser used", () => {
    expect(arrivalFor("None", ANDROID)).toBe("fetch");
    expect(arrivalFor("Cross-Site", ANDROID)).toBe("confirm");
  });

  /**
   * Browsers have sent the header since 2020, so a browser that does not is
   * either behind a proxy stripping headers or a page trying not to say. Ask.
   */
  it("asks a browser that will not say where it came from", () => {
    expect(arrivalFor(undefined, ANDROID)).toBe("confirm");
  });

  /**
   * Anything that is not a browser had to bring the cookie or the token, and
   * neither travels by accident — curl, a script, the daemon's own checks.
   */
  it("does not interrogate something that is not a browser", () => {
    expect(arrivalFor(undefined, "curl/8.7.1")).toBe("fetch");
    expect(arrivalFor(undefined, undefined)).toBe("fetch");
  });

  it("recognises the browsers this actually has to work with", () => {
    expect(looksLikeBrowser(ANDROID)).toBe(true);
    expect(looksLikeBrowser("Mozilla/5.0 (Macintosh) Safari/605.1.15")).toBe(true);
    expect(looksLikeBrowser("curl/8.7.1")).toBe(false);
    expect(looksLikeBrowser("onebrowser-smoke/1.0")).toBe(false);
  });
});
