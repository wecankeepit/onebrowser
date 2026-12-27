/**
 * Card L3c: the seat-folder probe is a Mac's. On Linux a bridge-only `seats` block makes no folder probe and leaves no seat-folder attention row,
 * and on the mini the probe and its row are what they were.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { BRIDGE_STUB, buildScratchConfig } from "../src/config/scratch.ts";
import { Registry } from "../src/registry/index.ts";
import { Bridge } from "../src/seats/bridge/index.ts";
import { folderRefusedWords, scheduleFolderProbe } from "../src/seats/folder-probe.ts";
import { Store } from "../src/store/index.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const registryOf = () => new Registry({ config: parseConfig(configYaml()), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
const seatFolderRows = (registry: Registry) => registry.status().attention.filter((item) => item.id.startsWith("seat:folder:")).map((item) => item.id);
/** A `seats` block as a node writes it for its bridge alone. */
const BRIDGE_ONLY = { downloads_dir: undefined as string | undefined };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("scheduleFolderProbe (card L3c)", () => {
  it("on Linux with a bridge-only seats block: no probe is made, no row appears, and one info line says so", async () => {
    const registry = registryOf();
    const probe = vi.fn(async () => {
      throw new Error("the Mac-only helper must not be asked on Linux");
    });
    const skipped = vi.fn();
    const answered = vi.fn();
    const outcome = scheduleFolderProbe({ platform: "linux", seats: BRIDGE_ONLY, probe, folder: () => "/home/x/Downloads", note: (d) => registry.noteSeatFolder("read", d), answered, skipped });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(outcome).toBe("skipped");
    expect(probe).not.toHaveBeenCalled();
    expect(answered).not.toHaveBeenCalled();
    expect(skipped).toHaveBeenCalledTimes(1);
    expect(seatFolderRows(registry)).toEqual([]);
    expect(registry.status().events.filter((event) => event.type === "seat.folder_refused")).toEqual([]);
  });

  it("with no seats block it does nothing on any platform", async () => {
    const probe = vi.fn();
    for (const platform of ["linux", "darwin"] as const) {
      expect(scheduleFolderProbe({ platform, seats: null, probe, folder: () => "/x", note: () => undefined, answered: () => undefined, skipped: () => undefined })).toBe("none");
    }
    await vi.advanceTimersByTimeAsync(60_000);
    expect(probe).not.toHaveBeenCalled();
  });

  it("on a Mac, as before: asked ten seconds in, off the startup path; a definite refusal raises the row in the same words at once, an answer of ok clears it", async () => {
    const registry = registryOf();
    const answers = [{ read: "EPERM", trash: "ok" }, { read: "ok", trash: "ok" }];
    const probe = vi.fn(async () => answers.shift()!);
    const answered = vi.fn();
    const args = { platform: "darwin" as const, seats: { downloads_dir: "/Users/x/Downloads" }, probe, folder: (configured: string | undefined) => configured ?? "/Users/x/Downloads", note: (d: string | null) => registry.noteSeatFolder("read", d), answered, skipped: vi.fn() };
    expect(scheduleFolderProbe(args)).toBe("scheduled");
    await vi.advanceTimersByTimeAsync(9_999);
    expect(probe).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(probe).toHaveBeenCalledWith("/Users/x/Downloads");
    expect(answered).toHaveBeenCalledWith({ read: "EPERM", trash: "ok" });
    expect(seatFolderRows(registry)).toEqual(["seat:folder:read"]);
    expect(registry.status().attention.find((item) => item.id === "seat:folder:read")!.detail).toBe(folderRefusedWords("/Users/x/Downloads", "EPERM"));
    expect(folderRefusedWords("/d", "EACCES")).toContain("(EACCES)");
    expect(args.skipped).not.toHaveBeenCalled();
    scheduleFolderProbe(args);
    await vi.advanceTimersByTimeAsync(10_001);
    expect(seatFolderRows(registry)).toEqual([]);
  });
});

describe("a probe that was not answered is asked once more before it raises the row (card R1e)", () => {
  const make = (answers: { read: string; trash: string }[]) => {
    const registry = registryOf();
    const probe = vi.fn(async () => answers.shift()!);
    const answered = vi.fn();
    const args = { platform: "darwin" as const, seats: { downloads_dir: "/Users/x/Downloads" }, probe, folder: (configured: string | undefined) => configured ?? "/Users/x/Downloads", note: (d: string | null) => registry.noteSeatFolder("read", d), answered, skipped: vi.fn() };
    return { registry, probe, answered, args };
  };

  it("blocked, then ok 60 s later: no row at any time, and both answers are logged", async () => {
    const { registry, probe, answered, args } = make([{ read: "blocked", trash: "blocked" }, { read: "ok", trash: "EPERM" }]);
    scheduleFolderProbe(args);
    await vi.advanceTimersByTimeAsync(10_001);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(seatFolderRows(registry)).toEqual([]);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(seatFolderRows(registry)).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(answered.mock.calls.map((call) => call[0].read)).toEqual(["blocked", "ok"]);
    expect(seatFolderRows(registry)).toEqual([]);
    expect(registry.status().events.filter((event) => event.type === "seat.folder_refused")).toEqual([]);
  });

  it("blocked twice: the row is raised after the second, in the words for a prompt, and the probe is not asked a third time", async () => {
    const { registry, probe, args } = make([{ read: "blocked", trash: "blocked" }, { read: "blocked", trash: "blocked" }, { read: "ok", trash: "ok" }]);
    scheduleFolderProbe(args);
    await vi.advanceTimersByTimeAsync(10_001 + 60_001);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(seatFolderRows(registry)).toEqual(["seat:folder:read"]);
    expect(registry.status().attention.find((item) => item.id === "seat:folder:read")!.detail).toBe(folderRefusedWords("/Users/x/Downloads", "blocked"));
    await vi.advanceTimersByTimeAsync(600_000);
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it("a definite refusal (EPERM, EACCES) raises the row at once and is not asked again", async () => {
    for (const read of ["EPERM", "EACCES"]) {
      const { registry, probe, args } = make([{ read, trash: "ok" }, { read: "ok", trash: "ok" }]);
      scheduleFolderProbe(args);
      await vi.advanceTimersByTimeAsync(10_001);
      expect(seatFolderRows(registry)).toEqual(["seat:folder:read"]);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(probe).toHaveBeenCalledTimes(1);
    }
  });
});

describe("the bridge stub (card L3c)", () => {
  let dir: string;
  beforeEach(() => {
    vi.useRealTimers();
    dir = mkdtempSync(join(tmpdir(), "l3c-bridge-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("the scratch config with the stub parses, reads nothing on a schedule and takes nothing", () => {
    const parsed = parseConfig(JSON.stringify(buildScratchConfig({ port: 7711, cdpPort: 7710, headless: true, bridgeStub: true })));
    expect(parsed.seats?.scheduled_readings).toBe(false);
    expect(parsed.seats?.bridge).toMatchObject({ project_id: BRIDGE_STUB.project_id, take_requests: false });
    expect(parsed.node).toBe("scratch");
    expect(parsed.profiles.map((p) => p.id)).toEqual(["anon"]);
  });

  it("a bridge with the stub and no identity file starts without asking anything: no fetch, not paired", async () => {
    const parsed = parseConfig(JSON.stringify(buildScratchConfig({ port: 7711, cdpPort: 7710, headless: true, bridgeStub: true })));
    const fetched = vi.fn(async () => {
      throw new Error("the stub bridge must not reach out");
    });
    const bridge = new Bridge({ config: () => parsed.seats?.bridge ?? null, file: join(dir, "bridge-auth.json"), record: () => undefined, noteLost: () => undefined, fetch: fetched as never });
    const status = await bridge.start();
    expect(fetched).not.toHaveBeenCalled();
    expect(status.state).not.toBe("paired");
  });
});
