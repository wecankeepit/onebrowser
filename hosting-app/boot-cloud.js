/**
 * Card NU5: what both halves of the second address do on loading, once built (the build puts this where boot.js is for clicking through).
 * It waits for the first word on who is signed in and what computers there are: before that a half couldn't say which screen is shown.
 */
import { canSeal } from "../src/home/seal.js";
import { cloud } from "./cloud.js";
import { EMULATORS, FIREBASE } from "./config.js";
import { browserStore, kept } from "./keep.js";
import { browserName, detectSystem } from "./screens.js";
import { sdk } from "./sdk.js";
import { FRONT, PACKAGES, SOURCE } from "./site.js";

/** `signsIn`: whether this half can open Google's sign-in window. */
export async function boot({ signsIn = true } = {}) {
  const theme = new URLSearchParams(location.search).get("theme");
  if (theme === "dark" || theme === "light") document.documentElement.dataset.theme = theme;
  const page = cloud({
    fb: sdk(FIREBASE, { emulators: EMULATORS, signsIn }),
    kept: kept(browserStore()),
    session: sessionStorage,
    open: (address) => window.open(address, "_blank", "noopener,noreferrer"),
    data: { system: detectSystem(navigator.userAgent, navigator.maxTouchPoints), browserName: browserName(navigator.userAgent), canSeal: await canSeal(), front: FRONT, source: SOURCE, packages: PACKAGES },
  });
  await page.ready;
  return page;
}
