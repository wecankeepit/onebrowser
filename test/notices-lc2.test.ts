/** Card LC2: a wall's notice that could not be sent is kept, tried again at spaced times, and never counted as one the owner was told. */
import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseConfig } from "../src/config/load.ts";
import { NOTICE_WAITS_MS, NotifyError, NtfyNotifier, sendFailure, type Notification } from "../src/notify/index.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const MIN = 60_000;
const TOPIC = "https://ntfy.example/zebrafish-7731";
const down = () => Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });

function daemon(path = ":memory:") {
  const registry = new Registry({ config: parseConfig(yaml(baseConfig() as never)), store: new Store(path), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const line: { error: unknown; tries: number; sent: Notification[] } = { error: null, tries: 0, sent: [] };
  registry.setNotifier({
    name: "ntfy",
    async send(n) {
      line.tries += 1;
      if (line.error) throw line.error;
      line.sent.push(n);
    },
  });
  const wall = async (site: string, kind: "captcha" | "cf_challenge" = "captcha") => {
    const { id } = registry.raiseChallenge({ profile: "anon", kind, url: `https://www.${site}.example/verify`, reason: "a check", during: "session" });
    await new Promise((go) => setTimeout(go, 5));
    return id;
  };
  const events = (type: string) => registry.store.queryEvents({ type, limit: 100 });
  return { registry, line, wall, events };
}

describe("a notice that could not be sent", () => {
  it("is kept, and goes once when the line is back", async () => {
    const { registry, line, wall, events } = daemon();
    line.error = down();
    const id = await wall("one");
    expect(registry.store.deferredNotifications()).toMatchObject([{ challenge_id: id, unsent: true, tries: 1 }]);
    line.error = null;
    expect(await registry.flushDeferredNotifications(Date.now())).toEqual([]);
    expect(await registry.flushDeferredNotifications(Date.now() + 2 * MIN)).toEqual([id]);
    expect(await registry.flushDeferredNotifications(Date.now() + 90 * MIN)).toEqual([]);
    expect(line.sent).toHaveLength(1);
    expect(line.sent[0]!.url).toContain(id);
    expect(registry.store.deferredNotifications()).toEqual([]);
    expect(events("notify.sent")).toHaveLength(1);
    expect(events("notify.deferred_sent")[0]!.msg).toContain("after 1 failed send");
  });

  it("is tried at spaced times, not at every tick, and its failures are said once", async () => {
    const { registry, line, wall, events } = daemon();
    line.error = down();
    await wall("one");
    const from = Date.now();
    const at: number[] = [];
    for (let minute = 1; minute <= 240; minute += 1) {
      const before = line.tries;
      await registry.flushDeferredNotifications(from + minute * MIN + 1_000);
      if (line.tries > before) at.push(minute);
    }
    expect(at).toEqual([2, 7, 22, 52, 112, 172, 232]);
    expect(NOTICE_WAITS_MS.at(-1)).toBe(60 * MIN);
    expect(events("notify.failed")).toHaveLength(1);
  });

  it("survives a restart", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "ob-lc2-")), "store.sqlite");
    const before = daemon(path);
    before.line.error = down();
    const id = await before.wall("one");
    before.registry.store.close();
    const after = daemon(path);
    expect(await after.registry.flushDeferredNotifications(Date.now() + 2 * MIN)).toEqual([id]);
  });

  it("is dropped when the wall has closed or he has acknowledged it", async () => {
    const { registry, line, wall } = daemon();
    line.error = down();
    const closed = await wall("one");
    const seen = await wall("two");
    registry.resolveChallengeAs(closed, "human");
    registry.store.acknowledgeChallenge(seen);
    line.error = null;
    expect(await registry.flushDeferredNotifications(Date.now() + 2 * MIN)).toEqual([]);
    expect(line.sent).toEqual([]);
    expect(registry.store.deferredNotifications()).toEqual([]);
  });

  it("keeps no other wall of the profile quiet, and one notice then stands for both", async () => {
    const { registry, line, wall } = daemon();
    line.error = down();
    const first = await wall("one");
    await wall("two", "cf_challenge");
    expect(registry.store.deferredNotifications()).toHaveLength(2);
    line.error = null;
    expect(await registry.flushDeferredNotifications(Date.now() + 2 * MIN)).toEqual([first]);
    expect(line.sent).toHaveLength(1);
    expect(registry.store.deferredNotifications()).toEqual([]);
  });

  it("waits, uncounted, while quiet lasts or he is watching the profile", async () => {
    const { registry, line, wall } = daemon();
    line.error = down();
    const id = await wall("one");
    line.error = null;
    registry.store.setQuietUntil(new Date(Date.now() + 30 * MIN).toISOString());
    expect(await registry.flushDeferredNotifications(Date.now() + 2 * MIN)).toEqual([]);
    registry.store.setQuietUntil(null);
    registry.liveViewAttached("anon");
    expect(await registry.flushDeferredNotifications(Date.now() + 2 * MIN)).toEqual([]);
    registry.liveViewDetached("anon");
    expect(line.tries).toBe(1);
    expect(await registry.flushDeferredNotifications(Date.now() + 2 * MIN)).toEqual([id]);
  });
});

describe("a notice quiet held back", () => {
  it("is not lost when its own send fails: still one buzz for all of them, later", async () => {
    const { registry, line, wall } = daemon();
    registry.store.setQuietUntil(new Date(Date.now() + 30 * MIN).toISOString());
    const first = await wall("one");
    registry.store.deferNotification(await wall("two", "cf_challenge"));
    registry.store.setQuietUntil(null);
    line.error = down();
    const now = Date.now();
    expect(await registry.flushDeferredNotifications(now)).toEqual([]);
    expect(await registry.flushDeferredNotifications(now + MIN)).toEqual([]);
    expect(line.tries).toBe(1);
    expect(registry.store.deferredNotifications()).toHaveLength(2);
    line.error = null;
    expect(await registry.flushDeferredNotifications(now + 2 * MIN)).toEqual([first]);
    expect(line.sent).toHaveLength(1);
    expect(registry.store.deferredNotifications()).toEqual([]);
  });
});

describe("an abandoned wall", () => {
  const abandon = (registry: Registry, id: string) => registry.store.resolveChallenge(id, "abandoned", new Date());

  it("whose notice was never sent does not count as declined, and is not itself announced late", async () => {
    const { registry, line, wall } = daemon();
    line.error = down();
    const lost = await wall("one");
    abandon(registry, lost);
    line.error = null;
    expect(await registry.flushDeferredNotifications(Date.now() + 90 * MIN)).toEqual([]);
    expect(line.sent).toEqual([]);
    await wall("one");
    expect(line.sent).toHaveLength(1);
  });

  it("whose notice did go counts as declined, as before, also when it went late", async () => {
    const { registry, line, wall } = daemon();
    line.error = down();
    const told = await wall("one");
    line.error = null;
    await registry.flushDeferredNotifications(Date.now() + 2 * MIN);
    abandon(registry, told);
    await wall("one");
    expect(line.sent).toHaveLength(1);
  });
});

describe("what is written down", () => {
  it("never holds the address: an error that quotes it is said by its class and code", async () => {
    const { registry, line, wall, events } = daemon();
    line.error = Object.assign(new TypeError(`Failed to parse URL from ${TOPIC}`), { cause: { code: "ERR_INVALID_URL", input: TOPIC } });
    await wall("one");
    await registry.notify("anon", { title: "t", body: "b", url: "u" });
    const said = JSON.stringify([events("notify.failed"), registry.store.deferredNotifications()]);
    expect(events("notify.failed")).toHaveLength(2);
    expect(said).not.toContain("zebrafish");
    expect(said).toContain("TypeError (ERR_INVALID_URL)");
  });

  it("says ntfy's own refusal, and a real bad address without its text", async () => {
    expect(sendFailure(new NotifyError("ntfy returned 503"))).toBe("ntfy returned 503");
    expect(sendFailure(undefined)).toBe("Error");
    const error = await new NtfyNotifier(`zebra ${TOPIC}`).send({ title: "t", body: "b", url: "u" }).catch((e: unknown) => e);
    expect(String((error as Error).message)).toContain("zebrafish");
    expect(sendFailure(error)).not.toContain("zebrafish");
  });
});
