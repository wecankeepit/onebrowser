/**
 * Card SP1a (contract proposals/ia-save.md): which URLs `ia_save` will send to the Wayback Machine.
 *
 * A capture publishes the URL and the page's bytes at the Archive, permanently, so the question is asked before anything leaves the machine. Every
 * refusal is by name, and a refused URL is never altered and retried (no query stripped, no host rewritten): the client's URL is either sent as it
 * is or not sent.
 *
 *   bad_request        not http(s), carries userinfo, or too long
 *   private_host       localhost, a private or tailnet address, `.local`, `.ts.net`, a single-label host, the daemons' own origins
 *   archive_host       already a web.archive.org URL
 *   signed_in_site     a site a `subs` profile signs in to, archive.org (the `iarchive` account), Google (the search account)
 *   blocked_host       the Archive said this host blocks capture (remembered for a week by the caller)
 *   url_looks_private  a query or fragment key naming a session, token, signature or secret, or an opaque value that looks like one: the message
 *                      names the key (never the value)
 */
import { isIP } from "node:net";
import { hostKeys } from "../policy/resolve.ts";

export type RefusalCode = "bad_request" | "private_host" | "archive_host" | "signed_in_site" | "blocked_host" | "url_looks_private";
export interface Refusal {
  refused: true;
  code: RefusalCode;
  message: string;
}
export type Checked = { refused: false; url: string; host: string } | Refusal;

export interface PolicyContext {
  /** Registrable domains of every site a profile of the config signs in to (subs `domains` and `sites`, the Google search profile's host). */
  signedInDomains: readonly string[];
  /** Hosts the daemons themselves answer on (this node's, its peers'): never sent to a public archive. */
  ownHosts?: readonly string[];
  /** Whether the Archive has said this host blocks capture, and is remembered to. */
  blockedHost?: (host: string) => boolean;
}

/** Sites that are signed in whatever the config says: the owner's archive.org account, and Google. */
const ALWAYS_SIGNED_IN = ["archive.org", "google.com"];
export const MAX_URL_CHARS = 2_000;

const refuse = (code: RefusalCode, message: string): Refusal => ({ refused: true, code, message });

function privateIpv4(host: string): boolean {
  const [a = 0, b = 0] = host.split(".").map(Number);
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
}

function privateIpv6(host: string): boolean {
  const text = host.toLowerCase();
  if (text === "::1" || text === "::") return true;
  if (/^f[cd]/.test(text) || /^fe[89ab]/.test(text)) return true;
  // An IPv4 address inside IPv6, which a URL parser writes in hex (`::ffff:a00:1`) and a person in dots.
  const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted) return privateIpv4(dotted[1]!);
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(text);
  if (hex) {
    const high = parseInt(hex[1]!, 16);
    const low = parseInt(hex[2]!, 16);
    return privateIpv4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  return false;
}

export function privateHost(host: string): boolean {
  const name = host.replace(/\.$/, "");
  const kind = isIP(name);
  if (kind === 4) return privateIpv4(name);
  if (kind === 6) return privateIpv6(name);
  if (!name.includes(".")) return true;
  return /(^|\.)(localhost|local|internal|lan|home|home\.arpa|ts\.net|intranet|corp)$/.test(name);
}

/** Key names that name a session, a token, a signature or a secret, or a person. */
const SECRET_KEY = /(token|secret|passw|sess(ion|id)|signature|credential|apikey|api[-_]key|auth|bearer|cookie|email|e-mail)/i;
const SHORT_SECRET_KEYS = new Set(["sid", "sig", "key", "jwt", "code", "otp", "csrf", "xsrf", "ticket", "pwd", "pass", "ssid", "hmac", "nonce", "login"]);
const SIGNED_URL_KEY = /^x-(amz|goog|ms)-/i;

function secretKey(key: string): boolean {
  const name = key.trim().toLowerCase();
  return SECRET_KEY.test(name) || SHORT_SECRET_KEYS.has(name) || SIGNED_URL_KEY.test(name);
}

/** An opaque value: a UUID, a long hex string, or a long mixed-case alphanumeric (a share token or an id that is a bearer). A lower-case slug is not. */
export function opaque(value: string): boolean {
  let text = value;
  try {
    text = decodeURIComponent(value);
  } catch {}
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text)) return true;
  if (/^[0-9a-f]{32,}$/i.test(text)) return true;
  return /^[A-Za-z0-9_+/=-]{24,}$/.test(text) && /[A-Z]/.test(text) && /[a-z]/.test(text) && /\d/.test(text);
}

export function checkUrl(raw: string, context: PolicyContext): Checked {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (text === "" || text.length > MAX_URL_CHARS) return refuse("bad_request", `the url is an http or https address of at most ${MAX_URL_CHARS} characters`);
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return refuse("bad_request", "the url could not be read as an address");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return refuse("bad_request", "only http and https addresses are captured");
  if (parsed.username !== "" || parsed.password !== "") return refuse("bad_request", "an address with userinfo (user:password@) is never sent");
  const host = hostKeys(text).host.replace(/\.$/, "");
  const own = (context.ownHosts ?? []).map((h) => h.toLowerCase().replace(/\.$/, ""));
  if (privateHost(host) || own.includes(host)) return refuse("private_host", `${host} is a private or local host: a capture publishes the address`);
  if (host === "web.archive.org" || host.endsWith(".web.archive.org")) return refuse("archive_host", "that is already a web.archive.org address");
  const registrable = hostKeys(text).registrable ?? host;
  const signedIn = [...ALWAYS_SIGNED_IN, ...context.signedInDomains.map((d) => d.toLowerCase())];
  if (signedIn.includes(registrable)) return refuse("signed_in_site", `${registrable} is a site a profile of this daemon is signed in to (or his Archive or Google account): a capture would be of the public page, never his`);
  if (context.blockedHost?.(host)) return refuse("blocked_host", `the Archive has said ${host} blocks capture`);

  const pairs: Array<[string, string, string]> = [];
  for (const [key, value] of parsed.searchParams) pairs.push([key, value, "query"]);
  if (parsed.hash.length > 1) for (const [key, value] of new URLSearchParams(parsed.hash.slice(1))) pairs.push([key, value, "fragment"]);
  for (const [key, value, where] of pairs) {
    if (secretKey(key)) return refuse("url_looks_private", `the ${where} key "${key.slice(0, 40)}" names a session, token, signature or secret`);
    if (opaque(value)) return refuse("url_looks_private", `the ${where} value of "${key.slice(0, 40)}" is an opaque string that looks like a token`);
  }
  for (const segment of parsed.pathname.split("/")) {
    if (opaque(segment)) return refuse("url_looks_private", "a path segment is an opaque string that looks like a token or a share link");
  }
  return { refused: false, url: text, host };
}

/**
 * The registrable domains of every site a profile of the config signs in to: a `subs` profile's `domains` and each of its `sites`' `domains`. A domain
 * entry may be a host, a registrable domain or a `host:port`; the address's own registrable domain is what `checkUrl` compares, so each is reduced to its
 * own. (Archive and Google are always signed in, whatever the config says.)
 */
export function signedInDomainsOf(profiles: ReadonlyArray<{ class: string; domains?: readonly string[]; sites?: ReadonlyArray<{ domains: readonly string[] }> }>): string[] {
  const out = new Set<string>();
  for (const profile of profiles) {
    if (profile.class !== "subs") continue;
    for (const entry of [...(profile.domains ?? []), ...(profile.sites ?? []).flatMap((site) => site.domains)]) {
      const host = entry.trim().toLowerCase().replace(/:\d+$/, "");
      if (host === "") continue;
      try {
        const keys = hostKeys(`https://${host}/`);
        out.add(keys.registrable ?? keys.host);
      } catch {
        out.add(host);
      }
    }
  }
  return [...out].sort();
}
