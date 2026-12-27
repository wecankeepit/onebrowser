/**
 * Whether this process may list the seats' download folder and write the Trash (plan a330465), looked at once, ten seconds after start, off the startup
 * path (plan f41863a). It goes through a Mac-only helper and the Trash is a Mac's, so elsewhere (card L3c) it is not asked at all: nothing is recorded,
 * so no seat-folder attention row can appear, and `skipped` says so once. The mini's behaviour is exactly what main.ts did before this was a function.
 *
 * Card R1e: an answer of `blocked` is the helper not answering within its 5 s, which a start-up stall of the whole Mac produces as readily as a prompt waiting
 * for the owner (kick109, kick112: no log line for 36 to 48 s, then the probe's timeout and every network call's expired at once). It is looked at once more
 * `retryMs` (60 s) later, and the row is raised only if that one is blocked too. A definite refusal (EPERM and the like, or a prompt answered no) raises it
 * at once, as before.
 */
export interface FolderProbeDeps {
  platform: NodeJS.Platform;
  /** The `seats` block, or null/undefined when there is none (nothing is probed then either). */
  seats: { downloads_dir?: string | undefined } | null | undefined;
  /**
   * Card P1: this node reads the web sites (it has web seats), so a Linux node needs the folder looked at too: nothing is probed on a node that has none (card L3c),
   * and a Mac always has them. Absent, a Linux node is a bridge-only one, as before.
   */
  webSeats?: boolean;
  probe: (dir: string) => Promise<{ read: string; trash: string }>;
  folder: (configured: string | undefined) => string;
  /** The seat-folder row for "read": its words, or null to clear. */
  note: (detail: string | null) => void;
  answered: (answer: { read: string; trash: string }) => void;
  skipped: () => void;
  delayMs?: number;
  /** After a `blocked` first answer, when it is asked again; the row waits for that answer. Default 60 s. */
  retryMs?: number;
}

/** The words of the row for a download folder the daemon may not read. */
export function folderRefusedWords(dir: string, read: string, platform: NodeJS.Platform = "darwin"): string {
  if (platform !== "darwin") return `the daemon may not read ${dir} (${read === "blocked" ? "not answered within 5 s" : read}), so a seat's files cannot be taken; give the daemon's user read access to it, or name another folder in seats.downloads_dir, then restart it`;
  return `the daemon may not read ${dir} (${read === "blocked" ? "not answered within 5 s; a prompt may be waiting on the mini's screen" : read}), so a seat's files cannot be taken; grant it that folder in System Settings, Privacy & Security, Files and Folders, then restart it`;
}

export function scheduleFolderProbe(deps: FolderProbeDeps): "scheduled" | "skipped" | "none" {
  if (!deps.seats) return "none";
  if (deps.platform !== "darwin" && !(deps.platform === "linux" && deps.webSeats === true)) {
    deps.skipped();
    return "skipped";
  }
  const dir = deps.folder(deps.seats.downloads_dir);
  const ask = (retried: boolean): void =>
    void deps.probe(dir).then((answer) => {
      deps.answered(answer);
      if (answer.read === "blocked" && !retried) {
        setTimeout(() => ask(true), deps.retryMs ?? 60_000).unref?.();
        return;
      }
      deps.note(answer.read === "ok" ? null : folderRefusedWords(dir, answer.read, deps.platform));
    });
  setTimeout(() => ask(false), deps.delayMs ?? 10_000).unref?.();
  return "scheduled";
}
