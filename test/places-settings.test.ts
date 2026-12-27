/** A place added from the page: which addresses are taken, what is written into the settings, and how the file is changed. */
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { firstConfigText } from "../src/config/first.ts";
import { parseConfig } from "../src/config/load.ts";
import { ConfigStore } from "../src/config/store.ts";
import { changeSettings, PlaceRefused, placeId, readAddress, withLook, withoutMisread, withoutPlace, withPlace } from "../src/places/settings.ts";
import { resolveProfile } from "../src/policy/resolve.ts";

const code = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    return (error as PlaceRefused).code;
  }
  return "taken";
};
const GAZETTE = readAddress("https://www.dailygazette.example.com/account");
const first = firstConfigText("new-mac");

describe("the address", () => {
  it("keeps the page and drops what could hold a secret", () => {
    expect(readAddress(" https://www.dailygazette.com/account?token=abc#x ")).toEqual({ url: "https://www.dailygazette.com/account", domain: "dailygazette.com" });
    expect(readAddress("dailygazette.co.uk/me")).toEqual({ url: "https://dailygazette.co.uk/me", domain: "dailygazette.co.uk" });
  });

  it.each([
    "http://dailygazette.com/", "ftp://dailygazette.com/", "javascript:alert(1)", "file:///etc/passwd",
    "https://me@dailygazette.com/", "https://me:secret@dailygazette.com/", "me:secret@dailygazette.com",
    "https://127.0.0.1/", "https://2130706433/", "https://0x7f.1/", "https://[::1]/", "https://10.0.0.2/", "https://100.101.102.103/",
    "https://localhost/", "https://printer/", "https://nas.local/", "https://box.internal/", "https://router.lan/", "https://a.home.arpa/", "https://x.localhost/",
    "https://desk.tail1234.ts.net/", "https://ts.net/", "https://desk.tail1234.TS.NET./",
    "https://daily gazette.com/", "https://dailygazette.com\\@evil.com/", "", "   ", 7, null,
  ])("refuses %j", (address) => {
    expect(() => readAddress(address)).toThrow(PlaceRefused);
  });

  it("refuses Google's own sites", () => {
    for (const address of ["https://www.google.com/", "https://mail.google.com/", "https://youtube.com/account", "https://accounts.google.co.uk/", "https://gmail.com/", "https://www.googlemail.com/mail"]) {
      expect(code(() => readAddress(address)), address).toBe("google");
    }
  });
});

describe("a name shared with other people's sites", () => {
  it.each(["https://alice.github.io/account", "https://someone.blogspot.com/", "https://app.herokuapp.com/me", "https://co.uk/", "https://github.io/"])("refuses %s", (address) => {
    expect(code(() => readAddress(address))).toBe("bad_address");
  });
});

describe("what a place is", () => {
  const made = withPlace(first, GAZETTE);
  const place = (text: string) => {
    const found = parseConfig(text).profiles.find((p) => p.id === made.id)!;
    return found.class === "subs" && found.place === true;
  };

  it("is an entry with the shape the page writes, before and after the first look", () => {
    expect(place(made.text)).toBe(true);
    expect(place(withLook(made.text, made.id, { loginUrl: "https://example.com/signin*", signedOutWhen: null, calibrated: true }))).toBe(true);
    expect(place(withLook(made.text, made.id, { loginUrl: null, signedOutWhen: 'form:has(input[type="password" i]:visible)', calibrated: true }))).toBe(true);
  });

  it.each([
    ["a figure of its own", "    idle_after: 2h\n", "    idle_after: 1h\n"],
    ["a line more", "    idle_after: 2h\n", "    idle_after: 2h\n    enabled: true\n"],
    ["sessions granted", "    grant_sessions: false\n", "    grant_sessions: true\n"],
    ["another site's name", "domains: [example.com]", "domains: [example.org]"],
    ["a line less", "    grant_sessions: false\n", ""],
  ])("is not one written by hand, with %s", (_what, from, to) => {
    const theirs = made.text.replace(from, to);
    expect(theirs).not.toBe(made.text);
    expect(place(theirs)).toBe(false);
    expect(code(() => withoutPlace(theirs, made.id))).toBe("no_such_place");
  });
});

describe("what is written", () => {
  it("adds one sign-in that no program can reach, and leaves every other line as it was", () => {
    const made = withPlace(first, GAZETTE);
    expect(made.id).toBe("place-example-com");
    expect(made.text.startsWith(first)).toBe(true);
    const config = parseConfig(made.text);
    const place = config.profiles.find((p) => p.id === made.id)!;
    expect(place).toMatchObject({ class: "subs", cdp_port: 7711, enabled: true, domains: ["example.com"], signin_url: GAZETTE.url, grant_sessions: false, reachable_by_consumers: false });
    expect(place.class === "subs" && place.keepalive).toMatchObject({ url: GAZETTE.url, calibrated: false });
    // The defaults' figures, as every other profile has them.
    expect(place.pacing).toEqual(config.profiles[0]!.pacing);
    expect(made.text).not.toContain("pacing");
    // The site leaves the browser that is signed in to nothing.
    expect(resolveProfile("https://example.com/story", config.profiles).profile).toBe(made.id);
  });

  it("keeps the first browser when the file has no list, and adds nothing to one in brackets", () => {
    const none = withPlace("version: 1\n", GAZETTE);
    expect(parseConfig(none.text).profiles.map((p) => p.id)).toEqual(["anon", none.id]);
    expect(code(() => withPlace("version: 1\nprofiles: [{ id: anon, class: anon, cdp_port: 7710 }]\n", GAZETTE))).toBe("settings");
  });

  it("puts the entry into a list that other things follow, and takes it out again to the byte", () => {
    const before = `${first}  # said of the list's end\n\ndefaults:   # theirs\n  on_challenge: notify\n`;
    const made = withPlace(before, GAZETTE);
    expect(parseConfig(made.text).profiles.map((p) => p.id)).toEqual(["anon", made.id]);
    expect(withoutPlace(made.text, made.id)).toBe(before);
    const looked = withLook(made.text, made.id, { loginUrl: "https://www.dailygazette.example.com/signin*", signedOutWhen: null, calibrated: true });
    expect(looked.startsWith(first)).toBe(true);
    expect(looked.endsWith("\ndefaults:   # theirs\n  on_challenge: notify\n")).toBe(true);
    expect(withoutPlace(looked, made.id)).toBe(before);
  });

  it("takes the first port nothing has, by the settings or on the computer", () => {
    const made = withPlace(first, GAZETTE, (port) => port === 7711);
    expect(parseConfig(made.text).profiles.find((p) => p.id === made.id)!.cdp_port).toBe(7712);
    expect(code(() => withPlace(first, GAZETTE, () => true))).toBe("full");
  });

  it("refuses a site the settings already hold, however it is written", () => {
    const byHand = `${first}  - { id: daily, class: subs, cdp_port: 7720, enabled: false, domains: [example.com] }\n`;
    expect(code(() => withPlace(byHand, GAZETTE))).toBe("held");
    const made = withPlace(first, GAZETTE);
    expect(code(() => withPlace(made.text, readAddress("https://example.com/other")))).toBe("added");
  });

  it("gives the site back when taken away, and takes it up again under the same id", () => {
    const made = withPlace(first, GAZETTE);
    const off = withoutPlace(made.text, made.id);
    expect(off).toBe(first);
    expect(resolveProfile("https://example.com/story", parseConfig(off).profiles).profile).toBe("anon");
    expect(withPlace(off, readAddress("https://example.com/me")).id).toBe(made.id);
    expect(code(() => withoutPlace(first, "anon"))).toBe("no_such_place");
  });

  it("writes what the first look found, and no more", () => {
    const made = withPlace(first, GAZETTE);
    const form = 'form[action="/session"]:has(input[type="password" i]:visible):has(input[name="email"]:visible)';
    const told = parseConfig(withLook(made.text, made.id, { loginUrl: null, signedOutWhen: form, calibrated: true })).profiles.find((p) => p.id === made.id)!;
    expect(told.class === "subs" && [told.login_urls, told.keepalive?.calibrated, told.keepalive?.signed_out_when]).toEqual([[], true, form]);
    expect(withLook(made.text, made.id, { loginUrl: null, signedOutWhen: null, calibrated: false })).toBe(made.text);
    const found = parseConfig(withLook(made.text, made.id, { loginUrl: "https://example.com/signin*", signedOutWhen: null, calibrated: true })).profiles.find((p) => p.id === made.id)!;
    expect(found.class === "subs" && found.login_urls).toEqual(["https://example.com/signin*"]);
  });

  it("gives a site added again an id its browser has no data under", () => {
    const again = withPlace(first, GAZETTE, () => false, (id) => id === "place-example-com" || id === "place-example-com-2");
    expect(again.id).toBe("place-example-com-3");
    const found = parseConfig(again.text).profiles.find((p) => p.id === again.id)!;
    expect(found.class === "subs" && found.place).toBe(true);
    expect(code(() => withPlace(again.text, GAZETTE))).toBe("added");
  });

  it("gives a long name an id of its own", () => {
    const a = placeId("the-very-long-name-of-a-newspaper.com");
    const b = placeId("the-very-long-name-of-a-newspaper.org");
    expect(a.length).toBeLessThanOrEqual(32);
    expect(a).not.toBe(b);
    for (const turn of [2, 99]) expect(placeId("the-very-long-name-of-a-newspaper.com", turn).length).toBeLessThanOrEqual(32);
  });
});

describe("changing the file", () => {
  let dir: string;
  let file: string;
  let store: ConfigStore;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "onebrowser-places-"));
    file = join(dir, "profiles.yaml");
    writeFileSync(file, first, { mode: 0o600 });
    store = new ConfigStore(file);
    await store.load();
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("writes it beside, renames it over, keeps it its owner's alone and reloads", async () => {
    chmodSync(file, 0o644);
    await changeSettings(store, (before) => withPlace(before, GAZETTE));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(store.current.config.profiles.map((p) => p.id)).toEqual(["anon", "place-example-com"]);
  });

  it("keeps a copy of the old file beside it before each write, its owner's alone, with the time in its name", async () => {
    const texts = [readFileSync(file, "utf8")];
    await changeSettings(store, (before) => withPlace(before, GAZETTE));
    texts.push(readFileSync(file, "utf8"));
    await changeSettings(store, (before) => ({ text: withoutPlace(before, "place-example-com"), id: "place-example-com", how: "remove" }));
    const copies = readdirSync(dir).filter((name) => name !== "profiles.yaml");
    expect(copies).toHaveLength(2);
    for (const name of copies) {
      expect(name).toMatch(/^profiles\.yaml\.before-place-\d{8}T\d{9}Z-[0-9a-f]{4}$/);
      expect(statSync(join(dir, name)).mode & 0o777).toBe(0o600);
    }
    expect(copies.map((name) => readFileSync(join(dir, name), "utf8")).sort()).toEqual([...texts].sort());
  });

  const URL_ = "https://example.com/account";
  const ONE_LINE = `{ id: place-example-com, class: subs, cdp_port: 7711, domains: [example.com], signin_url: "${URL_}", keepalive: { every: 5d, url: "${URL_}", calibrated: false }, grant_sessions: false, idle_after: 2h }`;
  it.each([
    ["the whole list on one line", `version: 1\nprofiles: [{ id: anon, class: anon, cdp_port: 7710 }, ${ONE_LINE}]\n`],
    ["the entry sharing its line", `version: 1\nprofiles: [{ id: anon, class: anon, cdp_port: 7710 },\n  { id: other, class: subs, cdp_port: 7712, domains: [example.org] }, ${ONE_LINE}]\n`],
  ])("takes nothing with the place where the list is written in brackets: %s", async (_what, theirs) => {
    expect(parseConfig(theirs).profiles.find((p) => p.id === "place-example-com")).toMatchObject({ place: true });
    writeFileSync(file, theirs);
    store = new ConfigStore(file);
    await store.load();
    const run = changeSettings(store, (before) => ({ text: withoutPlace(before, "place-example-com"), id: "place-example-com", how: "remove" }));
    await expect(run).rejects.toMatchObject({ code: "settings" });
    expect(readFileSync(file, "utf8")).toBe(theirs);
    expect(readdirSync(dir)).toEqual(["profiles.yaml"]);
  });

  it.each([
    ["another profile gone", (text: string) => text.replace(/  - \{ id: anon[^\n]*\n/, "")],
    ["a setting of the daemon's changed", (text: string) => `${text}defaults:\n  on_challenge: notify\n`],
  ])("stops where a change would do more than it says: %s", async (_what, more) => {
    const before = readFileSync(file, "utf8");
    const run = changeSettings(store, (text) => {
      const made = withPlace(text, GAZETTE);
      return { ...made, text: more(made.text) };
    });
    await expect(run).rejects.toMatchObject({ code: "settings" });
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("stops when the file changed since it was read, and leaves what is there", async () => {
    const theirs = `${first}# a line added by hand\n`;
    const run = changeSettings(store, (before) => withPlace(before, GAZETTE), async () => writeFileSync(file, theirs));
    await expect(run).rejects.toMatchObject({ code: "changed" });
    expect(readFileSync(file, "utf8")).toBe(theirs);
    expect(readdirSync(dir)).toEqual(["profiles.yaml"]);
  });

  it("quotes nothing of a file it can't read or won't accept", async () => {
    for (const broken of ["version: 1\nsecret-word-in-the-file: [\n", "version: 1\ndaemon:\n  port: secret-word-in-the-file\n"]) {
      writeFileSync(file, broken);
      const error = await changeSettings(store, (before) => withPlace(before, GAZETTE)).then(() => null, (e: PlaceRefused) => e);
      expect(error?.code).toBe("settings");
      expect(error?.message).not.toContain("secret-word");
      expect(readFileSync(file, "utf8")).toBe(broken);
    }
  });

  it("starts from the settings it is running on where there is no file", async () => {
    rmSync(file);
    await changeSettings(store, (before) => withPlace(before, GAZETTE));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(parseConfig(readFileSync(file, "utf8")).profiles).toHaveLength(2);
  });
});

describe("the person's word over a look", () => {
  const FORM = 'form:has(input[type="password" i]:visible)';
  const made = withPlace(first, GAZETTE, () => false, () => false);
  const both = withLook(made.text, made.id, { loginUrl: "https://www.dailygazette.example.com/signin*", signedOutWhen: FORM, calibrated: true });
  const read = (text: string) => {
    const profile = parseConfig(text).profiles.find((p) => p.id === made.id)!;
    if (profile.class !== "subs") throw new Error("not a subscription profile");
    return [profile.keepalive?.signed_out_when, profile.login_urls.length, profile.keepalive?.calibrated];
  };

  it.each([
    ["the form alone", { form: true, address: false }, [null, 1, true]],
    ["the address alone", { form: false, address: true }, [FORM, 0, true]],
    ["both", { form: true, address: true }, [null, 0, false]],
  ])("takes out %s when that is what misread, and the entry is still a place", (_name, misread, left) => {
    const text = withoutMisread(both, made.id, misread);
    expect(read(text)).toEqual(left);
    expect(withoutPlace(text, made.id)).toBe(first);
  });
});
