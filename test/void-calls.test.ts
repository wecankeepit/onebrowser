/** Calls nobody waits for, fed from outside: none may end the process. Vitest fails this file on an unhandled rejection. */
import { describe, expect, it } from "vitest";
import { pino } from "pino";
import { LiveView, type LiveSocket } from "../src/api/live-view.ts";
import type { CdpClient, CdpEvent } from "../src/chrome/cdp-client.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { parseConfig } from "../src/config/load.ts";
import { baseConfig, yaml, TEST_QUIET_FILE } from "./helpers.ts";

const settle = () => new Promise((r) => setTimeout(r, 50));

async function view() {
  const store = new Store(":memory:");
  const registry = new Registry({ config: parseConfig(yaml(baseConfig())), store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  let gone = false;
  let heard: (event: CdpEvent) => void = () => {};
  const cdp = {
    async send(method: string) {
      if (gone) throw new Error("the CDP connection closed");
      if (method === "Target.getTargets") return { targetInfos: [{ targetId: "t1", type: "page", title: "", url: "https://example.invalid/" }] };
      if (method === "Target.attachToTarget") return { sessionId: "s1" };
      return {};
    },
    on: (_: string, listener: typeof heard) => (heard = listener),
    off() {},
  };
  const listeners = new Map<string, (data?: unknown) => void>();
  const socket: LiveSocket = { readyState: 1, send() {}, close() {}, on: (name: string, listener: (...args: never[]) => void) => listeners.set(name, listener as () => void) };
  const live = new LiveView({ registry, logger: pino({ level: "silent" }), client: cdp as unknown as CdpClient, socket, profile: "nytimes", readOnly: false });
  await live.start();
  return { live, store, say: (frame: string) => listeners.get("message")!(frame), navigate: () => heard({ method: "Page.frameNavigated", params: {}, sessionId: "s1" }), lose: () => (gone = true) };
}

describe("a live view", () => {
  it("reads a frame of null or a number as unreadable and goes on", async () => {
    const v = await view();
    for (const frame of ["null", "7", '"mouse"']) v.say(frame);
    await settle();
    await v.live.stop("test over");
    v.store.close();
  });

  it("outlives a Chrome that goes while a page navigates or the viewer resizes", async () => {
    const v = await view();
    v.lose();
    v.navigate();
    v.say(JSON.stringify({ type: "viewport", width: 800, height: 600, scale: 1 }));
    await settle();
    expect(v.live).toBeDefined();
    await v.live.stop("test over");
    v.store.close();
  });
});
