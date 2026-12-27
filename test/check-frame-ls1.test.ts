/**
 * Card LS1: a sign-in page with no field to fill and a visible bot check on it is a check (a captcha), not a login. The hosts are the wall reading's one
 * list (`CHECK_FRAME_HOSTS`), DataDome's `geo.captcha-delivery.com` among them. A fake page stands for the browser: nothing is opened.
 */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { captchaKind, CHECK_FRAME_HOSTS, hasCaptchaFrame } from "../src/challenge/classify.ts";
import { checkInsteadOfField, visibleCheckFrame } from "../src/recipes/check-frame.ts";
import { challengeHosts } from "../src/recipes/password-form.ts";

interface FakeFrame {
  url: () => string;
  frameElement: () => Promise<{ isVisible: () => Promise<boolean> }>;
}
const main = { url: () => "https://www.nytimes.com/auth/login" } as unknown as FakeFrame;
const frameOf = (url: string, shown = true): FakeFrame => ({ url: () => url, frameElement: async () => ({ isVisible: async () => shown }) });
const pageOf = (frames: FakeFrame[], closed = false) =>
  ({ mainFrame: () => main, frames: () => [main, ...frames], isClosed: () => closed, url: () => "https://www.nytimes.com/auth/login?redirect=1" }) as never;

const DATADOME = "https://geo.captcha-delivery.com/captcha/?initialCid=abc&cid=def&referer=https%3A%2F%2Fwww.nytimes.com%2F";

describe("the one list of check frames' hosts (card LS1)", () => {
  it("names DataDome's host beside the others, and not an ordinary site", () => {
    for (const host of ["geo.captcha-delivery.com", "challenges.cloudflare.com", "newassets.hcaptcha.com", "www.google.com", "www.recaptcha.net"]) expect(CHECK_FRAME_HOSTS.test(host), host).toBe(true);
    for (const host of ["www.nytimes.com", "js.stripe.com", "news.google.com", "captcha-delivery.com.evil.example"]) expect(CHECK_FRAME_HOSTS.test(host), host).toBe(false);
  });

  it("is the list the password-form recipe's frame check and the wall reading's iframe patterns use", () => {
    expect(challengeHosts([{ url: DATADOME, shown: true }])).toEqual(["geo.captcha-delivery.com"]);
    const html = `<html><body><iframe src="${DATADOME}" width="100%" height="100%"></iframe></body></html>`;
    expect(hasCaptchaFrame(html)).toBe(true);
    expect(captchaKind(html)).toBe("DataDome");
    // A frame nobody can see is no wall.
    expect(hasCaptchaFrame(`<iframe src="${DATADOME}" width="0" height="0" style="display:none"></iframe>`)).toBe(false);
  });
});

describe("a visible check frame on a page with no field (card LS1)", () => {
  it("finds DataDome's frame, with the host only", async () => {
    expect(await visibleCheckFrame(pageOf([frameOf(DATADOME)]))).toBe("geo.captcha-delivery.com");
  });

  it("finds a Turnstile, an hCaptcha and a reCAPTCHA pane that shows", async () => {
    expect(await visibleCheckFrame(pageOf([frameOf("https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile")]))).toBe("challenges.cloudflare.com");
    expect(await visibleCheckFrame(pageOf([frameOf("https://newassets.hcaptcha.com/captcha/v1/x/static/hcaptcha.html")]))).toBe("newassets.hcaptcha.com");
    expect(await visibleCheckFrame(pageOf([frameOf("https://www.google.com/recaptcha/api2/anchor?ar=1&k=key&size=normal")]))).toBe("www.google.com");
  });

  it("does not take what is no check: a hidden frame, the invisible badge, Google's other frames, an ordinary frame, the page itself, a closed page", async () => {
    expect(await visibleCheckFrame(pageOf([frameOf(DATADOME, false)]))).toBeNull();
    expect(await visibleCheckFrame(pageOf([frameOf("https://www.google.com/recaptcha/api2/anchor?ar=1&k=key&size=invisible&cb=1")]))).toBeNull();
    expect(await visibleCheckFrame(pageOf([frameOf("https://www.google.com/maps/embed?pb=1"), frameOf("https://news.google.com/swg/ui/v1/serviceiframe")]))).toBeNull();
    expect(await visibleCheckFrame(pageOf([frameOf("https://js.stripe.com/v3/elements"), frameOf("about:blank")]))).toBeNull();
    expect(await visibleCheckFrame(pageOf([frameOf(DATADOME)], true))).toBeNull();
    // The page itself is not one of its frames (a whole page that is a check is the wall reading's, not this look's).
    const mainFrame = frameOf(DATADOME);
    expect(await visibleCheckFrame({ mainFrame: () => mainFrame, frames: () => [mainFrame], isClosed: () => false, url: () => DATADOME } as never)).toBeNull();

    expect(await visibleCheckFrame(pageOf([{ url: () => DATADOME, frameElement: async () => Promise.reject(new Error("detached")) }]))).toBeNull();
  });

  it("is a captcha `blocked` at the step the recipe was at, with the page's address and no field named, and nothing where there is no check", async () => {
    expect(await checkInsteadOfField(pageOf([frameOf(DATADOME)]), "nyt-login", "the New York Times")).toMatchObject({
      ok: false,
      reason: "blocked",
      kind: "captcha",
      step: "nyt-login",
      detail: expect.stringMatching(/the New York Times put a bot check \(a frame from geo\.captcha-delivery\.com\).*does not answer one/),
    });
    expect(await checkInsteadOfField(pageOf([]), "nyt-login", "the New York Times")).toBeNull();
  });
});

describe("every recipe that can say a field is missing asks first (card LS1)", () => {
  // A recipe that names a missing sign-in field and does not ask for a check is a login card where a captcha card belongs. A new recipe fails here until it does.
  const MISSING = /offered no (email|password) (box|field)|has no (email|password) (box|field)|no email field|no submit control/;
  it("imports the check helper in each of them", () => {
    const dir = new URL("../src/recipes/", import.meta.url);
    const files = readdirSync(dir).filter((name) => name.endsWith(".ts") && name !== "check-frame.ts");
    const naming = files.filter((name) => MISSING.test(readFileSync(new URL(name, dir), "utf8")));
    expect(naming.sort()).toEqual(["aeon.ts", "bcpl-wsj.ts", "linkedin.ts", "password-form.ts", "pgcmls-nytimes.ts", "social-sign-in.ts", "substack.ts"]);
    for (const name of naming) {
      const source = readFileSync(new URL(name, dir), "utf8");
      // password-form asks through `challenged()` (the one list), before it says the box is missing.
      if (name === "password-form.ts") expect(source).toMatch(/const walled = await challenged\("form"\);\s*if \(walled\) return walled;\s*if \(!shown\)/);
      else expect(source, name).toContain("checkInsteadOfField(");
      // pgcmls's sign-in is a helper that returns the check to its caller, which hands it on as it is: not as a login.
      if (name === "pgcmls-nytimes.ts") expect(source).toContain("if (signIn.check) return signIn.check;");
    }
  });
});
