/**
 * Whether the installed dependencies are the ones this code was committed with.
 *
 * A snapshot (scripts/snapshot.sh, 4 October 2026) links the repository's
 * `node_modules` rather than carrying its own, so a `pnpm install` in the
 * repository changes what a running snapshot loads at its next start. pnpm
 * keeps a copy of the lockfile it installed from in `node_modules/.pnpm/`; the
 * two agreeing is the evidence that what runs is what was committed.
 *
 * Said, never refused (the manager's ruling): a daemon that will not start
 * under launchd is a daemon that is down, which is worse than one running on
 * dependencies a commit did not expect.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";

export type DependencyState = "match" | "differ" | "unknown";

export function dependencyState(dir: string): DependencyState {
  let committed: Buffer;
  let installed: Buffer;
  try {
    committed = readFileSync(join(dir, "pnpm-lock.yaml"));
    installed = readFileSync(join(dir, "node_modules", ".pnpm", "lock.yaml"));
  } catch {
    return "unknown";
  }
  return committed.equals(installed) || withoutDevelopment(committed, installed) ? "match" : "differ";
}

/**
 * An install for use (`pnpm install --prod`, the README's way from the source) keeps the lockfile without what only development needs. That is this
 * commit's too where everything the daemon asks for is the same and every package it names is as committed.
 */
function withoutDevelopment(committed: Buffer, installed: Buffer): boolean {
  type Lock = Record<string, unknown> & { importers?: Record<string, { dependencies?: object; devDependencies?: object }> };
  let all: Lock;
  let used: Lock;
  try {
    [all, used] = [parse(committed.toString("utf8")) as Lock, parse(installed.toString("utf8")) as Lock];
    if (!all.importers || !used.importers || used.importers["."]?.devDependencies !== undefined) return false;
    const { importers: asked, packages, snapshots, ...rest } = all;
    const { importers: has, packages: hasPackages, snapshots: hasSnapshots, ...hasRest } = used;
    const within = (some: unknown, of: unknown) => Object.entries((some ?? {}) as object).every(([name, entry]) => isDeepStrictEqual(entry, (of as Record<string, unknown> | undefined)?.[name]));
    const { devDependencies: _left, ...needed } = asked["."] ?? {};
    return isDeepStrictEqual(rest, hasRest) && isDeepStrictEqual(needed, has["."]) && within(hasPackages, packages) && within(hasSnapshots, snapshots);
  } catch {
    return false;
  }
}

/**
 * The event a start records when the dependencies are not this commit's: a
 * warn row the dashboard shows, beside the `health` field (the manager's
 * ruling, 4 October 2026). "unknown" is only logged — a missing lockfile copy
 * is not evidence that anything changed.
 */
export function dependencyEvent(
  state: DependencyState,
): { level: "warn"; profile: null; type: string; msg: string } | null {
  if (state !== "differ") return null;
  return {
    level: "warn",
    profile: null,
    type: "daemon.dependencies_changed",
    msg:
      "dependencies changed since this snapshot; restart to snapshot them " +
      "(node_modules was installed from a different pnpm-lock.yaml than this commit's)",
  };
}
