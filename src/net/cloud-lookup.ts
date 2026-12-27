/**
 * Card DN1: our own cloud is still found when the system's name lookup is stuck. After a cut of the line the system may go on answering "not found" from memory
 * for a name the name servers know (23 December 2026: the mini was silent for minutes for it). For the hosts listed here, and only on "not found" or "try again",
 * the configured name servers are asked directly, once, and their answer serves that same connection. No answer there either: the system's own error stands.
 *
 * It wraps Node's own `dns.lookup` and `dns.promises.lookup`, since `fetch` uses the one and gRPC (the queues' listeners) the other. `cloud-lookup-first.ts`
 * puts it in place; both mains import that before anything else.
 */
import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";

/** Exactly these. A site, a provider or a peer is never looked up any other way than the system's. */
export const CLOUD_HOSTS: readonly string[] = [
  "firestore.googleapis.com",
  "securetoken.googleapis.com",
  "identitytoolkit.googleapis.com",
  "firebasestorage.googleapis.com",
  "oauth2.googleapis.com",
];

/** The longest a lookup is held up by asking the servers. */
export const DIRECT_MS = 2_000;
/** After the servers gave nothing for a host, they are not asked for it again this long, so that a real cut costs its calls little more than before. */
export const DIRECT_QUIET_MS = 10_000;

const MISSING = new Set(["ENOTFOUND", "EAI_AGAIN"]);

type Address = { address: string; family: number };
type Lookup = typeof dns.lookup;
type PromisedLookup = typeof dns.promises.lookup;
export interface LookupEvent {
  type: "bridge.lookup_direct" | "bridge.lookup_restored";
  level: "info" | "warn";
  msg: string;
}

export interface CloudLookupDeps {
  hosts?: readonly string[];
  /** The name servers to ask; absent, the configured ones. */
  servers?: readonly string[];
  now?: () => number;
}

export class CloudLookup {
  readonly #hosts: ReadonlySet<string>;
  readonly #servers: readonly string[] | undefined;
  readonly #now: () => number;
  readonly #asking = new Map<string, Promise<Address[]>>();
  readonly #quietUntil = new Map<string, number>();
  /** Since when each host has been found by the servers alone. */
  readonly #direct = new Map<string, number>();
  #record: ((event: LookupEvent) => void) | null = null;
  #waiting: LookupEvent[] = [];

  constructor(deps: CloudLookupDeps = {}) {
    this.#hosts = new Set(deps.hosts ?? CLOUD_HOSTS);
    this.#servers = deps.servers;
    this.#now = deps.now ?? Date.now;
  }

  /** Where its events go, once there is somewhere; what was said before that is given over now. */
  recordTo(record: (event: LookupEvent) => void): void {
    this.#record = record;
    for (const event of this.#waiting.splice(0)) record(event);
  }

  wrap(system: Lookup): Lookup {
    const wrapped = (hostname: string, options: unknown, callback?: unknown): void => {
      const done = (typeof options === "function" ? options : callback) as (error: Error | null, address?: unknown, family?: number) => void;
      const args = typeof options === "function" ? [hostname] : [hostname, options];
      const pass = system as unknown as (...a: unknown[]) => void;
      if (!this.#hosts.has(hostname) || typeof done !== "function") return pass(hostname, options, callback);
      pass(...args, (error: NodeJS.ErrnoException | null, address?: unknown, family?: number) => {
        if (!error) this.#systemFound(hostname);
        if (!error || !MISSING.has(error.code ?? "")) return done(error, address, family);
        void this.#find(hostname, typeof options === "function" ? undefined : options).then((found) => {
          if (found.length === 0) return done(error, address, family);
          if ((options as { all?: boolean } | null)?.all === true) return done(null, found);
          done(null, found[0]!.address, found[0]!.family);
        });
      });
    };
    // What Node hangs on the function itself (how `promisify` names its answer).
    const own = Object.getOwnPropertyDescriptors(system) as Record<string | symbol, PropertyDescriptor>;
    for (const key of Reflect.ownKeys(own)) if (!["length", "name", "prototype"].includes(String(key))) Object.defineProperty(wrapped, key, own[key]!);
    return wrapped as unknown as Lookup;
  }

  wrapPromised(system: PromisedLookup): PromisedLookup {
    const wrapped = async (hostname: string, options?: unknown): Promise<unknown> => {
      const pass = system as unknown as (...a: unknown[]) => Promise<unknown>;
      if (!this.#hosts.has(hostname)) return pass(hostname, options);
      try {
        const answer = await pass(hostname, options);
        this.#systemFound(hostname);
        return answer;
      } catch (error) {
        if (!MISSING.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
        const found = await this.#find(hostname, options);
        if (found.length === 0) throw error;
        return (options as { all?: boolean } | null)?.all === true ? found : found[0];
      }
    };
    return wrapped as unknown as PromisedLookup;
  }

  /** The servers' addresses for the family asked for, IPv4 first; empty when they gave none. Never throws. */
  async #find(host: string, options: unknown): Promise<Address[]> {
    if (this.#now() < (this.#quietUntil.get(host) ?? 0)) return [];
    let asking = this.#asking.get(host);
    if (!asking) {
      asking = this.#ask(host).catch(() => []).finally(() => this.#asking.delete(host));
      this.#asking.set(host, asking);
    }
    const all = await asking;
    if (all.length === 0) {
      this.#quietUntil.set(host, this.#now() + DIRECT_QUIET_MS);
      return [];
    }
    if (!this.#direct.has(host)) {
      this.#direct.set(host, this.#now());
      this.#say({ type: "bridge.lookup_direct", level: "warn", msg: `the system does not find ${host}; the name servers, asked directly, do, and their answer is used` });
    }
    const asked = typeof options === "object" && options !== null ? (options as { family?: unknown }).family : options;
    const family = asked === 4 || asked === "IPv4" ? 4 : asked === 6 || asked === "IPv6" ? 6 : 0;
    return family === 0 ? all : all.filter((a) => a.family === family);
  }

  async #ask(host: string): Promise<Address[]> {
    const resolver = new dns.promises.Resolver({ timeout: DIRECT_MS, tries: 1 });
    if (this.#servers) resolver.setServers(this.#servers);
    // With several servers each has its own two seconds; this ends the whole of it.
    const timer = setTimeout(() => resolver.cancel(), DIRECT_MS);
    try {
      const [four, six] = await Promise.allSettled([resolver.resolve4(host), resolver.resolve6(host)]);
      const of = (family: number, answer: PromiseSettledResult<string[]>): Address[] => (answer.status === "fulfilled" ? answer.value.map((address) => ({ address, family })) : []);
      return [...of(4, four), ...of(6, six)];
    } finally {
      clearTimeout(timer);
    }
  }

  #systemFound(host: string): void {
    const since = this.#direct.get(host);
    if (since === undefined) return;
    this.#direct.delete(host);
    this.#say({ type: "bridge.lookup_restored", level: "info", msg: `the system finds ${host} again, after ${Math.round((this.#now() - since) / 1000)} s` });
  }

  #say(event: LookupEvent): void {
    if (this.#record) this.#record(event);
    else if (this.#waiting.length < 20) this.#waiting.push(event);
  }
}

/** Puts it in the place of Node's own, for a module that took `lookup` by name too; returns the way back. */
export function installCloudLookup(lookup: CloudLookup): () => void {
  const was = { lookup: dns.lookup, promised: dns.promises.lookup };
  dns.lookup = lookup.wrap(was.lookup);
  dns.promises.lookup = lookup.wrapPromised(was.promised);
  syncBuiltinESMExports();
  return () => {
    dns.lookup = was.lookup;
    dns.promises.lookup = was.promised;
    syncBuiltinESMExports();
  };
}
