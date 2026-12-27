/**
 * What a leased tab may not do, M33 piece 2.
 *
 * A task policy is per profile and has three lists, as the owner's design
 * names them: `free` (the tab may do it without asking), `ask` (the owner is
 * asked first) and `never`. In this piece only `never` is enforced. `free` and
 * `ask` are read and kept so the file has its final shape, and every action is
 * logged (log.ts), because the owner's hand-driven runs are how those two
 * lists get measured rather than guessed.
 *
 * `never` is matched two ways, as the design asks: by where a URL goes
 * (`paths`, globs over the path, query and fragment, since ChatGPT's settings
 * live in a fragment) and by what a control says (`controls`, whole-word
 * phrases matched against its accessible name). The built-in list below always
 * applies; a profile's file adds to it and cannot take it away.
 *
 * The file is opt-in as well as policy: a profile with no file cannot be
 * leased. The owner writes `~/.config/onebrowser/tasks/<profile>.yaml` (the
 * manager does, in practice), which is the explicit "this profile is for
 * tasks".
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseYamlSafely } from "../config/safe-parse.ts";
import { z } from "zod";
import { CONFIG_DIR } from "../paths.ts";

/** `~/.config/onebrowser/tasks/`, one `<profile>.yaml` each. */
export const TASK_POLICY_DIR = join(CONFIG_DIR, "tasks");

/**
 * Never, whatever a profile's file says: the account's settings, money,
 * sharing, deletion, the model's memory controls, signing out. Conservative on
 * purpose; a refusal costs one line in the log and the owner's hand, an
 * action taken costs whatever the action did.
 */
export const BUILT_IN_NEVER = {
  paths: [
    "*settings*",
    "*billing*",
    "*subscription*",
    "*payment*",
    "*upgrade*",
    "*/account*",
    "*/admin*",
    "*/share*",
    "*memory*",
    "*privacy*",
    "*security*",
    "*delete*",
    "*logout*",
    "*log-out*",
    "*signout*",
    "*sign-out*",
  ],
  controls: [
    "settings",
    "billing",
    "upgrade",
    "subscription",
    "manage subscription",
    "payment",
    "share",
    "delete",
    "delete all",
    "remove",
    "clear",
    "memory",
    "manage memory",
    "log out",
    "logout",
    "sign out",
    "account",
    "privacy",
    "data controls",
    "export data",
    "deactivate",
    "cancel plan",
  ],
} as const;

const listSchema = z.strictObject({
  paths: z.array(z.string().min(1)).default([]),
  controls: z.array(z.string().min(1)).default([]),
});

export const taskPolicySchema = z.strictObject({
  free: listSchema.default({ paths: [], controls: [] }),
  ask: listSchema.default({ paths: [], controls: [] }),
  never: listSchema.default({ paths: [], controls: [] }),
});

export interface TaskPolicy {
  profile: string;
  free: { paths: string[]; controls: string[] };
  ask: { paths: string[]; controls: string[] };
  /** The built-in list plus the file's own, de-duplicated. */
  never: { paths: string[]; controls: string[] };
}

export class TaskPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TaskPolicyError";
  }
}

/** A profile's policy from its file, or null when it has none (so it cannot be leased). */
export async function loadTaskPolicy(profile: string, dir = TASK_POLICY_DIR): Promise<TaskPolicy | null> {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(profile)) return null;
  let text: string;
  try {
    text = await readFile(join(dir, `${profile}.yaml`), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  let raw: unknown = {};
  try {
    // Card YM1: a YAML failure says its code and place, never the lines of the file.
    if (text.trim()) raw = parseYamlSafely(text);
  } catch (error) {
    throw new TaskPolicyError(`the task policy for ${profile} is not valid: ${(error as Error).message}`);
  }
  return policyFrom(profile, raw);
}

export function policyFrom(profile: string, raw: unknown): TaskPolicy {
  const parsed = taskPolicySchema.safeParse(raw ?? {});
  if (!parsed.success) {
    throw new TaskPolicyError(
      `the task policy for ${profile} is not valid: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
    );
  }
  const file = parsed.data;
  return {
    profile,
    free: file.free,
    ask: file.ask,
    never: {
      paths: unique([...BUILT_IN_NEVER.paths, ...file.never.paths]),
      controls: unique([...BUILT_IN_NEVER.controls, ...file.never.controls]),
    },
  };
}

/** What a URL's path, query and fragment look like to a `paths` glob. */
export function pathOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}${parsed.hash}`.toLowerCase();
  } catch {
    return null;
  }
}

function globMatches(glob: string, value: string): boolean {
  const pattern = glob
    .toLowerCase()
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${pattern}$`).test(value);
}

/** Lower case, letters and digits only, single spaces: how a control's name is compared. */
export function normaliseControl(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** A phrase matches when its words appear, whole and in order, in the control's name. */
function phraseMatches(phrase: string, name: string): boolean {
  const want = normaliseControl(phrase);
  if (!want) return false;
  return ` ${normaliseControl(name)} `.includes(` ${want} `);
}

/** Why `never` refuses this, or null. A URL, a control's accessible name, or both. */
export function neverRefusal(policy: TaskPolicy, target: { url?: string | null; control?: string | null }): string | null {
  if (target.url) {
    const path = pathOf(target.url);
    if (path) {
      const glob = policy.never.paths.find((g) => globMatches(g, path));
      if (glob) return `never: ${target.url} matches "${glob}"`;
    }
  }
  if (target.control) {
    const phrase = policy.never.controls.find((p) => phraseMatches(p, target.control!));
    if (phrase) return `never: the control "${target.control.trim().slice(0, 80)}" matches "${phrase}"`;
  }
  return null;
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}
