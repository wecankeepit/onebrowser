import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pino } from "pino";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildApp } from "../src/api/server.ts";
import { ConfigStore } from "../src/config/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";
import type { ReadingSessions } from "../src/reading/sessions.ts";

const TOKEN = "reading-xxxxe-token";
let app: ReturnType<typeof buildApp>;
let dir: string;
/** What the profile's browser was asked to fetch, and what it answered. */
let asked: Array<{ profile: string; url: string }> = [];
let answer: { status: number; contentType: string; body: Buffer } | null = null;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "onebrowser-reading-"));
  const file = join(dir, "profiles.yaml");
  await writeFile(file, configYaml());
  const configStore = new ConfigStore(file);
  await configStore.load();
  app = buildApp({
    logger: pino({ level: "silent" }),
    configStore,
    registry: new Registry({
      config: configStore.current.config,
      store: new Store(":memory:"),
      version: "0.1.0",
      build: "test",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    }),
    token: TOKEN,
    version: "0.1.0",
    build: "test",
    startedAt: new Date(),
    readingFetch: async (profile, url) => {
      asked.push({ profile, url });
      return answer;
    },
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await rm(dir, { recursive: true, force: true });
});

const sessions = () => (app as unknown as { readingSessions: ReadingSessions }).readingSessions;

/**
 * Fetch an asset the way the mirror's own `<img>` does: **a cookie and no
 * header.** The item route is exempt from the header guard precisely because
 * that element cannot set one, so a test that sent a bearer token would be
 * testing a request no browser will ever make.
 */
const getItem = (sessionId: string, id: string, secret?: string) =>
  app.inject({
    method: "GET",
    url: `/api/reading/${sessionId}/item/${id}`,
    ...(secret === undefined ? {} : { headers: { cookie: `onebrowser_reading=${secret}` } }),
  });
const get = (path: string, method: "GET" | "POST" | "DELETE" = "GET") =>
  app.inject({ method, url: path, headers: { authorization: `Bearer ${TOKEN}` } });

/**
 * M27's proxy: an item id in, the asset out, and **no way to name an address.**
 */
describe("the reading proxy", () => {
  it("serves an asset the page itself referenced", async () => {
    asked = [];
    answer = { status: 200, contentType: "image/png", body: Buffer.from("PNGDATA") };
    const session = sessions().open("anon");
    const id = session.items.idFor("https://publisher.invalid/a.png")!;

    const response = await getItem(session.id, id, session.secret);
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("image/png");
    expect(response.rawPayload.toString()).toBe("PNGDATA");
    // Fetched through the profile whose page referenced it, which is what makes
    // a paywalled asset resolve at all.
    expect(asked).toEqual([{ profile: "anon", url: "https://publisher.invalid/a.png" }]);
  });

  /**
   * **A client cannot ask for an address.** The only thing it may present is an
   * id the daemon issued, so there is no request shape that reaches a publisher
   * URL of the caller's choosing.
   */
  it("has no way to be handed a URL", async () => {
    asked = [];
    const session = sessions().open("anon");
    const response = await get(
      `/api/reading/${session.id}/item/${encodeURIComponent("https://publisher.invalid/evil.png")}`,
    );
    expect(response.statusCode).toBe(404);
    expect(asked, "nothing was fetched").toEqual([]);
  });

  /**
   * The same answer for both, deliberately: *no such item* and *not yours*
   * should not be distinguishable from outside, or the shape of the reply
   * becomes a way to enumerate what exists.
   */
  it("answers an unknown session exactly as it answers an unknown item", async () => {
    const session = sessions().open("anon");
    const realId = session.items.idFor("https://publisher.invalid/a.png")!;

    const unknownSession = await getItem("not-a-session", realId, session.secret);
    const unknownItem = await getItem(session.id, "not-an-item", session.secret);

    expect(unknownSession.statusCode).toBe(unknownItem.statusCode);
    expect(unknownSession.json()).toEqual(unknownItem.json());
    expect(unknownSession.statusCode).toBe(404);
  });

  /** And an id does not outlive its reading. */
  it("stops honouring an id when the session closes", async () => {
    const session = sessions().open("anon");
    const id = session.items.idFor("https://publisher.invalid/a.png")!;
    answer = { status: 200, contentType: "image/png", body: Buffer.from("PNGDATA") };
    expect((await getItem(session.id, id, session.secret)).statusCode).toBe(200);

    sessions().close(session.id);
    expect((await getItem(session.id, id, session.secret)).statusCode).toBe(404);
  });

  /**
   * **This test changed meaning when the cookie arrived, and the new property
   * is the stronger one.**
   *
   * It used to assert `401` — the header guard refusing a request with no
   * bearer token. The item route is now exempt from that guard, because **an
   * `<img>` inside the mirror cannot send a header and rrweb's replayer is what
   * sets its `src`**, so there is no client code in the loop to add one.
   *
   * What replaces it is not weaker: the request must carry a **per-session
   * cookie holding a second secret**, so knowing a session id is not enough —
   * and the refusal is now `no_such_item`, identical to an unknown id, which
   * tells a caller nothing about whether the session exists. The old `401`
   * announced that something was there to be refused.
   */
  it("refuses an asset request with no cookie, and says nothing about why", async () => {
    asked = [];
    const session = sessions().open("anon");
    const id = session.items.idFor("https://publisher.invalid/a.png")!;
    answer = { status: 200, contentType: "image/png", body: Buffer.from("PNGDATA") };

    const bare = await getItem(session.id, id);
    expect(bare.statusCode).toBe(404);
    expect(asked, "a request with no cookie reached the publisher").toEqual([]);

    // The session id alone is not the capability — that is the whole reason the
    // cookie holds a second secret rather than the id itself.
    const guessed = await getItem(session.id, id, "not-the-secret");
    expect(guessed.statusCode).toBe(404);

    // And the refusal is word for word an unknown item's.
    const unknown = await getItem(session.id, "not-an-item", session.secret);
    expect(bare.body).toBe(unknown.body);

    // With it, the same request works — so the refusal was the cookie and not
    // something else about the request.
    asked = [];
    expect((await getItem(session.id, id, session.secret)).statusCode).toBe(200);
  });
});

/**
 * **The CSS body is rewritten, not merely served.** A stylesheet carries its
 * own `url()` and `@import`; serving it verbatim puts the publisher back within
 * the tablet's reach one hop later.
 */
describe("the CSS the proxy serves", () => {
  it("rewrites what a stylesheet references on the way out", async () => {
    const session = sessions().open("anon");
    const id = session.items.idFor("https://publisher.invalid/site.css")!;
    answer = {
      status: 200,
      contentType: "text/css; charset=utf-8",
      body: Buffer.from(
        `@import url("https://publisher.invalid/more.css");
         .hero{background:url(https://publisher.invalid/hero.jpg)}`,
      ),
    };

    const response = await getItem(session.id, id, session.secret);
    expect(response.statusCode).toBe(200);
    // The artefact, not a checker that might share a blind spot.
    expect(response.body).not.toContain("publisher.invalid");
    expect(response.body).toContain(`/api/reading/${session.id}/item/`);
  });

  /**
   * **SVG carries URLs and scripts, and it is not CSS.** The first version of
   * this route asked `contentType.includes("text/css")` — a kind list, in the
   * route that serves the output of a pass which refuses to keep one. The pass
   * refuses to enumerate kinds, so the route serving its bytes must refuse too.
   */
  it("rewrites a kind nobody named, because it asks about the bytes", async () => {
    const session = sessions().open("anon");
    const id = session.items.idFor("https://publisher.invalid/badge.svg")!;
    answer = {
      status: 200,
      contentType: "image/svg+xml",
      body: Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg"><image href="https://publisher.invalid/in.png"/></svg>`,
      ),
    };

    const response = await getItem(session.id, id, session.secret);
    expect(response.body, "the bytes, not a checker").not.toContain("publisher.invalid");
    expect(response.body).toContain(`/api/reading/${session.id}/item/`);
  });

  /**
   * **Nothing served from here can execute as us**, whatever it turns out to
   * be — a script running on the daemon's own origin is a worse outcome than
   * any asset failing to load. A guarantee applied to every response rather
   * than a list of the kinds that need it.
   */
  it("sandboxes every asset, whatever kind it claims to be", async () => {
    const session = sessions().open("anon");
    const id = session.items.idFor("https://publisher.invalid/page.html")!;
    answer = {
      status: 200,
      contentType: "text/html",
      body: Buffer.from("<script>fetch('/api/status')</script>"),
    };

    const response = await getItem(session.id, id, session.secret);
    expect(response.headers["content-security-policy"]).toContain("sandbox");
    expect(response.headers["content-security-policy"]).toContain("default-src 'none'");
    // And a browser does not get to decide the type for itself.
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
  });

  /**
   * **A legacy stylesheet, and the case where containment depended on the
   * publisher's choice of encoding.**
   *
   * The first predicate asked whether the bytes round-tripped through UTF-8. A
   * latin-1 stylesheet with one accented byte — legal, ordinary, still out
   * there — failed that, took the binary branch, and went to the tablet with
   * its publisher URL intact. A UTF-8 file with the same rule was rewritten.
   */
  it("rewrites a stylesheet that is not UTF-8", async () => {
    const session = sessions().open("anon");
    const id = session.items.idFor("https://publisher.invalid/legacy.css")!;
    answer = {
      status: 200,
      contentType: "text/css",
      body: Buffer.concat([
        Buffer.from('@charset "iso-8859-1"; .caf'),
        Buffer.from([0xe9]),
        Buffer.from("{background:url(https://publisher.invalid/bg.png)}"),
      ]),
    };

    const response = await getItem(session.id, id, session.secret);
    expect(response.rawPayload.toString("latin1"), "the bytes").not.toContain("publisher.invalid");
    // And the accented byte survived: rewriting must not transcode the file.
    expect(Buffer.from(response.rawPayload).includes(0xe9)).toBe(true);
  });

  /**
   * **The binary branch is asserted rather than assumed.** A PNG whose metadata
   * carries a publisher URL is served unchanged — rewriting would corrupt a
   * checksum for a leak that is not one — and the fact is recorded instead, so
   * the branch stays fast and stops being blind.
   */
  it("records a publisher URL inside bytes it will not rewrite", async () => {
    const session = sessions().open("anon");
    const id = session.items.idFor("https://publisher.invalid/tagged.png")!;
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from("tEXtSource\u0000https://publisher.invalid/original.png"),
    ]);
    answer = { status: 200, contentType: "image/png", body: png };

    const response = await getItem(session.id, id, session.secret);
    // Served byte for byte: a checksum is not ours to break.
    expect(Buffer.from(response.rawPayload).equals(png)).toBe(true);
    expect(session.notedOpaqueUrl, "and the fact is on the record").toBe(true);
  });

  /** A picture is served as it arrived — rewriting bytes that are not text would corrupt it. */
  it("leaves bytes that are not CSS alone", async () => {
    const session = sessions().open("anon");
    const id = session.items.idFor("https://publisher.invalid/a.png")!;
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
    answer = { status: 200, contentType: "image/png", body: bytes };

    const response = await getItem(session.id, id, session.secret);
    expect(Buffer.from(response.rawPayload).equals(bytes)).toBe(true);
  });
});

/**
 * The viewer's own routes, M27.
 *
 * The page and the replayer bundle are routes rather than static files for the
 * same reason the live view is: one page serves every session, and the bundle
 * is served from `node_modules` so there is exactly one copy of a dependency
 * whose version is pinned exactly — this project has already been bitten once
 * by building against an rrweb it had not installed.
 */
describe("the reading view's own routes", () => {
  it("serves the page for any session id, without needing the session to exist", async () => {
    // The page decides what to say; the daemon does not leak whether a session
    // is real by refusing to serve HTML for it.
    const response = await get("/ui/reading/whatever");
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/html");
    expect(response.body).toContain("reading-mirror");
  });

  it("serves the pinned replayer, not a vendored copy", async () => {
    const response = await get("/ui/vendor/rrweb.js");
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("javascript");
    // The UMD header of the real bundle, so this cannot pass on an empty file.
    expect(response.body).toContain('define("rrweb"');
  });

  /**
   * **404 for an unknown session and for a closed one, identically** — the
   * same answer the item route gives, for the same reason: a client learns
   * there is nothing here and nothing about whether there ever was.
   */
  it("answers 404 for a session that was never opened", async () => {
    const response = await get("/api/reading/never-issued/events");
    expect(response.statusCode).toBe(404);
  });

  it("answers 404 for a session that has closed, in the same words", async () => {
    const session = sessions().open("anon");
    const open = await get(`/api/reading/${session.id}/events`);
    expect(open.statusCode).toBe(200);

    sessions().close(session.id);
    const closed = await get(`/api/reading/${session.id}/events`);
    expect(closed.statusCode).toBe(404);
    expect(closed.body, "the same answer, so neither reveals the other").toBe(
      (await get("/api/reading/never-issued/events")).body,
    );
  });

  /**
   * **Empty, and saying so.** Nothing records yet. The viewer shows that in
   * words rather than an empty frame, and this asserts the shape it reads —
   * `recording: false` is what tells the page to say *the daemon does not
   * record pages yet* rather than *this session has no events*.
   */
  it("reports no events and says recording has not started, for a session with no recorder", async () => {
    const session = sessions().open("anon");
    const response = await get(`/api/reading/${session.id}/events`);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ events: [], recording: false, truncated: false });
  });
});

/**
 * Opening a reading session, and the postcondition **on the wire**.
 *
 * The recorder's own tests assert that nothing unscrubbed is stored. These
 * assert that nothing unscrubbed is *served* — the same property one layer out,
 * on the bytes a tablet would actually receive, because that is the only place
 * the guarantee is finally true or not.
 */
describe("opening and closing a reading session", () => {
  const post = (path: string, body: unknown) =>
    app.inject({
      method: "POST",
      url: path,
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: body as Record<string, unknown>,
    });

  it("refuses a profile that does not exist", async () => {
    const response = await post("/api/reading", { profile: "not-a-profile" });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: "no_such_profile" });
  });

  it("refuses a profile with no browser rather than opening an empty session", async () => {
    // No supervisor in this harness, so there is nothing to read from. A
    // session opened here would leave the viewer waiting on events that are
    // never coming.
    //
    // Counted as a delta rather than against zero: earlier tests in this file
    // open sessions and do not close them, so an absolute assertion here would
    // be a claim about the whole file's history rather than about this route.
    const before = sessions().size;
    const response = await post("/api/reading", { profile: "anon" });
    expect([503, 409]).toContain(response.statusCode);
    expect(sessions().size, "a session was left behind by a refusal").toBe(before);
  });

  /**
   * **The byte assertion on the wire.** A fake recording stands in for the
   * recorder — what is under test here is the route, not rrweb — and the events
   * it holds are ones the scrubber has already been through, because that is
   * where the scrub happens. What must be true is that the response carries no
   * publisher address, asserted on the raw payload rather than on a field.
   */
  it("serves only scrubbed events, asserted on the payload the tablet receives", async () => {
    const session = sessions().open("anon");
    const scrubbed = [
      session.scrubber.scrub({
        type: 4,
        data: { href: "https://publisher.invalid/article", width: 1, height: 1 },
      }),
      session.scrubber.scrub({
        type: 2,
        data: {
          node: {
            tagName: "img",
            id: 2,
            attributes: { src: "https://publisher.invalid/hero.png" },
            childNodes: [],
          },
        },
      }),
    ];
    sessions().attachRecording(session.id, {
      events: () => scrubbed,
      recording: true,
      truncated: false,
      stop: async () => undefined,
    });

    const response = await get(`/api/reading/${session.id}/events`);
    expect(response.statusCode).toBe(200);
    expect(
      response.rawPayload.toString(),
      "a publisher address reached the wire",
    ).not.toContain("publisher.invalid");
    expect(response.json()).toMatchObject({ recording: true, truncated: false });
    expect(response.json().events).toHaveLength(2);
  });

  /**
   * A recording must not outlive its session. The stop is asserted by observing
   * that it ran, not by reading the code that calls it.
   */
  it("stops the recorder when the session closes", async () => {
    const session = sessions().open("anon");
    let stopped = 0;
    sessions().attachRecording(session.id, {
      events: () => [],
      recording: true,
      truncated: false,
      stop: async () => {
        stopped += 1;
      },
    });

    const closed = await app.inject({
      method: "DELETE",
      url: `/api/reading/${session.id}`,
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(closed.statusCode).toBe(200);
    expect(stopped, "the recorder was left attached to a publisher's page").toBe(1);
    expect(sessions().get(session.id), "and the session is gone").toBeNull();

    // Closing twice must not stop twice, and must not resurrect anything.
    const again = await app.inject({
      method: "DELETE",
      url: `/api/reading/${session.id}`,
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(again.statusCode).toBe(404);
    expect(stopped).toBe(1);
  });
});

/**
 * The three layers that close a session, each catching what the one before it
 * cannot.
 *
 * A reading session holds a recorder attached to a publisher's page. None of
 * the three is a promise: a beacon can be lost, a heartbeat stops when a tablet
 * sleeps, and only the sweep depends on nobody behaving. **The numbers are
 * arguable; that all three exist is not.**
 */
describe("closing a session that nobody closed", () => {
  const recorder = () => {
    let stopped = 0;
    return {
      handle: {
        events: () => [],
        recording: true,
        truncated: false,
        stop: async () => {
          stopped += 1;
        },
      },
      stopped: () => stopped,
    };
  };

  it("the beacon closes, and an invalid token closes nothing", async () => {
    const session = sessions().open("anon");
    const fake = recorder();
    sessions().attachRecording(session.id, fake.handle);

    const wrong = await app.inject({
      method: "POST",
      url: "/api/reading/close",
      payload: { session: session.id, token: "not-the-xxxxn" },
    });
    expect(wrong.statusCode, "a wrong token must not be told the session exists").toBe(404);
    expect(fake.stopped(), "a wrong token closed a session").toBe(0);
    expect(sessions().get(session.id)).not.toBeNull();

    const right = await app.inject({
      method: "POST",
      url: "/api/reading/close",
      payload: { session: session.id, token: TOKEN },
    });
    expect(right.statusCode).toBe(200);
    expect(fake.stopped()).toBe(1);
  });

  /**
   * The beacon route answers the same way for a bad token and a session that
   * does not exist, so it says nothing about which sessions are open.
   */
  it("answers a bad token and an unknown session identically", async () => {
    const bad = await app.inject({
      method: "POST",
      url: "/api/reading/close",
      payload: { session: "never-issued", token: "not-the-xxxxn" },
    });
    const unknown = await app.inject({
      method: "POST",
      url: "/api/reading/close",
      payload: { session: "never-issued", token: TOKEN },
    });
    expect(bad.statusCode).toBe(unknown.statusCode);
    expect(bad.body).toBe(unknown.body);
  });

  it("a heartbeat keeps a session the sweep would otherwise take", async () => {
    const session = sessions().open("anon");
    const fake = recorder();
    sessions().attachRecording(session.id, fake.handle);

    // Old enough to sweep.
    session.lastSeenAt = Date.now() - 10 * 60_000;
    const beat = await get(`/api/reading/${session.id}/heartbeat`, "POST");
    expect(beat.statusCode).toBe(200);

    expect(await sessions().sweep(5 * 60_000), "a session that said it was alive was swept").toBe(0);
    expect(fake.stopped()).toBe(0);
    await sessions().close(session.id);
  });

  it("the sweep closes what nobody claimed, and stops its recorder", async () => {
    const session = sessions().open("anon");
    const fake = recorder();
    sessions().attachRecording(session.id, fake.handle);
    session.lastSeenAt = Date.now() - 10 * 60_000;

    expect(await sessions().sweep(5 * 60_000)).toBe(1);
    expect(fake.stopped(), "swept without stopping the recorder").toBe(1);
    expect(sessions().get(session.id)).toBeNull();
  });

  /**
   * **The assertion that found all of this.** Asking for `size` at the end and
   * getting eleven is how the gap surfaced; `sweep(0)` is what the daemon runs
   * on the way down, and it must leave nothing attached to anybody's page.
   */
  it("leaves nothing open when everything is swept, which is what shutdown does", async () => {
    const fakes = [recorder(), recorder(), recorder()];
    for (const fake of fakes) {
      const session = sessions().open("anon");
      sessions().attachRecording(session.id, fake.handle);
    }
    expect(sessions().size).toBeGreaterThan(0);

    await sessions().sweep(0);

    expect(sessions().size, "a session survived shutdown").toBe(0);
    for (const fake of fakes) {
      expect(fake.stopped(), "a recorder was left attached at shutdown").toBe(1);
    }
  });
});

/**
 * **A seam that is only ever filled by a test is a seam that is empty in
 * production.**
 *
 * `readingFetch` is injected so the route can be tested without a browser, and
 * every test above supplies one — which is exactly why nobody noticed that
 * `main.ts` did not. The daemon answered 503 `no_fetcher` for every asset in
 * every mirrored article, and the suite was green throughout.
 *
 * A source assertion rather than a boot, for the same reason the event
 * vocabulary is one: the fact is *the wiring exists*, and reading it is cheaper
 * and more direct than standing a daemon up to discover it.
 */
describe("the seam is filled where it has to be", () => {
  it("main.ts supplies readingFetch, or no picture can ever load", () => {
    const main = readFileSync(join(import.meta.dirname, "..", "src", "main.ts"), "utf8");
    expect(main, "buildApp is constructed without an asset fetcher").toContain("readingFetch:");
    expect(main, "and it must fetch through the profile's own browser").toContain(
      "fetchThroughProfile",
    );
  });
});
