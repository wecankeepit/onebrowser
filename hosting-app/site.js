/**
 * Card NU5: what whoever publishes the page sets. These are the values for clicking through on this machine; the build writes the
 * publisher's own over them, out of `hosting-app/settings.json`, which the source doesn't have (see settings.example.json).
 * Nothing here is a key or names a project: the first address loads this file too.
 */

/** Where the source of this published page is, or "" to show no link. */
export const SOURCE = "";
/** The first address: explains onebrowser and has the Tailscale choice. No sign-in there. */
export const FRONT = "./front.html";
/** The second address: everything from the Google sign-in on. */
export const APP = "./";
/** The port of onebrowser's own page on a person's computer. */
export const LOCAL_PORT = 7700;
/** Where a package is downloaded from, by system. Empty while there is none to get. */
export const PACKAGES = {};
/** Whether visits to the first address are recorded (recording.js). Off, unless the publisher's settings say `"visits": true`. */
export const VISITS = false;
