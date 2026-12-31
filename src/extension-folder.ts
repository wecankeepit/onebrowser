/**
 * onebrowser's extension (`extension/`) for a person who loads it by hand: its files in a folder they can find (docs/chrome-guide.md).
 *
 * Chrome lets no program add an extension from outside its store, and opens its page of extensions for no program or link, so a person does it, once, with the
 * guide at /ui/chrome.html. What onebrowser can do is all the rest: put the files where a person finds them, open that folder, notice that the extension asks
 * for work (src/seats/page-line.ts), and keep the files up to date, after which the extension loads itself again.
 *
 * It is the one extension, for everybody. Only its two trials are left out (reading the owner's own prompts, and the look before it): they were for one
 * computer and three days. What works a site or reads a page there does nothing until its owner turns it on in onebrowser.
 */
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultChromeBinary } from "./chrome/binary.ts";
import { guardedExecFile } from "./spawn-guard.ts";

/** In the home folder, by a name a person finds in a list: a file dialog hides the folders a program keeps its own things in. */
export const EXTENSION_FOLDER = "onebrowser-extension";
/** The trials' files: in no download and no placed folder. */
export const TRIALS: readonly string[] = ["look.js", "prompts.js"];
/** As long as the code in it works. */
const PAGE_FOR_MS = 60_000;

const CODE_ROOT = fileURLToPath(new URL("..", import.meta.url));

interface Manifest {
  key: string;
  version: string;
  description: string;
  content_scripts: { matches: string[]; js: string[] }[];
}

/** The manifest without the trials, and so without the sites that they alone run on. */
export function placedManifest(text: string): string {
  const manifest = JSON.parse(text) as Manifest;
  const content_scripts = manifest.content_scripts.map((part) => ({ ...part, js: part.js.filter((name) => !TRIALS.includes(name)) })).filter((part) => part.js.length > 0);
  return `${JSON.stringify({ ...manifest, description: manifest.description.replace("account and history pages", "account pages"), content_scripts }, null, 2)}\n`;
}

export interface FolderDeps {
  port: () => number;
  /** The extension asked for work lately enough to be there, from this folder or another. */
  connected: () => boolean;
  home?: string;
  codeRoot?: string;
  platform?: NodeJS.Platform;
  chrome?: () => string | null;
  /** Starts a program that opens something on the person's screen, and settles once it has been handed over. */
  run?: (file: string, args: string[]) => Promise<unknown>;
}

export interface ExtensionView {
  connected: boolean;
  folder: string;
  name: string;
  /** Google Chrome is on this computer; null where that can't be told. */
  chrome: boolean | null;
}

/** Why something couldn't be done, in words for the person. */
export class FolderRefusal extends Error {}

export class ExtensionFolder {
  readonly #deps: FolderDeps;
  readonly folder: string;
  readonly #platform: NodeJS.Platform;
  readonly #started: string | null;

  constructor(deps: FolderDeps) {
    this.#deps = deps;
    this.#platform = deps.platform ?? process.platform;
    this.folder = join(deps.home ?? homedir(), EXTENSION_FOLDER);
    // Read once, as the daemon starts: an update changes these files while the old daemon still runs, and Chrome must not be told of half of it.
    try {
      this.#started = (JSON.parse(readFileSync(join(deps.codeRoot ?? CODE_ROOT, "extension", "manifest.json"), "utf8")) as { version: string }).version;
    } catch {
      this.#started = null;
    }
  }

  /** The names, the manifest last: a version is named only once its files are there. */
  #names(): string[] {
    const names = readdirSync(join(this.#deps.codeRoot ?? CODE_ROOT, "extension")).filter((name) => /^[a-z0-9-]+\.(js|html|png)$/.test(name) && !TRIALS.includes(name));
    return [...names, "manifest.json"];
  }

  #source(name: string): Buffer {
    const bytes = readFileSync(join(this.#deps.codeRoot ?? CODE_ROOT, "extension", name));
    if (name.endsWith(".png")) return bytes;
    const text = bytes.toString("utf8").replaceAll("http://127.0.0.1:7700", `http://127.0.0.1:${this.#deps.port()}`);
    return Buffer.from(name === "manifest.json" ? placedManifest(text) : text);
  }

  /** The version in the folder, or null where the folder isn't there or isn't ours: nobody's own folder of that name is written into. */
  get placed(): string | null {
    try {
      if (!lstatSync(this.folder).isDirectory()) return null;
      const manifest = JSON.parse(readFileSync(join(this.folder, "manifest.json"), "utf8")) as { key?: unknown; version?: unknown };
      const own = JSON.parse(this.#source("manifest.json").toString("utf8")) as { key: string };
      return manifest.key === own.key && typeof manifest.version === "string" ? manifest.version : null;
    } catch {
      return null;
    }
  }

  /**
   * The version an extension here should be: the folder's, or, where a computer has none, that of these files, which its owner loaded into Chrome from
   * onebrowser's own folder. One loaded from anywhere else tries once and stays as it was.
   */
  get offered(): string | null {
    return this.placed ?? this.#started;
  }

  /** Puts the files there, new or over an older version of its own. */
  place(): void {
    if (this.placed === null) {
      if (this.#there()) throw new FolderRefusal(`There is a folder ${this.folder} already that isn't onebrowser's. Give it another name, then reload this page.`);
      mkdirSync(this.folder, { mode: 0o755 });
    }
    for (const name of this.#names()) {
      const bytes = this.#source(name);
      const at = join(this.folder, name);
      if (existsSync(at) && readFileSync(at).equals(bytes)) continue;
      writeFileSync(`${at}.new`, bytes);
      renameSync(`${at}.new`, at);
    }
  }

  #there(): boolean {
    try {
      lstatSync(this.folder);
      return true;
    } catch {
      return false;
    }
  }

  /** At a start: a folder that is there gets this version's files. None is made. */
  refresh(): void {
    if (this.placed !== null) this.place();
  }

  view(): ExtensionView {
    const chrome = this.#deps.chrome ?? (() => defaultChromeBinary({ platform: this.#platform }));
    const found = this.#platform === "win32" ? null : chrome();
    return { connected: this.#deps.connected(), folder: this.folder, name: EXTENSION_FOLDER, chrome: this.#platform === "win32" ? null : found !== null && (this.#deps.chrome !== undefined || existsSync(found)) };
  }

  /** On Linux through systemd where it is there: started by the daemon itself, a browser would end with the daemon's next restart. */
  async #open(file: string, args: string[]): Promise<void> {
    const run = this.#deps.run ?? ((program: string, rest: string[]) => guardedExecFile(program, rest, { timeout: 10_000 }));
    if (this.#platform !== "linux") return void (await run(file, args));
    const screen = ["DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY"].filter((name) => process.env[name]).map((name) => `--setenv=${name}`);
    await run("systemd-run", ["--user", "--quiet", "--collect", ...screen, "--", file, ...args]);
  }

  async show(): Promise<void> {
    this.place();
    if (this.#platform === "win32") throw new FolderRefusal(`Open this folder yourself: ${this.folder}`);
    try {
      await this.#open(this.#platform === "darwin" ? "/usr/bin/open" : "xdg-open", [this.folder]);
    } catch {
      throw new FolderRefusal(`The folder couldn't be opened from here. It is ${this.folder}`);
    }
  }

  /**
   * The guide, in Chrome and signed in, for a person whose usual browser is another. The code is on no command line, which other accounts can read: Chrome gets
   * the name of a file only this account can read, which sends it on, as the setup does.
   */
  async guideInChrome(code: string): Promise<void> {
    const refusal = new FolderRefusal(`Chrome couldn't be opened from here. Open it yourself and go to http://127.0.0.1:${this.#deps.port()}/ui/chrome.html`);
    const chrome = (this.#deps.chrome ?? (() => defaultChromeBinary({ platform: this.#platform })))();
    if (this.#platform === "win32" || chrome === null) throw refusal;
    const page = join(this.#deps.home ?? homedir(), "onebrowser-sign-in.html");
    rmSync(page, { force: true });
    // "wx": a link somebody put in its place is refused, not followed.
    const file = openSync(page, "wx", 0o600);
    try {
      writeFileSync(file, `<!doctype html><meta charset="utf-8"><title>onebrowser</title><script>location.replace("http://127.0.0.1:${this.#deps.port()}/ui/chrome.html#code=${code}")</script>\n`);
    } finally {
      closeSync(file);
    }
    setTimeout(() => rmSync(page, { force: true }), PAGE_FOR_MS).unref();
    try {
      await (this.#platform === "darwin" ? this.#open("/usr/bin/open", ["-a", "Google Chrome", page]) : this.#open(chrome, [page]));
    } catch {
      rmSync(page, { force: true });
      throw refusal;
    }
  }
}
