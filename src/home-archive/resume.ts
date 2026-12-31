import type { HomeArchive } from "./index.ts";

export const RESUMED = "home_archive.resumed";
/** Not twice within a day: the first refusal after it stops for a day, and that one is waited out. */
export const RESUME_AGAIN_MS = 24 * 60 * 60 * 1000;

export type Resumed = { resumed: true; was: string } | { resumed: false; why: string };

export interface ResumeDeps {
  archive: Pick<HomeArchive, "resume">;
  resumedSince: (since: string) => boolean;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  now?: () => number;
}

export function makeResume(deps: ResumeDeps): () => Resumed {
  return () => {
    const now = (deps.now ?? Date.now)();
    if (deps.resumedSince(new Date(now - RESUME_AGAIN_MS).toISOString())) return { resumed: false, why: "a stop was ended early less than a day ago" };
    const done = deps.archive.resume();
    if (!done.ended) return { resumed: false, why: done.why };
    const was = new Date(done.was).toISOString();
    deps.record({ level: "warn", type: "home_archive.resumed", msg: `home-archive: the stop until ${was} is ended early on the owner's word; the first refusal stops for a day again` });
    return { resumed: true, was };
  };
}
