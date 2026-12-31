/**
 * The way in without a token: the command and the app menu entry the setup makes, what the menu shows when it fails, the page's words about them, and
 * a page opened as `localhost` going to 127.0.0.1. Every program here is a stand-in in a temporary folder; no browser, dialog or notification is started.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error a script, run by node as it is
import { addEntries, fromMenu, removeEntries, tell } from "../scripts/open-page.mjs";
import { buildApp } from "../src/api/server.ts";
import { firstConfigText } from "../src/config/first.ts";
import { ConfigStore } from "../src/config/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { canAsk, tradeCode } from "../src/ui/sign-in.js";
import { TEST_QUIET_FILE } from "./helpers.ts";

let root: string;
let home: string;
let prefix: string;
let config: string;
let said: string[];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "onebrowser-way-"));
  // A space, a quote and a dollar, which a home folder may hold.
  home = join(root, "An O'Hara $home");
  prefix = join(home, "data dir/app");
  config = join(home, ".config/onebrowser/profiles.yaml");
  mkdirSync(home, { recursive: true });
  said = [];
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const put = (path: string, text: string, mode = 0o644) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, { mode });
};
const read = (path: string) => readFileSync(path, "utf8");
const add = (platform: string, over: Record<string, unknown> = {}) => addEntries({ home, prefix, config, platform, env: { HOME: home }, say: (line: string) => said.push(line), ...over });
const remove = (platform: string, over: Record<string, unknown> = {}) => removeEntries({ home, prefix, platform, env: { HOME: home }, ...over });
const FILES: Record<string, string[]> = {
  darwin: [".local/bin/onebrowser", "Applications/onebrowser.app/Contents/MacOS/onebrowser", "Applications/onebrowser.app/Contents/Info.plist"],
  linux: [".local/bin/onebrowser", ".local/share/applications/onebrowser.desktop"],
};
/** A stand-in for the download's Node: it writes down what it was asked to run. */
const node = () => put(join(prefix, "current/runtime/bin/node"), `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done >'${root}/ran'\nprintf '%s\\n' "$HOME" >>'${root}/ran'\n`, 0o755);
const run = (file: string, args: string[] = [], env: Record<string, string> = {}) => spawnSync("/bin/sh", [file, ...args], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: home, ...env } });

describe.each(["darwin", "linux"])("the command and the menu entry on %s", (platform) => {
  const files = () => FILES[platform]!.map((file) => join(home, file));

  it("are written, hold no key and no code, and go again", () => {
    add(platform);
    for (const file of files()) expect(read(file), file).not.toMatch(/token|code=|Bearer/i);
    expect(said).toEqual([]);
    // A second run, which every update is, writes them again.
    add(platform);
    expect(said).toEqual([]);
    remove(platform);
    for (const file of files()) expect(existsSync(file), file).toBe(false);
    expect(existsSync(join(home, "Applications/onebrowser.app"))).toBe(false);
  });

  it("leave another's file alone, say so, and uninstall takes only their own", () => {
    for (const taken of files().filter((file) => !file.endsWith("Info.plist"))) put(taken, "somebody's own\n");
    add(platform);
    expect(said).toHaveLength(2);
    expect(said.join(" ")).toContain(join(home, ".local/bin/onebrowser"));
    for (const taken of files().filter((file) => !file.endsWith("Info.plist"))) expect(read(taken)).toBe("somebody's own\n");
    remove(platform);
    for (const taken of files().filter((file) => !file.endsWith("Info.plist"))) expect(read(taken)).toBe("somebody's own\n");
  });

  it("leave another installation's alone, one whose folder's name only starts the same included", () => {
    add(platform, { prefix: `${prefix}-2` });
    const before = files().map(read);
    add(platform);
    expect(said).toHaveLength(2);
    remove(platform);
    expect(files().map(read)).toEqual(before);
  });

  it("run the page's opener through the link every update switches", () => {
    node();
    add(platform);
    const command = join(home, ".local/bin/onebrowser");
    expect(statSync(command).mode & 0o111).not.toBe(0);
    for (const args of [[], ["open"]]) {
      rmSync(join(root, "ran"), { force: true });
      expect(run(command, args).status).toBe(0);
      expect(read(join(root, "ran")).trim().split("\n")).toEqual([join(prefix, "current/app/scripts/open-page.mjs"), "--config", config, home]);
    }
    expect(run(command, ["delete"])).toMatchObject({ status: 2, stderr: "usage: onebrowser [open | start | stop | restart | help]\n" });
  });

  it("start and stop it through the same link, with the folder and the service they may touch", () => {
    node();
    add(platform, { service: "/a b/it's.service" });
    const command = join(home, ".local/bin/onebrowser");
    for (const args of [["start"], ["stop"], ["restart", "--anyway"], ["help"], ["--help"], ["-h"]]) {
      expect(run(command, args).status).toBe(0);
      expect(read(join(root, "ran")).trim().split("\n")).toEqual([join(prefix, "current/app/scripts/start-stop.mjs"), "--prefix", prefix, "--config", config, "--service", "/a b/it's.service", ...args, home]);
    }
  });
});

describe("the app menu's entry itself", () => {
  it("on a Mac runs the opener as from the menu, a trial's home named where it isn't the person's own", () => {
    node();
    add("darwin", { env: { HOME: "/made-up/own" } });
    expect(run(join(home, "Applications/onebrowser.app/Contents/MacOS/onebrowser"), [], { HOME: "/made-up/own" }).status).toBe(0);
    expect(read(join(root, "ran")).trim().split("\n")).toEqual([join(prefix, "current/app/scripts/open-page.mjs"), "--config", config, "--menu", home]);
    expect(read(join(home, "Applications/onebrowser.app/Contents/Info.plist"))).toContain("<key>CFBundleExecutable</key><string>onebrowser</string>");
  });

  it("on Linux quotes each part of its line, and goes where the menus look", () => {
    add("linux");
    const entry = read(join(home, ".local/share/applications/onebrowser.desktop"));
    const quoted = (text: string) => `"${text.replace("$", "\\\\$")}"`;
    expect(entry).toContain(`Exec=${[join(prefix, "current/runtime/bin/node"), join(prefix, "current/app/scripts/open-page.mjs"), "--config", config, "--menu"].map(quoted).join(" ")}\n`);
    expect(entry).toContain("Terminal=false");
  });

  it("on Linux writes a backslash four times, and puts `env` in front of a path that holds a percent", () => {
    const odd = join(root, "a\\b 100%");
    add("linux", { home: odd, prefix: join(odd, "app"), env: { HOME: odd } });
    const entry = read(join(odd, ".local/share/applications/onebrowser.desktop"));
    expect(entry).toContain(`Exec="env" "${join(root, "a")}\\\\\\\\b 100%%/app/current/runtime/bin/node" `);
  });

  const beside = (platform: string) => FILES[platform]!.map((file) => `${join(home, file)}.new`);
  it.each(["darwin", "linux"])("on %s touches nothing that stands beside what it writes", (platform) => {
    for (const path of beside(platform)) put(path, "somebody's own\n");
    add(platform);
    for (const path of beside(platform)) expect(read(path), path).toBe("somebody's own\n");
    for (const file of FILES[platform]!) expect(readdirSync(dirname(join(home, file))).filter((name) => name.endsWith(".tmp")), file).toEqual([]);
  });

  describe("with XDG_DATA_HOME naming another folder", () => {
    const xdg = () => ({ HOME: home, XDG_DATA_HOME: join(root, "xdg") });
    const at = () => ({ named: join(root, "xdg/applications/onebrowser.desktop"), usual: join(home, ".local/share/applications/onebrowser.desktop") });

    it("puts a new entry there", () => {
      add("linux", { env: xdg() });
      expect([existsSync(at().named), existsSync(at().usual)]).toEqual([true, false]);
    });

    it("writes where this installation's entry already is, and uninstall finds it there", () => {
      add("linux");
      put(at().usual, `${read(at().usual)}# old\n`);
      add("linux", { env: xdg() });
      expect(read(at().usual)).not.toContain("# old");
      expect(existsSync(at().named)).toBe(false);
      remove("linux", { env: xdg() });
      expect(existsSync(at().usual)).toBe(false);
    });

    it("takes its own away from both folders and leaves another's", () => {
      add("linux");
      const own = read(at().usual);
      put(at().named, own);
      remove("linux", { env: xdg() });
      expect([existsSync(at().named), existsSync(at().usual)]).toEqual([false, false]);
      put(at().named, "somebody's\n");
      put(at().usual, own);
      remove("linux", { env: xdg() });
      expect([read(at().named), existsSync(at().usual)]).toEqual(["somebody's\n", false]);
    });
  });
});

describe("the setup", () => {
  it("has the program make them after an install and take them away before it removes itself", () => {
    const setup = read(new URL("../scripts/setup.sh", import.meta.url).pathname);
    expect(setup).toContain('entries add "$HOME_DIR" "$PREFIX" "$CONFIG" "$(if [ "$SERVICE" -eq 1 ]; then printf \'%s\' "$AGENT"; else printf none; fi)"');
    // Off since a stop, launchd would refuse to start it.
    expect(setup.indexOf('launchctl enable "$(domain)/$LABEL"')).toBeGreaterThan(0);
    expect(setup.indexOf('launchctl enable "$(domain)/$LABEL"')).toBeLessThan(setup.indexOf('launchctl bootstrap "$(domain)"'));
    expect(setup.indexOf('entries remove "$HOME_DIR" "$PREFIX"')).toBeLessThan(setup.indexOf('rm -rf "${PREFIX:?}/versions"'));
  });
});

describe("a failure from the menu", () => {
  const stand = (name: string, body: string) => {
    const path = join(root, name);
    put(path, `#!/bin/sh\n${body}\n`, 0o755);
    return path;
  };

  it("is a dialog on a Mac, its words quoted for the script", async () => {
    const env = { HOME: home, ONEBROWSER_SETUP_OPENER: stand("osascript", `cat >'${root}/script'`) };
    await tell('not "running"\nstart it \\ again', { env, platform: "darwin" });
    expect(read(join(root, "script"))).toBe('display dialog "not \\"running\\"\\nstart it \\\\ again" with title "onebrowser" buttons {"OK"} default button "OK"\n');
  });

  it("is a notification on Linux, and a small page where there is none", async () => {
    const shown = stand("notify", `printf '%s\\n' "$@" >'${root}/noted'`);
    const opener = stand("xdg-open", `printf '%s\\n' "$1" >'${root}/opened'`);
    await tell("not running", { env: { HOME: home, ONEBROWSER_SETUP_NOTIFY: shown, ONEBROWSER_SETUP_OPENER: opener }, platform: "linux" });
    expect(read(join(root, "noted"))).toBe("onebrowser\nnot running\n");
    expect(existsSync(join(root, "opened"))).toBe(false);

    await tell("a <b> & c", { env: { HOME: home, ONEBROWSER_SETUP_NOTIFY: join(root, "nothing"), ONEBROWSER_SETUP_OPENER: opener }, platform: "linux" });
    const page = join(home, "onebrowser-message.html");
    expect(read(join(root, "opened"))).toBe(`${page}\n`);
    expect(read(page)).toContain("<p>a &lt;b> &amp; c</p>");
  });

  it("says onebrowser isn't there, and starts nothing", async () => {
    const env = { HOME: home, ONEBROWSER_SETUP_OPENER: stand("osascript", `cat >>'${root}/script'`) };
    const code = await fromMenu({ configFile: join(home, "no-such.yaml"), tokenFile: join(home, "no-token"), env, platform: "darwin" });
    expect(code).toBe(1);
    expect(read(join(root, "script"))).toContain("onebrowser has not been started under this account yet");
  });
});

/** The daemon's pages over made-up settings; no browser, no port. */
async function daemon(over: { port?: number; installed?: boolean } = {}) {
  const file = join(root, "profiles.yaml");
  writeFileSync(file, firstConfigText("new-mac"), { mode: 0o600 });
  const store = new ConfigStore(file);
  await store.load();
  const registry = new Registry({ config: store.current.config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: over.port ?? 7700, quietFile: TEST_QUIET_FILE });
  const app = buildApp({ logger: pino({ level: "silent" }), configStore: store, registry, token: "made-up-token-aaaaaaaaaaaaaaaaaaaa", version: "0.1.0", build: "test", startedAt: new Date(), ...over });
  await app.ready();
  return app;
}

describe("localhost on this computer", () => {
  const source = read(new URL("../src/ui/loopback.js", import.meta.url).pathname);
  const opened = (address: string) => {
    const url = new URL(address);
    const went: string[] = [];
    const real = () => Promise.resolve("asked");
    const location = { protocol: url.protocol, hostname: url.hostname, port: url.port, pathname: url.pathname, search: url.search, hash: url.hash, replace: (to: string) => void went.push(to) };
    const window: { fetch: () => Promise<unknown>; onebrowserLeaving?: boolean } = { fetch: real };
    new Function("window", "location", source)(window, location);
    return { went, window, real };
  };

  it.each([
    ["http://localhost:7700/ui/#code=abcDEF-_123", "http://127.0.0.1:7700/ui/#code=abcDEF-_123"],
    ["http://localhost:8123/ui/payments.html?x=1&y=a%20b#top", "http://127.0.0.1:8123/ui/payments.html?x=1&y=a%20b#top"],
    ["http://localhost/ui/", "http://127.0.0.1/ui/"],
  ])("sends a page opened at %s on, and nothing on it asks the daemon", async (from, to) => {
    const { went, window, real } = opened(from);
    expect(went).toEqual([to]);
    expect(window.onebrowserLeaving).toBe(true);
    expect(window.fetch).not.toBe(real);
    expect(await Promise.race([window.fetch(), new Promise((resolve) => setTimeout(() => resolve("never answered"), 20))])).toBe("never answered");
    // The page left behind keeps the code for where it goes.
    const win = { onebrowserLeaving: true, location: { hash: "#code=abc", hostname: "localhost" }, localStorage: { getItem: () => "held" } };
    await tradeCode(win as never);
    expect(win.location.hash).toBe("#code=abc");
    expect(canAsk(win as never)).toBe(false);
  });

  it.each(["127.0.0.1:7700", "[::1]:7700", "pc.tail0000.ts.net", "192.168.1.5:7700", "localhost.example.com:7700"])("leaves %s alone", (host) => {
    const { went, window, real } = opened(`http://${host}/ui/#code=abc`);
    expect(went).toEqual([]);
    expect(window.fetch).toBe(real);
    expect(window.onebrowserLeaving).toBeUndefined();
  });

  it("is loaded first, as a plain script, by every page with the box for the key", () => {
    const ui = new URL("../src/ui/", import.meta.url).pathname;
    const pages = readdirSync(ui).filter((name) => name.endsWith(".html") && read(join(ui, name)).includes('class="open-way"'));
    expect(pages.sort()).toEqual(["bmoretgif.html", "chrome.html", "feed.html", "front.html", "index.html", "keys.html", "payments.html"]);
    for (const page of pages) {
      const html = read(join(ui, page));
      expect(html.indexOf("<script"), page).toBe(html.indexOf('<script src="./loopback.js"></script>'));
      expect(html.indexOf("<script"), page).toBeLessThan(html.indexOf("</head>"));
    }
  });

  it("is not the daemon's to do: a proxy calling it `localhost` is sent nowhere", async () => {
    const app = await daemon();
    for (const url of ["/ui/", "/ui/payments.html"]) {
      expect((await app.inject({ method: "GET", url, headers: { host: "localhost:7700" } })).statusCode, url).toBe(200);
    }
    await app.close();
  });
});

describe("the box that asks for the key", () => {
  const PAGES = ["/ui/", "/ui/front.html", "/ui/payments.html", "/ui/feed.html", "/ui/bmoretgif.html", "/ui/keys.html"];
  const texts = async (installed: boolean) => {
    const app = await daemon({ installed });
    const found = await Promise.all(PAGES.map(async (url) => ({ url, body: (await app.inject({ method: "GET", url })).body })));
    await app.close();
    return found;
  };

  it("names the app menu and the command where the setup installed this copy, and the token file last", async () => {
    for (const { url, body } of await texts(true)) {
      expect(body, url).toContain("On that computer, <span class=\"open-way\">open onebrowser from the app menu or run <code>~/.local/bin/onebrowser open</code></span>, then reload this page.");
      expect(body.indexOf("from the app menu"), url).toBeLessThan(body.indexOf(".config/onebrowser/token"));
      expect(body, url).not.toContain("scripts/open-page.mjs");
    }
  });

  it("names the script in a copy run from the source, by a line that needs Node alone: the install runs pnpm through npx and leaves none", async () => {
    for (const { url, body } of await texts(false)) {
      expect(body, url).toContain("run <code>node scripts/open-page.mjs</code> in onebrowser's folder");
      expect(body, url).not.toContain("pnpm");
      expect(body, url).not.toContain("app menu");
    }
    expect(existsSync(new URL("../scripts/open-page.mjs", import.meta.url))).toBe(true);
  });
});
