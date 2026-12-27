/**
 * Card OS1: the public copy carries no `docs/` (they are one machine's notes), so a check of what a document says is skipped where the document is
 * not, and runs as ever where it is.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export const absent = (path: string): boolean => !existsSync(resolve(import.meta.dirname, "..", path));

/** A captured page that stays out of the copy: its text, or `instead` where it is not. The cases that read it are skipped there. */
export const held = (path: string, instead = ""): string => (absent(path) ? instead : readFileSync(resolve(import.meta.dirname, "..", path), "utf8"));
