/**
 * Where a refused navigation was going decides whether it is a sign-in wall (29 October 2026): Google's account
 * host signed out sends a visitor to www.google.com/account/about/, which the policy refuses every profile but anon.
 */
import { describe, expect, it } from "vitest";
import { deniedSignIn } from "../src/keepalive/index.ts";

describe("a refused navigation's target", () => {
  it("is a sign-in page at Google's signed-out landing, its account host, or the profile's own login_urls", () => {
    expect(deniedSignIn(["https://www.google.com/account/about/?hl=en-US"], [])).toBe("https://www.google.com/account/about/?hl=en-US");
    expect(deniedSignIn(["https://accounts.google.com/v3/signin/identifier?continue=x"], [])).toBe("https://accounts.google.com/v3/signin/identifier?continue=x");
    expect(deniedSignIn(["https://login.example.test/auth?next=1"], ["https://login.example.test/auth*"])).toBe("https://login.example.test/auth?next=1");
  });

  it("is not one anywhere else, nor when nothing was refused", () => {
    expect(deniedSignIn(["https://www.google.com/search?q=x", "https://ads.example.test/"], ["https://login.example.test/auth*"])).toBeNull();
    expect(deniedSignIn([], [])).toBeNull();
  });
});
