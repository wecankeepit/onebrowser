/**
 * Running the awareness panel as a child of the daemon.
 *
 * A panel that outlives the daemon it describes is worse than no panel — it
 * would sit there saying the last thing it saw — so it is started here and
 * stopped on shutdown, and it exits on its own if the daemon stops answering.
 *
 * Optional in every direction. No helper built, `swiftc` missing on the
 * machine, or `awareness.enabled: false` in the config, and the daemon logs
 * once and carries on. The panel is a convenience for whoever is sitting at the
 * mini; nothing depends on it.
 */
import type { ChildProcess } from "node:child_process";
import { guardedSpawn as spawn } from "../spawn-guard.ts";
import { existsSync } from "node:fs";
import type { Logger } from "pino";
import { fileURLToPath } from "node:url";

/** Built at install by `scripts/install.sh`; absent on a machine that never ran it. */
// fileURLToPath, not `.pathname`: a URL keeps the space in "Application
// Support" as %20, and from a snapshot under the data directory that is a path
// that does not exist (4 October 2026). See test/helper-paths.test.ts.
export const PANEL_HELPER = fileURLToPath(new URL("../../tools/awareness/awareness", import.meta.url));

export interface AwarenessSettings {
  enabled: boolean;
  mode: "activity" | "always";
  display: number | "main" | "last";
  corner: "top-left" | "top-right" | "bottom-left" | "bottom-right";
  width: number;
}

export interface PanelHandle {
  readonly running: boolean;
  stop(): void;
}

export function panelArgs(settings: AwarenessSettings, port: number): string[] {
  return [
    "--url",
    `http://127.0.0.1:${port}/api/awareness`,
    "--mode",
    settings.mode,
    "--corner",
    settings.corner,
    "--width",
    String(settings.width),
    "--display",
    String(settings.display),
  ];
}

export function startAwarenessPanel(options: {
  settings: AwarenessSettings;
  port: number;
  token: string;
  logger: Logger;
  helper?: string;
  platform?: NodeJS.Platform;
}): PanelHandle {
  const helper = options.helper ?? PANEL_HELPER;
  const platform = options.platform ?? process.platform;

  if (!options.settings.enabled) return { running: false, stop() {} };
  if (platform !== "darwin") return { running: false, stop() {} };
  if (!existsSync(helper)) {
    options.logger.info(
      { helper },
      "no awareness panel; run scripts/install.sh on a machine with swiftc to build it",
    );
    return { running: false, stop() {} };
  }

  let child: ChildProcess | null = null;
  let stopped = false;

  const start = (): void => {
    if (stopped) return;
    // The token goes in the environment, never in argv: `ps` is readable by
    // anything on the machine and this is the owner's token.
    try {
      child = spawn(helper, panelArgs(options.settings, options.port), {
        stdio: ["ignore", "ignore", "ignore"],
        env: { ...process.env, ONEBROWSER_TOKEN: options.token },
      });
    } catch (error) {
      // Some refusals (EPERM among them) are thrown at once and never reach the `error` event; from here one would end the daemon.
      options.logger.warn({ err: error }, "the awareness panel would not start");
      child = null;
      return;
    }
    child.on("error", (error) => {
      options.logger.warn({ err: error }, "the awareness panel would not start");
      child = null;
    });
    child.on("exit", () => {
      child = null;
      if (!stopped) setTimeout(start, 5000).unref?.();
    });
  };
  start();

  return {
    get running() {
      return child !== null;
    },
    stop() {
      stopped = true;
      child?.kill("SIGTERM");
      child = null;
    },
  };
}
