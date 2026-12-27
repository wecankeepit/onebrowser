/**
 * M30's extraction, in a real browser against a synthetic landing page
 * (test/fixtures/front-page/landing.html): layout decides the numbering, which
 * jsdom cannot do. Every request off this test's own server is aborted.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pino } from "pino";
import type { Page } from "playwright-core";
import { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { parseConfig } from "../src/config/load.ts";
import { extractExpression, finishCapture, type Extracted } from "../src/front-page/extract.ts";
import { youtubeEnough, youtubeExtractExpression } from "../src/front-page/youtube.ts";
import { baseConfig, yaml, removeTestProfileDir, refuseIfQuiet, TEST_HEADLESS, TEARDOWN_MS } from "./helpers.ts";
import { closeServer } from "../src/api/server.ts";

const PROFILE = "e2efront";
const CDP_PORT = 7916;
const logger = pino({ level: "silent" });
const PAGES: Record<string, string> = {
  "/": readFileSync("test/fixtures/front-page/landing.html", "utf8"),
  "/cards": readFileSync("test/fixtures/front-page/cards.html", "utf8"),
  // M32: YouTube's home feed, as its 2026 markup is: furniture around a grid of cards and a Shorts shelf.
  "/youtube": (() => {
    const card = (id: string, title: string, channel: string, duration: string, views: string, age: string, extra = "") => `<ytd-rich-item-renderer><div id="content"><yt-lockup-view-model><a href="/watch?v=${id}${extra}"><yt-thumbnail-view-model><badge-shape aria-label="d"><div>${duration}</div></badge-shape></yt-thumbnail-view-model></a><yt-lockup-metadata-view-model><h3 title="${title}"><a href="/watch?v=${id}${extra}"><span>${title}</span></a></h3><yt-content-metadata-view-model><div><span><a href="/@chan">${channel}</a></span></div><div><span aria-label="${views}">x</span> <span aria-label="${age}">y</span></div></yt-content-metadata-view-model></yt-lockup-metadata-view-model></yt-lockup-view-model></div></ytd-rich-item-renderer>`;
    const cards = Array.from({ length: 70 }, (_, i) => card(`vid${String(i).padStart(8, "0")}`, `Video number ${i}`, `Channel ${i % 5}`, `${i}:0${i % 10}`, `${i} thousand views`, `${i} days ago`));
    return `<!doctype html><html><head><title>YouTube</title></head><body>
      <ytd-masthead><input id="search" value="what I searched"><button>Ada Testperson's account</button></ytd-masthead>
      <tp-yt-app-drawer><ytd-guide-renderer><a href="/@subscribed-one">A channel I subscribe to</a><a href="/feed/library">Library</a></ytd-guide-renderer></tp-yt-app-drawer>
      <ytd-browse page-subtype="home"><yt-chip-cloud-renderer><button>All</button><button>Chess</button></yt-chip-cloud-renderer>
      <ytd-rich-grid-renderer><div id="contents">
        ${cards[0]}${card("vid00000000", "Video number 0", "Channel 0", "0:00", "0 thousand views", "0 days ago", "&list=PLabc")}
        <ytd-rich-item-renderer><ytd-ad-slot-renderer><yt-lockup-view-model><a href="/watch?v=adadadadad"><span>Buy this</span></a><h3 title="An advert"></h3></yt-lockup-view-model></ytd-ad-slot-renderer></ytd-rich-item-renderer>
        <ytd-rich-section-renderer><ytd-rich-shelf-renderer><h2 id="title">Shorts</h2>
          <ytm-shorts-lockup-view-model><a href="/shorts/short0001"><h3 title="A short one"></h3></a></ytm-shorts-lockup-view-model>
          <ytm-shorts-lockup-view-model><a href="/shorts/short0002"><h3 title="Another short"></h3></a></ytm-shorts-lockup-view-model>
        </ytd-rich-shelf-renderer></ytd-rich-section-renderer>
        ${cards.slice(1).join("")}
      </div></ytd-rich-grid-renderer></ytd-browse></body></html>`;
  })(),
  // Plan 6ad784c, as Baltimore Magazine's and Baltimore Brew's cards are: a kicker linked first, then the headline, no heading.
  "/kicker": `<!doctype html><html><body><main>
    <div class="card"><a href="/2026/10/29/fresh-water-foul-sewage-at-the-plant">FRESH WATER, FOUL SEWAGE</a>
      <p><a href="/2026/10/29/fresh-water-foul-sewage-at-the-plant">The city's new plant still sends sewage into the harbour after storms</a></p></div>
    <div class="card"><a href="/2026/10/29/a-weekend-of-open-studios-in-station-north">THINGS TO DO</a>
      <p><a href="/2026/10/29/a-weekend-of-open-studios-in-station-north">A weekend of open studios</a></p></div>
  </main></body></html>`,
  // M32: a page of links elsewhere, as The Morning News is: the last words of each item carry the link.
  "/aggregator": `<!doctype html><html><body>
    <header><a href="https://social.example/@daily">@daily on social</a> <a href="/about/">About the daily</a></header>
    <main>
      <p><strong>Harbour reopens</strong> after a year of repairs, with ferries back <a href="https://news.example/2026/10/05/harbour-reopens">on Monday morning.</a> / Example News</p>
      <p>Council votes tonight on the budget. / <a href="https://paper.example/politics/council-votes-tonight-budget">The Paper</a></p>
      <p>Comet seen over the hills, again. <a href="https://news.example/2026/10/05/harbour-reopens?utm_source=x">More on the harbour</a></p>
      <p>Why we disagree about the colour of a tennis ball. / <a href="https://explainer.example/podcasts/504988/tennis-ball-colour">Explainer</a></p>
      <p>Read <a href="/tilting-at-turbines-today/">today's issue</a> on our own site. <a href="/podcasts/our-own-show-today/">Our own show today</a></p>
    </main></body></html>`,
  // Substack's inbox, as its cards were captured on 25 November 2026: the whole card one link, no heading in it.
  "/inbox": `<!doctype html><html><body><main>
    <a href="https://paulkrugman.substack.com/p/pop-goes-the-bubble" style="display:block">
      <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="Paul Krugman" width="20" height="20">
      <div style="font-size:12px;text-transform:uppercase">Paul Krugman</div><div style="font-size:12px">Nov 23</div>
      <div style="font-size:18px;font-weight:700">Pop! Goes the Bubble</div>
      <div style="font-size:15px">This is how the exuberance ends — not with a whimper but with a bang</div>
      <div style="font-size:12px">Paul Krugman ∙ 4 min read <span>2.2K</span> <span>444</span></div>
    </a>
    <a href="https://www.slowboring.com/p/people-who-just-won-tough-races-should" style="display:block">
      <div style="font-size:12px">Slow Boring</div><div style="font-size:12px">Nov 23</div>
      <div style="font-size:18px;font-weight:700">People who just won tough races should try to <em>win again</em> — and hold Trump accountable</div>
      <div style="font-size:15px">Saving democracy by practicing democracy</div>
      <div style="font-size:12px">preview ∙ Matthew Yglesias ∙ 10 min read</div>
    </a>
    <a href="https://www.example.org/2026/11/24/one-line-link-here" style="display:block">A one-line link to somewhere else entirely</a>
  </main></body></html>`,
};

let server: Server;
let supervisor: ChromeSupervisor;
let page: Page;
let origin: string;
const leftTheMachine: string[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    const body = PAGES[request.url ?? ""];
    if (!body) return void response.writeHead(404).end();
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(body);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  refuseIfQuiet();
  const doc = baseConfig() as Record<string, unknown>;
  doc["profiles"] = [{ id: PROFILE, class: "anon", cdp_port: CDP_PORT }];
  const profile = parseConfig(yaml(doc)).profiles[0]!;
  supervisor = new ChromeSupervisor({ profile, logger, windowIndex: 14, headless: TEST_HEADLESS });
  await supervisor.start();
  const browser = supervisor.browser!;
  const context = browser.contexts()[0] ?? (await browser.newContext());
  // Nothing but this server.
  await context.route("**/*", (route) => {
    if (route.request().url().startsWith(origin)) return route.continue();
    leftTheMachine.push(route.request().url());
    return route.abort("blockedbyclient");
  });
  page = await context.newPage();
}, 120_000);

afterAll(async () => {
  await page?.close().catch(() => undefined);
  await supervisor?.stop().catch(() => undefined);
  await removeTestProfileDir(supervisor.userDataDir);
  await closeServer(server);
}, TEARDOWN_MS);

async function extract(): Promise<Extracted> {
  await page.goto(`${origin}/`, { waitUntil: "domcontentloaded" });
  return (await page.evaluate(extractExpression({ domains: ["127.0.0.1"], landing: `${origin}/` }))) as Extracted;
}
const path = (url: string) => new URL(url).pathname;

/** 5 October 2026: a story's words are its headline, never a picture's caption or alt. */
describe("the words a story is named by", () => {
  it("are its headline: over a caption above it, an author or label around it, and from the card or the address when a picture is all there is", async () => {
    await page.goto(`${origin}/cards`, { waitUntil: "domcontentloaded" });
    const out = (await page.evaluate(extractExpression({ domains: ["127.0.0.1"], landing: `${origin}/` }))) as Extracted;
    expect(out.links.map((l) => [path(l.url), l.text])).toEqual([
      ["/community/courts/haraaea-eiua-eoieu-DRFBGNKLKGKMPRMFLRPMNFMRNP", "Radapeseben todozo after the collapse kunekirot at the trial"],
      ["/culture/old-uooe-uuaeo-example-KRMFLM46590RBRPB", "A kogebireb man, a rezage glass, bekakulor on the nageru: the vekadi of the old sefa"],
      ["/sports/molupada/sunuoi-uouo-oiaoue-7EXAMPLE7EXAMPLE7EXAMPLE77", "Sunuoi uouo oiaoue"],
      ["/2026/10/05/opinion/bigger-than-one-election.html", "This Is Bigger Than One Election"],
      ["/article/9210586-can-the-brain-clean-itself", "Can we harness the brain’s deep-rigugide system?"],
      // A short heading ahead of the headline is a label, not the name; the link is not dropped for it.
      ["/article/1986733-kubegor-bafezaso-found-in-zegu-veg", "Retebiv bafezaso discovered from VEG in a zegu"],
      // A picture link with words of its own beside the picture is named by them, not by its address.
      ["/2026/10/06/opinion/another-razanap-to-rush.html", "A Writer There’s Another Razanap They Need to Rush"],
    ]);
    // Never the caption or the alt, as any story's name.
    for (const l of out.links) expect(l.text).not.toMatch(/memorial at the site|memorial dololo|kavom at neko|celebrate a mamozabin/);
    // The caption is still the page's text: it is what the page says beside the picture.
    expect(out.text).toContain("The memorial at the site of the nozizikom fire");
    // Marked as a caption in the text, so the model does not take it for a dek; words beside a picture are not.
    expect(out.text).toMatch(/⟦1⟧ Picture: The memorial at the site/);
    expect(out.text).not.toMatch(/Picture: A Writer/);
    expect(out.text).not.toMatch(/Picture: Health/);
  });
});

/** M32: YouTube's home feed, the grid only, keyed by video id, capped. */
describe("YouTube's home feed", () => {
  it("reads the feed's cards and shelves in order, by video id, to the cap, and nothing around them", async () => {
    await page.goto(`${origin}/youtube`, { waitUntil: "domcontentloaded" });
    expect(await page.evaluate(youtubeEnough())).toBe(true);
    const out = (await page.evaluate(youtubeExtractExpression())) as Extracted;
    const lines = out.text.split("\n");
    expect(lines[0]).toBe("YouTube's home feed, read to 60 items (the cap).");
    expect(lines[2]).toBe("⟦1⟧ Video number 0 — Channel 0 · 0:00 · 0 thousand views · 0 days ago");
    // The same video as a playlist's first keeps its number: the id is the key, not the title or the list.
    expect(lines[3]).toBe("⟦1⟧ Playlist: Video number 0 — Channel 0 · 0:00 · 0 thousand views · 0 days ago");
    expect(out.text).toContain("\nShelf: Shorts\n  ⟦2⟧ Short: A short one\n  ⟦3⟧ Short: Another short\n");
    expect(out.links.slice(0, 3).map((l) => l.url)).toEqual([
      "https://www.youtube.com/watch?v=vid00000000",
      "https://www.youtube.com/shorts/short0001",
      "https://www.youtube.com/shorts/short0002",
    ]);
    // 60 items: two cards, two shorts, then 56 more.
    expect(out.links.at(-1)!.text).toBe("Video number 56");
    // Never the advert, the search, the account, the guide's channels or the chips.
    for (const furniture of ["An advert", "Buy this", "what I searched", "Ada Testperson", "A channel I subscribe to", "Library", "Chess"]) {
      expect(out.text, furniture).not.toContain(furniture);
    }
  });
});

/** M32: outbound links, their words the whole item. */
describe("a page of links elsewhere", () => {
  it("numbers any site's story links, names each by its whole item, and still skips furniture and profiles", async () => {
    await page.goto(`${origin}/aggregator`, { waitUntil: "domcontentloaded" });
    const out = (await page.evaluate(extractExpression({ domains: ["127.0.0.1"], landing: `${origin}/aggregator`, outbound: true }))) as Extracted;
    expect(out.links.map((l) => [l.url.replace(origin, ""), l.text])).toEqual([
      ["https://news.example/2026/10/05/harbour-reopens", "Harbour reopens after a year of repairs, with ferries back on Monday morning. / Example News"],
      ["https://paper.example/politics/council-votes-tonight-budget", "Council votes tonight on the budget. / The Paper"],
      ["https://explainer.example/podcasts/504988/tennis-ball-colour", "Why we disagree about the colour of a tennis ball. / Explainer"],
      ["/tilting-at-turbines-today", "Read today's issue on our own site. Our own show today"],
    ]);
    // The second link to the harbour story shares its number, and the text marks it where it sits.
    expect(out.text).toMatch(/⟦1⟧ on Monday morning\./);
    expect(out.text).toMatch(/again\. ⟦1⟧ More on the harbour/);
    // Not outbound, the same page has only its own story.
    const own = (await page.evaluate(extractExpression({ domains: ["127.0.0.1"], landing: `${origin}/aggregator` }))) as Extracted;
    expect(own.links.map((l) => l.url.replace(origin, ""))).toEqual(["/tilting-at-turbines-today"]);
  });
});

/** 25 November 2026: an outbound card named by its title, its largest type, not by all its words. */
describe("a feed of cards elsewhere", () => {
  it("names each card by its title and a plain link by its words", async () => {
    await page.goto(`${origin}/inbox`, { waitUntil: "domcontentloaded" });
    const out = (await page.evaluate(extractExpression({ domains: ["127.0.0.1"], landing: `${origin}/inbox`, outbound: true }))) as Extracted;
    expect(out.links.map((l) => l.text)).toEqual([
      "Pop! Goes the Bubble",
      "People who just won tough races should try to win again — and hold Trump accountable",
      "A one-line link to somewhere else entirely",
    ]);
  });
});

describe("the links, numbered as a reader meets them", () => {
  it("puts the story first on screen first, though it is last in the document", async () => {
    const { links } = await extract();
    expect(path(links[0]!.url)).toBe("/2026/10/04/us/lead-story-the-council-kifod-tonight.html");
    expect(links[0]!.n).toBe(1);
  }, 60_000);

  it("keeps the four stories and nothing else: no furniture, no off-site, no hidden link, no short control", async () => {
    const { links } = await extract();
    expect(links.map((l) => path(l.url)).sort()).toEqual([
      "/2026/10/04/science/third-story-on-the-tiper.html",
      "/2026/10/04/us/lead-story-the-council-kifod-tonight.html",
      "/2026/10/04/world/second-story-about-the-harbour.html",
      "/opinion/an-lakub-on-quiet-zobanam",
    ]);
    expect(links.map((l) => l.n)).toEqual([1, 2, 3, 4]);
    expect(path(links[3]!.url)).toBe("/opinion/an-lakub-on-quiet-zobanam");
  }, 60_000);

  it("gives a story linked twice one number, its tracking stripped, and the first a reader meets names it", async () => {
    const { links, text } = await extract();
    const harbour = links.find((l) => path(l.url).includes("harbour"))!;
    expect(harbour.url).toBe(`${origin}/2026/10/04/world/second-story-about-the-harbour.html`);
    expect(harbour.text).toBe("Second story about the harbour reopening");
    expect(text.split(`⟦${harbour.n}⟧`).length - 1).toBe(2);
    const tiper = links.find((l) => path(l.url).includes("tiper"))!;
    expect(text.split(`⟦${tiper.n}⟧`).length - 1).toBe(2);
  }, 60_000);
});

describe("the text", () => {
  it("names a story linked by its kicker first and its headline after by the longer, the headline", async () => {
    await page.goto(`${origin}/kicker`);
    const out = (await page.evaluate(extractExpression({ domains: ["127.0.0.1"], landing: `${origin}/kicker` }))) as Extracted;
    expect(out.links.map((l) => l.text)).toEqual(["The city's new plant still sends sewage into the harbour after storms", "A weekend of open studios"]);
    // Both anchors still carry the number in the text, the kicker's words beside it.
    expect(out.text).toContain("⟦1⟧ FRESH WATER, FOUL SEWAGE");
  }, 60_000);

  it("is the page top to bottom, each story link marked, with nothing hidden in it", async () => {
    const { text, title } = await extract();
    expect(title).toBe("The Daily Example — News");
    expect(text).toContain("⟦1⟧ Lead story: the council kifod tonight");
    expect(text).toContain("The lead paragraph, first on screen.");
    expect(text).toContain("A teaser paragraph under the second story.");
    expect(text).not.toContain("A hidden story nobody sees");
    // Furniture is read as text, unmarked: the model sees the page as it is.
    expect(text).toContain("Politics section front");
    expect(text).not.toMatch(/⟦\d+⟧ Politics section front/);
  }, 60_000);

  it("leaves out a hyphenated terms page and a sponsored post, which look like stories", async () => {
    const { links, text } = await extract();
    expect(links.some((l) => /terms-and-conditions|sponsored-content/.test(l.url))).toBe(false);
    expect(text).toContain("Terms and conditions of use");
  }, 60_000);

  it("scrubs anyone's email address before the text is kept", async () => {
    const extracted = await extract();
    expect(extracted.text).toContain("bepod.person@example.test");
    const finished = finishCapture(extracted, [], 300_000);
    expect(finished.text).not.toContain("bepod.person@example.test");
    expect(finished.text).toContain("The bepod you invited ([email])");
  }, 60_000);

  it("carries the signed-in reader's name until it is redacted, and not after", async () => {
    const extracted = await extract();
    expect(extracted.text).toContain("Fom Medonedosa");
    const finished = finishCapture(extracted, ["Fom Medonedosa"], 300_000);
    expect(finished.text).not.toContain("Fom Medonedosa");
    expect(finished.text).toContain("Hi, [reader]");
    expect(JSON.stringify(finished.links)).not.toContain("Fom Medonedosa");
  }, 60_000);
});

it("sent nothing to any real site", () => {
  for (const url of leftTheMachine) expect(url.startsWith(origin), url).toBe(false);
});
