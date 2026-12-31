/**
 * The settings a press on this computer writes, one at a time, with the rest of the file left as it is: `daemon.ui_identity.tailscale_user` (card TS1),
 * `only_computer: false` (card lw-third-computer), `ask.in_chrome` (src/ask/in-chrome.ts) and `seats.bridge` ("Connect" and "Disconnect", src/seats/bridge/connect.ts).
 */
import { chmod, mkdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { isMap, isScalar, isSeq, parseDocument } from "yaml";
import type { AskSite } from "../ask/order.ts";
import { parseConfig } from "./load.ts";
import type { ServiceConfig } from "../seats/bridge/connect.ts";
import type { ConfigStore } from "./store.ts";

export function withOwner(text: string, login: string): string {
  const doc = parseDocument(text);
  if (doc.errors.length > 0) throw new Error("the settings file can't be read as it is");
  if (!isMap(doc.getIn(["daemon"]))) doc.setIn(["daemon"], doc.createNode({ ui_identity: { tailscale_user: login } }));
  else if (!isMap(doc.getIn(["daemon", "ui_identity"]))) doc.setIn(["daemon", "ui_identity"], doc.createNode({ tailscale_user: login }));
  else doc.setIn(["daemon", "ui_identity", "tailscale_user"], login);
  return doc.toString({ lineWidth: 0 });
}

/** `only_computer: false`, in the place of the line that is there. */
export function withAnotherComputer(text: string): string {
  const doc = parseDocument(text);
  if (doc.errors.length > 0) throw new Error("the settings file can't be read as it is");
  const line = doc.get("only_computer", true);
  // The value alone is changed in the text, so the comment beside it and every other line stay as they were.
  if (isScalar(line) && line.range) return `${text.slice(0, line.range[0])}false${text.slice(line.range[1])}`;
  doc.set("only_computer", false);
  return doc.toString({ lineWidth: 0 });
}

/** `seats.bridge` as "Connect" writes it. No site is read on a schedule for a `seats` block that is there for this alone. */
export function withService(text: string, service: ServiceConfig): string {
  const doc = parseDocument(text);
  if (doc.errors.length > 0) throw new Error("the settings file can't be read as it is");
  if (!isMap(doc.getIn(["seats"]))) doc.setIn(["seats"], doc.createNode({ scheduled_readings: false }));
  doc.setIn(["seats", "bridge"], doc.createNode({ ...service, take_requests: true }));
  return doc.toString({ lineWidth: 0 });
}

/** Without `seats.bridge`, and without the `seats` block where nothing but "Connect"'s own line is left in it. */
export function withoutService(text: string): string {
  const doc = parseDocument(text);
  if (doc.errors.length > 0) throw new Error("the settings file can't be read as it is");
  doc.deleteIn(["seats", "bridge"]);
  const left = doc.getIn(["seats"]);
  if (isMap(left) && left.items.every((item) => String(item.key) === "scheduled_readings" && String(item.value) === "false")) doc.delete("seats");
  return doc.toString({ lineWidth: 0 });
}

/** `ask.in_chrome` with the site, or without it. */
export function withAskSite(text: string, site: AskSite, on: boolean): string {
  const doc = parseDocument(text);
  if (doc.errors.length > 0) throw new Error("the settings file can't be read as it is");
  const at = doc.getIn(["ask", "in_chrome"]);
  const now = isSeq(at) ? at.items.map((item) => String(isScalar(item) ? item.value : item)) : [];
  const next = [...now.filter((one) => one !== site), ...(on ? [site] : [])];
  if (!isMap(doc.getIn(["ask"]))) doc.setIn(["ask"], doc.createNode({}));
  if (next.length) doc.setIn(["ask", "in_chrome"], doc.createNode(next));
  else doc.deleteIn(["ask", "in_chrome"]);
  return doc.toString({ lineWidth: 0 });
}

export const writeAskSite = (store: ConfigStore, site: AskSite, on: boolean): Promise<void> => write(store, (text) => withAskSite(text, site, on));
export const writeService = (store: ConfigStore, service: ServiceConfig): Promise<void> => write(store, (text) => withService(text, service), true);
export const writeWithoutService = (store: ConfigStore): Promise<void> => write(store, withoutService, true);
export const writeOwner = (store: ConfigStore, login: string): Promise<void> => write(store, (text) => withOwner(text, login));
export const writeAnotherComputer = (store: ConfigStore): Promise<void> => write(store, withAnotherComputer);

/** `keep`: the file as it was stays beside it, as `<name>.before`. */
async function write(store: ConfigStore, change: (text: string) => string, keep = false): Promise<void> {
  const target = await realpath(store.file).catch(() => store.file);
  let existed = true;
  const before = await readFile(target, "utf8").catch((error: NodeJS.ErrnoException) => {
    // No file yet: the settings it started with are the ones to keep.
    existed = false;
    if (error.code === "ENOENT") return store.current.text;
    throw error;
  });
  const after = change(before);
  parseConfig(after, target);
  const mode = await stat(target).then((s) => s.mode & 0o777, () => 0o600);
  await mkdir(dirname(target), { recursive: true });
  const next = `${target}.new`;
  await writeFile(next, after, { mode });
  await chmod(next, mode);
  if (keep && existed) {
    const was = `${target}.before`;
    await writeFile(`${was}.new`, before, { mode });
    await chmod(`${was}.new`, mode);
    await rename(`${was}.new`, was);
  }
  await rename(next, target);
  await store.reload();
}
