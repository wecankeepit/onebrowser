/**
 * Holds the live config and reloads it atomically.
 *
 * "Atomically" means the new document is fully parsed, validated, and rule
 * checked before any of it is visible. A reload that fails leaves the previous
 * config in place and reports the problem; the daemon keeps running on the last
 * good file rather than half-applying a broken one.
 */
import { EventEmitter } from "node:events";
import { watch, type FSWatcher } from "node:fs";
import { dirname, basename } from "node:path";
import { ConfigError } from "./errors.ts";
import { lostBlocks } from "./first.ts";
import { parseYamlSafely } from "./safe-parse.ts";
import { loadConfigFile, type ResolvedConfig, type ResolvedProfile } from "./load.ts";

export interface ConfigSnapshot {
  config: ResolvedConfig;
  /** The file as written, for the dashboard's read-only config panel. */
  text: string;
  file: string;
  loaded_at: string;
  /** False while the daemon runs without a file, on what `first.ts` gives a computer that has none (card NU1). */
  written: boolean;
}

/**
 * What changed between two good configs. A profile whose class changed is
 * stopped, not migrated, so it is reported separately from a plain edit.
 */
export interface ConfigDelta {
  added: string[];
  removed: string[];
  changed: string[];
  class_changed: string[];
  /** Profiles that went from `enabled: false` to true. */
  enabled: string[];
  /** Profiles that went from enabled to `enabled: false`. */
  disabled: string[];
}

type Events = {
  change: [ConfigSnapshot, ConfigDelta];
  error: [ConfigError];
};

export function diffConfigs(before: ResolvedConfig, after: ResolvedConfig): ConfigDelta {
  const byId = (c: ResolvedConfig) => new Map(c.profiles.map((p) => [p.id, p]));
  const a = byId(before);
  const b = byId(after);
  const delta: ConfigDelta = {
    added: [],
    removed: [],
    changed: [],
    class_changed: [],
    enabled: [],
    disabled: [],
  };

  /**
   * Every profile that is new to the file, **whether or not it is enabled**.
   *
   * The `next.enabled` filter used to be here, and it made one field answer two
   * questions: "what appeared in the file", which is a report, and "what to
   * launch", which is an action. The action was right and the report was wrong,
   * silently — adding the `google` profile on 16 September logged
   * `removed: ["runpod"], added: []` for an edit that plainly added a profile,
   * because it arrived `enabled: false` as every new subscription does.
   *
   * `removed` never had the condition, so the two halves of one sentence
   * disagreed about what counts as a change, and the half that under-reported
   * was the half nobody would notice.
   *
   * The launcher filters on `enabled` itself now, which is where the question
   * "should this start" belongs.
   */
  for (const [id] of b) if (!a.has(id)) delta.added.push(id);
  for (const id of a.keys()) if (!b.has(id)) delta.removed.push(id);
  for (const [id, next] of b) {
    const prev = a.get(id);
    if (!prev) continue;
    if (prev.enabled !== next.enabled) (next.enabled ? delta.enabled : delta.disabled).push(id);
    if (prev.class !== next.class) delta.class_changed.push(id);
    else if (!sameProfile(prev, next)) delta.changed.push(id);
  }
  return delta;
}

function sameProfile(a: ResolvedProfile, b: ResolvedProfile): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export class ConfigStore extends EventEmitter<Events> {
  #snapshot: ConfigSnapshot | null = null;
  #watcher: FSWatcher | null = null;
  #debounce: NodeJS.Timeout | null = null;

  readonly file: string;

  constructor(file: string) {
    super();
    this.file = file;
  }

  /** The current good config. Throws if `load` has not succeeded yet. */
  get current(): ConfigSnapshot {
    if (!this.#snapshot) throw new Error("config has not been loaded yet");
    return this.#snapshot;
  }

  get loaded(): boolean {
    return this.#snapshot !== null;
  }

  /** First load. Throws ConfigError so the daemon can refuse to start. `missing`: what a computer without a file runs on (card NU1, `first.ts`), or null. */
  async load(missing?: () => string | null): Promise<ConfigSnapshot> {
    const { config, text, written } = await loadConfigFile(this.file, missing);
    this.#snapshot = { config, text, file: this.file, loaded_at: new Date().toISOString(), written };
    return this.#snapshot;
  }

  /**
   * Revalidate the file. Returns the delta on success. On failure the previous
   * config stays in force, an `error` event is emitted, and null is returned.
   */
  async reload(): Promise<ConfigDelta | null> {
    const previous = this.#snapshot;
    try {
      const { config, text } = await loadConfigFile(this.file);
      // Card NU1: a block left out has a default now, so a file saved by halves would load as a new computer's. What the running config was written with stays required.
      const lost = previous?.written ? lostBlocks(parseYamlSafely(previous.text), parseYamlSafely(text)) : [];
      if (lost.length > 0) {
        throw new ConfigError(lost.map((block) => ({ path: block, message: "was in the settings that are running and isn't in the file any more; if that is meant, restart onebrowser" })), this.file);
      }
      const snapshot: ConfigSnapshot = {
        config,
        text,
        file: this.file,
        loaded_at: new Date().toISOString(),
        written: true,
      };
      const delta = previous
        ? diffConfigs(previous.config, config)
        : {
            added: config.profiles.filter((p) => p.enabled).map((p) => p.id),
            removed: [],
            changed: [],
            class_changed: [],
            enabled: [],
            disabled: [],
          };
      this.#snapshot = snapshot;
      this.emit("change", snapshot, delta);
      return delta;
    } catch (error) {
      if (error instanceof ConfigError) {
        this.emit("error", error);
        return null;
      }
      throw error;
    }
  }

  /**
   * Watch the config directory rather than the file: editors that write by
   * rename replace the inode, which a file watch stops following.
   */
  watchFile(debounceMs = 250): void {
    if (this.#watcher) return;
    const name = basename(this.file);
    this.#watcher = watch(dirname(this.file), (_event, filename) => {
      if (filename && filename !== name) return;
      if (this.#debounce) clearTimeout(this.#debounce);
      this.#debounce = setTimeout(() => {
        void this.reload();
      }, debounceMs);
      this.#debounce.unref?.();
    });
  }

  stop(): void {
    if (this.#debounce) clearTimeout(this.#debounce);
    this.#debounce = null;
    this.#watcher?.close();
    this.#watcher = null;
  }
}
