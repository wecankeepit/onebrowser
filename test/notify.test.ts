import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AddressNotice,
  ADDRESS_NOTICE_RETRIES,
  ADDRESS_NOTICE_RETRY_MS,
  createNotifier,
  DisabledNotifier,
  NotifyError,
  NtfyNotifier,
} from "../src/notify/index.ts";
import { daemonSecretRefs } from "../src/api/secret-refs.ts";
import { describeChallenge } from "../src/challenge/handler.ts";
import { parseConfig } from "../src/config/load.ts";
import { configYaml } from "./helpers.ts";

interface Received {
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

let server: Server;
let origin: string;
let received: Received[] = [];
let status = 200;

beforeAll(async () => {
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      received.push({ path: request.url ?? "/", headers: request.headers, body });
      response.writeHead(status).end(status === 200 ? "ok" : "no");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

const notification = {
  title: "onebrowser: nytimes needs a sign-in",
  body: "Log in\nhttps://myaccount.nytimes.com/auth/login",
  url: "http://100.101.102.103:7700/ui/live/nytimes",
};

/**
 * The failure this exists for. The body ended with the challenge's own URL,
 * ntfy rendered it as a link, the owner tapped the obvious thing, and their
 * phone opened the New York Times instead of onebrowser. The one link in a
 * notification should be the one worth tapping.
 */
describe("what a challenge notification puts in front of a thumb", () => {
  const LIVE = "http://100.102.143.86:7700/ui/live/pgcmls";
  const challenge = {
    id: "ch_1",
    profile: "pgcmls",
    kind: "login" as const,
    url: "https://www.nytimes.com/account?foo=bar",
    title: "The site asked for a sign-in; open https://www.nytimes.com/account and finish it",
    detected_at: new Date().toISOString(),
    detected_during: "keepalive" as const,
    session_id: null,
    handler: "notify",
    resolved_at: null,
    resolution: null,
    resolve_seconds: null,
    acknowledged_at: null,
  };

  it("contains no link except the live view", () => {
    const note = describeChallenge(challenge, LIVE);
    const urls = note.body.match(/https?:\/\/\S+/g) ?? [];

    expect(urls).toEqual([LIVE]);
    expect(note.body).not.toContain("nytimes.com");
  });

  it("names the site instead, in a way nothing will turn into a link", () => {
    const note = describeChallenge(challenge, LIVE);

    expect(note.body).toContain("Site: nytimes");
    expect(note.body).not.toMatch(/nytimes\.[a-z]/);
  });

  it("ends with the live view, so an app that links one thing links that", () => {
    const note = describeChallenge(challenge, LIVE);
    expect(note.body.trim().endsWith(LIVE)).toBe(true);
  });

  it("clicks through to the live view and offers it as a button", () => {
    const note = describeChallenge(challenge, LIVE);

    expect(note.url).toBe(LIVE);
    expect(note.actions).toEqual([{ action: "view", label: "Open live view", url: LIVE }]);
  });

  it("sends the button as ntfy's Actions header", async () => {
    let headers: Record<string, string> = {};
    const original = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      headers = init.headers as Record<string, string>;
      return { ok: true, status: 200 } as Response;
    }) as typeof fetch;
    try {
      await new NtfyNotifier("https://ntfy.sh/topic").send(describeChallenge(challenge, LIVE));
    } finally {
      globalThis.fetch = original;
    }

    expect(headers["click"]).toBe(LIVE);
    expect(headers["actions"]).toBe(`view, Open live view, ${LIVE}`);
  });

  it("still says something when there is no page to name", () => {
    const note = describeChallenge({ ...challenge, url: "", title: "" }, LIVE);
    expect(note.body).toContain("pgcmls needs a sign-in");
    expect(note.body.trim().endsWith(LIVE)).toBe(true);
  });
});

describe("the ntfy notifier", () => {
  it("posts the body with the title and the click URL in headers", async () => {
    received = [];
    status = 200;
    await new NtfyNotifier(`${origin}/private-topic`).send(notification);

    expect(received).toHaveLength(1);
    expect(received[0]!.path).toBe("/private-topic");
    expect(received[0]!.body).toBe(notification.body);
    expect(received[0]!.headers["title"]).toBe(notification.title);
    // The click URL is what lets the phone go straight to the live view.
    expect(received[0]!.headers["click"]).toBe(notification.url);
  });

  it("reports a server that refuses rather than swallowing it", async () => {
    received = [];
    status = 503;
    await expect(new NtfyNotifier(`${origin}/topic`).send(notification)).rejects.toBeInstanceOf(
      NotifyError,
    );
  });
});

/**
 * Card w1 (plan 10aedc0): on 11 November at 14:50Z bcpl's "needs a hand" notice was aborted at ntfy's 5 s limit and
 * told nobody. A timeout gets one more try a few seconds later; an answered error does not.
 */
describe("the ntfy notifier after a timeout", () => {
  async function withFetch(answers: Array<"timeout" | number>, run: () => Promise<void>): Promise<number> {
    const original = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      const answer = answers[calls++] ?? 200;
      if (answer === "timeout") throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      return new Response("", { status: answer });
    }) as typeof fetch;
    try {
      await run();
    } finally {
      globalThis.fetch = original;
    }
    return calls;
  }
  const quick = () => new NtfyNotifier("https://ntfy.sh/topic", { retryAfterMs: 5 });

  it("sends again once after a timeout, and succeeds when the second goes through", async () => {
    const calls = await withFetch(["timeout", 200], () => quick().send(notification));
    expect(calls).toBe(2);
  });

  it("fails only when both attempts time out", async () => {
    let failed: unknown = null;
    const calls = await withFetch(["timeout", "timeout"], () => quick().send(notification).catch((error) => void (failed = error)));
    expect(calls).toBe(2);
    expect((failed as Error).name).toBe("TimeoutError");
  });

  it("does not try again when the server answered with an error", async () => {
    let failed: unknown = null;
    const calls = await withFetch([503], () => quick().send(notification).catch((error) => void (failed = error)));
    expect(calls).toBe(1);
    expect(failed).toBeInstanceOf(NotifyError);
  });
});

describe("the disabled notifier", () => {
  it("records what it would have sent and sends nothing", async () => {
    received = [];
    const notifier = new DisabledNotifier();
    await notifier.send(notification);

    expect(notifier.suppressed).toEqual([notification]);
    expect(received).toEqual([]);
  });
});

describe("createNotifier", () => {
  it("gives the disabled one while notify.enabled is false", () => {
    const config = parseConfig(configYaml());
    expect(config.daemon.notify.enabled).toBe(false);
    expect(createNotifier(config.daemon).name).toBe("disabled");
  });

  it("gives ntfy once the owner turns it on", () => {
    const config = parseConfig(
      configYaml((doc) => {
        doc.daemon.notify.enabled = true;
      }),
    );
    expect(createNotifier(config.daemon).name).toBe("ntfy");
  });
});

describe("an address held on this machine rather than written in the config (card NT1)", () => {
  const daemonWith = (url: string, enabled = true) => parseConfig(configYaml((doc: any) => (doc.daemon.notify = { kind: "ntfy", enabled, url }))).daemon;
  const note = { title: "t", body: "b", url: "http://100.64.0.2:7700/ui" };

  it("the config takes an address or env:NAME, and nothing else", () => {
    expect(daemonWith("https://ntfy.example.invalid/MADEUP").notify.url).toBe("https://ntfy.example.invalid/MADEUP");
    expect(daemonWith("env:NOTIFY_URL").notify.url).toBe("env:NOTIFY_URL");
    expect(() => daemonWith("not an address")).toThrow();
    expect(() => daemonWith("file:/tmp/x")).toThrow();
    expect(() => daemonWith("env:")).toThrow();
  });

  it("is a notifier that reads it at each send; a disabled one stays disabled whatever it names", () => {
    expect(createNotifier(daemonWith("env:NOTIFY_URL"), { resolve: async () => "https://ntfy.example.invalid/X" }).name).toBe("ntfy");
    expect(createNotifier(daemonWith("env:NOTIFY_URL", false)).name).toBe("disabled");
  });

  it("says once, by name, that notices are off where the key is not held, never throws, and keeps what it was asked to send", async () => {
    const warned: string[] = [];
    const notifier = createNotifier(daemonWith("env:NOTIFY_URL"), { resolve: async () => Promise.reject(new Error("no such key")), warn: (m) => warned.push(m) }) as unknown as { send(n: typeof note): Promise<void>; suppressed: unknown[] };
    await notifier.send(note);
    await notifier.send(note);
    expect(warned).toEqual(["notices to the phone are off here: NOTIFY_URL is not held on this machine (send it from the Keys page of the machine that has it)"]);
    expect(notifier.suppressed).toHaveLength(2);
    // With no resolver at all, the same.
    const bare = createNotifier(daemonWith("env:NOTIFY_URL")) as unknown as { send(n: typeof note): Promise<void> };
    await expect(bare.send(note)).resolves.toBeUndefined();
  });

  it("says again when it is lost again after it was there, not before", async () => {
    let value: string | null = null;
    const warned: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async () => new Response("ok")) as typeof fetch;
    try {
      const notifier = createNotifier(daemonWith("env:NOTIFY_URL"), { resolve: async () => (value ?? Promise.reject(new Error("none"))), warn: (m) => warned.push(m) });
      await notifier.send(note);
      value = "https://ntfy.example.invalid/MADEUP-TOPIC-0003";
      await notifier.send(note);
      value = null;
      await notifier.send(note);
      expect(warned).toHaveLength(2);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("lists the reference among the daemon's secrets, and a written address not", () => {
    const refs = (url: string) => daemonSecretRefs({ front_page: null, daemon: { notify: { url } } });
    expect(refs("env:NOTIFY_URL")).toEqual([{ owner: "daemon.notify", ref: "env:NOTIFY_URL" }]);
    expect(refs("https://ntfy.example.invalid/MADEUP")).toEqual([]);
  });

  it("says a held value that is no address is no address, without saying it, and sends again once it is one", async () => {
    let value = "MADEUP-not-an-address";
    const warned: string[] = [];
    const sent: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: unknown) => (sent.push(String(input)), new Response("ok"))) as typeof fetch;
    try {
      const notifier = createNotifier(daemonWith("env:NOTIFY_URL"), { resolve: async () => value, warn: (m) => warned.push(m) });
      await notifier.send(note);
      expect(warned).toEqual(["notices to the phone are off here: NOTIFY_URL does not hold an address (send it from the Keys page of the machine that has it)"]);
      expect(warned.join()).not.toContain(value);
      value = "https://ntfy.example.invalid/MADEUP-TOPIC-0002";
      await notifier.send(note);
      expect(sent).toEqual([value]);
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("a notice that the held address reaches the phone (card NT2)", () => {
  const ADDRESS = "https://ntfy.example.invalid/MADEUP-TOPIC-0004";
  const configured = (url: string, enabled = true) => parseConfig(configYaml((doc: any) => (doc.daemon.notify = { kind: "ntfy", enabled, url }))).daemon;
  function setup(options: { url?: string; enabled?: boolean; address?: () => string; fail?: () => boolean; kept?: boolean } = {}) {
    const state = {
      address: ADDRESS,
      failing: false,
      remembered: null as string | null,
      sent: [] as { title: string; body: string; url: string }[],
      events: [] as { level: string; type: string; msg: string }[],
      timers: [] as { ms: number; run: () => void }[],
      resolved: 0,
      kept: options.kept ?? false,
    };
    const notifier = {
      get name() {
        return state.kept ? "disabled" : "ntfy";
      },
      send: async (n: { title: string; body: string; url: string }) => {
        state.sent.push(n);
        if (state.failing) throw Object.assign(new Error(`connect failed for ${state.address}`), { name: "FetchFailure" });
      },
    };
    const notice = new AddressNotice({
      node: "linuxbox",
      daemon: () => configured(options.url ?? "env:NOTIFY_URL", options.enabled ?? true),
      notifier: () => notifier,
      resolve: async () => (state.resolved++, options.address ? options.address() : state.address),
      remembered: () => state.remembered,
      remember: (hash) => (state.remembered = hash),
      record: (event) => state.events.push(event),
      after: (ms, run) => state.timers.push({ ms, run }),
    });
    return { notice, state };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

  it("sends one notice for an address it has not noticed, remembers a hash that is not the address, and sends no more for it", async () => {
    const { notice, state } = setup();
    await notice.check();
    expect(state.sent).toEqual([{ title: "Notices from linuxbox reach this phone.", body: expect.stringContaining("linuxbox"), url: expect.stringMatching(/^https?:\/\//) }]);
    expect(state.remembered).toMatch(/^[0-9a-f]{32}$/);
    expect(state.remembered).not.toContain("MADEUP");
    expect(state.events).toEqual([{ level: "info", type: "notify.address_notice", msg: expect.stringContaining("one notice was sent") }]);
    await notice.check();
    await notice.check(true);
    expect(state.sent).toHaveLength(1);
    // A new notice object for the same remembered hash (a restart) sends none either.
    const restarted = setup();
    restarted.state.remembered = state.remembered;
    await restarted.notice.check();
    expect(restarted.state.sent).toHaveLength(0);
    // A new address is a new notice, once.
    state.address = "https://ntfy.example.invalid/MADEUP-TOPIC-0005";
    await notice.check();
    await notice.check();
    expect(state.sent).toHaveLength(2);
  });

  it("says nothing where the config writes the address, where notices are off, where the key is not held, or where what is held is no address", async () => {
    for (const options of [{ url: ADDRESS }, { enabled: false }, { address: () => "" }, { address: () => "MADEUP-not-an-address" }]) {
      const { notice, state } = setup(options);
      await notice.check();
      expect(state.sent).toEqual([]);
      expect(state.events).toEqual([]);
      expect(state.remembered).toBeNull();
    }
    const missing = setup({ address: () => { throw new Error("not held"); } });
    await missing.notice.check();
    expect(missing.state.sent).toEqual([]);
    expect(missing.state.events).toEqual([]);
    // The reference is not even resolved where the config writes the address.
    const literal = setup({ url: ADDRESS });
    await literal.notice.check();
    expect(literal.state.resolved).toBe(0);
  });

  it("tries a failed send again after 10 minutes, three times at most, with one warning that has no address in it", async () => {
    const { notice, state } = setup();
    state.failing = true;
    await notice.check();
    expect(state.timers.map((t) => t.ms)).toEqual([ADDRESS_NOTICE_RETRY_MS]);
    expect(ADDRESS_NOTICE_RETRY_MS).toBe(600_000);
    for (let i = 0; i < ADDRESS_NOTICE_RETRIES; i++) {
      state.timers.shift()!.run();
      await settle();
    }
    expect(state.sent).toHaveLength(1 + ADDRESS_NOTICE_RETRIES);
    expect(state.timers).toEqual([]);
    expect(state.events).toHaveLength(1);
    expect(state.events[0]!.level).toBe("warn");
    expect(JSON.stringify(state.events)).not.toContain("MADEUP-TOPIC");
    expect(state.events[0]!.msg).toContain("FetchFailure");
    expect(state.remembered).toBeNull();
    // Nothing more at the next config reload; an arrival tries afresh.
    await notice.check();
    expect(state.sent).toHaveLength(1 + ADDRESS_NOTICE_RETRIES);
    state.failing = false;
    await notice.check(true);
    expect(state.sent).toHaveLength(2 + ADDRESS_NOTICE_RETRIES);
    expect(state.remembered).not.toBeNull();
  });

  it("is done when a retry gets through, with no second warning, and a retry for an address no longer there sends to the new one", async () => {
    const { notice, state } = setup();
    state.failing = true;
    await notice.check();
    state.failing = false;
    state.address = "https://ntfy.example.invalid/MADEUP-TOPIC-0006";
    state.timers.shift()!.run();
    await settle();
    expect(state.sent).toHaveLength(2);
    expect(state.events.map((e) => e.level)).toEqual(["warn", "info"]);
    expect(state.remembered).not.toBeNull();
    expect(state.timers).toEqual([]);
  });

  it("asks once more after a check that was under way, and does not send twice at once", async () => {
    const { notice, state } = setup();
    await Promise.all([notice.check(), notice.check(), notice.check(true)]);
    await settle();
    expect(state.sent).toHaveLength(1);
  });

  it("goes on to an address that arrived while a notice was being sent", async () => {
    const state = { address: ADDRESS, release: null as null | (() => void), sent: [] as string[], remembered: null as string | null };
    const notice = new AddressNotice({
      node: "linuxbox",
      daemon: () => configured("env:NOTIFY_URL"),
      notifier: () => ({
        name: "ntfy",
        send: async () => {
          state.sent.push(state.address);
          if (state.sent.length === 1) await new Promise<void>((resolve) => (state.release = resolve));
        },
      }),
      resolve: async () => state.address,
      remembered: () => state.remembered,
      remember: (hash) => (state.remembered = hash),
      record: () => {},
    });
    const first = notice.check();
    await settle();
    state.address = "https://ntfy.example.invalid/MADEUP-TOPIC-0007";
    await notice.check(true);
    expect(state.sent).toHaveLength(1);
    state.release!();
    await first;
    await settle();
    expect(state.sent).toEqual([ADDRESS, "https://ntfy.example.invalid/MADEUP-TOPIC-0007"]);
  });

  it("remembers nothing where the notifier kept the notice back, and does not try again", async () => {
    const { notice, state } = setup({ kept: true });
    await notice.check();
    expect(state.remembered).toBeNull();
    expect(state.timers).toEqual([]);
    expect(state.events).toEqual([]);
  });

  it("still goes on where the index cannot be written", async () => {
    const { state } = setup();
    const broken = new AddressNotice({
      node: "linuxbox",
      daemon: () => configured("env:NOTIFY_URL"),
      notifier: () => ({ name: "ntfy", send: async (n) => void state.sent.push(n as never) }),
      resolve: async () => ADDRESS,
      remembered: () => null,
      remember: () => {
        throw new Error("read-only");
      },
      record: (event) => state.events.push(event),
    });
    await expect(broken.check()).resolves.toBeUndefined();
    expect(state.sent).toHaveLength(1);
    expect(state.events.at(-1)!.level).toBe("info");
  });
});
