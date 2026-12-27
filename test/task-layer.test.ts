/**
 * M33 piece 2: the never list, the lease, the page outline and the MCP
 * protocol, without a browser. The routes and a real tab are in
 * task-layer.e2e.test.ts.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { HANDED_OFF_REASON, Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { BUILT_IN_NEVER, loadTaskPolicy, neverRefusal, policyFrom } from "../src/tasks/policy.ts";
import { LEASE_IDLE_MS, TaskLeases, type LeaseTab } from "../src/tasks/leases.ts";
import { outline, type RefInfo } from "../src/tasks/tab.ts";
import { contentFor, handle, requestFor, TOOLS } from "../src/mcp/server.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

describe("the never list", () => {
  const policy = policyFrom("chatgpt", {});

  it("refuses settings, billing, sharing, deletion, memory and sign-out by path, fragment included", () => {
    for (const url of [
      "https://chatgpt.com/#settings/Personalization",
      "https://chatgpt.com/account/billing",
      "https://chatgpt.com/share/abc",
      "https://claude.ai/settings/profile",
      "https://chatgpt.com/auth/logout",
    ]) {
      expect(neverRefusal(policy, { url }), url).toMatch(/^never: /);
    }
    expect(neverRefusal(policy, { url: "https://chatgpt.com/c/123" })).toBeNull();
    expect(neverRefusal(policy, { url: "https://chatgpt.com/" })).toBeNull();
  });

  it("refuses a control by its words, whole and in order, not by substrings", () => {
    expect(neverRefusal(policy, { control: "Share" })).toMatch(/"share"/);
    expect(neverRefusal(policy, { control: "Log out" })).toMatch(/"log out"/);
    expect(neverRefusal(policy, { control: "Manage memory…" })).toMatch(/memory/);
    expect(neverRefusal(policy, { control: "Delete chat" })).toMatch(/"delete"/);
    expect(neverRefusal(policy, { control: "Send prompt" })).toBeNull();
    expect(neverRefusal(policy, { control: "Shared links" })).toBeNull(); // "shared" is not the word "share"
  });

  it("adds a profile's own entries to the built-in list and cannot take any away", () => {
    const own = policyFrom("gemini", { never: { paths: ["*/gems*"], controls: ["Extensions"] } });
    expect(neverRefusal(own, { url: "https://gemini.google.com/gems/create" })).toMatch(/gems/);
    expect(neverRefusal(own, { control: "Extensions" })).toMatch(/extensions/i);
    for (const path of BUILT_IN_NEVER.paths) expect(own.never.paths).toContain(path);
  });

  it("keeps free and ask, unenforced, and refuses a malformed file", () => {
    const own = policyFrom("claude", { free: { controls: ["New chat"] }, ask: { controls: ["Upload"] } });
    expect(own.free.controls).toEqual(["New chat"]);
    expect(own.ask.controls).toEqual(["Upload"]);
    expect(() => policyFrom("claude", { never: { paths: "settings" } })).toThrow(/not valid/);
    expect(() => policyFrom("claude", { sometimes: {} })).toThrow(/not valid/);
  });

  it("is opt-in: no file, no policy", async () => {
    const dir = mkdtempSync(join(tmpdir(), "task-policy-"));
    try {
      expect(await loadTaskPolicy("chatgpt", dir)).toBeNull();
      writeFileSync(join(dir, "chatgpt.yaml"), "never:\n  controls: [Archive]\n");
      expect((await loadTaskPolicy("chatgpt", dir))!.never.controls).toContain("Archive");
      expect(await loadTaskPolicy("../etc/passwd", dir)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the page outline", () => {
  const nodes = [
    { nodeId: "1", role: { value: "RootWebArea" }, name: { value: "Chat" }, childIds: ["2", "5", "7"] },
    { nodeId: "2", role: { value: "heading" }, name: { value: "Welcome" }, childIds: ["3"], backendDOMNodeId: 20 },
    { nodeId: "3", role: { value: "StaticText" }, name: { value: "Welcome" } },
    { nodeId: "5", role: { value: "textbox" }, name: { value: "Message" }, value: { value: "hello" }, backendDOMNodeId: 50 },
    { nodeId: "7", role: { value: "generic" }, childIds: ["8", "9"] },
    { nodeId: "8", role: { value: "button" }, name: { value: "Send" }, childIds: ["10"], backendDOMNodeId: 80 },
    { nodeId: "9", ignored: true, role: { value: "link" }, name: { value: "Hidden" }, backendDOMNodeId: 90 },
    { nodeId: "10", role: { value: "StaticText" }, name: { value: "Send" } },
  ];

  it("numbers the controls and prints their names, once each", () => {
    const read = outline(nodes);
    expect(read.text).toBe(['heading "Welcome"', '[1] textbox "Message" = "hello"', '[2] button "Send"'].join("\n"));
    expect([...read.refs.entries()]).toEqual([
      [1, { backendNodeId: 50, role: "textbox", name: "Message" } satisfies RefInfo],
      [2, { backendNodeId: 80, role: "button", name: "Send" } satisfies RefInfo],
    ]);
  });

  it("says when the page was cut short", () => {
    expect(outline(nodes, 30).truncated).toBe(true);
  });
});

/** A tab that records what it was asked, on a page the test controls. */
function fakeTab(start = "about:blank") {
  const calls: string[] = [];
  let url = start;
  const tab: LeaseTab & { calls: string[]; land(to: string): void } = {
    targetId: "T1",
    calls,
    land: (to: string) => {
      url = to;
    },
    url: () => url,
    title: async () => "a page",
    screenshot: async () => Buffer.from("jpeg"),
    read: async () =>
      outline([
        { nodeId: "1", role: { value: "RootWebArea" }, childIds: ["2", "3", "4"] },
        { nodeId: "2", role: { value: "textbox" }, name: { value: "Message" }, backendDOMNodeId: 20 },
        { nodeId: "3", role: { value: "button" }, name: { value: "Send" }, backendDOMNodeId: 30 },
        { nodeId: "4", role: { value: "button" }, name: { value: "Share chat" }, backendDOMNodeId: 40 },
      ]),
    hrefOf: async () => null,
    controlAt: async () => ({ backendNodeId: 40, role: "button", name: "Share chat" }),
    centreOf: async (id: number) => ({ x: id, y: id }),
    clickAt: async (x: number) => void calls.push(`click ${x}`),
    focus: async (id: number) => void calls.push(`focus ${id}`),
    insertText: async (text: string) => void calls.push(`text ${text}`),
    key: async (name: string) => void calls.push(`key ${name}`),
    scroll: async (dy: number) => void calls.push(`scroll ${dy}`),
    navigate: async (to: string) => {
      calls.push(`navigate ${to}`);
      url = to;
    },
    back: async () => void calls.push("back"),
    setFiles: async (id: number, files: string[]) => void calls.push(`files ${id} ${files.length}`),
    waitForText: async () => true,
    close: async () => void calls.push("close"),
  };
  return tab;
}

describe("a lease", () => {
  let dir: string;
  let registry: Registry;
  let clock: number;
  let tab: ReturnType<typeof fakeTab>;
  let leases: TaskLeases;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "task-lease-"));
    mkdirSync(join(dir, "policy"));
    mkdirSync(join(dir, "uploads"));
    writeFileSync(join(dir, "policy", "chatgpt.yaml"), "never:\n  controls: [Archive]\n");
    writeFileSync(join(dir, "uploads", "brief.pdf"), "pdf");
    registry = new Registry({
      config: parseConfig(
        configYaml((doc: any) => {
          doc.defaults.pacing.per_domain.min_interval_ms = 0;
          doc.profiles.push({ id: "chatgpt", class: "subs", cdp_port: 7733, domains: ["chatgpt.com", "openai.com"] });
          doc.profiles.push({ id: "claude", class: "subs", cdp_port: 7735, domains: ["claude.ai"] });
        }),
      ),
      store: new Store(":memory:"),
      version: "0.1.0",
      startedAt: new Date(Date.now() - 2 * 24 * 3600 * 1000),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    clock = Date.now();
    tab = fakeTab();
    leases = new TaskLeases(registry, {
      policyDir: join(dir, "policy"),
      tasksDir: join(dir, "tasks"),
      uploadsDir: join(dir, "uploads"),
      now: () => clock,
      openTab: async () => tab,
    });
  });

  afterEach(async () => {
    await leases.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  const leaseChatgpt = async () => {
    const result = await leases.lease("chatgpt");
    if (!result.ok) throw new Error(result.detail);
    return result.lease.leaseId;
  };

  it("is refused for a profile without a task policy, or that is not subs", async () => {
    expect(await leases.lease("claude")).toMatchObject({ ok: false, status: 403, error: "no_task_policy" });
    expect(await leases.lease("anon")).toMatchObject({ ok: false, status: 403, error: "not_leasable" });
    expect(await leases.lease("nobody")).toMatchObject({ ok: false, status: 404 });
  });

  it("is refused while the profile is handed off, before any tab is opened", async () => {
    let opened = 0;
    const counting = new TaskLeases(registry, {
      policyDir: join(dir, "policy"),
      tasksDir: join(dir, "tasks"),
      uploadsDir: join(dir, "uploads"),
      now: () => clock,
      openTab: async () => {
        opened += 1;
        return tab;
      },
    });
    registry.setHandoff("chatgpt", { pid: 1, startedAt: "", url: "", quit: async () => "quit", running: () => true });
    expect(await counting.lease("chatgpt")).toMatchObject({
      ok: false,
      status: 409,
      error: "handoff_in_progress",
      detail: `chatgpt is ${HANDED_OFF_REASON}`,
    });
    expect(opened).toBe(0);
    registry.setHandoff("chatgpt", null);
    await counting.stop();
  });

  it("is one per profile", async () => {
    await leaseChatgpt();
    expect(await leases.lease("chatgpt")).toMatchObject({ ok: false, status: 409, error: "leased" });
  });

  it("navigates only to its own domains, and never to a never page", async () => {
    const id = await leaseChatgpt();
    expect(await leases.act(id, "navigate", { url: "https://chatgpt.com/c/1" })).toMatchObject({ ok: true });
    expect(await leases.act(id, "navigate", { url: "https://auth.openai.com/log-in" })).toMatchObject({ ok: true });
    expect(await leases.act(id, "navigate", { url: "https://claude.ai/" })).toMatchObject({
      outcome: "refused",
      detail: expect.stringContaining("not one of chatgpt's domains"),
    });
    expect(await leases.act(id, "navigate", { url: "https://chatgpt.com/#settings" })).toMatchObject({
      outcome: "refused",
      detail: expect.stringContaining("never"),
    });
    expect(await leases.act(id, "navigate", { url: "http://127.0.0.1:7700/api/status" })).toMatchObject({ outcome: "refused" });
  });

  it("clicks and types by ref, and refuses a never control by name, by ref or by point", async () => {
    const id = await leaseChatgpt();
    await leases.act(id, "read_page");
    expect(await leases.act(id, "type", { ref: 1, text: "hello there", submit: true })).toMatchObject({ ok: true });
    expect(await leases.act(id, "click", { ref: 2 })).toMatchObject({ ok: true });
    expect(await leases.act(id, "click", { ref: 3 })).toMatchObject({ outcome: "refused", detail: expect.stringContaining('"share"') });
    expect(await leases.act(id, "click", { x: 5, y: 5 })).toMatchObject({ outcome: "refused" });
    expect(await leases.act(id, "click", { ref: 9 })).toMatchObject({ outcome: "failed", detail: expect.stringContaining("read the page again") });
    expect(tab.calls).toEqual(["focus 20", "text hello there", "key Enter", "click 30"]);
  });

  it("walks back from a never page an action landed on by itself", async () => {
    const id = await leaseChatgpt();
    await leases.act(id, "read_page");
    tab.land("https://chatgpt.com/#settings/DataControls");
    expect(await leases.act(id, "key", { key: "Escape" })).toMatchObject({ outcome: "refused", detail: expect.stringContaining("taken back") });
    expect(tab.calls).toContain("back");
  });

  it("uploads only from its own directory", async () => {
    const id = await leaseChatgpt();
    await leases.act(id, "read_page");
    expect(await leases.act(id, "upload", { ref: 1, files: ["brief.pdf"] })).toMatchObject({ ok: true });
    for (const name of ["../policy/chatgpt.yaml", "/etc/passwd", "missing.pdf", ".hidden"]) {
      expect(await leases.act(id, "upload", { ref: 1, files: [name] }), name).toMatchObject({ outcome: "refused" });
    }
  });

  it("logs every action, typed text by its length, and a screenshot beside the log", async () => {
    const id = await leaseChatgpt();
    await leases.act(id, "read_page");
    await leases.act(id, "type", { ref: 1, text: "my secret plans" });
    await leases.act(id, "screenshot");
    await leases.act(id, "click", { ref: 3 });
    const lines = readFileSync(join(dir, "tasks", id, "actions.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.map((l) => l.action)).toEqual(["lease", "read_page", "type", "screenshot", "click"]);
    expect(lines[2].args).toEqual({ ref: 1, text_length: 15 });
    expect(JSON.stringify(lines)).not.toContain("my secret plans");
    expect(lines[3].screenshot).toMatch(/screenshot\.jpg$/);
    expect(readFileSync(join(dir, "tasks", id, lines[3].screenshot), "utf8")).toBe("jpeg");
    expect(lines[4].outcome).toBe("refused");
    expect(registry.store.recentEvents(20).map((e) => e.type)).toEqual(expect.arrayContaining(["task.leased", "task.refused"]));
  });

  it("holds a restart while used, is named under idle when not, and lets go of both when released", async () => {
    const id = await leaseChatgpt();
    expect(registry.restartSafety().busy.join(" ")).toContain("live view on chatgpt");
    const later = clock + 3 * 60_000;
    const idle = registry.restartSafety(undefined, later);
    expect(idle.safe).toBe(true);
    expect(idle.idle.join(" ")).toContain("task lease · chatgpt");
    await leases.release(id, "test");
    expect(registry.restartSafety(undefined, later).idle).toEqual([]);
    expect(tab.calls).toContain("close");
  });

  it("is released after ten idle minutes, and not before", async () => {
    const id = await leaseChatgpt();
    clock += LEASE_IDLE_MS - 1;
    expect(await leases.sweep()).toEqual([]);
    clock += 1;
    expect(await leases.sweep()).toEqual([id]);
    expect(await leases.act(id, "read_page")).toMatchObject({ ok: false, detail: expect.stringContaining("no lease") });
    expect(registry.store.recentEvents(20).some((e) => e.type === "task.released" && e.msg.includes("idle"))).toBe(true);
  });
});

describe("the MCP server", () => {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const call = async (method: string, path: string, body?: unknown) => {
    calls.push({ method, path, ...(body !== undefined ? { body } : {}) });
    if (path.endsWith("/screenshot")) return { status: 200, json: { ok: true, outcome: "ok", url: "https://chatgpt.com/", image: "AAAA" } };
    if (path.endsWith("/click")) return { status: 200, json: { ok: false, outcome: "refused", detail: 'never: the control "Share" matches "share"' } };
    if (method === "POST" && path === "/api/tasks/leases") return { status: 201, json: { lease: { leaseId: "L1" } } };
    return { status: 404, json: { error: "no_such_lease", detail: "gone" } };
  };

  it("answers when it is started through a link, as every installed copy is", () => {
    // `ping` only: that never asks the daemon.
    const dir = mkdtempSync(join(tmpdir(), "onebrowser-mcp-link-"));
    try {
      symlinkSync(resolve("."), join(dir, "current"));
      const done = spawnSync(process.execPath, [join(dir, "current/src/mcp/server.ts")], { input: '{"jsonrpc":"2.0","id":1,"method":"ping"}\n', encoding: "utf8", timeout: 20_000 });
      expect(JSON.parse(done.stdout)).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("introduces itself and lists its tools", async () => {
    const init = await handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }, call);
    expect(init).toMatchObject({ id: 1, result: { protocolVersion: "2025-06-18", serverInfo: { name: "onebrowser" }, capabilities: { tools: {} } } });
    const list = (await handle({ jsonrpc: "2.0", id: 2, method: "tools/list" }, call)) as { result: { tools: { name: string }[] } };
    expect(list.result.tools.map((t) => t.name)).toEqual(TOOLS.map((t) => t.name));
    expect(await handle({ jsonrpc: "2.0", method: "notifications/initialized" }, call)).toBeNull();
    expect(await handle({ jsonrpc: "2.0", id: 3, method: "resources/list" }, call)).toMatchObject({ error: { code: -32601 } });
  });

  it("turns a tool call into the lease route, without the lease in the body", () => {
    expect(requestFor("lease", { profile: "chatgpt" })).toEqual({ method: "POST", path: "/api/tasks/leases", body: { profile: "chatgpt" } });
    expect(requestFor("click", { lease: "L1", ref: 4 })).toEqual({ method: "POST", path: "/api/tasks/leases/L1/click", body: { ref: 4 } });
    expect(requestFor("finish", { lease: "L1" })).toEqual({ method: "DELETE", path: "/api/tasks/leases/L1" });
    expect(requestFor("click", { ref: 4 })).toBeNull();
    expect(requestFor("rm_rf", { lease: "L1" })).toBeNull();
  });

  it("answers with an image for a screenshot, and as an error for a refusal or a missing lease", async () => {
    const shot = (await handle({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "screenshot", arguments: { lease: "L1" } } }, call)) as {
      result: { content: Array<{ type: string }>; isError?: boolean };
    };
    expect(shot.result.content.map((c) => c.type)).toEqual(["text", "image"]);
    expect(shot.result.isError).toBeUndefined();
    expect(contentFor("click", 200, { ok: false, outcome: "refused", detail: "never" })).toMatchObject({ isError: true });
    expect(contentFor("read_page", 404, { error: "no_such_lease", detail: "gone" })).toMatchObject({
      isError: true,
      content: [{ text: "no_such_lease: gone" }],
    });
  });
});
