/**
 * Database changes that are this copy's own, applied after ours (schema.ts), each once, known by its name. Empty as shipped, and an update of
 * onebrowser doesn't write here: add yours at the end, with a name that starts with "own-", so that it can never take the name of one of ours.
 */
import type { Migration } from "./schema.ts";

export const OWN_MIGRATIONS: readonly Migration[] = [];
