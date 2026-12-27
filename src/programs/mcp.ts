/**
 * The MCP servers configured on the mini for Claude Code (the user scope of `~/.claude.json`, or of
 * `$CLAUDE_CONFIG_DIR/.claude.json`): their names for the catalog, their entries for a turn that names one. An entry holds
 * a command, arguments and sometimes environment values; those are written only into the turn's own 0600 file and are
 * never printed, logged, recorded or returned. The file is large (every project the owner has opened), so it is read
 * again only when it changes.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export function claudeJsonPath(env: Readonly<Record<string, string | undefined>>, home: string): string {
  return join(env["CLAUDE_CONFIG_DIR"] || home, ".claude.json");
}

export class McpServers {
  readonly #file: () => string;
  #mtime = 0;
  #size = 0;
  #entries: Record<string, unknown> = {};

  constructor(file: () => string) {
    this.#file = file;
  }

  #read(): Record<string, unknown> {
    const file = this.#file();
    try {
      if (!existsSync(file)) return (this.#entries = {});
      const stat = statSync(file);
      if (stat.mtimeMs === this.#mtime && stat.size === this.#size) return this.#entries;
      this.#mtime = stat.mtimeMs;
      this.#size = stat.size;
      if (stat.size > 100_000_000) return (this.#entries = {});
      const servers = (JSON.parse(readFileSync(file, "utf8")) as { mcpServers?: unknown }).mcpServers;
      const out: Record<string, unknown> = {};
      if (servers && typeof servers === "object" && !Array.isArray(servers)) {
        for (const [name, entry] of Object.entries(servers)) if (entry && typeof entry === "object" && !Array.isArray(entry)) out[name] = entry;
      }
      return (this.#entries = out);
    } catch {
      return (this.#entries = {});
    }
  }

  names(): string[] {
    return Object.keys(this.#read()).sort();
  }

  /** The entries of the names asked, or null if any is not configured. */
  pick(names: string[]): Record<string, unknown> | null {
    const all = this.#read();
    const out: Record<string, unknown> = {};
    for (const name of names) {
      if (!Object.hasOwn(all, name)) return null;
      out[name] = all[name];
    }
    return out;
  }
}
