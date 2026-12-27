/**
 * A place from the press to the row, with the daemon's own visit and wall detection over made-up sites: redirect to a sign-in page, a sign-in form or a
 * password box alone where the page should be, a sign-in page that asks only for an email, and a page anyone can see; signed in, the account page has a
 * box for changing the password. The browser and the window are stand-ins: nothing is opened.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { firstConfigText } from "../src/config/first.ts";
import { finishHandoffFor, resolveChallenge } from "../src/api/actions.ts";
import { startHandoff } from "../src/chrome/handoff.ts";
import { classify, factsOf } from "../src/challenge/classify.ts";
import { ConfigStore } from "../src/config/store.ts";
import { runKeepalive } from "../src/keepalive/index.ts";
import { daemonPlaces } from "../src/places/daemon.ts";
import { readLook } from "../src/places/look.ts";
import { decideNavigation, NO_DAEMON_ORIGIN } from "../src/policy/enforce.ts";
import type { PlacesDeps } from "../src/places/service.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { TEST_QUIET_FILE } from "./helpers.ts";

/** What the made-up site answers to an address: where it ends up and what is there. */
let site: (url: string) => { url: string; html: string };
let visits: string[];
/** A page's script and selectors over its markup. Every element is to be seen unless it or a parent says `hidden`; `:visible` is the browser's, not jsdom's. */
function markup(html: string): { run: (script: string) => unknown; found: (selector: string) => boolean } {
  const { window } = new JSDOM(html, { runScripts: "outside-only" });
  window.Element.prototype.getClientRects = function (this: Element) {
    return (this.closest("[hidden]") ? [] : [{}]) as unknown as DOMRectList;
  };
  return { run: (script) => window.eval(script), found: (selector) => window.document.querySelector(selector.replaceAll(":visible", ":not([hidden])")) !== null };
}
vi.mock("../src/chrome/background-page.ts", () => ({
  openBackgroundPage: async () => {
    let shown = { url: "about:blank", html: "" };
    const marker = (selector: string) => async () => markup(shown.html).found(selector);
    return {
      on() {},
      goto: async (url: string) => {
        visits.push(url);
        shown = site(url);
        return { status: () => 200, headers: () => ({}) };
      },
      url: () => shown.url,
      title: async () => "a page",
      content: async () => shown.html,
      waitForTimeout: async () => undefined,
      evaluate: async (script: unknown) => (typeof script === "string" ? markup(shown.html).run(script) : null),
      locator: (selector: string) => ({
        count: async () => 0,
        first: () => ({
          isVisible: marker(selector),
          waitFor: async () => {
            if (!(await marker(selector)())) throw new Error("not there");
          },
        }),
      }),
      mainFrame: () => ({}),
      close: async () => undefined,
    };
  },
}));

const ACCOUNT = "https://example.com/account";
const PASSWORD = '<form><input type="password" name="p"></form>';
const SIGN_IN = '<form action="/session" method="post"><input type="email" name="email"><input type="password" name="password"></form>';
const EMAIL = '<form><input type="email" name="e"></form>';
/** The account page: signed in, with the box for changing the password that made the old rule call it signed out. */
const MINE = '<h1>Your account</h1><form action="/password"><input type="password" name="current"><input type="password" name="next" autocomplete="new-password"></form>';
const FORM = 'form[action="/session"]:has(input[type="password" i]:visible):has(input[name="email"]:visible):not(:has(input[autocomplete="new-password" i]))';

interface Made {
  out: (url: string) => { url: string; html: string };
  loginUrls: string[];
  form: string | null;
  calibrated: boolean;
}
const SITES: Record<string, Made> = {
  redirect: { out: (url) => ({ url: url.replace("/account", "/login?next=account"), html: SIGN_IN }), loginUrls: ["https://example.com/login*"], form: null, calibrated: true },
  "sign-in form at the address": { out: (url) => ({ url, html: SIGN_IN }), loginUrls: [], form: FORM, calibrated: true },
  "sign-in form under a language": { out: (url) => ({ url: url.replace("/account", "/en/account"), html: SIGN_IN }), loginUrls: [], form: FORM, calibrated: true },
  "password box alone": { out: (url) => ({ url, html: PASSWORD }), loginUrls: [], form: null, calibrated: false },
  "email only": { out: (url) => ({ url: url.replace("/account", "/signin"), html: EMAIL }), loginUrls: ["https://example.com/signin*"], form: null, calibrated: true },
  "public page": { out: (url) => ({ url, html: "<h1>News</h1>" }), loginUrls: [], form: null, calibrated: false },
};
const signedIn = (url: string) => ({ url, html: MINE });

let dir: string;
let file: string;
let store: ConfigStore;
let registry: Registry;
let windows: string[];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "onebrowser-places-flow-"));
  file = join(dir, "profiles.yaml");
  writeFileSync(file, firstConfigText("new-mac"), { mode: 0o600 });
  store = new ConfigStore(file);
  await store.load();
  registry = new Registry({ config: store.current.config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  store.on("change", (next) => registry.updateConfig(next.config));
  vi.spyOn(registry, "ensureAwake").mockResolvedValue(true);
  vi.spyOn(registry, "supervisor").mockReturnValue({ state: "running", browser: { contexts: () => [{}] } } as never);
  visits = [];
  windows = [];
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const places = (over: Partial<PlacesDeps> = {}) =>
  daemonPlaces(store, registry, { chrome: () => true, screen: () => true, portBusy: async () => false, pressure: async () => 1, openWindow: async (id) => (windows.push(id), true), used: () => false, dataDir: (id) => `/made-up/data/${id}`, ...over });
const profile = () => {
  const found = registry.profile("place-example-com")!;
  if (found.class !== "subs") throw new Error("not a subscription profile");
  return found;
};
const state = async (service = places()) => (await service.view()).places[0]?.state;

describe("on the settings a new person gets", () => {
  it("lets the place's browser go to its own site and keeps the site from the anon profile, which stays off", async () => {
    site = signedIn;
    await places().add(ACCOUNT);
    const profiles = store.current.config.profiles;
    const anon = profiles.find((one) => one.class === "anon")!;
    expect(anon.enabled).toBe(false);
    expect(decideNavigation(ACCOUNT, profile(), profiles, NO_DAEMON_ORIGIN)).toMatchObject({ allowed: true, reason: "own_domain" });
    expect(decideNavigation(ACCOUNT, anon, profiles, NO_DAEMON_ORIGIN)).toMatchObject({ allowed: false, reason: "claimed_by_other" });
  });
});

describe("the first look", () => {
  it.each(Object.entries(SITES))("on a site with a %s writes what it saw, visits once, and opens the window", async (_name, made) => {
    site = made.out;
    const added = await places().add(ACCOUNT);
    expect(added).toEqual({ id: "place-example-com", domain: "example.com", window: true });
    expect(visits).toEqual([ACCOUNT]);
    expect(windows).toEqual(["place-example-com"]);
    expect(profile().login_urls).toEqual(made.loginUrls);
    expect(profile().keepalive?.signed_out_when).toBe(made.form);
    expect(profile().keepalive?.calibrated).toBe(made.calibrated);

    // Signed in by hand: the next visit says so only where the signed-out one showed a wall.
    site = signedIn;
    expect((await runKeepalive(registry, profile())).result).toBe(made.calibrated ? "ok" : "unknown");
    // And signed out again it is told where it can be.
    site = made.out;
    expect((await runKeepalive(registry, profile())).result).toBe(made.calibrated ? "login_required" : "unknown");
  });

  it("asks nothing of an account page's own password box, at the visit or at any fetch", async () => {
    site = SITES["redirect"]!.out;
    await places().add(ACCOUNT);
    site = signedIn;
    expect((await runKeepalive(registry, profile())).result).toBe("ok");
    const page = { requested_url: ACCOUNT, final_url: ACCOUNT, title: "Your account", html: MINE, status: 200, headers: {} };
    expect(classify(page, factsOf(profile()))).toBeNull();
    // The same page in a sign-in written by hand is judged as it always was.
    expect(classify(page, { class: "subs", login_urls: [] })?.kind).toBe("login");
  });

  it("is given up after its time, and the window still opens and the next press is taken", async () => {
    site = signedIn;
    const service = places({ visit: () => new Promise(() => {}), lookMs: 20 });
    await expect(service.add(ACCOUNT)).resolves.toMatchObject({ window: true, look: "failed" });
    expect(profile().keepalive?.calibrated).toBe(false);
    await expect(service.add("https://example.org/me")).resolves.toMatchObject({ id: "place-example-org" });
  });

  it("writes nothing from a landing address too long to make a pattern of, and doesn't fail the press", async () => {
    site = (url) => ({ url: url.replace("/account", `/login/${"a".repeat(300_000)}`), html: SIGN_IN });
    await expect(places().add(ACCOUNT)).resolves.toMatchObject({ window: true });
    expect([profile().login_urls, profile().keepalive?.calibrated]).toEqual([[], false]);
  });

  it("leaves a place that isn't calibrated when what the look found can't be written", async () => {
    const events: string[] = [];
    site = signedIn;
    const service = places({
      record: (event) => void events.push(event.type),
      visit: async () => ({
        result: "ok",
        url: ACCOUNT,
        box: true,
        get form(): string {
          throw new Error("made up");
        },
      }),
    });
    await expect(service.add(ACCOUNT)).resolves.toMatchObject({ window: true, look: "failed" });
    expect(profile().keepalive?.calibrated).toBe(false);
    expect(events).toEqual(["place.added", "place.look_failed"]);
  });

  it("starts a site added again on browser data of its own, and says where the old stays", async () => {
    site = signedIn;
    const taken = places({ used: (id) => id === "place-example-com" });
    expect((await taken.add(ACCOUNT)).id).toBe("place-example-com-2");
    expect((await taken.view()).places[0]?.data).toBe("/made-up/data/place-example-com-2");
  });

  it("is not tried again when the site can't be reached, and the window still opens", async () => {
    site = () => {
      throw new Error("net::ERR_NAME_NOT_RESOLVED");
    };
    await expect(places().add(ACCOUNT)).resolves.toMatchObject({ window: true, look: "failed" });
    expect(visits).toEqual([ACCOUNT]);
    expect(profile().keepalive?.calibrated).toBe(false);
  });

  it("opens nothing when the site put up a check", async () => {
    site = (url) => ({ url, html: '<iframe src="https://geo.captcha-delivery.com/captcha/"></iframe>' });
    const added = await places().add(ACCOUNT);
    expect(added.window).toBe(false);
    expect(windows).toEqual([]);
    expect(await state()).toBe("check");
  });

  it("leaves a place behind to sign in to when its browser doesn't start", async () => {
    site = signedIn;
    const service = places({ running: () => false, startMs: 20 });
    await expect(service.add(ACCOUNT)).resolves.toMatchObject({ window: false, look: "failed" });
    expect(visits).toEqual([]);
    expect(await state(service)).toBe("not_yet");
  });
});

describe("what the row says", () => {
  it("goes from not signed in, to asking, to the open window, to signed in, and back to asking", async () => {
    site = SITES["redirect"]!.out;
    await places().add(ACCOUNT);
    expect(await state()).toBe("not_yet");
    // Done, pressed with nobody signed in: the visit meets the recorded wall.
    await runKeepalive(registry, profile());
    expect(await state()).toBe("asks");
    expect(await state(places({ windowOpen: () => true }))).toBe("window");
    // Done: the window closed, the visit read the account page, the wall is answered.
    site = signedIn;
    await runKeepalive(registry, profile());
    for (const open of registry.store.openChallenges("place-example-com")) registry.resolveChallengeAs(open.id, "human");
    expect(await state()).toBe("signed_in");
    site = SITES["redirect"]!.out;
    await runKeepalive(registry, profile());
    expect(await state()).toBe("asks");
  });

  it("says it can't tell where nothing can, never signed in and never your word unasked", async () => {
    site = SITES["public page"]!.out;
    await places().add(ACCOUNT);
    expect(await state()).toBe("not_yet");
    // A sign-in that is known from before, with nothing that can tell now: still not this row's button.
    registry.store.noteFirstSignIn("place-example-com", "worked");
    expect(await state()).toBe("cant_tell");
    await places().byWord("place-example-com");
    expect(await state()).toBe("by_your_word");
  });

  it.each([
    ["with a sign-in page that is written down", "redirect"],
    ["with nothing to tell by", "public page"],
  ])("claims nothing for a sign-in card closed by hand, %s, until a look or the person says", async (_name, kind) => {
    site = SITES[kind]!.out;
    await places().add(ACCOUNT);
    registry.raiseChallenge({ profile: "place-example-com", kind: "login", url: ACCOUNT, reason: "made up", during: "operator" });
    // The dashboard's own "Resolved".
    resolveChallenge(registry, registry.store.openChallenges("place-example-com")[0]!.id);
    expect(registry.store.openChallenges("place-example-com")).toEqual([]);
    expect(registry.store.firstSignIn("place-example-com").worked_at).toBeNull();
    expect(await state()).toBe("cant_tell");

    await places().byWord("place-example-com");
    expect(await state()).toBe("by_your_word");
  });

  it("says signed in again once a look says ok after a card closed by hand", async () => {
    site = SITES["redirect"]!.out;
    await places().add(ACCOUNT);
    await runKeepalive(registry, profile());
    resolveChallenge(registry, registry.store.openChallenges("place-example-com")[0]!.id);
    expect(await state()).toBe("cant_tell");
    site = signedIn;
    await runKeepalive(registry, profile());
    expect(await state()).toBe("signed_in");
  });

  it.each([
    ["nothing was written down to tell by", () => SITES["public page"]!.out, "Can't tell whether you're signed in."],
    [
      "the site can't be reached at Done",
      () => () => {
        throw new Error("net::ERR_NAME_NOT_RESOLVED");
      },
      "the look at the site failed",
    ],
  ])("claims nothing after Done when %s, until the person says", async (_name, after, words) => {
    vi.spyOn(registry, "startProfileChrome").mockResolvedValue(undefined as never);
    site = SITES["public page"]!.out;
    await places().add(ACCOUNT);
    registry.raiseChallenge({ profile: "place-example-com", kind: "login", url: ACCOUNT, reason: "made up", during: "operator" });
    site = after();
    expect((await places({ windowOpen: () => true }).done("place-example-com")).body).toMatchObject({ left_open: [expect.any(String)] });
    expect(registry.store.firstSignIn("place-example-com").worked_at).toBeNull();
    expect((await places().view()).places[0]).toMatchObject({ state: "asks", saw: expect.stringContaining(words) });

    await places().byWord("place-example-com");
    expect(registry.store.openChallenges("place-example-com")).toEqual([]);
    expect(await state()).toBe("by_your_word");
  });

  it("says memory is short at the pool's own levels, and not where it can't be read", async () => {
    const short = async (level: number) => (await places({ pressure: async () => level }).view()).memory_short;
    expect(await Promise.all([1, 2, 3, 4].map(short))).toEqual([false, true, false, true]);
  });

  it("says others read through onebrowser only where the settings have them", async () => {
    expect((await places().view()).others).toBe(false);
  });
});

describe("the window again", () => {
  it("opens for a place, not for a profile written by hand, and only once", async () => {
    site = SITES["redirect"]!.out;
    await places().add(ACCOUNT);
    windows = [];
    expect(await places().signIn("place-example-com")).toBe(true);
    expect(await places({ windowOpen: () => true }).signIn("place-example-com")).toBe(true);
    expect(windows).toEqual(["place-example-com"]);
    await expect(places().signIn("anon")).rejects.toMatchObject({ code: "no_such_place" });
    expect(readFileSync(file, "utf8")).toContain("login_urls");
  });
});

describe("the window's browser", () => {
  const ID = "place-example-com";
  /** A file that looks like a browser to the check and cannot be started: its interpreter isn't there. */
  const broken = () => {
    const path = join(dir, "chrome");
    writeFileSync(path, "#!/made-up/nothing\n", { mode: 0o755 });
    return path;
  };
  const configure = async (binary: string) => {
    writeFileSync(file, `chrome_binary: ${binary}\n${readFileSync(file, "utf8")}`);
    await store.load();
    registry.updateConfig(store.current.config);
  };

  it("is the one the settings name, and says where it didn't start", async () => {
    const binary = broken();
    await configure(binary);
    const stop = vi.fn(async () => undefined);
    vi.spyOn(registry, "supervisor").mockReturnValue({ state: "running", browser: { contexts: () => [{}] }, stop } as never);
    const back = vi.spyOn(registry, "startProfileChrome").mockResolvedValue(undefined as never);
    site = SITES["redirect"]!.out;
    // The daemon's own way of opening the window, with no stand-in between it and the file.
    const own = daemonPlaces(store, registry, { screen: () => true, portBusy: async () => false, pressure: async () => 1, used: () => false, dataDir: (id) => `/made-up/data/${id}` });

    const why = `Chrome didn't start at ${binary}.`;
    await expect(own.add(ACCOUNT)).resolves.toMatchObject({ window: false, why });
    expect(await own.signIn(ID)).toBe(why);
    expect(stop).toHaveBeenCalled();
    expect(back).toHaveBeenCalledWith(ID);
    expect(registry.handoff(ID)).toBeFalsy();
    expect(registry.store.openChallenges(ID)).toEqual([]);
    expect((await own.view()).places[0]?.state).toBe("not_yet");
  });

  it("is refused before anything is written where the named file is not there", async () => {
    await configure("/made-up/chrome");
    await expect(daemonPlaces(store, registry, { screen: () => true }).add(ACCOUNT)).rejects.toMatchObject({ code: "no_chrome", message: "Chrome didn't start at /made-up/chrome." });
    expect(store.current.config.profiles).toHaveLength(1);
  });

  it("is never a real one under test: the opener takes a stand-in or nothing", () => {
    for (const binary of [undefined, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/true"]) {
      expect(() => startHandoff({ userDataDir: join(dir, "data"), url: ACCOUNT, ...(binary ? { binary } : {}) }), String(binary)).toThrow("no stand-in");
    }
  });
});

describe("reading a look", () => {
  it.each([
    ["the whole site called the sign-in page", "https://example.com/", "login_required", true],
    ["a redirect to another language with no form", "https://example.com/en/account", "unknown", true],
    ["a sign-in on another company's site", "https://example.auth0.com/login", "login_required", true],
    ["a failed visit", ACCOUNT, "error", false],
    ["the address itself with a box alone", ACCOUNT, "ok", true],
    ["an address too long to make a pattern of", `https://example.com/login/${"a".repeat(300_000)}`, "login_required", true],
  ] as const)("writes nothing for %s", (_name, url, result, box) => {
    expect(readLook(ACCOUNT, { url, result, box, form: null })).toEqual({ loginUrl: null, signedOutWhen: null, calibrated: false });
  });

  it("writes no sign-in address that would cover the page asked for", () => {
    expect(readLook("https://example.com/login/settings", { url: "https://example.com/login", result: "login_required", box: true, form: null })).toEqual({ loginUrl: null, signedOutWhen: null, calibrated: false });
  });
});

describe("a sign-in form that is no longer there", () => {
  const ID = "place-example-com";
  const at = (html: string) => (url: string) => ({ url, html });
  /** The same sign-in with new names, one that asks for the e-mail first, and an account page with an unmarked box for changing the password. */
  const CAN_NOT_TELL: [string, string][] = [
    ["renamed fields", '<form action="/session"><input type="email" name="login"><input type="password" name="pw"></form>'],
    ["the e-mail asked first", '<form action="/session"><input type="text" name="id" autocomplete="username webauthn"></form>'],
    ["a box for changing a password, not marked as new", '<h1>Your account</h1><form action="/password"><input type="password" name="current"></form>'],
  ];
  const open = () => registry.store.openChallenges(ID);
  const row = async () => (await places().view()).places[0]!;
  const later = () => new Promise((done) => setTimeout(done, 5));
  /** The sign-in card the window raises, which the stand-in for the window doesn't. */
  const card = () => registry.raiseChallenge({ profile: ID, kind: "login", url: ACCOUNT, reason: "made up", during: "operator" });
  const done = () => places({ windowOpen: () => true }).done(ID);

  async function added(kind: keyof typeof SITES = "sign-in form at the address"): Promise<void> {
    vi.spyOn(registry, "startProfileChrome").mockResolvedValue(undefined as never);
    site = SITES[kind]!.out;
    await places().add(ACCOUNT);
    card();
  }

  it.each(CAN_NOT_TELL)("can't tell on %s: nothing counts as signed in and no card closes", async (_name, html) => {
    await added();
    site = at(html);
    expect((await runKeepalive(registry, profile())).result).toBe("unknown");
    expect(open()).toHaveLength(1);
    expect(registry.store.firstSignIn(ID).worked_at).toBeNull();
  });

  it.each([
    ["neither a box nor a username field", "<h1>Welcome</h1>"],
    ["a form for a new password, its username to be seen", '<form><input autocomplete="username" value="me"><input type="password" name="old"><input type="password" autocomplete="new-password"></form>'],
    ["a box that is hidden", '<div hidden><form><input type="password" name="p"></form></div>'],
  ])("says only that the form is gone on %s", async (_name, html) => {
    await added();
    site = at(html);
    expect((await done()).body).toMatchObject({ auth: "ok" });
    expect(open()).toEqual([]);
    expect((await row()).state).toBe("no_form");
  });

  it("keeps the card after Done, shows what was seen and takes the person's word once", async () => {
    await added();
    site = at(CAN_NOT_TELL[2]![1]);
    expect((await done()).body).toMatchObject({ auth: "unknown", left_open: [expect.any(String)] });
    expect(registry.store.firstSignIn(ID).worked_at).toBeNull();
    expect(await row()).toMatchObject({ state: "asks", saw: expect.stringContaining("a password box or a username field") });

    await places().byWord(ID);
    expect(open()).toEqual([]);
    expect(await row()).toMatchObject({ state: "by_your_word", since: expect.any(String), judges: true });
    // Nothing in the settings misread, so nothing is taken out.
    expect(profile().keepalive?.signed_out_when).toBe(FORM);
    await expect(places().byWord(ID)).rejects.toMatchObject({ code: "no_look" });
    // A visit that can't tell changes nothing; a sign-out the form shows still asks, and the old word doesn't answer it.
    expect((await runKeepalive(registry, profile())).result).toBe("unknown");
    expect((await row()).state).toBe("by_your_word");
    await later();
    site = SITES["sign-in form at the address"]!.out;
    expect((await runKeepalive(registry, profile())).result).toBe("login_required");
    expect(await row()).toMatchObject({ state: "asks" });
    expect((await row()).saw).toBeUndefined();
    await expect(places().byWord(ID)).rejects.toMatchObject({ code: "no_look" });
  });

  it("takes out the form that Done still saw, and then judges by nothing", async () => {
    await added();
    expect((await done()).body).toMatchObject({ auth: "login_required" });
    expect((await row()).saw).toContain("the sign-in form was still there");
    await places().byWord(ID);
    expect([profile().keepalive?.signed_out_when, profile().keepalive?.calibrated, profile().login_urls]).toEqual([null, false, []]);
    expect(await row()).toMatchObject({ state: "by_your_word", judges: false });
    expect((await runKeepalive(registry, profile())).result).toBe("unknown");
    expect(open()).toEqual([]);
  });

  it("takes out the sign-in address that Done was still sent to", async () => {
    await added("redirect");
    expect((await done()).body).toMatchObject({ auth: "login_required" });
    expect((await row()).saw).toContain("sent onebrowser to its sign-in page");
    await places().byWord(ID);
    expect([profile().login_urls, profile().keepalive?.calibrated]).toEqual([[], false]);
  });

  it("offers nothing for a sign-out found later", async () => {
    await added();
    site = at(CAN_NOT_TELL[0]![1]);
    await done();
    // Signed in after all, then signed out again some time later: the look above is not about this card.
    site = signedIn;
    await runKeepalive(registry, profile());
    expect(open()).toEqual([]);
    await later();
    site = SITES["sign-in form at the address"]!.out;
    await runKeepalive(registry, profile());
    expect((await row()).state).toBe("asks");
    expect((await row()).saw).toBeUndefined();
  });

  it("has a Done only where a window is open", async () => {
    await added();
    await expect(places().done(ID)).rejects.toMatchObject({ code: "no_window" });
    await expect(places().done("anon")).rejects.toMatchObject({ code: "no_such_place" });
  });

  it("leaves every other profile's Done as it was", async () => {
    await added();
    registry.raiseChallenge({ profile: "anon", kind: "login", url: ACCOUNT, reason: "made up", during: "operator" });
    const done = await finishHandoffFor(registry, "anon", { probe: async () => ({ result: "unknown", seen: { box: true } }) });
    expect(done.body).toMatchObject({ auth: "unknown" });
    expect(done.body).not.toHaveProperty("left_open");
    expect(registry.store.openChallenges("anon")).toEqual([]);
    expect(registry.store.queryEvents({ type: "place.look" })).toEqual([]);
  });
});
