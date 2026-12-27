/**
 * §4.8 `fetch` against a real Chrome and a real page.
 *
 * Three things here cannot be answered by a fake. Whether a lazy section
 * actually arrives when the page is scrolled; whether scrolling to the bottom
 * of one page is one navigation or several, which is the difference between the
 * pacing count being true and being a lie; and whether `incomplete` fires on a
 * page that genuinely settles without its marker.
 */
import { createServer, type Server } from "node:http";
import { randomBytes } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pino } from "pino";
import { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { parseConfig, type ResolvedProfile } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { readAsOperator, runFetch } from "../src/consumers/googlong/fetch-page.ts";
import {
  baseConfig,
  yaml,
  removeTestProfileDir,
  TEST_HEADLESS,
  refuseIfQuiet,
  TEST_QUIET_FILE,
} from "./helpers.ts";
import { closeServer } from "../src/api/server.ts";
import { TEARDOWN_MS } from "./helpers.ts";

const PROFILE = "e2efetch";
const CDP_PORT = 7914;
const logger = pino({ level: "silent" });

let fixture: Server;
let port: number;
let origin: string;
let registry: Registry;
let supervisor: ChromeSupervisor;
let profile: ResolvedProfile;
/** Every top-level document this server was asked for. */
let documentHits: string[];

/**
 * The host exemption every via test has, plus enough patience to wait out the
 * route's own cadence rather than switching it off.
 *
 * §4.8 declares a 5 s gap and twelve an hour, and these cases make nine fetches
 * of which three scroll — inside both, and inside the four-an-hour scroll
 * sub-limit. So the real numbers are exercised and the suite pays about
 * forty-five seconds for the privilege, which is the right trade: a test that
 * disabled the cadence would not have noticed if the cadence stopped applying.
 */
const allow = {
  allowHosts: ["page.localhost"],
  allowAddresses: ["127.0.0.1", "::1"],
  patienceMs: 20_000,
};

/** A page whose second half only exists once it has been scrolled. */
const LAZY = `<!doctype html><title>A Person</title><body style="margin:0">
<div style="height:3000px">Top card</div>
<div id="rest"></div>
<script>
  addEventListener("scroll", function once() {
    if (scrollY > 500) {
      document.getElementById("rest").innerHTML =
        '<div style="height:2000px">Experience</div>';
      removeEventListener("scroll", once);
    }
  });
</script></body>`;

/**
 * Two real PNGs: one small, one of noise, over the test's 2 000-byte cap.
 * Real ones, because Chrome keeps no body for a picture it cannot decode.
 */
function png(width: number, height: number, noise: boolean): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const rows = Buffer.concat(
    Array.from({ length: height }, () => Buffer.concat([Buffer.from([0]), noise ? randomBytes(width * 3) : Buffer.alloc(width * 3, 0x80)])),
  );
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
const GATED_PNG = png(20, 20, false);
const BIG_PNG = png(60, 60, true);
const GALLERY = `<!doctype html><title>Gallery</title><body>
<img id="a" src="/pic/gated.png" width="10" height="10">
<img id="b" src="/pic/big.png" width="10" height="10">
<img id="c" src="/pic/gone.png" width="10" height="10">
<img id="d" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="10" height="10">
</body>`;

beforeAll(async () => {
  refuseIfQuiet();
  documentHits = [];
  fixture = createServer((request, response) => {
    const path = request.url ?? "/";
    // Only count document requests; a favicon is not a navigation.
    if (!path.startsWith("/favicon")) documentHits.push(path);

    if (path.startsWith("/lazy")) {
      response.writeHead(200, { "content-type": "text/html" }).end(LAZY);
      return;
    }
    // M40: a curator's pictures, as bmoreart serves them: only to its own page.
    if (path.startsWith("/gallery")) {
      response.writeHead(200, { "content-type": "text/html" }).end(GALLERY);
      return;
    }
    if (path.startsWith("/pic/gated.png")) {
      const fromPage = String(request.headers.referer ?? "").includes("/gallery");
      if (!fromPage) return void response.writeHead(403, { "content-type": "text/plain" }).end("not from here");
      response.writeHead(200, { "content-type": "image/png" }).end(GATED_PNG);
      return;
    }
    if (path.startsWith("/pic/big.png")) {
      response.writeHead(200, { "content-type": "image/png" }).end(BIG_PNG);
      return;
    }
    if (path.startsWith("/pic/gone.png")) {
      response.writeHead(404, { "content-type": "text/html" }).end("<p>gone</p>");
      return;
    }
    if (path.startsWith("/missing")) {
      response.writeHead(200, { "content-type": "text/html" }).end(
        `<!doctype html><title>Thin</title><body><p>Top card and nothing else.</p></body>`,
      );
      return;
    }
    // A page that sends its visitor to Google to sign in, two ways. The fetch's
    // own route aborts the navigation before Chrome sends it, so nothing here
    // ever reaches Google.
    if (path.startsWith("/to-google")) {
      response.writeHead(302, { location: "https://accounts.google.com/ServiceLogin?continue=x" }).end();
      return;
    }
    if (path.startsWith("/js-to-google")) {
      response.writeHead(200, { "content-type": "text/html" }).end(
        `<!doctype html><title>Sign in</title><body><p>Taking you to sign in.</p>` +
          `<script>location.href = "https://myaccount.google.com/";</script></body>`,
      );
      return;
    }
    if (path.startsWith("/gone")) {
      response.writeHead(404, { "content-type": "text/html" }).end("<title>No</title><body>gone");
      return;
    }
    if (path.startsWith("/scrolled")) {
      // A beacon the error page fires if it is ever scrolled. Its presence in
      // documentHits is the assertion; there is no timing involved.
      response.writeHead(204).end();
      return;
    }
    if (path.startsWith("/broken")) {
      response.writeHead(503, { "content-type": "text/html" }).end(
        `<!doctype html><title>No</title><body style="margin:0">
         <div style="height:5000px">later</div>
         <script>addEventListener("scroll", function once() {
           removeEventListener("scroll", once);
           fetch("/scrolled");
         });</script></body>`,
      );
      return;
    }
    if (path.startsWith("/cjk")) {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(
        `<!doctype html><title>字</title><body><p>${"字".repeat(2000)}</p></body>`,
      );
      return;
    }
    response.writeHead(200, { "content-type": "text/html" }).end(
      `<!doctype html><title>Plain</title><body><p>A plain page.</p></body>`,
    );
  });
  await new Promise<void>((r) => fixture.listen(0, "127.0.0.1", r));
  port = (fixture.address() as AddressInfo).port;
  origin = `http://page.localhost:${port}`;

  const doc = baseConfig() as Record<string, unknown>;
  (doc["defaults"] as Record<string, unknown>)["pacing"] = {
    min_interval_ms: 0, jitter_ms: 0, max_per_hour: 1000, max_per_day: 1000,
    per_domain: { min_interval_ms: 0, max_per_hour: 1000, max_per_day: 1000 },
    // The route's own lever defaults to twelve an hour, and this suite makes
    // more fetches than that; the thirteenth came back rate_limited.
    fetch: { min_interval_ms: 0, max_per_hour: 1000, max_per_day: 1000 },
  };
  doc["profiles"] = [
    { id: PROFILE, class: "anon", cdp_port: CDP_PORT, reachable_by_consumers: true },
  ];

  const config = parseConfig(yaml(doc));
  profile = config.profiles[0]!;
  registry = new Registry({
    config,
    store: new Store(":memory:"),
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7955,
    quietFile: TEST_QUIET_FILE,
  });
  supervisor = new ChromeSupervisor({ profile, logger, windowIndex: 9, headless: TEST_HEADLESS });
  registry.attach(supervisor);
  await supervisor.start();
}, 120_000);

afterAll(async () => {
  await supervisor?.stop().catch(() => undefined);
  await removeTestProfileDir(supervisor.userDataDir);
  await closeServer(fixture!);
}, TEARDOWN_MS);

const ask = async (body: Record<string, unknown>): Promise<Record<string, unknown>> =>
  (await runFetch(registry, { profile: PROFILE, ...body }, allow)) as unknown as Record<string, unknown>;

describe("a page read whole", () => {
  it("comes back with the body and the circumstances of retrieval", async () => {
    const envelope = await ask({ url: `${origin}/plain` });

    expect(envelope["ok"]).toBe(true);
    expect(envelope["engine"]).toBe("fetch");
    expect(envelope["title"]).toBe("Plain");
    expect(String(envelope["text"])).toContain("A plain page.");
    expect(envelope["status"]).toBe(200);
    // finalUrl and fetchedAt are the evidence, not metadata: a citation that
    // cannot be re-checked at a stated time is not grounding.
    expect(String(envelope["finalUrl"])).toContain("/plain");
    expect(String(envelope["fetchedAt"])).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  }, 60_000);

  /**
   * M19: the durable answer to "whose pages did this profile read", months
   * later. The events table is never pruned, so this is the record rather than
   * a second one beside it — and it is written immediately before the
   * navigation, so it names what the site may actually have seen.
   */
  it("writes down what it read, with the whole URL", async () => {
    await ask({ url: `${origin}/plain` });
    const read = registry.store.recentEvents(50).find((e) => e.type === "fetch.read");
    expect(read).toBeDefined();
    expect(read!.profile).toBe(PROFILE);
    expect(read!.msg).toContain(`${origin}/plain`);
  }, 60_000);

  /** Plan 1742991: a page read over plain http is named in a `read.http` event (these fixtures are all http). */
  it("names a page it read over plain http", async () => {
    await ask({ url: `${origin}/plain` });
    const http = registry.store.recentEvents(50).find((e) => e.type === "read.http");
    expect(http).toMatchObject({ profile: PROFILE, msg: `${origin}/plain: read over plain http` });
  }, 60_000);

  it("returns only what capture asked for", async () => {
    const envelope = await ask({ url: `${origin}/plain`, capture: ["html"] });
    expect(String(envelope["html"])).toContain("<p>A plain page.</p>");
    expect(envelope["text"]).toBeUndefined();
    expect(envelope["title"]).toBeNull();
  }, 60_000);
});

describe("completeness", () => {
  it("is incomplete when a required marker never appears, not a 200 with partial text", async () => {
    const envelope = await ask({
      url: `${origin}/missing`,
      requireMarkers: ["Experience"],
    });

    expect(envelope["ok"]).toBe(false);
    expect((envelope["error"] as Record<string, unknown>)["code"]).toBe("incomplete");
    expect(String((envelope["error"] as Record<string, unknown>)["message"])).toContain("Experience");
    // And no body came back alongside the error: a silently partial page
    // looks like a complete record of a person with no career.
    expect(envelope["text"]).toBeUndefined();
  }, 60_000);

  it("is satisfied once scrolling has brought the marker in", async () => {
    const envelope = await ask({
      url: `${origin}/lazy`,
      settle: "scroll",
      requireMarkers: ["Experience"],
    });

    expect(envelope["ok"]).toBe(true);
    expect(String(envelope["text"])).toContain("Experience");
  }, 90_000);

  it("would have been incomplete without the scroll, which is the whole reason settle exists", async () => {
    const envelope = await ask({
      url: `${origin}/lazy`,
      settle: "load",
      requireMarkers: ["Experience"],
    });

    expect((envelope["error"] as Record<string, unknown>)["code"]).toBe("incomplete");
  }, 60_000);
});

describe("one page is one navigation", () => {
  /**
   * The count the site sees has to match the count the pacer records. A scroll
   * that re-navigated would spend a navigation per step against that site's
   * hourly share while `sites_this_hour` said one.
   */
  it("however far the page is scrolled", async () => {
    documentHits.length = 0;
    const envelope = await ask({
      url: `${origin}/lazy`,
      settle: "scroll",
      requireMarkers: ["Experience"],
    });

    expect(envelope["ok"]).toBe(true);
    const documents = documentHits.filter((p) => p.startsWith("/lazy"));
    expect(documents).toHaveLength(1);
  }, 90_000);
});

describe("what the server said", () => {
  it("calls a 404 not_found, which node2bio distinguishes", async () => {
    const envelope = await ask({ url: `${origin}/gone` });
    expect((envelope["error"] as Record<string, unknown>)["code"]).toBe("not_found");
  }, 60_000);

  /**
   * The redirect half of the rail that replaced M22's blanket one: a consumer
   * fetch never lands on a Google sign-in or account host, whatever sent it
   * there. Refused as policy, naming the host — not `upstream`, which would
   * blame the site.
   */
  it("refuses a redirect that lands on a Google sign-in host, and names it", async () => {
    const envelope = await ask({ url: `${origin}/to-google` });
    const error = envelope["error"] as Record<string, unknown>;
    expect(error["code"]).toBe("blocked_by_policy");
    expect(String(error["message"])).toContain("accounts.google.com");
  }, 60_000);

  it("refuses a page whose script sends the visitor to a Google account host", async () => {
    const envelope = await ask({ url: `${origin}/js-to-google` });
    const error = envelope["error"] as Record<string, unknown>;
    expect(error["code"]).toBe("blocked_by_policy");
    expect(String(error["message"])).toContain("myaccount.google.com");
  }, 60_000);

  it("calls any other refusal upstream", async () => {
    const envelope = await ask({ url: `${origin}/broken` });
    expect((envelope["error"] as Record<string, unknown>)["code"]).toBe("upstream");
  }, 60_000);

  /**
   * The cheapest answer should be reachable without paying for the expensive
   * one first, and an error status is the cheapest answer there is.
   *
   * Without the early check a 503 under `settle: "scroll"` waits for a network
   * that will never go quiet and then scrolls an error page forty times before
   * reporting what the status line said in the first two hundred milliseconds —
   * holding the profile's one in-flight slot for all of it. The same fault the
   * engine path had, written here a day later by the same author.
   */
  it("does not scroll an error page before saying the server refused", async () => {
    documentHits.length = 0;
    const envelope = await ask({
      url: `${origin}/broken`,
      settle: "scroll",
      requireMarkers: ["Experience"],
    });

    expect((envelope["error"] as Record<string, unknown>)["code"]).toBe("upstream");
    /**
     * The page fires a beacon the moment anything scrolls it, so this is a
     * fact about what happened rather than a guess from the clock — the
     * route's own five-second cadence sits in the wall time and would drown
     * any threshold worth asserting.
     */
    expect(documentHits).not.toContain("/scrolled");
  }, 60_000);
});

describe("maxBytes against a real page", () => {
  it("cuts CJK on a character boundary and says it did", async () => {
    const envelope = await ask({ url: `${origin}/cjk`, maxBytes: 1000 });

    const text = String(envelope["text"]);
    expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(1000);
    expect(text).not.toContain("�");
    expect(envelope["warnings"]).toContain("text truncated at 1000 bytes");
  }, 60_000);
});

/**
 * M30's front page reads through the same path, as the operator: `readAsOperator`
 * and the internal `extract` hook, evaluated on the settled page before its tab
 * closes.
 */
describe("the owner's own read, with an extraction", () => {
  it("scrolls as §4.8 does and hands back what the expression read after the scroll", async () => {
    const envelope = (await readAsOperator(registry, PROFILE, `${origin}/lazy`, "scroll", {
      ...allow,
      extract: `({ grew: document.body.innerText.includes("Experience"), height: document.body.scrollHeight })`,
    })) as unknown as { ok: boolean; extracted: { grew: boolean; height: number }; text?: string };
    expect(envelope.ok).toBe(true);
    expect(envelope.extracted.grew).toBe(true);
    expect(envelope.extracted.height).toBeGreaterThan(3000);
    // And how the scroll went, beside the extraction.
    expect((envelope as unknown as { scroll: { steps: number; settled: boolean } }).scroll.steps).toBeGreaterThan(0);
    // It asks for the title only: the page's text is the extraction's business.
    expect(envelope.text).toBeUndefined();
  }, 60_000);

  /**
   * M40: bmoreart answers 403 to a picture asked for from anywhere but its own
   * page, so a curator's pictures are read back from the tab that loaded them.
   */
  it("hands back the selected pictures' bytes as the page loaded them, within the caps, and says why the rest were not", async () => {
    const direct = await fetch(`http://127.0.0.1:${new URL(origin).port}/pic/gated.png`);
    expect(direct.status, "the fixture refuses a picture asked for from outside its page").toBe(403);

    const envelope = (await readAsOperator(registry, PROFILE, `${origin}/gallery`, "load", {
      ...allow,
      extract: `[...document.images].map((img, i) => ({ n: i + 1, src: img.currentSrc || img.src }))`,
      pictures: { select: (extracted) => (extracted as { n: number; src: string }[]).map((i) => ({ n: i.n, url: i.src })), maxBytes: 2_000 },
    })) as unknown as {
      ok: boolean;
      pictures: { n: number; url: string; contentType: string; base64: string; bytes: number }[];
      picturesMissed: { notLoaded: number; notImage: number; tooLarge: number; overCount: number };
    };
    expect(envelope.ok).toBe(true);
    expect(envelope.pictures.map((p) => p.n)).toEqual([1, 4]);
    const gated = envelope.pictures[0]!;
    expect(gated).toMatchObject({ contentType: "image/png", bytes: GATED_PNG.length });
    expect(Buffer.from(gated.base64, "base64").equals(GATED_PNG)).toBe(true);
    expect(envelope.pictures[1]).toMatchObject({ n: 4, contentType: "image/gif" });
    expect(envelope.picturesMissed).toEqual({ notLoaded: 1, notImage: 0, tooLarge: 1, overCount: 0 });

    // The count cap: the first max only.
    const capped = (await readAsOperator(registry, PROFILE, `${origin}/gallery`, "load", {
      ...allow,
      extract: `[...document.images].map((img, i) => ({ n: i + 1, src: img.currentSrc || img.src }))`,
      pictures: { select: (extracted) => (extracted as { n: number; src: string }[]).map((i) => ({ n: i.n, url: i.src })), max: 1 },
    })) as unknown as { pictures: { n: number }[]; picturesMissed: { overCount: number } };
    expect(capped.pictures.map((p) => p.n)).toEqual([1]);
    expect(capped.picturesMissed.overCount).toBe(3);
  }, 60_000);

  it("asks for no pictures unless told to", async () => {
    const envelope = (await readAsOperator(registry, PROFILE, `${origin}/gallery`, "load", allow)) as unknown as { pictures?: unknown };
    expect(envelope.pictures).toBeUndefined();
  }, 60_000);

  it("refuses a profile that does not exist, before anything opens", async () => {
    const envelope = (await readAsOperator(registry, "nobody", `${origin}/plain`, "load", allow)) as unknown as {
      error: { code: string };
    };
    expect(envelope.error.code).toBe("blocked_by_policy");
  });
});
