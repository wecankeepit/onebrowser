/**
 * `*.localhost` for Node, in browser tests. Chrome takes every such name to be this computer itself; Node asks the system's name lookup, which knows them on
 * some computers and not in a bare container. What a test fetches through Playwright's own request (via's pictures, styles and fonts) goes Node's way, so without
 * this the page came and its pictures didn't. Any other name is looked up as before.
 */
import dns from "node:dns";

const HERE = { address: "127.0.0.1", family: 4 };

/** Answers `*.localhost` with 127.0.0.1 until the function it gives back is called. */
export function answerLocalhostNames(): () => void {
  const real = dns.promises.lookup;
  const answer = async (name: string, options?: dns.LookupOptions | number) => {
    if (!/(^|\.)localhost\.?$/i.test(name)) return (real as (name: string, options?: dns.LookupOptions | number) => Promise<unknown>)(name, options);
    const asked: dns.LookupOptions = typeof options === "number" ? { family: options } : (options ?? {});
    // The fixtures listen on 127.0.0.1 only: no IPv6 address to give.
    if (asked.family === 6 || asked.family === "IPv6") throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${name}`), { code: "ENOTFOUND", hostname: name });
    return asked.all ? [HERE] : HERE;
  };
  dns.promises.lookup = answer as typeof dns.promises.lookup;
  return () => {
    dns.promises.lookup = real;
  };
}
