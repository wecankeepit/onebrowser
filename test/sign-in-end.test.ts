/**
 * A program's sign-in ending is said beforehand (the manager's card of 26 December 2026). Stand-ins only: the look is a string, and the one start of a
 * "claude" here is a function given to ProgramService in the runner's place.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import type { Notification } from "../src/notify/index.ts";
import { ProgramService } from "../src/programs/service.ts";
import { DAY_MS, readSignInStatus, SignInEnd, type SignInEndRow } from "../src/programs/sign-in-end.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const END = Date.parse("2026-12-28T05:10:55.523Z");
const HOUR = 3_600_000;
const answer = (endsAt: number | null, loggedIn = true): string =>
  JSON.stringify({ loggedIn, email: "someone@example.test", orgName: "Somebody's", ...(endsAt === null ? {} : { loginExpiresAt: new Date(endsAt).toISOString() }) });

function rig() {
  const store = new Store(":memory:");
  const state = { now: END - 10 * DAY_MS, says: answer(END) as string | null, quiet: false, used: true, sent: "sent" as "sent" | "failed" };
  const looks: number[] = [];
  const events: string[] = [];
  const notices: Notification[] = [];
  const rows: (SignInEndRow | null)[] = [];
  const make = (): SignInEnd =>
    new SignInEnd({
      node: () => "mini",
      used: () => state.used,
      look: async () => (looks.push(state.now), state.says),
      store: {
        newestEvent: (type) => store.newestEvent(type, { since: "1970-01-01T00:00:00.000Z" }),
        noticesTold: () => store.noticesTold(),
        noteNoticeTold: (subject, at) => store.noteNoticeTold(subject, at),
      },
      record: (event) => {
        events.push(event.msg);
        store.appendEvent({ ...event, at: new Date(state.now).toISOString() });
      },
      note: (row) => rows.push(row),
      quiet: async () => state.quiet,
      send: async (notice) => (state.sent === "sent" && notices.push(notice), state.sent),
      url: () => "http://127.0.0.1:7700/",
      now: () => state.now,
    });
  const watch = make();
  const at = async (ms: number, by: SignInEnd = watch): Promise<SignInEndRow | null> => {
    state.now = ms;
    await by.tick();
    return rows.at(-1) ?? null;
  };
  return { state, looks, events, notices, rows, at, make, store };
}

describe("the two fields", () => {
  it("keeps whether it is signed in and until when, and nothing else of the answer", () => {
    expect(readSignInStatus(answer(END))).toEqual({ loggedIn: true, endsAt: END });
    expect(readSignInStatus(answer(null))).toEqual({ loggedIn: true, endsAt: null });
    for (const none of [null, "", "Logged in", "{}", '{"loggedIn":"yes"}', "null"]) expect(readSignInStatus(none)).toBeNull();
    // A number counts too, in seconds or milliseconds; anything else is said to be unread, without what it held.
    for (const number of [END, Math.floor(END / 1000)]) expect(readSignInStatus(JSON.stringify({ loggedIn: true, loginExpiresAt: number }))!.endsAt).toBe(number === END ? END : Math.floor(END / 1000) * 1000);
    for (const odd of ["soon", -1, {}, true]) expect(readSignInStatus(JSON.stringify({ loggedIn: true, loginExpiresAt: odd }))).toEqual({ loggedIn: true, endsAt: null, unread: true });
  });
});

describe("a sign-in that ends", () => {
  it("says nothing before seven days, then a row; one notice at three days and one on the last day; and goes when the date has moved", async () => {
    const r = rig();
    expect(await r.at(END - 10 * DAY_MS)).toBeNull();
    const row = (await r.at(END - 6 * DAY_MS))!;
    expect(row.words).toMatch(/^Claude Code's sign-in on mini ends on December (27|28) at .+\. Sign in again in a terminal with claude auth login\.$/);
    expect(row.command).toBe("claude auth login");
    expect(r.notices).toEqual([]);
    await r.at(END - 3 * DAY_MS + HOUR);
    await r.at(END - 2 * DAY_MS);
    expect(r.notices).toHaveLength(1);
    await r.at(END - 20 * HOUR);
    await r.at(END - 2 * HOUR);
    expect(r.notices).toHaveLength(2);
    expect(r.notices[1]!.body).toContain("claude auth login");
    expect((await r.at(END + HOUR))!.words).toContain("ended on");
    expect(r.notices).toHaveLength(2);
    r.state.says = answer(END + 90 * DAY_MS);
    expect(await r.at(END + 2 * HOUR)).toBeNull();
    // Nothing of the account is anywhere.
    expect(JSON.stringify([r.events, r.notices, r.rows])).not.toMatch(/someone@|Somebody/);
    expect(r.events).toHaveLength(2);
  });

  it("is asked once a day, hourly only while the warning stands", async () => {
    const r = rig();
    for (let h = 0; h < 48; h++) await r.at(END - 20 * DAY_MS + h * HOUR);
    expect(r.looks).toHaveLength(2);
    r.looks.length = 0;
    for (let h = 0; h < 5; h++) await r.at(END - 5 * DAY_MS + h * HOUR);
    expect(r.looks).toHaveLength(5);
  });

  it("holds the notice in quiet hours and after a send that failed, and does not send it again after a restart", async () => {
    const r = rig();
    r.state.quiet = true;
    await r.at(END - 2 * DAY_MS);
    r.state.quiet = false;
    r.state.sent = "failed";
    await r.at(END - 2 * DAY_MS + HOUR);
    expect(r.notices).toEqual([]);
    r.state.sent = "sent";
    await r.at(END - 2 * DAY_MS + 2 * HOUR);
    await r.at(END - 2 * DAY_MS + 3 * HOUR, r.make());
    expect(r.notices).toHaveLength(1);
  });

  it("first seen on the last day sends the one notice of that day", async () => {
    const r = rig();
    await r.at(END - 5 * HOUR);
    await r.at(END - 4 * HOUR);
    expect(r.notices).toHaveLength(1);
  });

  it("says nothing for a version without the field, nor where Claude Code isn't used; an unanswered look changes nothing", async () => {
    const r = rig();
    r.state.says = answer(null);
    expect(await r.at(END - DAY_MS)).toBeNull();
    r.state.used = false;
    const before = r.looks.length;
    expect(await r.at(END - DAY_MS + HOUR)).toBeNull();
    expect(r.looks).toHaveLength(before);
    r.state.used = true;
    r.state.says = answer(END);
    expect(await r.at(END - DAY_MS + 2 * HOUR)).not.toBeNull();
    r.state.says = null;
    expect(await r.at(END - DAY_MS + 3 * HOUR)).not.toBeNull();
  });

  it("signed out without a date: an end that has passed is still said after a restart, a sign-out before it is not", async () => {
    const r = rig();
    await r.at(END - DAY_MS);
    r.state.says = answer(null, false);
    expect(await r.at(END - 12 * HOUR, r.make())).toBeNull();
    expect((await r.at(END + HOUR, r.make()))!.words).toContain("ended on");
  });
});

describe("on the dashboard", () => {
  it("a row under Attention and a line under Accounts; acknowledging hides the row and not the line", () => {
    const registry = new Registry({ config: parseConfig(yaml(baseConfig() as never)), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const row: SignInEndRow = { program: "claude-code", computer: "mini", ends_at: new Date(END).toISOString(), words: "Claude Code's sign-in on mini ends on December 28.", command: "claude auth login" };
    registry.noteSignInEnd(row);
    const id = "program:signin:claude-code";
    expect(registry.status().attention.find((item) => item.id === id)).toMatchObject({ type: "program", action: "acknowledge", ask: expect.stringContaining("December 28") });
    expect(registry.status().accounts).toEqual([{ words: row.words, command: row.command }]);
    expect(registry.acknowledgeAttention(id)).toBe(true);
    registry.noteSignInEnd(row);
    expect(registry.status().attention.find((item) => item.id === id)).toBeUndefined();
    expect(registry.status().accounts).toHaveLength(1);
    registry.noteSignInEnd(null);
    expect(registry.status().accounts).toEqual([]);
  });
});

describe("the look itself", () => {
  const made: string[] = [];
  afterEach(() => made.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

  it("asks `auth status --json`, with mentions kept text and no key of the daemon's", async () => {
    const home = mkdtempSync(join(tmpdir(), "sie-"));
    made.push(home);
    const starts: { command: string; args: string[]; env: Record<string, string> }[] = [];
    const config = parseConfig(`${yaml(baseConfig() as never)}\nprograms:\n  enabled: true\n  surfaces:\n    claude-code:\n      binary: ${join(home, "claude")}\n`).programs;
    const programs = new ProgramService({
      config: () => config,
      store: new Store(":memory:"),
      root: join(home, "program-work"),
      env: () => ({ PATH: "/usr/bin", HOME: home, ANTHROPIC_API_KEY: "stand-in" }),
      home,
      record: () => {},
      look: async (command: string, args: string[], options: { env: Record<string, string> }) => (starts.push({ command, args, env: options.env }), { code: 0, stdout: answer(END), stderr: "" }),
    } as never);
    expect(readSignInStatus(await programs.claudeSignInLook())).toEqual({ loggedIn: true, endsAt: END });
    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatchObject({ command: join(home, "claude"), args: ["auth", "status", "--json"] });
    expect(starts[0]!.env["CLAUDE_CODE_DISABLE_ATTACHMENTS"]).toBe("1");
    expect(Object.keys(starts[0]!.env)).not.toContain("ANTHROPIC_API_KEY");
  });
});
