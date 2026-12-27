/**
 * Engines whose results are not in the page the server sent.
 *
 * Google and scholar.archive.org render results on the server, so by
 * domcontentloaded there is something to parse and this never came up. The
 * first client-rendered engine broke that assumption: the shell arrives, the
 * parser runs against it, and the answer is `parse_failed` — a timing bug
 * wearing a parser's clothes, and one nothing in the registry would have
 * caught.
 *
 * A real Chrome, because the whole question is whether the page's own
 * JavaScript has run yet, and no fake can answer that.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pino } from "pino";
import { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { parseConfig, type ResolvedProfile } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { runEngine } from "../src/consumers/googlong/fetch.ts";
import { loadEngines, engineFor, type EngineRecipe } from "../src/engines/index.ts";
import { GooglongWorker } from "../src/consumers/googlong/worker.ts";
import { makeHandler } from "../src/consumers/googlong/index.ts";
import { cacheKey } from "../src/consumers/googlong/routes.ts";
import { FakeRequestStore } from "./fakes/request-store.ts";
import { registerEngine } from "../src/engines/index.ts";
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

const PROFILE = "e2edrive";
/** Longer than the budget the test gives the route, shorter than patience. */
const SLOW_MS = 2_500;
const CDP_PORT = 7913;
const logger = pino({ level: "silent" });

let fixture: Server;
let port: number;
let registry: Registry;
let handlerFor: ReturnType<typeof makeHandler>;
let resolvedConfig: ReturnType<typeof parseConfig>;
let supervisor: ChromeSupervisor;
let profile: ResolvedProfile;

/** Results that are not in the served HTML, exactly like the real thing. */
const LATE = `<!doctype html><title>Late</title><body>
<div id="shell">nothing here yet</div>
<script>
  setTimeout(() => {
    document.body.insertAdjacentHTML("beforeend",
      '<ul class="results"><li class="hit"><a href="/e/1">One</a></li>' +
      '<li class="hit"><a href="/e/2">Two</a></li></ul>');
  }, 900);
</script></body>`;

/**
 * A form that takes a name in two boxes and runs the search only on its button,
 * the way Tribute Archive's does; its URL never carries the query.
 */
const TWO_BOXES = `<!doctype html><title>Two boxes</title><body>
<form id="form" onsubmit="return false"><input id="first"><input id="last">
<button id="go" type="button">Search</button></form>
<div id="out"></div>
<script>
  document.getElementById("go").addEventListener("click", () => {
    const name = document.getElementById("first").value + " " + document.getElementById("last").value;
    setTimeout(() => {
      document.getElementById("out").innerHTML =
        '<ul class="results"><li class="hit"><a href="/e/1">' + name + '</a></li></ul>';
    }, 300);
  });
</script></body>`;

/** A shell that runs the search only when someone types and submits. */
const DRIVEN = `<!doctype html><title>Driven</title><body>
<input id="q" name="q">
<div id="out"></div>
<script>
  document.getElementById("q").addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    const typed = e.target.value;
    setTimeout(() => {
      document.getElementById("out").innerHTML =
        '<ul class="results"><li class="hit"><a href="/e/1">' + typed + '</a></li></ul>';
    }, 300);
  });
</script></body>`;

const PARSER = `(() => {
  const list = document.querySelector("ul.results");
  if (!list) return { sawContainer: false, results: [] };
  const results = [...list.querySelectorAll("li.hit a")].map((a, i) => ({
    position: i + 1,
    url: new URL(a.getAttribute("href"), location.href).toString(),
    title: a.textContent,
    snippet: "",
    publishedDate: null,
  }));
  return { sawContainer: true, results };
})()`;

function recipe(over: Partial<EngineRecipe>): EngineRecipe {
  return {
    id: "e2e_engine",
    engine: "e2e_engine",
    profile: PROFILE,
    describe: "a made-up engine for this test",
    cadence: { minGapMs: 0, jitterMs: 0, perHour: 1000, perDay: 1000 },
    url: () => `http://engine.localhost:${port}/late`,
    parser: PARSER,
    ...over,
  } as EngineRecipe;
}

const ask = { q: "bach cantata", page: 1, params: {} };

beforeAll(async () => {
  refuseIfQuiet();
  fixture = createServer((request, response) => {
    const path = request.url ?? "";
    if (path.startsWith("/api/answer")) {
      // The site's data request, slow on purpose.
      setTimeout(() => response.writeHead(200, { "content-type": "application/json" }).end('{"title":"the answer"}'), 400);
      return;
    }
    if (path.startsWith("/fetches")) {
      // A search page that asks its API when the button is pressed, and draws the answer after.
      response.writeHead(200, { "content-type": "text/html" }).end(
        `<!doctype html><title>Fetches</title><body><button id="go">Search</button><ul class="results"></ul>
         <script>document.getElementById("go").onclick = async () => {
           const answer = await (await fetch("/api/answer")).json();
           document.querySelector("ul.results").innerHTML = '<li class="hit"><a href="/r/1">' + answer.title + "</a></li>";
         };</script></body>`,
      );
      return;
    }
    if (path.startsWith("/stale")) {
      // Tribute Archive's shape: a stranger's row first, the answer 600 ms later.
      response.writeHead(200, { "content-type": "text/html" }).end(
        `<!doctype html><title>Stale</title><body><ul class="results"><li class="hit"><a href="/r/0">a stranger</a></li></ul>
         <script>setTimeout(() => { document.querySelector("ul.results").innerHTML =
           '<li class="hit"><a href="/r/1">the answer</a></li>'; }, 600);</script></body>`,
      );
      return;
    }
    if (path.startsWith("/picker")) {
      // An app's own dropdown, shaped like Tribute Archive's state picker: a
      // button that draws a list of buttons, none of it a <select>. The list has
      // a near miss ("West Virginia"), a duplicate ("Georgia", twice) and a name
      // with stray spaces. Submitting echoes what reached the server.
      const query = new URL(path, "http://x").searchParams;
      response.writeHead(200, { "content-type": "text/html" });
      if (query.has("first")) {
        response.end(`<!doctype html><title>Results</title><body><ul class="results">` +
          `<li class="hit"><a href="/r/1">${query.get("state")}|${query.get("first")}</a></li></ul></body>`);
        return;
      }
      response.end(`<!doctype html><title>Picker</title><body><form action="/picker" method="get">
        <div class="picker"><button type="button" id="open">Choose State</button><div class="menu" hidden></div></div>
        <input type="hidden" name="state" id="state"><input id="first" name="first">
        <button id="go" type="submit">Search</button></form>
        <script>
          const names = ["Virginia", "West Virginia", "Georgia", "Georgia", "  New   York  "];
          document.getElementById("open").onclick = () => {
            const menu = document.querySelector(".menu");
            menu.innerHTML = names.map((n) => '<button type="button" class="item">' + n + "</button>").join("");
            menu.hidden = false;
            for (const item of menu.querySelectorAll(".item")) item.onclick = () => {
              document.getElementById("state").value = item.textContent.replace(/\\s+/g, " ").trim();
              menu.hidden = true;
            };
          };
        </script></body>`);
      return;
    }
    if (path.startsWith("/portal")) {
      // A government-portal wizard in miniature, shaped like Maryland's SDAT:
      // a POST form, a county and a search type, Continue, a server redraw,
      // then the box that appeared and a Search that posts again.
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        const form = new URLSearchParams(body);
        const page = (inner: string) =>
          `<!doctype html><title>Portal</title><body><form method="post" action="/portal">${inner}</form></body>`;
        response.writeHead(200, { "content-type": "text/html" });
        if (request.method !== "POST") {
          response.end(page(
            `<select id="county" name="county"><option value="">-Select one-</option>` +
            `<option value="01">ALPHA COUNTY</option><option value="02">BETA COUNTY</option></select>` +
            `<select id="type" name="type"><option value="">-Select one-</option>` +
            `<option value="A">STREET ADDRESS</option><option value="P">MAP/PARCEL</option></select>` +
            `<input type="hidden" name="step" value="1"><button id="continue" type="submit">Continue</button>`,
          ));
        } else if (form.get("step") === "1") {
          response.end(page(
            `<input type="hidden" name="county" value="${form.get("county")}">` +
            `<input type="hidden" name="type" value="${form.get("type")}">` +
            `<input id="street" name="street"><input type="hidden" name="step" value="2">` +
            `<button id="search" type="submit">Search</button>`,
          ));
        } else {
          const echoed = [form.get("county"), form.get("type"), form.get("street")].join("|");
          response.end(`<!doctype html><title>Results</title><body><ul class="results">` +
            `<li class="hit"><a href="/r/1">${echoed}</a></li></ul></body>`);
        }
      });
      return;
    }
    if (path.startsWith("/drifted")) {
      // The app renders, and the parser's card selector matches nothing:
      // markup drift, which googlong alerts on.
      response.writeHead(200, { "content-type": "text/html" }).end(
        `<!doctype html><title>Drifted</title><body><div id="shell">here</div>
         <ul class="brand-new-classes"><li>a result, in a shape nobody knows</li></ul></body>`,
      );
      return;
    }
    if (path.startsWith("/empty")) {
      // The app renders and honestly has nothing: an empty search, not a fault.
      response.writeHead(200, { "content-type": "text/html" }).end(
        `<!doctype html><title>Empty</title><body><div id="shell">here</div>
         <ul class="results"></ul></body>`,
      );
      return;
    }
    if (path.startsWith("/down")) {
      // The site is having a bad day. There is no results container on a 503
      // and there was never going to be one.
      response.writeHead(503, { "content-type": "text/html" })
        .end("<!doctype html><title>Unavailable</title><body>try later</body>");
      return;
    }
    if (path.startsWith("/nobody")) {
      // fastpeoplesearch's shape: "nobody by that name" served with a 404, on a
      // page that says so in markup the parser knows.
      response.writeHead(404, { "content-type": "text/html" }).end(
        `<!doctype html><title>No results</title><body><ul class="results"></ul>
         <p>No results found for that name</p></body>`,
      );
      return;
    }
    if (path.startsWith("/missing-page")) {
      response.writeHead(404, { "content-type": "text/html" })
        .end("<!doctype html><title>Not found</title><body>no such page</body>");
      return;
    }
    if (path.startsWith("/nothing")) {
      // Nothing arrives at all: the site's problem, not ours.
      response.writeHead(200, { "content-type": "text/html" }).end(
        `<!doctype html><title>Nothing</title><body></body>`,
      );
      return;
    }
    if (path.startsWith("/slow")) {
      // The server itself takes its time, the way scholar.archive.org does
      // while it warms its own search cache. Nothing here is the daemon's.
      setTimeout(() => {
        response.writeHead(200, { "content-type": "text/html" }).end(LATE);
      }, SLOW_MS);
      return;
    }
    const body = path.startsWith("/driven") ? DRIVEN : path.startsWith("/two-boxes") ? TWO_BOXES : LATE;
    response.writeHead(200, { "content-type": "text/html" }).end(body);
  });
  await new Promise<void>((r) => fixture.listen(0, "127.0.0.1", r));
  port = (fixture.address() as AddressInfo).port;

  const doc = baseConfig() as Record<string, unknown>;
  (doc["defaults"] as Record<string, unknown>)["pacing"] = {
    min_interval_ms: 0, jitter_ms: 0, max_per_hour: 1000, max_per_day: 1000,
    // The fixture is a local server; the limiter has nothing to be polite to.
    per_domain: { min_interval_ms: 0, max_per_hour: 1000, max_per_day: 1000 },
  };
  doc["profiles"] = [{ id: PROFILE, class: "anon", cdp_port: CDP_PORT }];

  const config = parseConfig(yaml(doc));
  profile = config.profiles[0]!;
  registry = new Registry({
    config,
    store: new Store(":memory:"),
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7954,
    quietFile: TEST_QUIET_FILE,
  });
  supervisor = new ChromeSupervisor({ profile, logger, windowIndex: 8, headless: TEST_HEADLESS });
  registry.attach(supervisor);
  await supervisor.start();
  await loadEngines();

  // A registered engine whose page the server is slow to answer, so the budget
  // runs out with a real navigation still in flight.
  resolvedConfig = config;
  registerEngine(
    recipe({
      id: "e2e_slow",
      engine: "e2e_slow",
      url: () => `http://slow.localhost:${port}/slow`,
      // The page fills itself in, like the real client-rendered ones.
      waitFor: "ul.results",
    }),
  );
  handlerFor = makeHandler({ registry, config, logger, version: "0.1.0" });
}, 120_000);

afterAll(async () => {
  await supervisor?.stop();
  await removeTestProfileDir(supervisor.userDataDir);
  await closeServer(fixture!);
}, TEARDOWN_MS);

describe("results that are not in the page the server sent", () => {
  it("reports parse_failed without a wait, which is the bug this exists for", async () => {
    const envelope = await runEngine(registry, recipe({}), ask);
    expect((envelope as { ok: boolean }).ok).toBe(false);
    expect((envelope as { error: { code: string } }).error.code).toBe("parse_failed");
  }, 60_000);

  it("finds them when the recipe says what to wait for", async () => {
    const envelope = await runEngine(registry, recipe({ waitFor: "ul.results" }), ask);
    const body = envelope as { ok: boolean; results: { title: string }[] };
    expect(body.ok).toBe(true);
    expect(body.results.map((r) => r.title)).toEqual(["One", "Two"]);
  }, 60_000);

  it("says the results never arrived rather than blaming the parser", async () => {
    const envelope = await runEngine(registry, recipe({ waitFor: "ul.never" }), ask);
    const error = (envelope as { error: { code: string; message: string } }).error;
    expect(error.code).toBe("upstream");
    expect(error.message).toContain("ul.never");
  }, 60_000);
});

/**
 * A 404 that is the site's answer, and one that is not — 29 September 2026.
 *
 * fastpeoplesearch answers "nobody by that name" with a 404. The status check
 * runs before the parser, so without `answersStatus` every empty search there
 * reached the caller as `not_found`. Declared, the parser looks first; a page it
 * does not know still gets the status's own error, never `parse_failed`.
 */
describe("a status that may carry the answer", () => {
  it("reads a declared 404 whose page is the answer as an empty success", async () => {
    const envelope = await runEngine(
      registry,
      recipe({ url: () => `http://engine.localhost:${port}/nobody`, answersStatus: [404] }),
      ask,
    );
    const body = envelope as { ok: boolean; results: unknown[] };
    expect(body.ok).toBe(true);
    expect(body.results).toEqual([]);
  }, 60_000);

  it("keeps not_found for a declared 404 whose page the parser does not know", async () => {
    const envelope = await runEngine(
      registry,
      recipe({ url: () => `http://engine.localhost:${port}/missing-page`, answersStatus: [404] }),
      ask,
    );
    expect((envelope as { error: { code: string } }).error.code).toBe("not_found");
  }, 60_000);

  it("changes nothing for a recipe that declares nothing", async () => {
    const envelope = await runEngine(
      registry,
      recipe({ url: () => `http://engine.localhost:${port}/nobody` }),
      ask,
    );
    expect((envelope as { error: { code: string } }).error.code).toBe("not_found");
  }, 60_000);
});

describe("engines the URL alone cannot query", () => {
  it("types the query, submits it, and parses what comes back", async () => {
    const envelope = await runEngine(
      registry,
      recipe({
        url: () => `http://engine.localhost:${port}/driven`,
        drive: { input: "#q", submit: "enter" },
        waitFor: "ul.results",
      }),
      ask,
    );
    const body = envelope as { ok: boolean; results: { title: string }[] };
    expect(body.ok).toBe(true);
    // The page echoes what was actually typed, so this proves the query got in.
    expect(body.results[0]?.title).toBe("bach cantata");
  }, 60_000);
});

/**
 * A form that takes the name in parts — 29 September 2026, for Tribute Archive,
 * whose search cannot be loaded by address and whose form has first and last
 * name boxes.
 */
describe("a drive with several boxes", () => {
  const twoBoxes = (typeFirst: boolean) =>
    recipe({
      url: () => `http://engine.localhost:${port}/two-boxes`,
      drive: { fields: { "#first": "first", "#last": "last" }, submit: "#go", ...(typeFirst ? { typeFirst } : {}) },
      waitFor: "ul.results",
      shell: "#form",
    });
  const named = { q: "Ada Lovelace", page: 1, params: { first: "Ada", last: "Lovelace" } };

  it("types each param into its own box, submits, and parses what comes back", async () => {
    const envelope = await runEngine(registry, twoBoxes(true), named);
    const body = envelope as { ok: boolean; results: { title: string }[] };
    expect(body.ok).toBe(true);
    // The page echoes both boxes, so this proves each value reached its box.
    expect(body.results[0]?.title).toBe("Ada Lovelace");
  }, 60_000);

  /**
   * Why typeFirst exists: without it the URL is tried as a results page, the
   * form (the shell) renders with no rows, and that reads as "the search ran
   * and found nothing" — so nothing is ever typed.
   */
  it("types nothing without typeFirst, because the form reads as an answer already", async () => {
    const envelope = await runEngine(registry, twoBoxes(false), named) as {
      ok: boolean;
      results?: { title: string }[];
      error?: { code: string };
    };
    // Whatever the parser then makes of an untyped form (this test's parser
    // calls a page without its list unrecognised), the name never reached it.
    expect(envelope.results?.some((row) => row.title === "Ada Lovelace") ?? false).toBe(false);
    expect(envelope.error?.code).toBe("parse_failed");
  }, 60_000);
});

/**
 * A portal's form as a step list — 29 September 2026, for Tier 3's government
 * portals, which are wizards: dropdowns, a Continue that the server answers with
 * a new page, then the box that appeared.
 */
describe("a drive as a list of steps", () => {
  const portal = recipe({
    url: () => `http://engine.localhost:${port}/portal`,
    drive: {
      submit: "enter",
      steps: [
        { select: "#county", param: "county" },
        { select: "#type", value: "STREET ADDRESS" },
        { click: "#continue", waitFor: "postback" },
        { fill: "#street", param: "street" },
        { click: "#search", waitFor: "postback" },
      ],
    },
    waitFor: "ul.results",
  });

  it("selects by label or value, fills, clicks through two postbacks, and parses the result", async () => {
    const envelope = await runEngine(registry, portal, {
      q: "100 Main St",
      page: 1,
      params: { county: "beta county", street: "100 Main St" },
    });
    const body = envelope as { ok: boolean; results: { title: string }[] };
    expect(body.ok).toBe(true);
    // The server echoes what reached it: the county's value, the fixed type's value, and the box.
    expect(body.results[0]?.title).toBe("02|A|100 Main St");
  }, 60_000);

  it("names the step and the missing option when a param matches none", async () => {
    const envelope = await runEngine(registry, portal, {
      q: "x",
      page: 1,
      params: { county: "GAMMA COUNTY", street: "1 A St" },
    });
    const error = (envelope as { error: { code: string; message: string } }).error;
    expect(error.code).toBe("upstream");
    expect(error.message).toMatch(/step 1: #county has no option "GAMMA COUNTY"/);
  }, 60_000);
});

/**
 * A dropdown that is not a <select> — 29 September 2026, for Tribute Archive's
 * state picker: open it, then press the one option whose text is the param.
 */
describe("a step that chooses an option by its text", () => {
  const picker = recipe({
    url: () => `http://engine.localhost:${port}/picker`,
    drive: {
      submit: "enter",
      steps: [
        { click: "#open", waitFor: ".menu .item" },
        { choose: ".menu .item", param: "state" },
        { fill: "#first", param: "first" },
        { click: "#go", waitFor: "postback" },
      ],
    },
    waitFor: "ul.results",
  });
  const run = (state: string) => runEngine(registry, picker, { q: "Ada", page: 1, params: { state, first: "Ada" } });

  it("presses the option whose text is the param, not the one that merely contains it", async () => {
    const body = (await run("Virginia")) as { ok: boolean; results: { title: string }[] };
    expect(body.ok).toBe(true);
    expect(body.results[0]?.title).toBe("Virginia|Ada");
  }, 60_000);

  it("compares the text with its whitespace collapsed", async () => {
    const body = (await run("New York")) as { ok: boolean; results: { title: string }[] };
    expect(body.results[0]?.title).toBe("New York|Ada");
  }, 60_000);

  it("names the step when no option has that text, and when several do", async () => {
    const none = (await run("Atlantis")) as { error: { code: string; message: string } };
    expect(none.error.code).toBe("upstream");
    expect(none.error.message).toMatch(/step 2: \.menu \.item has no element whose text is "Atlantis"/);
    const two = (await run("Georgia")) as { error: { code: string; message: string } };
    expect(two.error.message).toMatch(/step 2: \.menu \.item has 2 elements whose text is "Georgia"/);
  }, 90_000);
});

/**
 * `settleMs` and a parser's `refused` — 29 September 2026, for a search page
 * that shows strangers for ~560 ms before its answer.
 */
describe("an answer that is replaced after it appears", () => {
  const stale = (over: Partial<EngineRecipe> = {}) =>
    recipe({ url: () => `http://engine.localhost:${port}/stale`, waitFor: "ul.results li.hit", ...over });

  it("is taken as it first appeared without a settle, which is the bug", async () => {
    const body = (await runEngine(registry, stale(), ask)) as { ok: boolean; results: { title: string }[] };
    expect(body.results[0]?.title).toBe("a stranger");
  }, 60_000);

  it("is taken once it has held still, with one", async () => {
    const body = (await runEngine(registry, stale({ settleMs: 1_000 }), ask)) as { ok: boolean; results: { title: string }[] };
    expect(body.ok).toBe(true);
    expect(body.results.map((r) => r.title)).toEqual(["the answer"]);
  }, 60_000);

  it("is parse_failed with the parser's own reason when the parser refuses the page", async () => {
    const refusing = `(() => ({ sawContainer: true, results: [], candidates: 1, refused: "stale list: 1 of 1 cards do not carry the last name searched" }))()`;
    const body = (await runEngine(registry, stale({ parser: refusing }), ask)) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("parse_failed");
    expect(body.error.message).toBe("e2e_engine: stale list: 1 of 1 cards do not carry the last name searched");
  }, 60_000);
});

describe("a step that waits for the site's own data request", () => {
  const fetches = (response: string) =>
    recipe({
      url: () => `http://engine.localhost:${port}/fetches`,
      drive: { submit: "enter", steps: [{ click: "#go", response, waitFor: "ul.results li.hit" }] },
      waitFor: "ul.results li.hit",
    });

  it("waits for the response it names, then for the page", async () => {
    const body = (await runEngine(registry, fetches(`http://engine.localhost:${port}/api/answer`), ask)) as {
      ok: boolean;
      results: { title: string }[];
    };
    expect(body.ok).toBe(true);
    expect(body.results[0]?.title).toBe("the answer");
  }, 60_000);

  it("names the step and the address when that response never comes", async () => {
    const body = (await runEngine(registry, fetches(`http://engine.localhost:${port}/api/never`), ask)) as {
      error: { code: string; message: string };
    };
    expect(body.error.code).toBe("upstream");
    expect(body.error.message).toMatch(/step 1: no response from http:\/\/engine\.localhost:\d+\/api\/never within 10000 ms/);
  }, 60_000);
});

describe("the engines that were already working", () => {
  it("leaves google and ia_scholar setting neither", async () => {
    // Both render on the server. If either ever needs a wait, that is a change
    // worth making deliberately rather than discovering in production.
    for (const id of ["google", "google_videos", "ia_scholar"]) {
      const found = engineFor(id)!;
      expect(found.waitFor).toBeUndefined();
      expect(found.drive).toBeUndefined();
    }
  });
});

/**
 * What happens to the work when the route budget runs out.
 *
 * googlong saw three `engine` requests time out at the full ten seconds and
 * then the same query succeed in six — scholar.archive.org warming its own
 * search cache, which is a site fact and not ours. The question this answers is
 * what the daemon does with the navigation that was already in flight when the
 * deadline passed: if it throws the work away, every retry starts cold and
 * nothing is learned.
 */
describe("a request that runs past its budget", () => {
  it("answers timeout at the deadline rather than making googlong wait", async () => {
    const store = new FakeRequestStore();
    const worker = new GooglongWorker({
      store,
      logger,
      budgetMs: 900,
      handle: (document) => handlerFor(document),
    });
    worker.start();
    store.add({ id: "slow-1", route: "engine", body: { engine: "e2e_slow", q: "x" } });
    await worker.idle();
    worker.stop();

    const answer = store.answerFor("slow-1") as { ok: boolean; error?: { code: string } };
    expect(answer.ok).toBe(false);
    expect(answer.error!.code).toBe("timeout");
  }, 60_000);

  /**
   * The finding. The handler is not cancelled when the race is lost — a
   * JavaScript promise cannot be — so the navigation finishes, the parse
   * happens, and the cache write at the end of the handler still runs. The
   * next retry is a cache hit rather than another cold start.
   *
   * This is behaviour the daemon already had rather than behaviour added for
   * it, and the test exists so that it stays true: an `AbortSignal` wired into
   * the navigation, or a cancel added for tidiness, would silently take it away.
   */
  it("finishes the work anyway, so the retry is a cache hit", async () => {
    const store = new FakeRequestStore();
    const worker = new GooglongWorker({
      store,
      logger,
      budgetMs: 900,
      handle: (document) => handlerFor(document),
    });
    worker.start();
    const body = { engine: "e2e_slow", q: "late-cache" };
    store.add({ id: "slow-2", route: "engine", body });
    await worker.idle();
    worker.stop();

    expect((store.answerFor("slow-2") as { error: { code: string } }).error.code).toBe("timeout");

    /**
     * The navigation was still running when that answer was written. Wait for
     * it by polling rather than by sleeping a fixed time: a fixed sleep passes
     * alone and fails in a full suite on a busy machine, which is a flake
     * masquerading as a finding.
     */
    const key = cacheKey("engine", body);
    const deadline = Date.now() + 20_000;
    let cached: { ok: boolean; results: unknown[] } | null = null;
    while (Date.now() < deadline) {
      cached = registry.store.cachedResponse(key) as typeof cached;
      if (cached) break;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    expect(cached, "the late completion should have been cached").not.toBeNull();
    expect(cached!.ok).toBe(true);
    expect(cached!.results.length).toBeGreaterThan(0);
  }, 60_000);
});

/**
 * Two failures a consuming project acts on differently.
 *
 * googlong alerts on `parse_failed` as markup drift and treats `upstream` as
 * the site's problem. Before this, a results wait that timed out always said
 * `upstream` — so a parser that had stopped matching the page looked exactly
 * like Tapesearch having a bad day, and the alert that should have fired did
 * not.
 */
describe("telling drift apart from the site being down", () => {
  const at = (path: string, over = {}) =>
    recipe({
      id: "e2e_shell",
      engine: "e2e_shell",
      url: () => `http://shell.localhost:${port}${path}`,
      waitFor: "ul.results li",
      shell: "#shell",
      ...over,
    });

  /**
   * The 12 September case, end to end. scholar.archive.org answered 503 and
   * this route said `parse_failed` — markup drift, which googlong alerts on —
   * because it never read the status and found no container on the error page.
   *
   * `candidates` could not have caught it: an error page has no candidates and
   * falls through to `sawContainer === false`.
   */
  it("calls a 503 upstream, not parse_failed, because the page was never the page", async () => {
    const envelope = (await runEngine(registry, at("/down"), ask)) as {
      ok: boolean;
      error: { code: string; message: string };
    };
    expect(envelope.ok).toBe(false);
    expect(envelope.error.code).toBe("upstream");
    expect(envelope.error.message).toContain("503");
  }, 60_000);

  it("calls a 404 not_found, which the consumer distinguishes", async () => {
    const envelope = (await runEngine(registry, at("/missing-page"), ask)) as {
      error: { code: string };
    };
    expect(envelope.error.code).toBe("not_found");
  }, 60_000);

  it("calls it parse_failed when the app rendered and the parser did not match", async () => {
    const envelope = (await runEngine(registry, at("/drifted"), ask)) as {
      ok: boolean;
      error: { code: string };
    };
    expect(envelope.ok).toBe(false);
    expect(envelope.error.code).toBe("parse_failed");
  }, 60_000);

  it("hands back the page with it when raw is asked for, so drift can be read", async () => {
    const envelope = (await runEngine(registry, at("/drifted"), ask, { raw: true })) as {
      raw?: string;
    };
    expect(envelope.raw).toContain("brand-new-classes");
  }, 60_000);

  it("calls it upstream when nothing rendered at all", async () => {
    const envelope = (await runEngine(registry, at("/nothing"), ask)) as {
      ok: boolean;
      error: { code: string };
    };
    expect(envelope.ok).toBe(false);
    expect(envelope.error.code).toBe("upstream");
  }, 60_000);

  /**
   * The case that made letting the parser answer better than deciding here: a
   * page the parser recognises with nothing on it is an empty search, and
   * calling that a failure would have googlong alerting on a query with no
   * results.
   */
  it("calls an empty page an empty answer, not a failure", async () => {
    const envelope = (await runEngine(registry, at("/empty"), ask)) as {
      ok: boolean;
      results: unknown[];
      warnings: string[];
    };
    expect(envelope.ok).toBe(true);
    expect(envelope.results).toEqual([]);
    expect(envelope.warnings.join(" ")).toContain("no results");
  }, 60_000);

  it("still says upstream when a recipe cannot describe its shell", async () => {
    // Without a shell selector the daemon does not know which failure it is,
    // and saying so is better than picking one.
    const envelope = (await runEngine(registry, at("/drifted", { shell: undefined }), ask)) as {
      error: { code: string };
    };
    expect(envelope.error.code).toBe("upstream");
  }, 60_000);
});
