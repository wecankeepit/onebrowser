/* What the guide that adds onebrowser to Chrome shows, and when (chrome.js draws it). */

/** Which part of the page a person needs now. `chromeHere`: this browser is Chrome itself; `answered`: an AI has answered a question here. */
export function partFor({ here, chromeHere, view, answered }) {
  if (view.connected) return answered ? "done" : "ai";
  if (!here) return "elsewhere";
  if (chromeHere) return "steps";
  return view.chrome === false ? "get-chrome" : "other-browser";
}

/** Chrome and Chromium name themselves so; Edge, Brave and Opera have other names, and Safari and Firefox have none. */
export const isChrome = (nav) => (nav.userAgentData?.brands ?? []).some(({ brand }) => brand === "Google Chrome") || ((nav.userAgentData?.brands ?? []).length > 0 && nav.userAgentData.brands.every(({ brand }) => brand === "Chromium" || /not.*brand|brand.*not/i.test(brand)));

/** How to go to a folder by its name in the window that Chrome opens. */
export const keysFor = (platform) =>
  /mac/i.test(platform) ? "In that window press Command, Shift and G together, paste this and press Enter:" : /win/i.test(platform) ? "In that window paste this into the line at the bottom and press Enter:" : "In that window press Ctrl and L together, paste this and press Enter:";
