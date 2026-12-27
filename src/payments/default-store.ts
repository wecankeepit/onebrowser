/** The key store a platform has: the Keychain on macOS (as ever), the Secret Service elsewhere (card L2). */
import { NOT_ON_WINDOWS } from "../host/not-yet.ts";
import { KeyStoreError, type KeyStore } from "./key-store.ts";
import { KeychainStore } from "./keychain.ts";
import { SecretServiceStore } from "./secret-service.ts";

const refuse = (): Promise<never> => Promise.reject(new KeyStoreError("unavailable", NOT_ON_WINDOWS.keys));
const NO_STORE: KeyStore = { put: refuse, get: refuse, delete: refuse };

export function defaultKeyStore(platform: NodeJS.Platform = process.platform, options: { service?: string; label?: string } = {}): KeyStore {
  if (platform === "win32") return NO_STORE;
  const { label, ...rest } = options;
  return platform === "darwin" ? new KeychainStore(rest) : new SecretServiceStore({ ...rest, ...(label === undefined ? {} : { label }) });
}
