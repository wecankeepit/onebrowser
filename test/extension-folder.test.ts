/** onebrowser's extension for a person who loads it by hand (docs/chrome-guide.md): its folder, the guide's routes and parts, how it loads itself again, and the Mac's double click. No browser is started. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterAll, describe, expect, it, vi } from "vitest";
import { registerExtensionRoutes } from "../src/api/extension-folder.ts";
import { ExtensionFolder, TRIALS } from "../src/extension-folder.ts";
import { HANDOFF_ORIGIN } from "../src/seats/handoff.ts";
import { PageLine, registerPageRoute } from "../src/seats/page-line.ts";
import { isChrome, keysFor, partFor } from "../src/ui/chrome-view.js";
// @ts-expect-error a plain script, no types
import { lineFrom, makeStarter, STARTER, starterText } from "../scripts/mac-starter.mjs";
// @ts-expect-error a plain script, no types
import { committedAllowed, installLine } from "../scripts/pack.mjs";

const work = mkdtempSync(join(tmpdir(), "extension-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));
const home = () => mkdtempSync(join(work, "home-"));
const manifest = JSON.parse(readFileSync("extension/manifest.json", "utf8")) as Record<string, any>;

describe("the extension", () => {
  it("goes into a download without its two trials", () => {
    for (const name of readdirSync("extension")) expect(committedAllowed(`extension/${name}`), name).toBe(!TRIALS.includes(name) && name !== "README.md");
  });
});

const folder = (deps: Partial<ConstructorParameters<typeof ExtensionFolder>[0]>) => new ExtensionFolder({ port: () => 7700, connected: () => false, ...deps });

describe("the folder", () => {
  it("holds the files with this computer's port, by a name a person can find", () => {
    const at = home();
    const button = folder({ port: () => 7799, home: at });
    expect(button.placed).toBeNull();
    // With no folder: the version of these files, for an extension loaded from onebrowser's own.
    expect(button.offered).toBe(manifest["version"]);
    button.place();
    expect(readdirSync(button.folder).sort()).toEqual(readdirSync("extension").filter((name) => !TRIALS.includes(name) && name !== "README.md").sort());
    for (const name of ["manifest.json", "worker.js", "bridge.js", "away.html"]) expect(readFileSync(join(button.folder, name), "utf8"), name).toContain("127.0.0.1:7799");
    for (const name of readdirSync(button.folder)) expect(readFileSync(join(button.folder, name), "latin1"), name).not.toContain("127.0.0.1:7700");
    expect(button.placed).toBe(manifest["version"]);
  });

  it("offers the version these files had when the daemon started, not one an update writes meanwhile", () => {
    const codeRoot = home();
    mkdirSync(join(codeRoot, "extension"));
    const file = join(codeRoot, "extension", "manifest.json");
    writeFileSync(file, JSON.stringify({ ...manifest, version: "1.0.0" }));
    const running = folder({ home: home(), codeRoot });
    writeFileSync(file, JSON.stringify({ ...manifest, version: "1.0.1" }));
    expect(running.offered).toBe("1.0.0");
    expect(folder({ home: home(), codeRoot }).offered).toBe("1.0.1");
    expect(folder({ home: home(), codeRoot: home() }).offered).toBeNull();
  });

  it("holds the same extension, less the trials and the one site only they ran on", () => {
    const button = folder({ home: home() });
    button.place();
    const placed = JSON.parse(readFileSync(join(button.folder, "manifest.json"), "utf8")) as Record<string, any>;
    for (const part of ["key", "version", "name", "permissions", "host_permissions"]) expect(placed[part]).toEqual(manifest[part]);
    const scripts = (of: Record<string, any>) => (of["content_scripts"] as { js: string[] }[]).flatMap((part) => part.js);
    expect(scripts(placed)).toEqual(scripts(manifest).filter((name) => !TRIALS.includes(name)));
    // Whatever the manifest names is there.
    for (const name of [...scripts(placed), placed["background"].service_worker, ...placed["web_accessible_resources"][0].resources]) expect(existsSync(join(button.folder, name)), name).toBe(true);
    expect(JSON.stringify(placed)).not.toMatch(/myactivity|history/);
  });

  it("is brought up to date at a start where it is there, and made at none", () => {
    const button = folder({ home: home() });
    button.refresh();
    expect(existsSync(button.folder)).toBe(false);
    button.place();
    const file = join(button.folder, "manifest.json");
    writeFileSync(file, readFileSync(file, "utf8").replace(manifest["version"], "0.0.1"));
    expect(button.placed).toBe("0.0.1");
    button.refresh();
    expect(button.placed).toBe(manifest["version"]);
  });

  it("leaves a folder or a link of that name alone where it isn't its own", () => {
    const at = home();
    const button = folder({ home: at });
    mkdirSync(button.folder);
    writeFileSync(join(button.folder, "mine.txt"), "mine");
    button.refresh();
    expect(() => button.place()).toThrow(/isn't onebrowser's/);
    expect(readdirSync(button.folder)).toEqual(["mine.txt"]);
    const linked = folder({ home: home() });
    symlinkSync(at, linked.folder);
    expect(() => linked.place()).toThrow(/isn't onebrowser's/);
  });

  it("opens the guide in Chrome through a file of this account's own, with the code on no command line", async () => {
    for (const [platform, first] of [["darwin", "/usr/bin/open"], ["linux", "systemd-run"]] as const) {
      const at = home();
      const run = vi.fn(async (_file: string, _args: string[]) => undefined);
      await folder({ home: at, platform, chrome: () => "/opt/chrome", run }).guideInChrome("SECRETCODE");
      const page = join(at, "onebrowser-sign-in.html");
      expect(run.mock.calls[0]![0]).toBe(first);
      expect(JSON.stringify(run.mock.calls)).not.toContain("SECRETCODE");
      expect(run.mock.calls[0]![1]).toContain(page);
      expect(readFileSync(page, "utf8")).toContain("/ui/chrome.html#code=SECRETCODE");
      expect(statSync(page).mode & 0o777).toBe(0o600);
    }
  });

  it("takes that file away and says what to do where Chrome can't be opened", async () => {
    const at = home();
    const button = folder({ home: at, platform: "darwin", chrome: () => "/x", run: async () => Promise.reject(new Error("no")) });
    await expect(button.guideInChrome("CODE")).rejects.toThrow(/Open it yourself/);
    expect(existsSync(join(at, "onebrowser-sign-in.html"))).toBe(false);
  });
});

describe("the routes", () => {
  const made = (operator = true) => {
    const run = vi.fn(async () => undefined);
    const line = new PageLine(() => false);
    const button = folder({ home: home(), platform: "darwin", chrome: () => "/x", connected: () => line.present, run });
    const app = Fastify();
    registerPageRoute(app, line, { others: async () => false }, () => "a-code", () => button.placed);
    registerExtensionRoutes(app, { folder: button, code: () => "a-code", operatorHere: async () => operator });
    const look = async () => (await app.inject({ method: "POST", url: "/api/seat-page", headers: { origin: HANDOFF_ORIGIN }, payload: { look: true, id: "a".repeat(32), v: "0.0.1" } })).json();
    return { app, button, run, look };
  };

  it("sees the extension by its first look, and names the version in the folder to it where there is one", async () => {
    const { app, button, look } = made();
    const connected = async () => (await app.inject({ url: "/api/extension" })).json().connected;
    expect(await connected()).toBe(false);
    expect(await look()).toEqual({ every: 5 });
    expect(await connected()).toBe(true);
    button.place();
    expect(await look()).toEqual({ every: 5, version: manifest["version"] });
  });

  it("does the guide's presses for the owner, on this computer, from its own page", async () => {
    const { app, button, run } = made();
    const press = (what: string, more: object = {}) => app.inject({ method: "POST", url: `/api/extension/${what}`, ...more });
    expect((await press("place", { headers: { origin: "https://example.org", "sec-fetch-site": "cross-site" } })).statusCode).toBe(403);
    expect((await press("place", { remoteAddress: "192.168.1.9" })).statusCode).toBe(409);
    expect(existsSync(button.folder)).toBe(false);
    expect((await press("show")).statusCode).toBe(200);
    expect(run).toHaveBeenCalledWith("/usr/bin/open", [button.folder]);
    expect((await made(false).app.inject({ method: "POST", url: "/api/extension/place" })).statusCode).toBe(403);
  });
});

describe("the guide", () => {
  it("shows what a person needs now, and ends only once an AI has answered", () => {
    const view = { connected: false, chrome: true };
    const at = { here: true, chromeHere: true, view, answered: false };
    expect(partFor(at)).toBe("steps");
    expect(partFor({ ...at, chromeHere: false })).toBe("other-browser");
    expect(partFor({ ...at, chromeHere: false, view: { connected: false, chrome: false } })).toBe("get-chrome");
    expect(partFor({ ...at, here: false })).toBe("elsewhere");
    expect(partFor({ ...at, view: { connected: true, chrome: true } })).toBe("ai");
    expect(partFor({ ...at, view: { connected: true, chrome: true }, answered: true })).toBe("done");
  });

  it("has every element the question box's code looks for", () => {
    const page = readFileSync("src/ui/chrome.html", "utf8");
    const named = [...readFileSync("src/ui/ask.js", "utf8").matchAll(/"(ask-[a-z]+)"/g)].map((m) => m[1]!);
    expect(named.length).toBeGreaterThan(9);
    for (const id of named) expect(page, id).toContain(`id="${id}"`);
  });

  it("knows Chrome from the browsers made of it", () => {
    const of = (...brands: string[]) => isChrome({ userAgentData: { brands: brands.map((brand) => ({ brand })) } });
    expect(of("Not_A Brand", "Chromium", "Google Chrome")).toBe(true);
    expect(of("Chromium", "Not)A;Brand")).toBe(true);
    expect(of("Chromium", "Microsoft Edge", "Not_A Brand")).toBe(false);
    expect(isChrome({})).toBe(false);
    expect(keysFor("macOS")).toContain("Command");
    expect(keysFor("Linux")).toContain("Ctrl");
  });
});

describe("the Mac's double click", () => {
  const sum = "a".repeat(64);
  const put = (arch: string, base: string | undefined = "https://example.org/get") => {
    const file = join(work, `onebrowser-0.1.0-abc-darwin-${arch}.install.txt`);
    writeFileSync(file, `${installLine({ base, name: `onebrowser-0.1.0-abc-darwin-${arch}`, sum, os: "darwin", needMb: 1000 })}\n`);
    return file;
  };

  it("holds the packer's own lines, one for each processor, in a zip that keeps it startable", () => {
    const files = [put("arm64"), put("x64")];
    const zip = makeStarter(files, join(work, "out"));
    const to = join(work, "unzipped");
    execFileSync("unzip", ["-q", zip, "-d", to]);
    expect(readdirSync(to)).toEqual([STARTER]);
    expect(statSync(join(to, STARTER)).mode & 0o111).not.toBe(0);
    const text = readFileSync(join(to, STARTER), "utf8");
    for (const file of files) expect(text).toContain(readFileSync(file, "utf8").trim());
    expect(text).not.toContain("xattr");
    execFileSync("bash", ["-n", join(to, STARTER)]);
  });

  it("makes a trial that carries the download, checks it all the same, and fetches nothing", () => {
    const name = "onebrowser-0.1.0-abc-darwin-arm64";
    const at = mkdtempSync(join(work, "trial-"));
    mkdirSync(join(at, name));
    writeFileSync(join(at, name, "setup.sh"), 'echo "setup ran"; touch "$RAN"\n');
    const archive = join(at, `${name}.tar.gz`);
    execFileSync("tar", ["-czf", archive, "-C", at, name]);
    const own = createHash("sha256").update(readFileSync(archive)).digest("hex");
    writeFileSync(join(at, `${name}.install.txt`), installLine({ name, sum: own, os: "darwin", needMb: 1 }));
    const to = join(at, "a folder");
    execFileSync("unzip", ["-q", makeStarter([archive], join(at, "out"), { trial: true }), "-d", to]);
    expect(readdirSync(to).sort()).toEqual([STARTER, `${name}.tar.gz`].sort());
    const text = readFileSync(join(to, STARTER), "utf8");
    expect(text).not.toContain("curl");
    // Run for real with stand-ins for the Mac's own two commands.
    const bin = join(at, "bin");
    mkdirSync(bin);
    for (const [cmd, body] of [["sysctl", "echo 1"], ["shasum", 'shift 2; exec sha256sum "$@"'], ["clear", ":"]]) writeFileSync(join(bin, cmd!), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    const run = () => execFileSync("bash", [join(to, STARTER)], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { PATH: `${bin}:/usr/bin:/bin`, TMPDIR: at, RAN: join(at, "ran") } });
    expect(run()).toContain("onebrowser is installed");
    expect(existsSync(join(at, "ran"))).toBe(true);
    rmSync(join(at, "ran"));
    writeFileSync(join(to, `${name}.tar.gz`), "something else");
    expect(run()).toContain("was not installed");
    expect(existsSync(join(at, "ran"))).toBe(false);
    // An install.txt that isn't this archive's.
    writeFileSync(archive, "x");
    expect(() => makeStarter([archive], join(at, "out"), { trial: true })).toThrow(/isn't the one made with it/);
  });

  it("says so on a Mac it has nothing for, and takes no line without an address", () => {
    expect(starterText([lineFrom(put("arm64"))])).toContain("isn't for a Mac with an Intel processor");
    const file = join(work, "onebrowser-0.1.0-abc-darwin-x64.install.txt");
    writeFileSync(file, installLine({ name: "onebrowser-0.1.0-abc-darwin-x64", sum, os: "darwin" }));
    expect(() => lineFrom(file)).toThrow(/no address/);
  });
});
