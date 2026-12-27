/**
 * The one page's taste (one-page.ts): the names of the PDFs in the owner's
 * PrinterFriendly folder on Google Drive, where PrintFriendly saves what they
 * mean to read in bitsin, and bitsin's own ingest archives what it is sent.
 *
 * Read through the same gog token and account as bmoreTGIF's Drive work
 * (src/bmoretgif/google.ts), and only names: never a file's bytes. The folder
 * is found by its name each time, so nothing private sits in the config.
 * Measured 24 November 2026 with gog: one folder of that name, 460 files on the
 * first page of 1000 and more after it, named "<site>-<title>.pdf".
 */
import type { OAuth2Client } from "google-auth-library";
import type { ResolvedConfig } from "../config/load.ts";
import { googleApiFor, googleAuth, type GoogleApi } from "../bmoretgif/google.ts";
import type { TasteTitles } from "./one-page.ts";

export const TASTE_FOLDER = "PrinterFriendly";
const FOLDER_MIME = "application/vnd.google-apps.folder";

export interface TasteDeps {
  config: () => Pick<ResolvedConfig, "bmoretgif">;
  /** Injected in tests. */
  auth?: (ctx: { config: TasteDeps["config"] }) => Promise<OAuth2Client>;
  api?: (auth: OAuth2Client) => Pick<GoogleApi, "driveFind" | "driveList">;
}

/** Every PDF name in the folder, or why there are none; never throws. */
/**
 * Every PDF name in the owner's own folder, or a fixed word for why there
 * are none (worker two's rvF1 A): never an error's text, which can name a path
 * on this machine, since the word reaches the event, the file and the page.
 * Never throws.
 */
export async function savedTitles(deps: TasteDeps): Promise<TasteTitles> {
  let api: Pick<GoogleApi, "driveFind" | "driveList">;
  try {
    const auth = await (deps.auth ?? googleAuth)({ config: deps.config });
    api = (deps.api ?? googleApiFor)(auth);
  } catch {
    return { error: "no_credentials" };
  }
  try {
    // Owned by the owner (rvF1 C): a folder of that name somebody shared with them is somebody else's reading.
    const folders = await api.driveFind(`name = '${TASTE_FOLDER}' and mimeType = '${FOLDER_MIME}' and 'me' in owners and trashed = false`);
    if (folders.length === 0) return { error: "no_folder" };
    // More than one of that name: every one's PDFs, since each is the owner's own saved reading.
    const titles: string[] = [];
    for (const folder of folders) {
      const files = await api.driveList(`'${folder.id}' in parents and mimeType = 'application/pdf' and trashed = false`);
      for (const file of files) if (file.name) titles.push(file.name);
    }
    return titles.length > 0 ? { titles } : { error: "empty_folder" };
  } catch {
    return { error: "list_failed" };
  }
}
