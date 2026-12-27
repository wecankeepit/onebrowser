/** Input that could not be sent on to the page is logged by its type alone: a key or text message holds what was typed. */
import { pino } from "pino";
import { describe, expect, it } from "vitest";
import { LiveView } from "../src/api/live-view.ts";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const TYPED = "correct-horse-battery";

describe("live view input that fails", () => {
  it.each([
    ["text", { type: "text", text: TYPED }],
    ["key", { type: "key", event: "keyDown", key: TYPED, text: TYPED }],
  ])("a %s message leaves what was typed out of the log, at the most talkative level", async (type, message) => {
    const lines: string[] = [];
    const client = {
      on() {},
      off() {},
      async send(method: string) {
        if (method === "Target.attachToTarget") return { sessionId: "S1" };
        if (method === "Target.getTargets") return { targetInfos: [{ targetId: "T1", type: "page", title: "t", url: "about:blank" }] };
        if (method.startsWith("Input.")) throw new Error("the page went away");
        return {};
      },
    };
    const view = new LiveView({
      registry: new Registry({
        config: parseConfig(configYaml()),
        store: new Store(":memory:"),
        version: "0.1.0",
        startedAt: new Date(),
        bindAddress: "127.0.0.1",
        port: 7700,
        quietFile: TEST_QUIET_FILE,
      }),
      logger: pino({ level: "trace" }, { write: (line: string) => void lines.push(line) }),
      client: client as never,
      socket: { readyState: 1, send() {}, close() {}, on() {} } as never,
      profile: "anon",
      readOnly: false,
      forChallenge: null,
    });
    await view.attach("T1");
    await view.handleClientMessage(JSON.stringify(message));
    const said = lines.join("");
    expect(said).toContain("live view input failed");
    expect(said).toContain(`"type":"${type}"`);
    expect(said).not.toContain(TYPED);
  });
});
