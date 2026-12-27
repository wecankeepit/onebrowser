/**
 * Card OL1 (23 December 2026): with the mini off, the owner's own pages are findable on the living machine. A node says its own address in its own
 * heartbeat copy; each node reads the others' and shows one line. The address is private: only the owner's own request gets it, and it is in no
 * line of words. Fixtures use example names only.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { registerNodesRoute } from "../src/api/nodes.ts";
import { readerRoute } from "../src/api/identity.ts";
import { DASHBOARD_BEAT_FIELD, dashboardField, NODE_ALIVE_MS, PEER_NODES_KEPT_MS, PeerNodes, sayableAddress } from "../src/holds/peer-nodes.ts";
import { lineWords, nodeWords, samePageThere, sinceWords } from "../src/ui/nodes-view.js";

const NOW = Date.parse("2026-12-23T20:00:00.000Z");
const ADDRESS = "https://linuxbox.example.test/ui/";
const iso = (ms: number) => new Date(ms).toISOString();

describe("what a node says of itself", () => {
  it("says a tailnet or public address, and nothing where it is loopback, not http(s), or not an address", () => {
    const shared = (dashboard_url: string) => dashboardField({ dashboard_url, share_dashboard_url: true });
    expect(shared(ADDRESS)).toEqual({ [DASHBOARD_BEAT_FIELD]: ADDRESS });
    expect(shared("http://100.64.0.9:7700/ui/")).toEqual({ dashboardUrl: "http://100.64.0.9:7700/ui/" });
    for (const own of ["http://127.0.0.1:7700/ui/", "http://127.1.2.3:7700/ui/", "http://localhost:7700/ui/", "http://onebrowser.localhost/ui/", "http://[::1]:7700/ui/", "http://0.0.0.0:7700/ui/", "ftp://x.example.test/", "javascript:alert(1)", "not a url", ""]) {
      expect(shared(own)).toEqual({});
    }
    expect(DASHBOARD_BEAT_FIELD).toBe("dashboardUrl");
  });

  it("says nothing of an address the config does not say may be shared: absent and false alike", () => {
    expect(dashboardField({ dashboard_url: ADDRESS })).toEqual({});
    expect(dashboardField({ dashboard_url: ADDRESS, share_dashboard_url: false })).toEqual({});
    expect(dashboardField({ dashboard_url: ADDRESS, share_dashboard_url: undefined })).toEqual({});
  });

  it("reads no address from a heartbeat unless it is one it could have said", () => {
    expect(sayableAddress(ADDRESS)).toBe(ADDRESS);
    for (const bad of [null, undefined, 3, {}, "javascript:alert(1)", "http://localhost/", `https://x.example.test/${"a".repeat(400)}`]) expect(sayableAddress(bad)).toBeNull();
    // As agreed with bloomwinnow: at most 200 characters, and nothing in it that could carry access.
    const upTo = (length: number) => `https://x.example.test/${"a".repeat(length - "https://x.example.test/".length)}`;
    expect(sayableAddress(upTo(200))).toBe(upTo(200));
    expect(sayableAddress(upTo(201))).toBeNull();
    for (const bad of ["https://me@x.example.test/ui/", "https://me:made-up@x.example.test/ui/", "https://x.example.test/ui/?token=made-up", "https://x.example.test/ui/#made-up"]) expect(sayableAddress(bad)).toBeNull();
  });
});

describe("the other nodes as read from their heartbeats", () => {
  const rig = (heartbeats: Record<string, Record<string, unknown> | null | Error>, peers = Object.keys(heartbeats)) => {
    const clock = { at: NOW };
    const reads: string[] = [];
    const list = new PeerNodes({
      peers: () => peers,
      heartbeat: async (node) => {
        reads.push(node);
        const got = heartbeats[node];
        if (got instanceof Error) throw got;
        return got ?? null;
      },
      now: () => clock.at,
    });
    return { list, clock, reads, heartbeats };
  };

  it("says alive under 90 s old, silent from 90 s, with the time it was last seen and the address it said", async () => {
    const r = rig({ alive: { lastSeen: iso(NOW - NODE_ALIVE_MS + 1), dashboardUrl: ADDRESS }, edge: { lastSeen: iso(NOW - NODE_ALIVE_MS), dashboardUrl: ADDRESS } });
    expect(await r.list.list()).toEqual([
      { node: "alive", alive: true, lastSeen: iso(NOW - NODE_ALIVE_MS + 1), url: ADDRESS },
      { node: "edge", alive: false, lastSeen: iso(NOW - NODE_ALIVE_MS), url: ADDRESS },
    ]);
  });

  it("says a node with no heartbeat or no time is not alive, an unreadable one not known, and takes no address that is not sayable", async () => {
    const r = rig({
      none: null,
      timeless: { dashboardUrl: ADDRESS },
      broken: new Error("boom"),
      odd: { lastSeen: iso(NOW - 1000), dashboardUrl: "javascript:alert(1)" },
      here: { lastSeen: iso(NOW - 1000), dashboardUrl: "http://127.0.0.1:7700/ui/" },
    });
    expect(await r.list.list()).toEqual([
      { node: "none", alive: false, lastSeen: null, url: null },
      { node: "timeless", alive: false, lastSeen: null, url: ADDRESS },
      { node: "broken", alive: null, lastSeen: null, url: null },
      { node: "odd", alive: true, lastSeen: iso(NOW - 1000), url: null },
      { node: "here", alive: true, lastSeen: iso(NOW - 1000), url: null },
    ]);
  });

  it("keeps what it read for 30 s, reads again after, and shares one read between asks that overlap", async () => {
    const r = rig({ other: { lastSeen: iso(NOW) } });
    await Promise.all([r.list.list(), r.list.list(), r.list.list()]);
    expect(r.reads).toEqual(["other"]);
    r.clock.at += PEER_NODES_KEPT_MS - 1;
    await r.list.list();
    expect(r.reads).toHaveLength(1);
    r.clock.at += 1;
    await r.list.list();
    expect(r.reads).toHaveLength(2);
  });

  it("reads no node when none is named", async () => {
    const r = rig({}, []);
    expect(await r.list.list()).toEqual([]);
  });
});

describe("GET /api/nodes", () => {
  it("says the node's own name and the others' state, with the address for the owner's request, and is never cached", async () => {
    const app = Fastify();
    const list = new PeerNodes({ peers: () => ["linuxbox"], heartbeat: async () => ({ lastSeen: iso(NOW - 10_000), dashboardUrl: ADDRESS }), now: () => NOW });
    registerNodesRoute(app, { peers: list, self: () => "mini" });
    const res = await app.inject({ method: "GET", url: "/api/nodes" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.json()).toEqual({ self: "mini", nodes: [{ node: "linuxbox", alive: true, since: iso(NOW - 10_000), url: ADDRESS }] });
    await app.close();
  });

  it("is not one of the readers' routes, so a reader's request is refused before it is answered", () => {
    expect(readerRoute("GET", "/api/nodes")).toBe(false);
    expect(readerRoute("GET", "/api/front")).toBe(true);
  });
});

describe("the line, in words", () => {
  const here = { pathname: "/ui/front.html", search: "?page=localnews" };
  const today = new Date("2026-12-23T21:00:00");

  it("says alive with a link to the same page there, and silent since when, with no address in any text", () => {
    const alive = nodeWords({ node: "linuxbox", alive: true, since: "2026-12-23T20:00:00Z", url: ADDRESS }, here, today);
    expect(alive).toEqual({ text: "linuxbox: alive", link: "open this page there", href: "https://linuxbox.example.test/ui/front.html?page=localnews" });
    const silent = nodeWords({ node: "mini", alive: false, since: new Date("2026-12-23T14:03:00").toISOString(), url: ADDRESS }, here, today);
    expect(silent).toEqual({ text: "mini: silent since 14:03", link: null, href: null });
    for (const part of [alive, silent]) expect(`${part.text} ${part.link ?? ""}`).not.toMatch(/example|http|:\/\//);
  });

  it("says another day's silence with the date, a node never seen, and one not known now; links nothing for them", () => {
    expect(nodeWords({ node: "mini", alive: false, since: new Date("2026-12-22T09:05:00").toISOString(), url: null }, here, today).text).toBe("mini: silent since 09:05 on 22 Dec");
    expect(nodeWords({ node: "mini", alive: false, since: null, url: null }, here, today)).toEqual({ text: "mini: not seen", link: null, href: null });
    expect(nodeWords({ node: "mini", alive: null, since: null, url: null }, here, today)).toEqual({ text: "mini: not known now", link: null, href: null });
    expect(nodeWords({ node: "mini", alive: true, since: null, url: null }, here, today)).toEqual({ text: "mini: alive", link: null, href: null });
  });

  it("links only an http(s) address, to that node's origin and this page's path; the path of the address is not kept", () => {
    expect(samePageThere("http://100.64.0.9:7700/ui/", { pathname: "/ui/", search: "" })).toBe("http://100.64.0.9:7700/ui/");
    expect(samePageThere("https://linuxbox.example.test/some/prefix/", here)).toBe("https://linuxbox.example.test/ui/front.html?page=localnews");
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "ftp://linuxbox.example.test/ui/", "not a url", null, 3]) expect(samePageThere(bad, here)).toBeNull();
    expect(sinceWords("nonsense", today)).toBe("");
  });

  it("is nothing where there is no other node", () => {
    expect(lineWords({ self: "mini", nodes: [] }, here, today)).toBeNull();
    expect(lineWords(null, here, today)).toBeNull();
    expect(lineWords({ nodes: [{ node: "linuxbox", alive: true, since: null, url: ADDRESS }] }, here, today)).toHaveLength(1);
  });
});

describe("the pages carry the line", () => {
  const ui = (name: string) => readFileSync(join(import.meta.dirname, "..", "src", "ui", name), "utf8");
  it("puts a hidden line and the script on the dashboard and the front page, which hides it for the hosted mirror", () => {
    for (const page of ["index.html", "front.html"]) {
      expect(ui(page)).toContain('id="nodes-line"');
      expect(ui(page)).toContain('src="./nodes-line.js"');
    }
    expect(ui("nodes-line.js")).toContain("frontPageBackend");
    expect(ui("nodes-line.js")).toContain("response.ok");
  });
});
