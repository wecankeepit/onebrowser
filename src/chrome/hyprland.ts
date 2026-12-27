/**
 * Card P7: where the daemon's Chrome windows go on a Hyprland desktop.
 *
 * A Wayland client cannot place its own window, so the park rectangle (window.ts) means nothing there: on linuxbox eleven profiles added on
 * 23 December 2026 opened eleven windows over what the owner was doing. With `chrome_workspace` in the config, each new window of a Chrome
 * the daemon started is moved to that workspace without following it, and the focus it took is given back.
 *
 * **Moving alone was not enough** (measured the same day): a window opened on the owner's workspace and then moved to a hidden one gets no more frames,
 * and Playwright's click waits for two, so every recipe that presses something timed out. A window that opens on the hidden workspace under a
 * rule with `render_unfocused` draws from the start and keeps drawing; the property set later does not revive one that has stopped. So the
 * keeper gives Hyprland that rule before the first window opens, matched on the window class the daemon's Chromes carry (`CHROME_WINDOW_CLASS`,
 * a name for the window manager that no page can read). A runtime rule is lost on a reload of Hyprland's config and with Hyprland itself, so it
 * is given again after both.
 *
 * This card first added no class, under the rule against flags. The manager allowed it on 23 December 2026: that rule is about disguise before a
 * site, and this is no disguise. Read on a page of a Chrome started with it (159, linuxbox): the user agent is the ordinary one,
 * `navigator.webdriver` is false, and neither the user agent, `appVersion` nor `vendor` holds the name.
 *
 * The move stays for a window the rule did not place. There a window is the daemon's by its process id (the supervisors' own children): the
 * owner's Chrome is never matched, nor is a hand-off's (no class, not a supervisor's child, and the owner is about to use it). Only a window that
 * has just opened is moved: one the owner has since put elsewhere stays there.
 *
 * Everything here is untidiness at worst: nothing throws, and a desktop that is not Hyprland, or does not answer, leaves windows where they are.
 */
import { createConnection, type Socket } from "node:net";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/** The window class of a Chrome the daemon starts on Linux (flags.ts, `windowClass`). */
export const CHROME_WINDOW_CLASS = "onebrowser";
/** A workspace by number, or a named special one, which no key or gesture lands on by accident. */
export type Workspace = number | string;
const REQUEST_TIMEOUT_MS = 2_000;
const RETRY_MS = 30_000;
const ADDRESS = /^(?:0x)?([0-9a-f]{1,16})$/i;

/** The newest running Hyprland's socket folder, or null. Found on disk: the daemon's environment names the display, not the compositor. */
export function hyprlandDir(runtimeDir: string | undefined): string | null {
  if (!runtimeDir) return null;
  const root = join(runtimeDir, "hypr");
  let best: { dir: string; at: number } | null = null;
  try {
    for (const name of readdirSync(root)) {
      const dir = join(root, name);
      try {
        if (!statSync(join(dir, ".socket.sock")).isSocket() || !statSync(join(dir, ".socket2.sock")).isSocket()) continue;
        const at = statSync(dir).mtimeMs;
        if (!best || at > best.at) best = { dir, at };
      } catch {
        // Not a running compositor's folder.
      }
    }
  } catch {
    return null;
  }
  return best?.dir ?? null;
}

/** One request on Hyprland's command socket. */
export function hyprlandRequest(dir: string, command: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(join(dir, ".socket.sock"));
    const chunks: Buffer[] = [];
    socket.setTimeout(REQUEST_TIMEOUT_MS, () => socket.destroy(new Error("Hyprland did not answer")));
    socket.on("connect", () => socket.write(command));
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.on("error", reject);
    socket.on("close", (failed) => {
      if (!failed) resolve(Buffer.concat(chunks).toString("utf8"));
    });
  });
}

/** `name>>data` lines out of a stream that may cut one anywhere. */
export function eventLines(onEvent: (name: string, data: string) => void): (chunk: string) => void {
  let rest = "";
  return (chunk) => {
    rest += chunk;
    const lines = rest.split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      const at = line.indexOf(">>");
      if (at > 0) onEvent(line.slice(0, at), line.slice(at + 2));
    }
  };
}

const addressOf = (text: string | undefined): string | null => {
  const match = ADDRESS.exec((text ?? "").trim());
  return match ? `0x${match[1]!.toLowerCase()}` : null;
};

const luaWorkspace = (workspace: Workspace): string => (typeof workspace === "number" ? String(workspace) : `"${workspace}"`);
export const ruleCommand = (workspace: Workspace): string =>
  `eval hl.window_rule({ name = "onebrowser", match = { class = "^${CHROME_WINDOW_CLASS}$" }, workspace = "${workspace} silent", no_initial_focus = true, focus_on_activate = false, render_unfocused = true })`;
export const moveCommand = (workspace: Workspace, address: string): string => `dispatch hl.dsp.window.move({ workspace = ${luaWorkspace(workspace)}, follow = false, window = "address:${address}" })`;
export const focusCommand = (address: string): string => `dispatch hl.dsp.focus({ window = "address:${address}" })`;

export interface WindowKeeperDeps {
  /** The workspace now in the config, or null to leave windows alone. */
  workspace: () => Workspace | null;
  /** The process ids of the Chromes the daemon started. */
  pids: () => ReadonlySet<number>;
  /** Hyprland's socket folder now, or null. */
  dir: () => string | null;
  request?: (dir: string, command: string) => Promise<string>;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
}

export class WindowKeeper {
  readonly #deps: WindowKeeperDeps;
  #socket: Socket | null = null;
  #retry: NodeJS.Timeout | null = null;
  #stopped = false;
  /** The last focused window that is not the daemon's: where the focus goes back to. */
  #focused: string | null = null;
  readonly #ours = new Set<string>();
  /** One event at a time, in the order Hyprland said them. */
  #queue: Promise<void> = Promise.resolve();
  #refusalSaid = false;
  /** The workspace Hyprland has the rule for, or null when it has none (a new Hyprland, or its config was read again). */
  #ruled: Workspace | null = null;
  #ruleRefusalSaid = false;

  constructor(deps: WindowKeeperDeps) {
    this.#deps = deps;
  }

  /** The rule, before the first window opens. Resolves either way: a desktop without it is untidy, not broken. */
  async prepare(): Promise<void> {
    const dir = this.#deps.dir();
    if (dir) await this.#enqueue(() => this.#rule(dir));
  }

  async #rule(dir: string): Promise<void> {
    const workspace = this.#deps.workspace();
    if (workspace === null || this.#ruled === workspace) return;
    const said = (await this.#ask(dir, ruleCommand(workspace))).trim();
    if (said === "ok") {
      this.#ruled = workspace;
      this.#ruleRefusalSaid = false;
      return;
    }
    if (!this.#ruleRefusalSaid) this.#deps.record({ level: "warn", type: "chrome.window_rule_refused", msg: `Hyprland did not take the rule that keeps the profiles' hidden windows drawing: ${said.split("\n")[0]!.slice(0, 200)}` });
    this.#ruleRefusalSaid = true;
  }

  start(): void {
    if (this.#stopped || this.#socket) return;
    const dir = this.#deps.dir();
    if (!dir) return this.#again();
    const socket = createConnection(join(dir, ".socket2.sock"));
    this.#socket = socket;
    socket.unref();
    socket.setEncoding("utf8");
    socket.on("data", eventLines((name, data) => void this.handle(dir, name, data)) as (chunk: string | Buffer) => void);
    socket.on("connect", () => {
      void this.#enqueue(() => this.#rule(dir));
      void this.#enqueue(() => this.#readFocus(dir));
    });
    socket.on("error", () => undefined);
    socket.on("close", () => {
      this.#socket = null;
      this.#ruled = null;
      this.#again();
    });
  }

  stop(): void {
    this.#stopped = true;
    if (this.#retry) clearTimeout(this.#retry);
    this.#socket?.destroy();
  }

  #again(): void {
    if (this.#stopped || this.#retry) return;
    this.#retry = setTimeout(() => {
      this.#retry = null;
      this.start();
    }, RETRY_MS);
    this.#retry.unref();
  }

  /** One event of Hyprland's. Resolves when it has been dealt with. */
  handle(dir: string, name: string, data: string): Promise<void> {
    if (name === "configreloaded") {
      this.#ruled = null;
      return this.#enqueue(() => this.#rule(dir));
    }
    if (name === "openwindow") {
      const address = addressOf(data.split(",")[0]);
      return address ? this.#enqueue(() => this.#opened(dir, address)) : Promise.resolve();
    }
    if (name === "activewindowv2") {
      const address = addressOf(data);
      // Hyprland may say the focus before it says the window opened: whose window it is gets asked, not assumed.
      return address && !this.#ours.has(address) ? this.#enqueue(() => this.#noteFocus(dir, address)) : Promise.resolve();
    }
    if (name === "closewindow") {
      const address = addressOf(data);
      if (address) this.#ours.delete(address);
      if (address && address === this.#focused) this.#focused = null;
    }
    return Promise.resolve();
  }

  #enqueue(work: () => Promise<void>): Promise<void> {
    this.#queue = this.#queue.then(work).catch(() => undefined);
    return this.#queue;
  }

  #ask(dir: string, command: string): Promise<string> {
    return (this.#deps.request ?? hyprlandRequest)(dir, command);
  }

  /** The process a window belongs to and the workspace it is on, or null when it has gone. Its title and class are not looked at. */
  async #windowOf(dir: string, address: string): Promise<{ pid: number | null; on: (workspace: Workspace) => boolean } | null> {
    const clients = JSON.parse(await this.#ask(dir, "j/clients")) as { address?: string; pid?: number; workspace?: { id?: number; name?: string } }[];
    const found = clients.find((c) => addressOf(c.address) === address);
    return found ? { pid: found.pid ?? null, on: (w) => (typeof w === "number" ? found.workspace?.id === w : found.workspace?.name === w) } : null;
  }

  async #activeAddress(dir: string): Promise<string | null> {
    return addressOf((JSON.parse(await this.#ask(dir, "j/activewindow")) as { address?: string }).address);
  }

  async #readFocus(dir: string): Promise<void> {
    const address = await this.#activeAddress(dir);
    if (address) await this.#noteFocus(dir, address);
  }

  async #noteFocus(dir: string, address: string): Promise<void> {
    if (this.#deps.workspace() === null) return;
    const pid = (await this.#windowOf(dir, address))?.pid ?? null;
    if (pid !== null && !this.#deps.pids().has(pid)) this.#focused = address;
  }

  async #opened(dir: string, address: string): Promise<void> {
    const workspace = this.#deps.workspace();
    if (workspace === null) return;
    const window = await this.#windowOf(dir, address);
    const pid = window?.pid ?? null;
    if (pid === null || !this.#deps.pids().has(pid)) return;
    this.#ours.add(address);
    // The workspace may have changed in the config since the rule was given: the next window opens under the new one.
    await this.#rule(dir);
    const back = (await this.#activeAddress(dir)) === address ? this.#focused : null;
    if (window!.on(workspace)) {
      if (back) await this.#ask(dir, focusCommand(back));
      return;
    }
    const said = (await this.#ask(dir, moveCommand(workspace, address))).trim();
    // Hyprland answers "ok" to a move that moved nothing (measured, 23 December 2026): where the window is now is read back.
    const after = await this.#windowOf(dir, address);
    if (after && !after.on(workspace)) {
      if (!this.#refusalSaid) this.#deps.record({ level: "warn", type: "chrome.window_not_moved", msg: `a profile's window opened and Hyprland did not move it to workspace ${workspace}: ${said.split("\n")[0]!.slice(0, 160)}` });
      this.#refusalSaid = true;
      return;
    }
    this.#refusalSaid = false;
    if (back) await this.#ask(dir, focusCommand(back));
  }
}
