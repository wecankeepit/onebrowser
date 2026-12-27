/**
 * The settings a press on this computer writes, one at a time, with the rest of the file left as it is: `daemon.ui_identity.tailscale_user` (card TS1) and
 * `only_computer: false` (card lw-third-computer).
 */
import { chmod, mkdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { isMap, isScalar, parseDocument } from "yaml";
import { parseConfig } from "./load.ts";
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

export const writeOwner = (store: ConfigStore, login: string): Promise<void> => write(store, (text) => withOwner(text, login));
export const writeAnotherComputer = (store: ConfigStore): Promise<void> => write(store, withAnotherComputer);

async function write(store: ConfigStore, change: (text: string) => string): Promise<void> {
  const target = await realpath(store.file).catch(() => store.file);
  const before = await readFile(target, "utf8").catch((error: NodeJS.ErrnoException) => {
    // No file yet: the settings it started with are the ones to keep.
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
  await rename(next, target);
  await store.reload();
}
