/**
 * Card SP1a (contract proposals/ia-save.md): which URLs `ia_save` will send, what the Archive's answers mean, and the daemon's own client for Save
 * Page Now 2. Fixtures only: the answers are the documented samples of the SPN2 public API docs (updated 22 July 2026); nothing is sent to the Archive.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CAPTURE_FIELDS, captureBody, parseStatus, scrubKeys, SpnClient, userAgent, type SpnDeps } from "../src/ia-save/client.ts";
import { checkUrl, privateHost, type PolicyContext } from "../src/ia-save/policy.ts";
import { classifyHttp, mapStatusExt } from "../src/ia-save/status.ts";
import { parseIaSaveRequest, successAnswer } from "../src/ia-save/index.ts";

const ctx: PolicyContext = { signedInDomains: ["nytimes.com", "wsj.com"], ownHosts: ["mini.example-tailnet.ts.net", "192.0.2.7"], blockedHost: (host) => host === "blocks.example.com" };
const refusal = (url: string, context: PolicyContext = ctx) => {
  const result = checkUrl(url, context);
  return result.refused ? result : null;
};

describe("which URLs are sent to the Archive", () => {
  it("sends an ordinary public page exactly as given, query and all", () => {
    for (const url of [
      "https://example.com/article?id=12&page=2",
      "https://www.fda.gov/media/12345/download",
      "http://brewster.kahle.org/",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://example.org/2026/12/a-very-long-article-title-about-many-things-2026-edition",
      "https://example.org/search?q=how+to+bake+bread&lang=en",
    ]) {
      expect(checkUrl(url, ctx), url).toEqual({ refused: false, url, host: new URL(url).hostname });
    }
    expect(checkUrl("  https://example.com/a  ", ctx)).toMatchObject({ refused: false, url: "https://example.com/a" });
  });

  it("refuses by name what is not an http(s) address, and an address with userinfo", () => {
    for (const url of ["", "   ", "not a url", "ftp://example.com/x", "file:///etc/passwd", "javascript:alert(1)", "https://user:pw@example.com/", "https://user@example.com/", "https://example.com/" + "a".repeat(2_100)]) {
      expect(refusal(url)?.code, url.slice(0, 40)).toBe("bad_request");
    }
  });

  it("refuses a private or local host, the daemons' own origins, and a bare name", () => {
    for (const url of [
      "http://localhost:7700/api",
      "http://app.localhost/",
      "http://127.0.0.1/",
      "http://10.1.2.3/",
      "http://192.168.1.5/printer",
      "http://172.20.0.4/",
      "http://169.254.169.254/latest/meta-data",
      "http://100.101.102.103/",
      "http://[::1]/",
      "http://[fd00::1]/",
      "http://[::ffff:10.0.0.1]/",
      "https://nas.local/",
      "https://box.tail1234.ts.net/",
      "http://intranet/",
      "https://mini.example-tailnet.ts.net/",
      "http://192.0.2.7/",
    ]) {
      expect(refusal(url)?.code, url).toBe("private_host");
    }
    expect(privateHost("example.com")).toBe(false);
    expect(privateHost("8.8.8.8")).toBe(false);
    expect(privateHost("172.32.0.1")).toBe(false);
    expect(privateHost("100.63.0.1")).toBe(false);
  });

  it("refuses an Archive address, and a site a profile is signed in to (archive.org, Google, the config's subs domains and their subdomains)", () => {
    expect(refusal("https://web.archive.org/web/2020/https://example.com/")?.code).toBe("archive_host");
    expect(refusal("https://archive.org/details/some_item")?.code).toBe("signed_in_site");
    expect(refusal("https://www.google.com/search?q=x")?.code).toBe("signed_in_site");
    expect(refusal("https://www.nytimes.com/2026/12/01/world/x.html")?.code).toBe("signed_in_site");
    expect(refusal("https://cooking.nytimes.com/recipes/1")?.code).toBe("signed_in_site");
    expect(refusal("https://www.wsj.com/articles/x")?.code).toBe("signed_in_site");
    expect(refusal("https://www.washingtonpost.com/x")).toBeNull();
    expect(refusal("https://nytimes.com.example.net/x")).toBeNull();
  });

  it("refuses a host the Archive said blocks capture", () => {
    expect(refusal("https://blocks.example.com/x")?.code).toBe("blocked_host");
    expect(refusal("https://other.example.com/x")).toBeNull();
  });

  it("refuses a query or fragment that names a session, token, signature or secret, by the key, never the value", () => {
    const keys = ["token", "access_token", "ACCESS_TOKEN", "id_token", "sid", "sessionid", "session_id", "PHPSESSID", "apikey", "api_key", "api-key", "key", "secret", "client_secret", "password", "pwd", "sig", "signature", "jwt", "auth", "authorization", "code", "ticket", "csrf", "X-Amz-Signature", "X-Goog-Credential", "email", "bearer"];
    for (const key of keys) {
      const result = refusal(`https://example.com/page?a=1&${key}=hunter2value`);
      expect(result?.code, key).toBe("url_looks_private");
      expect(result?.message, key).toContain(`"${key}"`);
      expect(result?.message, key).not.toContain("hunter2value");
    }
    expect(refusal("https://example.com/cb#access_token=abc&state=x")?.code).toBe("url_looks_private");
    expect(refusal("https://example.com/cb#access_token=abc")?.message).toContain("fragment");
  });

  it("refuses an opaque value or path segment that looks like a token or a share link, and lets a slug, a number and a short id be", () => {
    for (const url of [
      "https://example.com/a?ref=ExAMPLeYz987Qwe456Rty789Uio",
      "https://example.com/a?id=3f2a9c1e-7b4d-4e8a-9a5c-0d1e2f3a4b5c",
      "https://example.com/a?h=" + "ab12cd34".repeat(5),
      "https://docs.example.com/document/d/1Nsv52ExAmpLe2PCpHlat0gkzw0EvtSgpKHu4mk0MnrA/edit",
      "https://example.com/reset/ExaMplEr7Ty6Ui5Op4As3Df2Gh1",
    ]) {
      expect(refusal(url)?.code, url).toBe("url_looks_private");
    }
    for (const url of ["https://example.com/a?page=2&sort=new", "https://example.com/posts/my-long-lowercase-slug-with-numbers-2026-12-22", "https://example.com/a?v=dQw4w9WgXcQ", "https://example.com/a?q=Weather+in+Baltimore+Maryland+today"]) {
      expect(refusal(url), url).toBeNull();
    }
  });

  it("never alters a refused address: the check returns a refusal and no address to send", () => {
    const result = checkUrl("https://example.com/a?token=x&page=2", ctx);
    expect(result.refused).toBe(true);
    expect(result).not.toHaveProperty("url");
  });
});

describe("what the Archive's answers mean", () => {
  it("maps each status_ext to a code and an effect, and a target host's 429 is not the Archive's", () => {
    expect(mapStatusExt("error:too-many-requests")).toEqual({ code: "upstream", effect: { kind: "host_pause", ms: 20_000 } });
    expect(mapStatusExt("error:blocked")).toMatchObject({ code: "blocked_host", effect: { kind: "remember_blocked" } });
    expect(mapStatusExt("error:blocked-url")).toMatchObject({ code: "blocked_host", effect: { kind: "remember_blocked" } });
    expect(mapStatusExt("error:max-daily-bandwidth")).toMatchObject({ code: "rate_limited", effect: { kind: "stop_until_midnight" } });
    expect(mapStatusExt("error:user-session-limit")).toEqual({ code: "rate_limited", effect: { kind: "wait", seconds: 30 }, retryAfterSec: 30 });
    expect(mapStatusExt("error:too-many-daily-captures")).toMatchObject({ code: "rate_limited", effect: { kind: "url_done_today" } });
    for (const ext of ["error:internal-server-error", "error:job-failed", "error:celery", "error:no-browsers-available", "error:cannot-fetch", "error:proxy-error", "error:capture-location-error"]) {
      expect(mapStatusExt(ext), ext).toEqual({ code: "upstream", effect: { kind: "archive_error" } });
    }
    for (const ext of ["error:not-found", "error:no-access", "error:invalid-host-resolution", "error:soft-time-limit-exceeded", "error:something-new", "", undefined, null]) {
      expect(mapStatusExt(ext as string), String(ext)).toEqual({ code: "upstream", effect: { kind: "none" } });
    }
  });

  it("sorts an HTTP answer of web.archive.org itself", () => {
    expect(classifyHttp(200)).toBe("ok");
    expect(classifyHttp(401)).toBe("key_rejected");
    expect(classifyHttp(403)).toBe("key_rejected");
    expect(classifyHttp(429)).toBe("rate_limited");
    for (const status of [500, 502, 503, 504]) expect(classifyHttp(status)).toBe("archive_error");
    expect(classifyHttp(404)).toBe("other");
  });
});

describe("the capture request", () => {
  const forbidden = ["capture_cookie", "use_user_agent", "target_username", "target_password", "capture_outlinks", "capture_screenshot", "capture_all", "email_result", "outlinks_availability", "force_get", "delay_wb_availability"];

  it("carries only the fixed fields, whatever the address or the freshness", () => {
    for (const [url, fresh] of [
      ["https://example.com/", undefined],
      ["https://example.com/a?capture_cookie=1&use_user_agent=x&target_username=u&target_password=p", 3_600],
      ["https://example.com/a?x=1", 86_400],
    ] as const) {
      const body = captureBody(url, fresh);
      const keys = [...body.keys()];
      for (const key of keys) expect(CAPTURE_FIELDS as readonly string[], key).toContain(key);
      for (const name of forbidden) expect(keys, name).not.toContain(name);
      expect(body.get("url")).toBe(url);
      expect(body.get("skip_first_archive")).toBe("1");
      expect(body.get("js_behavior_timeout")).toBe("5");
      expect(body.get("if_not_archived_within")).toBe(fresh === undefined ? null : String(fresh));
    }
  });

  it("names none of the options it must never send anywhere in the client's code", () => {
    const source = readFileSync(new URL("../src/ia-save/client.ts", import.meta.url), "utf8");
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    for (const name of forbidden) expect(code, name).not.toContain(name);
    expect(code).not.toMatch(/console\.|logger/);
  });
});

/** A fetch that records what it was sent and answers from a script. */
function fake(answers: Array<{ status?: number; json?: unknown; text?: string; headers?: Record<string, string>; throws?: unknown }>, keys: { access: string; secret: string } | null = { access: "ACCESSabcd1234", secret: "EXAMPLefgh5678" }) {
  const sent: Array<{ url: string; method: string; headers: Record<string, string>; body: string | undefined }> = [];
  let keyReads = 0;
  const deps: SpnDeps = {
    fetch: async (url, init) => {
      sent.push({ url, method: init.method, headers: init.headers, body: init.body });
      const answer = answers.shift() ?? { status: 500 };
      if (answer.throws) throw answer.throws;
      return {
        status: answer.status ?? 200,
        headers: { get: (name: string) => answer.headers?.[name.toLowerCase()] ?? null },
        text: async () => answer.text ?? JSON.stringify(answer.json ?? {}),
      };
    },
    keys: async () => (keyReads++, keys),
    version: "0.1.0",
    baseUrl: "https://spn.test",
  };
  return { client: new SpnClient(deps), sent, keyReads: () => keyReads };
}

describe("the client", () => {
  it("asks for a capture with the key and the plain user agent, and no other option", async () => {
    const { client, sent } = fake([{ json: { url: "http://brewster.kahle.org/", job_id: "ac58789b-f3ca-48d0-9ea6-1d1225e98695" } }]);
    const reply = await client.capture("http://brewster.kahle.org/", 3_600);
    expect(reply).toEqual({ kind: "ok", value: { jobId: "ac58789b-f3ca-48d0-9ea6-1d1225e98695", finished: null } });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ url: "https://spn.test/save", method: "POST" });
    expect(sent[0]!.headers).toEqual({
      accept: "application/json",
      authorization: "LOW ACCESSabcd1234:EXAMPLefgh5678",
      "user-agent": "onebrowser/0.1.0",
      "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
    });
    const body = new URLSearchParams(sent[0]!.body);
    expect([...body.keys()].sort()).toEqual(["if_not_archived_within", "js_behavior_timeout", "skip_first_archive", "url"]);
    expect(userAgent("0.1.0 (build x)")).toBe("onebrowser/0.1.0buildx");
  });

  it("with no keys makes no call at all", async () => {
    const { client, sent } = fake([], null);
    expect(await client.capture("https://example.com/")).toEqual({ kind: "no_keys" });
    expect(await client.status("ac58789b-f3ca-48d0-9ea6-1d1225e98695")).toEqual({ kind: "no_keys" });
    expect(await client.userStatus()).toEqual({ kind: "no_keys" });
    expect(sent).toEqual([]);
  });

  it("reads the documented status answers: pending, success, error", async () => {
    const pending = { status: "pending", job_id: "e70f33c7-9eca-4c88-826d-26930564d7c8", resources: ["https://ajax.googleapis.com/ajax/libs/jquery/1.7.2/jquery.min.js"] };
    const success = { status: "success", job_id: "ac58789b-f3ca-48d0-9ea6-1d1225e98695", original_url: "http://brewster.kahle.org/", timestamp: "20180326070330", duration_sec: 6.203, resources: [], outlinks: {} };
    const error = { status: "error", exception: "[Errno -2] Name or service not known", status_ext: "error:invalid-host-resolution", job_id: "2546c79b-ec70-4bec-b78b-1941c42a6374", message: "Couldn't resolve host for http://example5123.com.", resources: [] };
    const { client, sent } = fake([{ json: pending }, { json: success }, { json: error }]);
    expect(await client.status("e70f33c7-9eca-4c88-826d-26930564d7c8")).toMatchObject({ kind: "ok", value: { status: "pending", jobId: "e70f33c7-9eca-4c88-826d-26930564d7c8", timestamp: null } });
    expect(await client.status("ac58789b-f3ca-48d0-9ea6-1d1225e98695")).toMatchObject({ kind: "ok", value: { status: "success", originalUrl: "http://brewster.kahle.org/", timestamp: "20180326070330", durationSec: 6.203 } });
    expect(await client.status("2546c79b-ec70-4bec-b78b-1941c42a6374")).toMatchObject({ kind: "ok", value: { status: "error", statusExt: "error:invalid-host-resolution", message: "Couldn't resolve host for http://example5123.com." } });
    expect(sent.map((s) => [s.method, s.url])).toEqual([
      ["GET", "https://spn.test/save/status/e70f33c7-9eca-4c88-826d-26930564d7c8"],
      ["GET", "https://spn.test/save/status/ac58789b-f3ca-48d0-9ea6-1d1225e98695"],
      ["GET", "https://spn.test/save/status/2546c79b-ec70-4bec-b78b-1941c42a6374"],
    ]);
    expect(sent[0]!.body).toBeUndefined();
    expect(parseStatus({ status: "success", timestamp: "2018" })).toMatchObject({ timestamp: null });
    expect(parseStatus({ status: "weird" })).toBeNull();
    expect(parseStatus("x")).toBeNull();
  });

  it("reads the user status, and a capture a recent capture satisfied (a finished status instead of a pending job)", async () => {
    const finished = { status: "success", job_id: "ac58789b-f3ca-48d0-9ea6-1d1225e98695", original_url: "https://example.com/", timestamp: "20261222120000" };
    const { client } = fake([{ json: { available: 12, processing: 3 } }, { json: finished }, { json: { available: "x" } }, { json: { message: "nothing useful" } }]);
    expect(await client.userStatus()).toEqual({ kind: "ok", value: { available: 12, processing: 3 } });
    const cached = await client.capture("https://example.com/", 3_600);
    expect(cached).toMatchObject({ kind: "ok", value: { jobId: "ac58789b-f3ca-48d0-9ea6-1d1225e98695", finished: { status: "success", timestamp: "20261222120000" } } });
    expect(await client.userStatus()).toEqual({ kind: "malformed", what: "user status" });
    expect(await client.capture("https://example.com/")).toEqual({ kind: "malformed", what: "capture" });
  });

  it("sorts a failure: an HTTP status with its Retry-After, a refused or dropped connection, a name that does not resolve, a body that is not JSON", async () => {
    const refused = Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    const reset = Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
    const noName = Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
    const aborted = Object.assign(new Error("aborted"), { name: "AbortError" });
    const { client } = fake([{ status: 429, headers: { "retry-after": "7200" } }, { status: 503 }, { status: 403 }, { throws: refused }, { throws: reset }, { throws: noName }, { throws: aborted }, { text: "<html>not json</html>" }]);
    expect(await client.capture("https://example.com/")).toEqual({ kind: "http", status: 429, retryAfter: "7200" });
    expect(await client.capture("https://example.com/")).toEqual({ kind: "http", status: 503, retryAfter: null });
    expect(await client.capture("https://example.com/")).toEqual({ kind: "http", status: 403, retryAfter: null });
    expect(await client.capture("https://example.com/")).toEqual({ kind: "refused" });
    expect(await client.capture("https://example.com/")).toEqual({ kind: "dropped" });
    expect(await client.capture("https://example.com/")).toEqual({ kind: "unreachable" });
    expect(await client.capture("https://example.com/")).toEqual({ kind: "dropped" });
    expect(await client.capture("https://example.com/")).toEqual({ kind: "malformed", what: "capture" });
  });

  it("never lets the key into anything it returns, whatever went wrong", async () => {
    const leaky = Object.assign(new Error("connect failed: LOW ACCESSabcd1234:EXAMPLefgh5678"), { cause: { code: "ECONNRESET" } });
    const { client } = fake([{ throws: leaky }, { status: 401, headers: { "x-echo": "ACCESSabcd1234" } }, { text: "ACCESSabcd1234 EXAMPLefgh5678" }, { json: { status: "error", message: "ok" } }]);
    const replies = [await client.capture("https://example.com/"), await client.capture("https://example.com/"), await client.status("ac58789b-f3ca-48d0-9ea6-1d1225e98695"), await client.status("ac58789b-f3ca-48d0-9ea6-1d1225e98695")];
    for (const reply of replies) expect(JSON.stringify(reply)).not.toMatch(/ACCESSabcd1234|EXAMPLefgh5678|LOW /);
    expect(scrubKeys("a LOW ACCESSabcd1234:EXAMPLefgh5678 b EXAMPLefgh5678", { access: "ACCESSabcd1234", secret: "EXAMPLefgh5678" })).toBe("a LOW <key> b <key>");
  });
});

describe("the request of ia_save", () => {
  const ok = (body: Record<string, unknown>) => parseIaSaveRequest(body);
  it("takes a url or a job id, with a reason, and an optional freshness for a url", () => {
    expect(ok({ url: " https://example.com/a ", why: " a cite ", fresh: 3_600 })).toEqual({ kind: "url", url: "https://example.com/a", why: "a cite", fresh: 3_600 });
    expect(ok({ url: "https://example.com/a", why: "w" })).toEqual({ kind: "url", url: "https://example.com/a", why: "w" });
    expect(ok({ job_id: "ac58789b-f3ca-48d0-9ea6-1d1225e98695", why: "w" })).toEqual({ kind: "job", jobId: "ac58789b-f3ca-48d0-9ea6-1d1225e98695", why: "w" });
  });

  it("refuses everything else as bad_request", () => {
    const bad: Array<[string, Record<string, unknown>]> = [
      ["no why", { url: "https://example.com/" }],
      ["blank why", { url: "https://example.com/", why: " " }],
      ["neither", { why: "w" }],
      ["both", { url: "https://example.com/", job_id: "ac58789b-f3ca", why: "w" }],
      ["a url that is not a string", { url: 5, why: "w" }],
      ["a blank url", { url: "  ", why: "w" }],
      ["a job id with a slash", { job_id: "a/b/c/d/e/f/g/h", why: "w" }],
      ["a short job id", { job_id: "abc", why: "w" }],
      ["fresh with a job id", { job_id: "ac58789b-f3ca-48d0", fresh: 60, why: "w" }],
      ["fresh zero", { url: "https://example.com/", fresh: 0, why: "w" }],
      ["fresh fractional", { url: "https://example.com/", fresh: 1.5, why: "w" }],
      ["fresh a string", { url: "https://example.com/", fresh: "60", why: "w" }],
      ["fresh over thirty days", { url: "https://example.com/", fresh: 30 * 24 * 3_600 + 1, why: "w" }],
    ];
    for (const [label, body] of bad) expect(ok(body), label).toMatchObject({ ok: false, error: { code: "bad_request" } });
  });
});

describe("the answer", () => {
  const status = { status: "success" as const, jobId: "ac58789b-f3ca-48d0-9ea6-1d1225e98695", originalUrl: "https://example.com/final", timestamp: "20261222120000", statusExt: null, message: null, durationSec: 6.2 };
  it("is the contract's shape, with the Wayback URL built from the timestamp and the final address", () => {
    expect(successAnswer("https://example.com/start", status, "a cite", false)).toEqual({
      ok: true,
      url: "https://example.com/start",
      job_id: "ac58789b-f3ca-48d0-9ea6-1d1225e98695",
      status: "success",
      capture: { timestamp: "20261222120000", wayback: "https://web.archive.org/web/20261222120000/https://example.com/final", final_url: "https://example.com/final" },
      cached: false,
      why: "a cite",
    });
    expect(successAnswer("https://example.com/start", { ...status, originalUrl: null }, "w", true)).toMatchObject({ cached: true, capture: { final_url: "https://example.com/start" } });
  });

  it("is nothing when the status lacks what a citation needs", () => {
    expect(successAnswer("https://example.com/", { ...status, timestamp: null }, "w", false)).toBeNull();
    expect(successAnswer("https://example.com/", { ...status, status: "pending" }, "w", false)).toBeNull();
    expect(successAnswer("https://example.com/", { ...status, status: "error" }, "w", false)).toBeNull();
  });
});
