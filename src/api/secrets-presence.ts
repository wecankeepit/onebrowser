/**
 * Which `.env` keys the live config refers to, and whether each is there.
 *
 * `GET /api/secrets/presence`, for the owner setting up accounts: every
 * `env:` name any profile's `secrets` block references, with `present: true |
 * false` and the profiles that reference it. **Names and booleans only.** No
 * value is read into this module — `SecretResolver.presence` answers yes or no
 * from inside the one module that opens the file — and `pnpm ledger` asks this
 * route rather than opening `.env` itself, so no script outside the daemon
 * ever touches it.
 *
 * `value:` and `file:` references are not listed: the first is written in the
 * config (and the ledger refuses it for secret-shaped keys), the second is for
 * tests.
 */
import type { ResolvedProfile } from "../config/load.ts";
import { assertEnvFileSafe, EnvFileUnsafeError, parseSecretRef, type SecretResolver } from "../secrets/index.ts";

export interface SecretsPresence {
  /** `missing` means no `.env` at all; `unsafe` means its mode lets someone else read it. */
  env_file: "ok" | "missing" | "unsafe";
  keys: { name: string; present: boolean; profiles: string[] }[];
}

/**
 * A secret the daemon itself refers to rather than a profile, M30: the front
 * page's model key is the first. Listed under its block's name in `profiles`,
 * since that is where a reader looks for "who uses this key".
 */
export interface DaemonSecretRef {
  owner: string;
  ref: string;
}

export async function secretsPresence(
  profiles: readonly ResolvedProfile[],
  resolver: SecretResolver,
  daemonRefs: readonly DaemonSecretRef[] = [],
): Promise<SecretsPresence> {
  const referencedBy = new Map<string, Set<string>>();
  const note = (ref: string, owner: string) => {
    let parsed;
    try {
      parsed = parseSecretRef(ref);
    } catch {
      return;
    }
    if (parsed.kind !== "env") return;
    if (!referencedBy.has(parsed.name)) referencedBy.set(parsed.name, new Set());
    referencedBy.get(parsed.name)!.add(owner);
  };
  for (const profile of profiles) {
    if (profile.class !== "subs") continue;
    for (const ref of Object.values(profile.secrets)) note(ref, profile.id);
  }
  for (const { owner, ref } of daemonRefs) note(ref, owner);

  let envFile: SecretsPresence["env_file"];
  try {
    envFile = await assertEnvFileSafe(resolver.envFile);
  } catch (error) {
    if (!(error instanceof EnvFileUnsafeError)) throw error;
    envFile = "unsafe";
  }

  const names = [...referencedBy.keys()].sort();
  const present = await resolver.presence(names);
  return {
    env_file: envFile,
    keys: names.map((name) => ({
      name,
      present: present[name] === true,
      profiles: [...referencedBy.get(name)!].sort(),
    })),
  };
}
