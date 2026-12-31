/** Where a computer keeps whom it belongs with (joining.ts): owner-only, moved into place whole, and on the disk itself before anybody hears that it is so. */
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { dirname } from "node:path";

function onDisk(path: string, flags: string, mode: number, text?: string): void {
  const open = openSync(path, flags, mode);
  try {
    if (text !== undefined) for (let bytes = Buffer.from(text), at = 0; at < bytes.length; ) at += writeSync(open, bytes, at);
    fsyncSync(open);
  } finally {
    closeSync(open);
  }
}

export interface JoinFile {
  /** Null: there is none. A throw: there is one, and it can't be read. */
  load: () => unknown;
  save: (state: unknown) => void;
}

export function joinFile(path: string): JoinFile {
  return {
    load: () => {
      let text: string;
      try {
        text = readFileSync(path, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
      return JSON.parse(text) as unknown;
    },
    save: (state) => {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      const next = `${path}.next`;
      onDisk(next, "w", 0o600, `${JSON.stringify(state)}\n`);
      renameSync(next, path);
      // Windows can't open a folder, and needs no such thing for a name to last.
      if (process.platform !== "win32") onDisk(dirname(path), "r", 0o600);
    },
  };
}
