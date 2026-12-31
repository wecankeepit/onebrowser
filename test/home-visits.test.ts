/**
 * The server's half of the visit recorder on the explaining page (home-functions/): what its one function keeps, and who may read it.
 * The page's half is in test/hosting-app.test.ts. No real Firebase, no process started.
 *
 * The last block is skipped unless a Firestore emulator is named, as test/home-rules.test.ts is:
 *
 *   firebase emulators:exec --only firestore --project demo-onebrowser-visits "npx vitest run test/home-visits.test.ts"
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as front from "../hosting-app/front-views.js";
import { decodeFields, encodeFields } from "../src/seats/bridge/firestore.ts";
import { token } from "./home-kit.ts";

const require = createRequire(import.meta.url);
const ROOT = join(import.meta.dirname, "..");
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");
const visits = require("../home-functions/wikiware/visits.js");
const { take, MOST_BYTES, MOST_PARTS, ROBOT } = require("../home-functions/take.js");
const { LABELS, allows, names } = require("../home-functions/labels.js");

const AGENT = "Mozilla/5.0 (Macintosh) Safari/605.1.15";

/** One row of a sketch, as visit.js makes them: [x, y, w, h, kind, up, name, color, background, size, lines, letters, roundness, words, ref]. */
const row = (name: string, words: string, ref = "") => [10, 10, 100, 20, "text", -1, name, "000000", "", 16, 1, words.length, 0, words, ref];
const part = (rows: unknown[][], over: Record<string, unknown> = {}) => ({
  id: "0123456789abcdef0123",
  first: true,
  seconds: 3,
  depth: 1,
  clicks: 1,
  undo: 0,
  reset: 0,
  view: { w: 1200, h: 800, dpr: 2, touch: false, dark: false, from: "intranet.somebodys-firm.com" },
  steps: [[5, "click", "page", 20, 30, "a.choice", "elsewhere.example/some/page"], [9, "click", "page", 20, 30, "div#account-jo.private-thing"], [11, "scroll", "page", 40]],
  sketches: [{ where: "page", t: 100, w: 1200, h: 800, y: 0, wide: 1200, tall: 900, back: "ffffff", rows }],
  ...over,
});

/** A database that only notes what is written to it, and keeps the days' counts, which the notes leave out. */
function fake(fail = false, counts = new Map<string, number>()) {
  const written: [string, any][] = [];
  const db = () => ({
    collection: (name: string) => ({ doc: (id?: string) => `${name}/${id ?? "new"}` }),
    runTransaction: async (run: (t: unknown) => Promise<boolean>) =>
      run({ get: async (at: string) => ({ data: () => ({ parts: counts.get(at) }) }), set: (at: string, data: { parts: number }) => void counts.set(at, data.parts) }),
    batch: () => ({
      set: (at: string, data: unknown) => void written.push([at, data]),
      commit: async () => {
        if (fail) throw Object.assign(new Error("no"), { code: 14 });
      },
    }),
  });
  const values = { FieldValue: { increment: (n: number) => n }, Timestamp: { fromMillis: (ms: number) => ms } };
  return { written, db, values };
}

async function post(visit: unknown, { headers = {}, method = "POST", bytes, store = fake() }: { headers?: Record<string, string>; method?: string; bytes?: number | null; store?: ReturnType<typeof fake> } = {}) {
  const body = { visit };
  let status = 0;
  const response = { status: (s: number) => ((status = s), response), end: () => {} };
  const request = { method, body, rawBody: bytes === null ? undefined : Buffer.alloc(bytes ?? JSON.stringify(body).length), headers: { "content-type": "application/json", "user-agent": AGENT, ...headers } };
  await take(request, response, { visits, db: store.db, values: store.values });
  const kept = store.written.find(([at]) => at.startsWith("wikiwareVisits/"))?.[1];
  return { status, written: store.written, kept: kept ? JSON.parse(kept.part) : null, doc: kept };
}

describe("what the function keeps", () => {
  it("drops every word that isn't one of our own labels, its length, every other name, and where the visitor came from", async () => {
    const theirs = "my own question about a diagnosis";
    const { status, kept } = await post(
      part([
        row("h1", "onebrowser"),
        row("p.small", theirs, "row-17"),
        row("span.injected", "Translated by an add-on"),
        row("div#account-jo", "Get onebrowser for Mac"),
      ]),
    );
    expect(status).toBe(204);
    const rows = kept.sketches[0].rows;
    expect(rows.map((r: any[]) => [r[6], r[11], r[13], r[14]])).toEqual([
      ["h1", 10, "onebrowser", ""],
      ["p.small", 0, "", ""],
      ["", 0, "", ""],
      ["", 22, "Get onebrowser for Mac", ""],
    ]);
    expect(kept.steps.map((s: any[]) => s[5])).toEqual(["a.choice", "", undefined]);
    expect(kept.steps.map((s: any[]) => s.length), "nothing after a click's name: where its link led").toEqual([6, 6, 4]);
    expect(kept.view.from).toBe("");
    for (const secret of ["elsewhere.example", "some/page", theirs, "diagnosis", "Translated", "account-jo", "private-thing", "injected", "row-17", "somebodys-firm"]) expect(JSON.stringify(kept), secret).not.toContain(secret);
  });

  it("keeps the two halves of a label that the page wrapped in the middle of a line, and nothing that is only inside one", () => {
    expect(allows("Get onebrowser")).toBe("Get onebrowser");
    expect(allows("for Mac")).toBe("for Mac");
    for (const not of ["onebrowser for", "Get oneb", "rowser for Mac", "for Mac and me", " ", ""]) expect(allows(not), not).toBe("");
    expect(names("a.choice")).toBe("a.choice");
    for (const not of ["a.choice.jo", "custom-element", "a#jo", "input"]) expect(names(not), not).toBe("");
  });

  it("is written for 90 days, with the day's sums beside it", async () => {
    const { written, doc } = await post(part([row("h1", "onebrowser")]));
    expect(written.map(([at]) => at.split("/")[0])).toEqual(["wikiwareDays", "wikiwareVisits"]);
    expect(doc.expireAt - doc.at).toBe(90 * 86_400_000);
    const policy = JSON.parse(read("firestore.home.indexes.json")).fieldOverrides;
    expect(policy).toEqual([{ collectionGroup: "wikiwareVisits", fieldPath: "expireAt", ttl: true, indexes: [] }]);
    expect(JSON.parse(read("firebase.visits.json")).firestore).toMatchObject({ rules: "firestore.home.rules", indexes: "firestore.home.indexes.json" });
  });

  it("takes only a POST of JSON, of a limited size, from a browser that doesn't ask not to be tracked", async () => {
    const good = part([row("h1", "onebrowser")]);
    const answers = async (options: Parameters<typeof post>[1], visit: unknown = good) => {
      const got = await post(visit, options);
      return [got.status, got.written.length];
    };
    expect(await answers({})).toEqual([204, 2]);
    expect(await answers({ method: "GET" })).toEqual([405, 0]);
    expect(await answers({ headers: { "content-type": "text/plain" } })).toEqual([415, 0]);
    expect(await answers({ bytes: MOST_BYTES + 1 })).toEqual([413, 0]);
    expect(await answers({ bytes: null })).toEqual([413, 0]);
    expect(await answers({ headers: { dnt: "1" } })).toEqual([204, 0]);
    expect(await answers({ headers: { "sec-gpc": "1" } })).toEqual([204, 0]);
    expect(await answers({ headers: { "user-agent": "curl/8.6" } })).toEqual([204, 0]);
    expect(await answers({ headers: { "user-agent": "" } })).toEqual([204, 0]);
    expect(await answers({}, { id: "not an id" })).toEqual([204, 0]);
    expect(await answers({}, "text")).toEqual([204, 0]);
    // What can't be turned into text is refused before anything tries: the throw would end the process.
    const bad = { toString: 1, valueOf: 1 };
    for (const visit of [{ ...good, id: bad }, { ...good, id: [good.id] }, part([[10, 10, 100, 20, "text", -1, bad, "000000", "", 16, 1, 1, 0, "x", ""]]), part([], { steps: [[1, "click", "page", 1, 1, bad]] }), part([], { steps: [[1, "click", "page", 1, 1, "a.choice", bad]] }), part([], { sketches: [{ where: "page", back: bad, t: 1, w: 1, h: 1, y: 0, wide: 1, tall: 1, rows: [] }] })])
      expect(await answers({}, visit), JSON.stringify(visit).slice(0, 60)).toEqual([204, 0]);
    expect((await post(good, { store: fake(true) })).status).toBe(500);
  });

  it("drops a robot's visit before it is counted", async () => {
    const counts = new Map<string, number>();
    const got = await post(part([row("h1", "onebrowser")]), { store: fake(false, counts), headers: { "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1)" } });
    expect([got.status, got.written.length, counts.size]).toEqual([204, 0, 0]);
    // The same pattern as the shared file's own.
    expect(read("home-functions/wikiware/visits.js")).toContain(`const ROBOT = ${ROBOT};`);
  });

  it("takes only so many parts a day, however often the server starts again", async () => {
    const counts = new Map<string, number>();
    const one = part([], { sketches: [], steps: [] });
    const day = new Date().toISOString().slice(0, 10);
    counts.set(`wikiwareDays/${day}`, MOST_PARTS - 1);
    expect((await post(one, { store: fake(false, counts) })).written).toHaveLength(2);
    // A server started afresh remembers nothing and reads the count: the day is still full.
    delete require.cache[require.resolve("../home-functions/take.js")];
    const again = require("../home-functions/take.js");
    const store = fake(false, counts);
    let status = 0;
    const response = { status: (s: number) => ((status = s), response), end: () => {} };
    const request = { method: "POST", body: { visit: one }, rawBody: Buffer.alloc(100), headers: { "content-type": "application/json", "user-agent": AGENT } };
    await again.take(request, response, { visits, db: store.db, values: store.values });
    expect([status, store.written.length]).toEqual([204, 0]);
    expect(counts.get(`wikiwareDays/${day}`)).toBe(MOST_PARTS);
  });
});

describe("our labels and the shared files", () => {
  it("lists exactly the words, elements and classes the explaining page can show", () => {
    const words = new Set<string>();
    const tags = new Set(["body", "main"]);
    const classes = new Set<string>();
    const walk = (node: any) => {
      tags.add(node.tag);
      for (const c of String(node.attrs.class ?? "").split(" ").filter(Boolean)) classes.add(c);
      for (const child of node.children) typeof child === "string" ? words.add(child) : walk(child);
    };
    for (const page of ["home", "tailscale"])
      for (const system of ["mac", "windows", "linux", "phone", "unknown"])
        for (const recording of [undefined, "on", "off", "asked"])
          for (const [source, packages] of [["https://example.org/s", { mac: "https://example.org/get" }], ["", {}]] as const)
            walk(front.view({ system, app: "https://app.example.org/", source, packages, recording }, { page }).tree);
    expect(LABELS.words).toEqual([...words].sort());
    expect(LABELS.tags).toEqual([...tags].sort());
    expect(LABELS.classes).toEqual([...classes].sort());
  });

  it("has the shared recorder's files as they are shared, not edited here", () => {
    const marks: Record<string, string> = JSON.parse(read("home-functions/wikiware/shared.json")).files;
    expect(Object.keys(marks).sort()).toEqual(["../../hosting-app/visit.js", "shared.test.js", "visits.js"]);
    for (const [file, mark] of Object.entries(marks)) expect(createHash("sha256").update(read(join("home-functions/wikiware", file))).digest("hex").slice(0, 16), file).toBe(mark);
  });
});

const HOST = process.env["FIRESTORE_EMULATOR_HOST"];
const PROJECT = "demo-onebrowser-visits";
const DOCS = `projects/${PROJECT}/databases/(default)/documents`;

describe.skipIf(!HOST)("in a real Firestore (the emulator)", () => {
  const call = async (bearer: string | null, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
    const response = await fetch(`http://${HOST}/v1/${path}`, {
      method,
      headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: await response.json().catch(() => null) };
  };

  it("is written by the function's own client, and no browser reads, lists, writes or deletes it", async () => {
    await fetch(`http://${HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: "DELETE" });
    const loaded = await fetch(`http://${HOST}/emulator/v1/projects/${PROJECT}:securityRules`, { method: "PUT", body: JSON.stringify({ rules: { files: [{ name: "firestore.rules", content: read("firestore.home.rules") }] } }) });
    expect(loaded.status).toBe(200);

    const { initializeApp, deleteApp } = await import("firebase-admin/app");
    const { getFirestore, FieldValue, Timestamp } = await import("firebase-admin/firestore");
    const app = initializeApp({ projectId: PROJECT }, "visits-test");
    try {
      let status = 0;
      const response = { status: (s: number) => ((status = s), response), end: () => {} };
      // The day's limit is module state, and the test above has used it up: a fresh copy of the shared file, as a fresh server has.
      delete require.cache[require.resolve("../home-functions/wikiware/visits.js")];
      const fresh = require("../home-functions/wikiware/visits.js");
      const request = { method: "POST", body: { visit: part([row("h1", "onebrowser"), row("p", "their words")]) }, rawBody: Buffer.alloc(900), headers: { "content-type": "application/json", "user-agent": AGENT } };
      await take(request, response, { visits: fresh, db: () => getFirestore(app), values: { FieldValue, Timestamp } });
      expect(status).toBe(204);

      const listed = await call("owner", "GET", `${DOCS}/wikiwareVisits`);
      expect(listed.body.documents).toHaveLength(1);
      const stored = decodeFields(listed.body.documents[0].fields) as Record<string, any>;
      expect(JSON.parse(stored["part"]).sketches[0].rows.map((r: any[]) => r[13])).toEqual(["onebrowser", ""]);
      const name: string = listed.body.documents[0].name;
      const days = await call("owner", "GET", `${DOCS}/wikiwareDays`);
      expect(days.body.documents).toHaveLength(1);
      const day: string = days.body.documents[0].name;

      const browsers = [null, token("somebody", "google.com", { email: "somebody@example.com" }), token("a-computer", "anonymous")];
      for (const who of browsers)
        for (const at of [name, day]) {
          const collection = at.slice(0, at.lastIndexOf("/"));
          const tries = [
            await call(who, "GET", at),
            await call(who, "GET", collection),
            await call(who, "DELETE", at),
            await call(who, "PATCH", at, { fields: encodeFields({ part: "x" }) }),
            await call(who, "POST", collection, { fields: encodeFields({ part: "x" }) }),
          ];
          expect(tries.map((t) => t.status), at).toEqual([403, 403, 403, 403, 403]);
        }
    } finally {
      await deleteApp(app);
    }
  });
});
