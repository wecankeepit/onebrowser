/**
 * The environment a program's child gets (program seats, plan 09565ab: on-sub only): written out from an allowlist, never
 * inherited. The daemon's own environment holds keys exported in the owner's shell (pay-per-use API keys among them),
 * and a program that finds one signs in with it instead of the plan. So the child gets these names and no others, and
 * whether a name was passed is judged by the name alone: no value is read into a record, a log line or an event.
 */

/** What every program needs to start: where to find things, whose home, its language and terminal. */
export const BASE_NAMES = ["PATH", "HOME", "USER", "LANG", "TMPDIR", "TERM"] as const;

/** What a program needs to start on Windows (card NU7): the system's folders, the person's, and which endings run. None of them is a credential. */
export const WINDOWS_NAMES = [
  "PATH", "PATHEXT", "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "TEMP", "TMP", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "USERNAME", "USERDOMAIN", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA",
  "PROGRAMFILES", "PROGRAMFILES(X86)", "COMMONPROGRAMFILES", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS", "HOME", "LANG", "TERM",
] as const;

/** Names that move a program's own config folder; passed only when the daemon has them set (the manager's ruling). */
export const CONFIG_DIR_NAMES = { "claude-code": ["CLAUDE_CONFIG_DIR"], codex: ["CODEX_HOME"], opencode: [], hermes: [] } as const;

/** A name that looks like a credential: counted when dropped, so the record can say how many were kept out. */
const SECRET_SHAPE = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|SESSION)/i;

export interface ChildEnv {
  /** What the child is started with. */
  env: Record<string, string>;
  /** The names passed, in order. */
  kept: string[];
  /** How many names of the daemon's environment were not passed, and how many of those look like a credential. */
  dropped: number;
  droppedSecretShaped: number;
}

/**
 * The allowlist applied to `source` (the daemon's process.env). `extra` are further names a program's own config
 * folder needs. A name the daemon lacks is not invented, except LANG and TERM, which get a plain default.
 */
export function buildChildEnv(source: Readonly<Record<string, string | undefined>>, extra: readonly string[] = [], platform: NodeJS.Platform = process.platform): ChildEnv {
  // Windows spells a name as whoever set it did (`Path`, `SystemRoot`), and takes any spelling: the child is given the source's own.
  const wanted = platform === "win32" ? new Set([...WINDOWS_NAMES, ...extra].map((n) => n.toUpperCase())) : null;
  const allowed = wanted ? Object.keys(source).filter((name) => wanted.has(name.toUpperCase())) : [...new Set([...BASE_NAMES, ...extra])];
  const env: Record<string, string> = {};
  const kept: string[] = [];
  for (const name of allowed) {
    const value = source[name];
    if (typeof value === "string" && value !== "") {
      env[name] = value;
      kept.push(name);
    }
  }
  if (!env["LANG"]) {
    env["LANG"] = "en_US.UTF-8";
    kept.push("LANG");
  }
  if (!env["TERM"]) {
    env["TERM"] = "dumb";
    kept.push("TERM");
  }
  const others = Object.keys(source).filter((name) => !allowed.includes(name));
  return { env, kept, dropped: others.length, droppedSecretShaped: others.filter((name) => SECRET_SHAPE.test(name)).length };
}
