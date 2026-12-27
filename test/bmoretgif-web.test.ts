/**
 * Publish to the web (plan 5c7455f): the deploy runner (web.ts) against a stand-in for worker three's build and the
 * firebase CLI, never the real one; and POST/GET /api/bmoretgif/<friday>/web against a stand-in publish. The CLI's
 * answer is the shape `firebase deploy --json` prints; its login is never read here.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import { ConfigStore } from "../src/config/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { buildApp } from "../src/api/server.ts";
import { BmoretgifRunner } from "../src/bmoretgif/runner.ts";
import { issueHash } from "../src/bmoretgif/preview.ts";
import { deployArgs, deployPath, deployWeb, runFile, stageDeploy, WEB_OFF, webTarget, type Ran, type Runner } from "../src/bmoretgif/web.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const FRIDAY = "2026-11-06";
let dir: string;
let snapshot: string;
beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), "bmoretgif-web-"));
  dir = join(root, "bmoretgif");
  snapshot = join(root, "run-current");
  mkdirSync(join(dir, "site"), { recursive: true });
  mkdirSync(join(snapshot, "scripts"), { recursive: true });
  writeFileSync(
    join(snapshot, "firebase.json"),
    JSON.stringify({
      hosting: [
        { target: "app", public: "hosting/dist", predeploy: ["node build"] },
        { target: "tgif", public: "hosting/tgif-dist", cleanUrls: true, trailingSlash: false, headers: [{ source: "**", headers: [{ key: "Cache-Control", value: "no-cache" }] }] },
      ],
    }),
  );
  writeFileSync(join(snapshot, ".firebaserc"), JSON.stringify({ projects: { default: "onebrowser" }, targets: { onebrowser: { hosting: { tgif: ["bmoretgif"] } } } }));
});
afterEach(() => rmSync(join(dir, ".."), { recursive: true, force: true }));

/** `firebase deploy --json`'s answer on success, its release named as the CLI names it. */
const SUCCESS = JSON.stringify({ status: "success", result: { hosting: "sites/bmoretgif/versions/1a2b3c4d5e" } }, null, 2);

function standIn(answers: { build?: Partial<Ran>; deploy?: Partial<Ran> } = {}) {
  const calls: { bin: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number }[] = [];
  const run: Runner = async (bin, args, options) => {
    calls.push({ bin, args: [...args], ...options });
    const deploying = args[0] === "deploy";
    return { code: 0, stdout: deploying ? SUCCESS : "", stderr: "", timedOut: false, ...(deploying ? answers.deploy : answers.build) };
  };
  return { run, calls };
}

describe("the deploy", () => {
  it("stages the snapshot's tgif entry alone, its public the staging folder's, and writes nothing in the snapshot", () => {
    const before = readdirSync(snapshot).sort();
    const stage = stageDeploy({ dir, snapshot });
    expect(stage).toBe(join(dir, "web-deploy"));
    expect(JSON.parse(readFileSync(join(stage, "firebase.json"), "utf8"))).toEqual({
      hosting: [{ target: "tgif", public: "public", cleanUrls: true, trailingSlash: false, headers: [{ source: "**", headers: [{ key: "Cache-Control", value: "no-cache" }] }] }],
    });
    expect(readFileSync(join(stage, ".firebaserc"), "utf8")).toBe(readFileSync(join(snapshot, ".firebaserc"), "utf8"));
    expect(readdirSync(snapshot).sort()).toEqual(before);
    // Made anew each time.
    writeFileSync(join(stage, "left-over"), "x");
    stageDeploy({ dir, snapshot });
    expect(existsSync(join(stage, "left-over"))).toBe(false);
  });

  it("builds from the snapshot, then runs exactly the one deploy command in the staging folder, and keeps the release's version", async () => {
    const { run, calls } = standIn();
    expect(await deployWeb({ dir, snapshot, run, node: "/node", firebase: "/firebase" })).toEqual({ version: "1a2b3c4d5e" });
    expect(calls.map((call) => [call.bin, call.args, call.cwd])).toEqual([
      ["/node", [join(snapshot, "scripts", "build-tgif.mjs"), "--site-data", join(dir, "site"), "--out", join(dir, "web-deploy", "public")], snapshot],
      ["/firebase", ["deploy", "--only", "hosting:tgif", "--project", "onebrowser", "--non-interactive", "--json"], join(dir, "web-deploy")],
    ]);
    expect(calls[1]!.args).toEqual(deployArgs({ project: "onebrowser", site: null }));
    expect(calls[1]!.args).toEqual(["deploy", "--only", "hosting:tgif", "--project", "onebrowser", "--non-interactive", "--json"]);
    expect(calls[1]!.timeoutMs).toBe(5 * 60_000);
    // The CLI finds its own login: the owner's HOME and the short PATH, no token, nothing else of the daemon's.
    for (const call of calls) {
      expect(call.env["PATH"]).toBe(deployPath(process.platform, process.env["HOME"]!));
      expect(Object.keys(call.env).every((key) => ["PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "LANG"].includes(key))).toBe(true);
      expect(call.env).not.toHaveProperty("FIREBASE_TOKEN");
    }
  });

  it("publishes to the copy's own project and site where the settings name them, with no .firebaserc", async () => {
    rmSync(join(snapshot, ".firebaserc"));
    const own = { firebase_project: "my-project", firebase_site: "my-weekend" };
    const stage = stageDeploy({ dir, snapshot, site: own });
    const entry = (JSON.parse(readFileSync(join(stage, "firebase.json"), "utf8")) as { hosting: Record<string, unknown>[] }).hosting[0]!;
    expect([entry["site"], entry["target"], entry["public"], entry["cleanUrls"]]).toEqual(["my-weekend", undefined, "public", true]);
    expect(existsSync(join(stage, ".firebaserc"))).toBe(false);
    expect(deployArgs(webTarget(snapshot, own)!)).toEqual(["deploy", "--only", "hosting:my-weekend", "--project", "my-project", "--non-interactive", "--json"]);
  });

  it("is off, and says why, with neither the two settings nor a .firebaserc; nothing is built or run", async () => {
    rmSync(join(snapshot, ".firebaserc"));
    const ran: string[] = [];
    await expect(deployWeb({ dir, snapshot, run: async (bin) => (ran.push(bin), { code: 0, stdout: "", stderr: "", timedOut: false }) })).rejects.toThrow(WEB_OFF);
    expect(ran).toEqual([]);
  });

  it("says what failed, the release before staying live: the build, a CLI not logged in, a timeout, a refusal", async () => {
    const built = standIn({ build: { code: 1, stderr: "build-tgif: no index.json in the site data\n    at main" } });
    await expect(deployWeb({ dir, snapshot, run: built.run })).rejects.toThrow("the site's build failed (exit 1): build-tgif: no index.json in the site data");
    expect(built.calls).toHaveLength(1);
    const login = standIn({ deploy: { code: 1, stdout: JSON.stringify({ status: "error", error: { message: "Failed to authenticate, have you run firebase login?" } }) } });
    await expect(deployWeb({ dir, snapshot, run: login.run })).rejects.toThrow("the deploy: the firebase CLI is not logged in on this computer (run firebase login here)");
    const slow = standIn({ deploy: { code: null, stdout: "", timedOut: true } });
    await expect(deployWeb({ dir, snapshot, run: slow.run })).rejects.toThrow("the deploy did not finish in time");
    const refused = standIn({ deploy: { code: 1, stdout: JSON.stringify({ status: "error", error: { message: "HTTP Error: 403, The caller does not have permission" } }) } });
    await expect(deployWeb({ dir, snapshot, run: refused.run })).rejects.toThrow("the deploy failed (exit 1): HTTP Error: 403, The caller does not have permission");
    // Exit 0 without a success: a failure too.
    const odd = standIn({ deploy: { code: 0, stdout: "nothing to say" } });
    await expect(deployWeb({ dir, snapshot, run: odd.run })).rejects.toThrow(/^the deploy failed \(exit 0\): nothing to say$/);
    // No tgif entry: nothing is run.
    writeFileSync(join(snapshot, "firebase.json"), JSON.stringify({ hosting: { target: "app", public: "x" } }));
    const none = standIn();
    await expect(deployWeb({ dir, snapshot, run: none.run })).rejects.toThrow("the snapshot's firebase.json has no tgif hosting entry");
    expect(none.calls).toHaveLength(0);
  });
});

describe("the deploy and the real build script (the seam a8070de opened: no test spanned them)", () => {
  it("runs this checkout's scripts/build-tgif.mjs on the site data into the staging folder, the CLI alone a stand-in", async () => {
    // The data as site.ts writes it: the index, the feed, a published issue's own page, and pdfs.json (never served).
    const site = join(dir, "site");
    mkdirSync(join(site, FRIDAY, "pages"), { recursive: true });
    mkdirSync(join(site, "thumbs"), { recursive: true });
    writeFileSync(join(site, "index.json"), JSON.stringify({ version: 1, updated: "2026-11-06T22:00:00.000Z", latest: FRIDAY, issues: [{ friday: FRIDAY, page: `/${FRIDAY}` }] }));
    writeFileSync(join(site, "feed.xml"), "<feed/>");
    writeFileSync(join(site, "thumbs", "20261106.jpg"), "thumb");
    writeFileSync(join(site, FRIDAY, "issue.json"), JSON.stringify({ friday: FRIDAY, pages: [{ n: 1, src: "pages/page-001.jpg", card: null }] }));
    writeFileSync(join(site, FRIDAY, "pages", "page-001.jpg"), "page 1");
    writeFileSync(join(site, "pdfs.json"), "{}");
    const builds: Ran[] = [];
    const run: Runner = async (bin, args, options) => {
      if (args[0] === "deploy") return { code: 0, stdout: SUCCESS, stderr: "", timedOut: false };
      // The build is a script of this checkout, run for real; the test mark goes into its environment (the spawn guard refuses a script with an environment that has none), the rest is the deploy's own.
      const ran = await runFile(bin, args, { ...options, env: { ...options.env, ONEBROWSER_UNDER_TEST: "1" } });
      builds.push(ran);
      return ran;
    };
    // This checkout is the snapshot: its own firebase.json, .firebaserc, scripts/build-tgif.mjs and hosting/tgif.
    const checkout = resolve(".");
    expect(await deployWeb({ dir, snapshot: checkout, run })).toEqual({ version: "1a2b3c4d5e" });
    expect(builds.map((ran) => [ran.code, ran.timedOut, ran.stderr])).toEqual([[0, false, ""]]);
    const out = join(dir, "web-deploy", "public");
    for (const file of ["index.html", "tgif.js", "bmoretgif-filter.js", "index.json", "feed.xml", "thumbs/20261106.jpg", `${FRIDAY}/issue.json`, `${FRIDAY}/pages/page-001.jpg`]) {
      expect(existsSync(join(out, file)), file).toBe(true);
    }
    expect(readFileSync(join(out, FRIDAY, "pages", "page-001.jpg"), "utf8")).toBe("page 1");
    expect(existsSync(join(out, "pdfs.json"))).toBe(false);
    expect(JSON.parse(readFileSync(join(dir, "web-deploy", "firebase.json"), "utf8")).hosting[0]).toMatchObject({ target: "tgif", public: "public" });
  });
});

describe("the routes", () => {
  const TOKEN = "test-token-examplewwwwwwwwwwwwwwwww";
  const bearer = { authorization: `Bearer ${TOKEN}` };

  /** A weekend published to Drive: its issue, and its preview published and still of it. */
  function published() {
    const preview = join(dir, FRIDAY, "preview", "1");
    mkdirSync(preview, { recursive: true });
    writeFileSync(join(dir, FRIDAY, "issue.json"), JSON.stringify({ weekend: { fri: FRIDAY }, sources: [], happenings: [{ id: "a", dayLabel: "Fri 8p" }] }));
    writeFileSync(join(preview, "page-001.jpg"), "page 1");
    writeFileSync(
      join(preview, "meta.json"),
      JSON.stringify({ friday: FRIDAY, n: 1, at: "2026-11-06T20:00:00.000Z", docId: "d", issueHash: issueHash(dir, FRIDAY), pages: 1, images: 0, imagesDropped: 0, imageBytes: 0, cards: [], published: { at: "2026-11-06T21:00:00.000Z", docUrl: "https://docs.google.com/document/d/d/edit", pdfUrl: "https://drive.google.com/file/d/p/view" } }),
    );
  }

  async function serve(web?: { publish: (friday: string) => Promise<never | { version: string | null; pages: number; cards: number; cardPages: number; standing: number }> }) {
    const store = new Store(":memory:");
    const configFile = join(dir, "..", "profiles.yaml");
    writeFileSync(configFile, configYaml());
    const configStore = new ConfigStore(configFile);
    await configStore.load();
    const registry = new Registry({ config: configStore.current.config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const schedule = () => ({ enabled: false, hour: 4, timezone: "America/New_York" });
    const runner = new BmoretgifRunner({ registry, schedule, now: () => new Date("2026-11-06T12:00:00-05:00"), assemble: async () => ({ counts: {} }) });
    const app = buildApp({
      logger: pino({ level: "silent" }),
      configStore,
      registry,
      token: TOKEN,
      version: "0.1.0",
      build: "test",
      startedAt: new Date(),
      whois: async () => null,
      bmoretgif: { registry, runner, schedule, dir, ...(web ? { web: { ...web, origin: () => "https://tgif.example.org" } } : {}) },
    });
    await app.ready();
    return { app, store, runner };
  }

  it("publish a weekend published to Drive as a run, its end an event, and GET says where it is and which release", async () => {
    let release!: () => void;
    const asked: string[] = [];
    const { app, store, runner } = await serve({
      publish: async (friday) => {
        asked.push(friday);
        await new Promise<void>((done) => (release = done));
        return { version: "1a2b3c4d5e", pages: 149, cards: 144, cardPages: 144, standing: 38 };
      },
    });
    try {
      const get = async () => (await app.inject({ method: "GET", url: `/api/bmoretgif/${FRIDAY}/web`, headers: bearer })).json();
      expect(await get()).toEqual({ friday: FRIDAY, at: null, url: null, version: null, running: false, failed: null });
      // Not yet published to Drive: 409, saying what is missing.
      const early = await app.inject({ method: "POST", url: `/api/bmoretgif/${FRIDAY}/web`, headers: bearer });
      expect([early.statusCode, early.json()]).toEqual([409, { error: "not_ready", message: `the issue of ${FRIDAY} is not published to Drive` }]);
      published();
      const started = await app.inject({ method: "POST", url: `/api/bmoretgif/${FRIDAY}/web`, headers: bearer });
      expect([started.statusCode, started.json()]).toEqual([202, { started: true, friday: FRIDAY }]);
      await vi.waitFor(() => expect(asked).toEqual([FRIDAY]));
      expect(runner.status).toMatchObject({ running: true, why: "web", friday: FRIDAY });
      expect((await get()).running).toBe(true);
      // One at a time: a second, or a make, is refused while it runs.
      expect((await app.inject({ method: "POST", url: `/api/bmoretgif/${FRIDAY}/web`, headers: bearer })).statusCode).toBe(409);
      release();
      await vi.waitFor(() => expect(runner.status.running).toBe(false));
      expect(store.recentEvents(5).find((event) => event.type === "bmoretgif.web_published")!.msg).toBe(`${FRIDAY}: release 1a2b3c4d5e, 149 page(s), 144 card(s) (144 on their own page), 38 standing`);
      expect(await get()).toEqual({ friday: FRIDAY, at: expect.any(String), url: `https://tgif.example.org/${FRIDAY}`, version: "1a2b3c4d5e", running: false, failed: null });
      expect((await app.inject({ method: "POST", url: "/api/bmoretgif/2026-11-6/web", headers: bearer })).statusCode).toBe(400);
    } finally {
      await app.close();
      store.close();
    }
  });

  it("say a failure, the release before kept, and answer 503 when publishing to the web is not wired", async () => {
    published();
    const { app, store, runner } = await serve({ publish: async () => Promise.reject(new Error("the deploy: the firebase CLI is not logged in on this computer (run firebase login here)")) });
    try {
      expect((await app.inject({ method: "POST", url: `/api/bmoretgif/${FRIDAY}/web`, headers: bearer })).statusCode).toBe(202);
      await vi.waitFor(() => expect(runner.status.running).toBe(false));
      expect((await app.inject({ method: "GET", url: `/api/bmoretgif/${FRIDAY}/web`, headers: bearer })).json()).toEqual({
        friday: FRIDAY,
        at: null,
        url: null,
        version: null,
        running: false,
        failed: { at: expect.any(String), msg: "the deploy: the firebase CLI is not logged in on this computer (run firebase login here)" },
      });
    } finally {
      await app.close();
      store.close();
    }
    const bare = await serve();
    try {
      expect((await bare.app.inject({ method: "POST", url: `/api/bmoretgif/${FRIDAY}/web`, headers: bearer })).json()).toMatchObject({ error: "no_web" });
    } finally {
      await bare.app.close();
      bare.store.close();
    }
  });
});
