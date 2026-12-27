/**
 * "Connect" and "Disconnect" on this computer's page, for a computer whose settings name no paired service.
 *
 * Nothing about the service is built in but its address. The rest is its web page's own public configuration, which Firebase Hosting hands to anybody at
 * `/__/firebase/init.json`; it is read at the press and not before, so a computer nobody connects never calls the service. What was read goes into the settings
 * (`seats.bridge`, src/config/set-owner.ts), and the pairing that follows is the one there was: a code, and a yes on this computer.
 */
import { failureKind } from "../../policy/reach.ts";
import { BridgeError } from "./auth.ts";

export const PAIRED_SERVICE = { name: "bloomwinnow", page: "https://bloomwinnow.com" } as const;

/** What `seats.bridge` is written with. */
export interface ServiceConfig {
  project_id: string;
  api_key: string;
  storage_bucket?: string;
}

/** The most of the answer that is read: the real one is under 1 kB. */
const MOST_CHARS = 20_000;

/** The service's public configuration. A BridgeError names the service and what came back, never the address or the key. */
export async function readService(page: string, fetcher: typeof fetch = fetch): Promise<ServiceConfig> {
  let response: Response;
  try {
    response = await fetcher(`${page.replace(/\/+$/, "")}/__/firebase/init.json`, { redirect: "error", signal: AbortSignal.timeout(15_000) });
  } catch (error) {
    throw new BridgeError("the service's page", "unreachable", null, failureKind(error));
  }
  if (!response.ok) throw new BridgeError("the service's page", response.status);
  let said: Record<string, unknown> | null = null;
  try {
    const text = await response.text();
    if (text.length <= MOST_CHARS) said = JSON.parse(text) as Record<string, unknown> | null;
  } catch {
    // Not JSON: said below, without quoting it.
  }
  const word = (key: string, pattern: RegExp): string | undefined => {
    const value = said !== null && typeof said === "object" ? said[key] : undefined;
    return typeof value === "string" && pattern.test(value) ? value : undefined;
  };
  // The same forms the settings hold them to (src/config/schema.ts).
  const project_id = word("projectId", /^[a-z0-9-]{1,60}$/);
  const api_key = word("apiKey", /^[\w-]{10,200}$/);
  const storage_bucket = word("storageBucket", /^[a-z0-9][a-z0-9._-]{2,221}$/);
  if (!project_id || !api_key) throw new BridgeError("the service's page", response.status, "an answer without its configuration");
  return { project_id, api_key, ...(storage_bucket ? { storage_bucket } : {}) };
}
