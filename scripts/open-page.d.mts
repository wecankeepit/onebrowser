export function oursFromProc(table: string, port: number, uid: number): boolean;
/** The port the settings name, or the first settings' where the daemon itself would start on them. Throws a sentence otherwise. */
export function portIn(configFile: string, usual?: { usual?: string; bridgeFile?: string; profileRoot?: string }): number;
export function openPage(options: {
  configFile?: string;
  tokenFile?: string;
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  keepMs?: number;
  openerMs?: number;
  /** A test's own stand-in; the system's otherwise. */
  lsof?: string;
  say: (line: string) => void;
}): Promise<number>;
