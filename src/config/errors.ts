/**
 * One error type for every way a config file can be wrong, so that the daemon
 * and the tests both print the same thing and the owner sees a list of
 * problems rather than the first one.
 */

export interface ConfigProblem {
  /** Dotted path into the document, for example `profiles[1].cdp_port`. */
  path: string;
  message: string;
}

export class ConfigError extends Error {
  readonly problems: ConfigProblem[];
  readonly file: string | undefined;

  constructor(problems: ConfigProblem[], file?: string) {
    super(ConfigError.format(problems, file));
    this.name = "ConfigError";
    this.problems = problems;
    this.file = file;
  }

  static format(problems: ConfigProblem[], file?: string): string {
    const where = file ? ` in ${file}` : "";
    const count = problems.length === 1 ? "1 problem" : `${problems.length} problems`;
    const lines = problems.map((p) => `  - ${p.path ? `${p.path}: ` : ""}${p.message}`);
    return [`${count}${where}:`, ...lines].join("\n");
  }
}

/** Renders a zod issue path the way the owner sees the YAML. */
export function formatPath(path: ReadonlyArray<PropertyKey>): string {
  let out = "";
  for (const segment of path) {
    if (typeof segment === "number") out += `[${segment}]`;
    else out += out === "" ? String(segment) : `.${String(segment)}`;
  }
  return out;
}


/**
 * A rejected reload, as one store event's message: where and what, one line
 * per problem, capped. The loader's messages name paths and rules — the schema
 * refuses a secret-shaped literal by naming the key, not the value — so this
 * carries nothing a `.env` would.
 */
export function configRejection(problems: readonly ConfigProblem[], max = 8): string {
  const lines = problems.slice(0, max).map((p) => (p.path ? `${p.path}: ${p.message}` : p.message));
  const more = problems.length > max ? `\n…and ${problems.length - max} more` : "";
  return `config reload rejected, keeping the previous one:\n${lines.join("\n")}${more}`;
}
