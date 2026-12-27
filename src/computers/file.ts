/** Where a computer keeps how the turns are divided (src/computers/turns.ts): counts, owner-only, moved into place whole. */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isCounts, type Kept } from "./turns.ts";

const count = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;

export function turnsFile(path: string): { load: () => Kept | null; save: (kept: Kept | null) => void } {
  return {
    /** A missing or damaged file is no share: the computer begins with nothing and takes its part by the document. */
    load: () => {
      try {
        const { id, n, at, has, leaving } = JSON.parse(readFileSync(path, "utf8")) as Partial<Record<keyof Kept, unknown>>;
        return typeof id === "string" && count(n) && count(at) && isCounts(has) && typeof leaving === "boolean" ? { id, n, at, has, leaving } : null;
      } catch {
        return null;
      }
    },
    save: (kept) => {
      if (!kept) return rmSync(path, { force: true });
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      const next = `${path}.next`;
      writeFileSync(next, `${JSON.stringify(kept)}\n`, { mode: 0o600 });
      renameSync(next, path);
    },
  };
}
