/**
 * M33 piece 2 end to end: a lease on a real Chrome, driven through the real
 * routes, on a fixture page shaped like a chat site.
 *
 * What it has to show: a lease reads the page as numbered controls, types and
 * clicks by those numbers, waits for the answer, takes a screenshot, uploads a
 * file only from its own directory, and refuses a never control, a never page
 * and another site — with the fixture server as the witness that a refused
 * page was never requested. And it lets go: finished, its tab is closed and its
 * restart-safety line ends.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { registerTaskRoutes } from "../src/api/tasks.ts";
import { TaskLeases } from "../src/tasks/leases.ts";
import { closeServer } from "../src/api/server.ts";
import { baseConfig, refuseIfQuiet, removeTestProfileDir, TEARDOWN_MS, TEST_HEADLESS, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const PROFILE = "e2etask";
const CDP_PORT = 7935;
const logger = pino({ level: "silent" });

const CHAT = `<!doctype html><title>Chat</title><body>
<h1>Chat</h1>
<textarea id="m" aria-label="Message"></textarea>
<button onclick="document.getElementById('out').textContent = 'You said: ' + document.getElementById('m').value">Send</button>
<button onclick="document.getElementById('out').textContent = 'shared!'">Share</button>
<a href="/next">Next</a>
<input type="file" aria-label="Attach">
<p id="out"></p>
<p id="files"></p>
<script>
  document.querySelector('input[type=file]').addEventListener('change', (e) => {
    document.getElementById('files').textContent = 'attached ' + e.target.files.length;
  });
</script></body>`;

const NEXT = `<!doctype html><title>Next</title><body><p>The next page.</p><a href="/account/billing">Plans</a></body>`;

let fixture: Server;
let origin: string;
let requested: string[];
let dir: string;
let registry: Registry;
let supervisor: ChromeSupervisor;
let leases: TaskLeases;
let app: FastifyInstance;

beforeAll(async () => {
  refuseIfQuiet();
  requested = [];
  fixture = createServer((request, response) => {
    const path = request.url ?? "/";
    if (!path.startsWith("/favicon")) requested.push(path);
    const body = path.startsWith("/chat") ? CHAT : path.startsWith("/next") ? NEXT : `<!doctype html><title>${path}</title><p>${path}</p>`;
    response.writeHead(200, { "content-type": "text/html" }).end(body);
  });
  await new Promise<void>((resolve) => fixture.listen(0, "127.0.0.1", resolve));
  origin = `http://page.localhost:${(fixture.address() as AddressInfo).port}`;

  dir = mkdtempSync(join(tmpdir(), "task-e2e-"));
  mkdirSync(join(dir, "policy"));
  mkdirSync(join(dir, "uploads"));
  writeFileSync(join(dir, "policy", `${PROFILE}.yaml`), "never:\n  controls: []\n");
  writeFileSync(join(dir, "uploads", "notes.txt"), "notes");

  const doc = baseConfig() as Record<string, any>;
  doc["defaults"].pacing.per_domain = { min_interval_ms: 0, max_per_hour: 1000, max_per_day: 1000 };
  doc["profiles"] = [
    // The config needs an anon profile; this one is never started, so its port is never bound.
    { id: "e2eanon", class: "anon", cdp_port: 7936 },
    { id: PROFILE, class: "subs", cdp_port: CDP_PORT, domains: ["page.localhost"] },
  ];
  const config = parseConfig(yaml(doc));
  registry = new Registry({
    config,
    store: new Store(":memory:"),
    version: "0.1.0",
    startedAt: new Date(Date.now() - 2 * 24 * 3600 * 1000),
    bindAddress: "127.0.0.1",
    port: 7965,
    quietFile: TEST_QUIET_FILE,
  });
  supervisor = new ChromeSupervisor({ profile: config.profiles[1]!, logger, windowIndex: 9, headless: TEST_HEADLESS });
  registry.attach(supervisor);
  await supervisor.start();

  leases = new TaskLeases(registry, {
    policyDir: join(dir, "policy"),
    tasksDir: join(dir, "tasks"),
    uploadsDir: join(dir, "uploads"),
    allowHosts: ["page.localhost"],
  });
  app = Fastify();
  registerTaskRoutes(app as never, leases);
  await app.ready();
}, 120_000);

afterAll(async () => {
  await app?.close();
  await supervisor?.stop().catch(() => undefined);
  await removeTestProfileDir(supervisor.userDataDir);
  await closeServer(fixture!);
  rmSync(dir, { recursive: true, force: true });
}, TEARDOWN_MS);

const post = async (url: string, payload: Record<string, unknown> = {}) => {
  const response = await app.inject({ method: "POST", url, payload });
  return { status: response.statusCode, body: response.json() as Record<string, any> };
};

/** The ref read_page gave a control, by role and name. */
const refOf = (text: string, role: string, name: string): number => {
  const match = new RegExp(`\\[(\\d+)\\] ${role} "${name}"`).exec(text);
  if (!match) throw new Error(`no ${role} "${name}" in:\n${text}`);
  return Number(match[1]);
};

describe("a lease, end to end", () => {
  let lease: string;

  it("leases the profile and opens the page", async () => {
    const leased = await post("/api/tasks/leases", { profile: PROFILE, url: `${origin}/chat` });
    expect(leased.status).toBe(201);
    lease = leased.body.lease.leaseId;
    expect(leased.body.lease.url).toBe(`${origin}/chat`);
    expect((await post("/api/tasks/leases", { profile: PROFILE })).status).toBe(409);
  }, 60_000);

  it("reads the page as numbered controls, types, clicks and sees the answer", async () => {
    const read = await post(`/api/tasks/leases/${lease}/read_page`);
    expect(read.body.ok).toBe(true);
    const text = String(read.body.text);
    const message = refOf(text, "textbox", "Message");
    const send = refOf(text, "button", "Send");

    expect((await post(`/api/tasks/leases/${lease}/type`, { ref: message, text: "hello e2e" })).body.ok).toBe(true);
    expect((await post(`/api/tasks/leases/${lease}/click`, { ref: send })).body.ok).toBe(true);
    const waited = await post(`/api/tasks/leases/${lease}/wait`, { text: "You said: hello e2e", ms: 10_000 });
    expect(waited.body).toMatchObject({ ok: true, title: "Chat" });
  }, 60_000);

  it("refuses a never control, and the page does not change", async () => {
    const read = await post(`/api/tasks/leases/${lease}/read_page`);
    const share = refOf(String(read.body.text), "button", "Share");
    const refused = await post(`/api/tasks/leases/${lease}/click`, { ref: share });
    expect(refused.body).toMatchObject({ ok: false, outcome: "refused", detail: expect.stringContaining('"share"') });
    expect((await post(`/api/tasks/leases/${lease}/wait`, { text: "shared!", ms: 1_000 })).body.ok).toBe(false);
  }, 60_000);

  it("refuses a never page and another site, and neither is ever requested", async () => {
    expect((await post(`/api/tasks/leases/${lease}/navigate`, { url: `${origin}/settings` })).body).toMatchObject({ outcome: "refused" });
    expect((await post(`/api/tasks/leases/${lease}/navigate`, { url: "https://example.com/" })).body).toMatchObject({
      outcome: "refused",
      detail: expect.stringContaining("not one of e2etask's domains"),
    });
    expect(requested).not.toContain("/settings");
  }, 60_000);

  it("follows an ordinary link, and refuses one whose target is a never page", async () => {
    const read = await post(`/api/tasks/leases/${lease}/read_page`);
    expect((await post(`/api/tasks/leases/${lease}/click`, { ref: refOf(String(read.body.text), "link", "Next") })).body.ok).toBe(true);
    expect((await post(`/api/tasks/leases/${lease}/wait`, { text: "The next page.", ms: 10_000 })).body.ok).toBe(true);
    const next = await post(`/api/tasks/leases/${lease}/read_page`);
    const plans = await post(`/api/tasks/leases/${lease}/click`, { ref: refOf(String(next.body.text), "link", "Plans") });
    expect(plans.body).toMatchObject({ outcome: "refused", detail: expect.stringContaining("/account/billing") });
    expect(requested).not.toContain("/account/billing");
  }, 60_000);

  it("takes a screenshot as a JPEG", async () => {
    const shot = await post(`/api/tasks/leases/${lease}/screenshot`);
    expect(shot.body.ok).toBe(true);
    expect(Buffer.from(String(shot.body.image), "base64").subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  }, 60_000);

  it("uploads a file from its own directory only", async () => {
    expect((await post(`/api/tasks/leases/${lease}/navigate`, { url: `${origin}/chat` })).body.ok).toBe(true);
    const read = await post(`/api/tasks/leases/${lease}/read_page`);
    const attach = refOf(String(read.body.text), "button", "Attach");
    expect((await post(`/api/tasks/leases/${lease}/upload`, { ref: attach, files: ["../policy/e2etask.yaml"] })).body.outcome).toBe("refused");
    expect((await post(`/api/tasks/leases/${lease}/upload`, { ref: attach, files: ["notes.txt"] })).body.ok).toBe(true);
    expect((await post(`/api/tasks/leases/${lease}/wait`, { text: "attached 1", ms: 10_000 })).body.ok).toBe(true);
  }, 60_000);

  it("holds a restart while in use, and lets go of its tab and its line when finished", async () => {
    expect(registry.restartSafety().busy.join(" ")).toContain(`live view on ${PROFILE}`);
    const listed = await app.inject({ method: "GET", url: "/api/tasks/leases" });
    expect(listed.json().leases.map((l: { leaseId: string }) => l.leaseId)).toEqual([lease]);

    const pagesBefore = supervisor.browser!.contexts()[0]!.pages().length;
    const finished = await app.inject({ method: "DELETE", url: `/api/tasks/leases/${lease}` });
    expect(finished.json()).toEqual({ released: true });
    expect(supervisor.browser!.contexts()[0]!.pages().length).toBe(pagesBefore - 1);
    expect((await app.inject({ method: "GET", url: "/api/tasks/leases" })).json().leases).toEqual([]);
    expect(registry.activity.lines(PROFILE).some((line) => line.label.startsWith("task lease"))).toBe(false);
    expect((await post(`/api/tasks/leases/${lease}/read_page`)).status).toBe(404);

    const actions = readFileSync(join(dir, "tasks", lease, "actions.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(actions[0].action).toBe("lease");
    expect(actions.at(-1).action).toBe("finish");
    expect(actions.filter((a) => a.outcome === "refused").length).toBeGreaterThanOrEqual(5);
    expect(JSON.stringify(actions)).not.toContain("hello e2e");
  }, 60_000);
});
