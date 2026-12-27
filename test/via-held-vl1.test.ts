/**
 * Card VL1 (24 December 2026): a story tapped on the machine that does not hold its site gets a page that says which machine reads it and links to
 * the same story there, with the status 503 it always had. Nothing is woken, opened or followed; the address is in the link and nowhere else.
 * Everything here is in memory: a stand-in supervisor, a stand-in hold and stand-in heartbeats; example addresses only.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { registerViaRoutes } from "../src/api/via.ts";
import { ConfigStore } from "../src/config/store.ts";
import type { PeerNode } from "../src/holds/peer-nodes.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { COOKIE_NAME, issueDevice } from "../src/via/devices.ts";
import { fetchVia } from "../src/via/fetch.ts";
import { heldBody, peerNamed, storyThere, waitWords } from "../src/via/held.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const STORY = "https://www.nytimes.com/2026/12/24/world/a-story.html?a=1&b=2";
const TOKEN = "made-up-xxxxn-for-a-test";
const THERE = "https://mini.example.test";
const mini = (more: Partial<PeerNode> = {}): PeerNode => ({ node: "mini", alive: true, lastSeen: "2026-12-24T15:00:00.000Z", url: `${THERE}/ui/`, ...more });

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** linuxbox with nytimes asleep; `holder` holds it (null: nobody known to; undefined: no hold in the way). */
async function rig(options: { holder?: string | null; peers?: PeerNode[] | (() => Promise<PeerNode[]>); reader?: string | null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "onebrowser-vl1-"));
  dirs.push(dir);
  const file = join(dir, "profiles.yaml");
  writeFileSync(file, configYaml((doc) => void (doc.node = "linuxbox")));
  const configStore = new ConfigStore(file);
  await configStore.load();
  const store = new Store(":memory:");
  const registry = new Registry({ config: configStore.current.config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const supervisor = {
    starts: 0,
    state: "stopped",
    profile: registry.profile("nytimes"),
    pid: null,
    memMb: null,
    browser: null,
    crashLooped: false,
    on() {},
    async stop() {},
    async start() {
      this.starts += 1;
      throw new Error("Chrome would not start");
    },
  };
  registry.attach(supervisor as unknown as Parameters<Registry["attach"]>[0]);
  registry.restAtBoot("nytimes", "verified");
  if (options.holder !== undefined) {
    const until = Date.now() + 90_000;
    registry.setHolds({
      governs: (id: string) => id === "nytimes",
      blockedUntil: () => until,
      livingHolderDocument: () => (options.holder === null ? null : { holder: options.holder, holdUntil: until }),
    } as unknown as Parameters<Registry["setHolds"]>[0]);
  }
  let asked = 0;
  const peers = options.peers ?? [mini()];
  const app = Fastify();
  registerViaRoutes(app, {
    registry,
    configStore,
    token: TOKEN,
    readerOf: async () => options.reader ?? null,
    peerNodes: {
      list: async () => {
        asked += 1;
        return typeof peers === "function" ? peers() : peers;
      },
    },
  });
  const cookie = `${COOKIE_NAME}=${issueDevice(store, TOKEN)}`;
  const tap = (path: string, headers: Record<string, string> = { cookie }) =>
    app.inject({ method: "GET", url: path, headers: { "sec-fetch-site": "same-origin", ...headers } });
  return { registry, store, supervisor, tap, asked: () => asked };
}
const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]!.replace(/&amp;/g, "&"));
const q = encodeURIComponent(STORY);

describe("a tap on the machine that does not hold the site", () => {
  it("answers 503 with a page naming the holder and one link to the same story there; nothing is woken", async () => {
    const r = await rig({ holder: "mini" });
    const answer = await r.tap(`/via/nytimes?url=${q}&view=reader`);
    expect(answer.statusCode).toBe(503);
    expect(answer.headers["content-type"]).toContain("text/html");
    expect(answer.headers["location"]).toBeUndefined();
    expect(answer.headers["refresh"]).toBeUndefined();
    expect(answer.headers["cache-control"]).toBe("no-store");
    expect(answer.headers["referrer-policy"]).toBe("no-referrer");
    expect(answer.body).not.toMatch(/http-equiv|<script/i);
    expect(answer.body).toContain("This story opens on mini");
    expect(answer.body).toContain("Nothing was opened on the site");
    const links = hrefs(answer.body);
    expect(links).toHaveLength(1);
    const link = new URL(links[0]!);
    expect(link.origin).toBe(THERE);
    expect(link.pathname).toBe("/via/nytimes");
    expect(link.searchParams.get("url")).toBe(STORY);
    expect(link.searchParams.get("view")).toBe("reader");
    expect([...link.searchParams.keys()]).toEqual(["url", "view"]);
    expect(r.supervisor.starts).toBe(0);
    expect(r.registry.isSleeping("nytimes")).toBe(true);
  });

  it("keeps the address out of the words and out of every event", async () => {
    const r = await rig({ holder: "mini" });
    const answer = await r.tap(`/via/nytimes?url=${q}`);
    expect(answer.body.replace(/href="[^"]*"/g, "")).not.toContain("mini.example.test");
    expect(JSON.stringify(r.store.recentEvents(200))).not.toContain("mini.example.test");
  });

  it("carries a bitsin tap over as one, and nothing else the request had", async () => {
    const r = await rig({ holder: "mini" });
    const answer = await r.tap(`/via?url=${q}&view=bitsin&confirmed=1&token=made-up`, { cookie: "" , authorization: `Bearer ${TOKEN}` });
    // The mode is off in this config, so it says so before the hold is asked.
    expect(answer.statusCode).toBe(404);
    expect(storyThere(mini(), undefined, STORY, "bitsin")).toBe(`${THERE}/via?${new URLSearchParams({ url: STORY, view: "bitsin" })}`);
    expect(storyThere(mini(), undefined, STORY, "made-up")).toBe(`${THERE}/via?${new URLSearchParams({ url: STORY })}`);
  });

  it("gives no link where the holder is silent, unknown, or says no address, and says which in words", async () => {
    for (const [peers, words] of [
      [[mini({ alive: false })], "has not been heard from"],
      [[mini({ alive: null, url: null })], "could not be read just now"],
      [[mini({ url: null })], "does not tell the other machines its address"],
      [[mini({ node: "another" })], "could not be read just now"],
      [async () => Promise.reject(new Error("no Firestore")), "could not be read just now"],
    ] as const) {
      const r = await rig({ holder: "mini", peers: typeof peers === "function" ? peers : [...peers] });
      const answer = await r.tap(`/via/nytimes?url=${q}`);
      expect(answer.statusCode, words).toBe(503);
      expect(answer.body, words).toContain(words);
      expect(hrefs(answer.body), words).toEqual([]);
    }
  });

  it("gives no link, and asks nobody's address, for a request this machine does not recognise", async () => {
    const r = await rig({ holder: "mini" });
    const answer = await r.tap(`/via/nytimes?url=${q}`, {});
    expect(answer.statusCode).toBe(503);
    expect(hrefs(answer.body)).toEqual([]);
    expect(answer.body).not.toContain("mini.example.test");
    expect(r.asked()).toBe(0);
  });

  it("gives it to a login on readers: and to the token in its header", async () => {
    const reader = await rig({ holder: "mini", reader: "someone@example.test" });
    expect(hrefs((await reader.tap(`/via/nytimes?url=${q}`, {})).body)).toHaveLength(1);
    const token = await rig({ holder: "mini" });
    expect(hrefs((await token.tap(`/via/nytimes?url=${q}`, { authorization: `Bearer ${TOKEN}` })).body)).toHaveLength(1);
  });

  it("says to try again where no other machine is known to hold it", async () => {
    const r = await rig({ holder: null });
    const answer = await r.tap(`/via/nytimes?url=${q}`);
    expect(answer.statusCode).toBe(503);
    expect(answer.body).toContain("Not ready on linuxbox yet");
    expect(answer.body).toContain("in about 2 minutes");
    expect(r.asked()).toBe(0);
  });

  it("changes nothing where no hold stands in the way: the profile is woken as before", async () => {
    const r = await rig();
    const answer = await r.tap(`/via/nytimes?url=${q}`);
    expect(answer.statusCode).toBe(503);
    expect(answer.body).toContain("Not fetched");
    expect(r.supervisor.starts).toBe(1);
  });
});

describe("the refusal under it", () => {
  it("is `unavailable` 503 with words a person can read, for split DNS too", async () => {
    const r = await rig({ holder: "mini" });
    const outcome = await fetchVia(r.registry, r.registry.profile("nytimes")!, STORY, { mode: "split" });
    expect(outcome).toMatchObject({ kind: "unavailable", status: 503, reason: "mini is the machine that reads this site now, so it was not opened here", held: { holder: "mini" } });
    expect(r.supervisor.starts).toBe(0);
  });
});

describe("the parts", () => {
  it("links only to an address that may be shown, and only while its machine is alive", () => {
    expect(storyThere(null, "nytimes", STORY, undefined)).toBeNull();
    for (const url of ["http://127.0.0.1:7700/ui/", "javascript:alert(1)", "https://me:made-up@mini.example.test/", null]) expect(storyThere(mini({ url }), "nytimes", STORY, undefined)).toBeNull();
    for (const alive of [false, null]) expect(storyThere(mini({ alive }), "nytimes", STORY, undefined)).toBeNull();
  });

  it("does not wait long for the heartbeats", async () => {
    expect(await peerNamed({ list: () => new Promise(() => undefined) }, "mini", 5)).toBeNull();
    expect(await peerNamed(undefined, "mini")).toBeNull();
  });

  it("escapes what it is given", () => {
    const body = heldBody({ host: "<b>", self: "<i>", holder: "<u>", alive: true, href: 'https://x.example.test/?a="><script>', until: 0, now: 0 });
    expect(body).not.toMatch(/<b>|<i>|<u>|<script>/);
  });

  it("rounds the wait up to whole minutes", () => {
    expect([waitWords(-5), waitWords(30_000), waitWords(60_001)]).toEqual(["a minute", "a minute", "2 minutes"]);
  });
});
