/**
 * Card L2: the Linux key store, `SecretServiceStore`, against a stand-in `secret-tool` on a PATH of its own. The stand-in keeps its items in files,
 * records every argument and every environment name it was given, and can be told to behave as a locked collection (it waits, as a password prompt
 * does), as a collection that says it is locked, or as a machine with no Secret Service. Nothing here reaches a real keyring. What this cannot prove:
 * that the real `secret-tool` takes these arguments and reads the value from stdin the way libsecret's does; the Linux worker's hand check
 * (scripts/secret-store-hand-check.mjs, runbook lines 21 to 23) is that.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultKeyStore } from "../src/payments/default-store.ts";
import { KeychainStore } from "../src/payments/keychain.ts";
import { KeyStoreError, KeyValueError, PAYG_SERVICE } from "../src/payments/key-store.ts";
import { SECRET_TOOL_ENV_NAMES, SecretServiceStore } from "../src/payments/secret-service.ts";

let dir: string;
const VALUE = "sk-l2-0123456789examplEBCDEF";

/** The stand-in: argv and environment names to logs, items as files named for their service and account, mode from a file. */
function standIn(): void {
  mkdirSync(join(dir, "items"), { recursive: true });
  const script = `#!/bin/bash
D="$(dirname "$0")"
printf '%s\\n' "$*" >> "$D/argv.log"
env | cut -d= -f1 | sort > "$D/env.log"
mode="$(cat "$D/mode" 2>/dev/null || echo ok)"
case "$mode" in
  prompt) exec sleep 30 ;;
  locked) echo "secret-tool: Cannot create an item in a locked collection" >&2; exit 1 ;;
  nobus) echo "secret-tool: Cannot autolaunch D-Bus without X11 \\$DISPLAY" >&2; exit 1 ;;
  broken) echo "secret-tool: something unexpected" >&2; exit 2 ;;
esac
verb="$1"; shift
service=""; account=""
while [ $# -gt 0 ]; do
  case "$1" in
    --label=*) shift ;;
    service) service="$2"; shift 2 ;;
    account) account="$2"; shift 2 ;;
    *) shift ;;
  esac
done
file="$D/items/$service.$account"
case "$verb" in
  store) cat > "$file" ;;
  lookup) if [ -f "$file" ]; then cat "$file"; else exit 1; fi ;;
  clear) rm -f "$file" ;;
  *) exit 64 ;;
esac
`;
  writeFileSync(join(dir, "secret-tool"), script);
  chmodSync(join(dir, "secret-tool"), 0o755);
}
const mode = (value: string) => writeFileSync(join(dir, "mode"), value);
const argv = () => (existsSync(join(dir, "argv.log")) ? readFileSync(join(dir, "argv.log"), "utf8").split("\n").filter(Boolean) : []);
const store = (extra: { timeoutMs?: number; path?: string } = {}) => new SecretServiceStore({ path: `${dir}:/usr/bin:/bin`, ...extra });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "l2-"));
  standIn();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("the Secret Service store (card L2)", () => {
  it("puts, gets and deletes, under service onebrowser.payg and the account's id", async () => {
    const s = store();
    await s.put("openrouter", VALUE);
    expect(readdirSync(join(dir, "items"))).toEqual([`${PAYG_SERVICE}.openrouter`]);
    expect(await s.get("openrouter")).toBe(VALUE);
    await s.put("openrouter", `${VALUE}-new`);
    expect(await s.get("openrouter")).toBe(`${VALUE}-new`);
    expect(await s.delete("openrouter")).toBe(true);
    expect(await s.get("openrouter")).toBeNull();
    expect(await s.delete("openrouter")).toBe(false);
  });

  it("says null for an item that is not there, and false for deleting one", async () => {
    const s = store();
    expect(await s.get("nothing-here")).toBeNull();
    expect(await s.delete("nothing-here")).toBe(false);
  });

  it("the value goes on stdin only: not on any argument, and the tool's environment is the allow-list", async () => {
    process.env["L2_SECRET_IN_THE_DAEMON_ENV"] = "daemon-secret";
    try {
      const s = store();
      await s.put("anthropic", VALUE);
      await s.get("anthropic");
      await s.delete("anthropic");
    } finally {
      delete process.env["L2_SECRET_IN_THE_DAEMON_ENV"];
    }
    const lines = argv();
    expect(lines.length).toBe(4); // store, lookup, lookup (delete's look), clear
    expect(lines.join("\n")).not.toContain(VALUE);
    expect(lines[0]).toBe(`store --label=onebrowser pay-per-use key (anthropic) service ${PAYG_SERVICE} account anthropic`);
    expect(lines[1]).toBe(`lookup service ${PAYG_SERVICE} account anthropic`);
    expect(lines[3]).toBe(`clear service ${PAYG_SERVICE} account anthropic`);
    const names = readFileSync(join(dir, "env.log"), "utf8").split("\n").filter(Boolean);
    expect(names).not.toContain("L2_SECRET_IN_THE_DAEMON_ENV");
    for (const name of names) expect(["_", "PWD", "SHLVL", "OLDPWD", ...SECRET_TOOL_ENV_NAMES]).toContain(name);
  });

  it("uses only the attributes service and account, and the plain label", async () => {
    await store().put("xai", VALUE);
    const [line] = argv();
    expect(line!.split(" ").filter((w) => !w.startsWith("--label") && w.length > 0).slice(0, 1)).toEqual(["store"]);
    expect(line).toMatch(/^store --label=onebrowser pay-per-use key \(xai\) service onebrowser\.payg account xai$/);
  });

  it("a different service name (the hand check's) files its items apart", async () => {
    const mine = new SecretServiceStore({ path: `${dir}:/usr/bin:/bin`, service: "onebrowser.l2check" });
    await mine.put("check-1", VALUE);
    expect(await store().get("check-1")).toBeNull();
    expect(readdirSync(join(dir, "items"))).toEqual(["onebrowser.l2check.check-1"]);
  });

  it("refuses a bad account id or value before anything runs, with fixed words", async () => {
    const s = store();
    await expect(s.put("Bad Id", VALUE)).rejects.toMatchObject({ name: "KeyStoreError", code: "failed" });
    await expect(s.get("../x")).rejects.toBeInstanceOf(KeyStoreError);
    await expect(s.put("ok", "short")).rejects.toBeInstanceOf(KeyValueError);
    await expect(s.put("ok", "has a space in it")).rejects.toBeInstanceOf(KeyValueError);
    expect(argv()).toEqual([]);
  });
});

describe("its failures, named, with none of the tool's words and never the value (card L2)", () => {
  it("a collection that waits on a password prompt is ended at the timeout and says locked, for every operation", async () => {
    mode("prompt");
    const s = store({ timeoutMs: 300 });
    for (const act of [() => s.put("openrouter", VALUE), () => s.get("openrouter"), () => s.delete("openrouter")]) {
      const error = (await act().catch((e: unknown) => e)) as KeyStoreError;
      expect(error).toBeInstanceOf(KeyStoreError);
      expect(error.code).toBe("locked");
      expect(error.message).not.toContain(VALUE);
    }
  });

  it("a collection that says it is locked is locked", async () => {
    mode("locked");
    const error = (await store().put("openrouter", VALUE).catch((e: unknown) => e)) as KeyStoreError;
    expect(error).toMatchObject({ code: "locked" });
    expect(error.message).not.toContain("secret-tool:");
  });

  it("no session bus or no provider is unavailable", async () => {
    mode("nobus");
    await expect(store().get("openrouter")).rejects.toMatchObject({ code: "unavailable", message: expect.stringContaining("no Secret Service answered") });
  });

  it("secret-tool not on PATH is unavailable, and says to install it", async () => {
    const empty = mkdtempSync(join(tmpdir(), "l2-empty-"));
    try {
      const error = (await new SecretServiceStore({ path: empty }).get("openrouter").catch((e: unknown) => e)) as KeyStoreError;
      expect(error).toMatchObject({ name: "KeyStoreError", code: "unavailable" });
      expect(error.message).toContain("secret-tool is not installed");
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  it("any other refusal is failed, with the exit code and not the tool's words", async () => {
    mode("broken");
    const error = (await store().put("openrouter", VALUE).catch((e: unknown) => e)) as KeyStoreError;
    expect(error).toMatchObject({ code: "failed" });
    expect(error.message).toContain("exit 2");
    expect(error.message).not.toContain("unexpected");
  });

  it("an injected run: exit 1 with words on stderr is a failure, not 'not found'", async () => {
    const s = new SecretServiceStore({ run: async () => ({ code: 1, stdout: "", stderr: "secret-tool: Cannot create an item in a locked collection", timedOut: false, spawnFailed: false }) });
    await expect(s.get("openrouter")).rejects.toMatchObject({ code: "locked" });
    const quiet = new SecretServiceStore({ run: async () => ({ code: 1, stdout: "", stderr: "", timedOut: false, spawnFailed: false }) });
    expect(await quiet.get("openrouter")).toBeNull();
  });
});

describe("which store a platform has (card L2)", () => {
  it("macOS: the Keychain, as ever; anywhere else: the Secret Service", () => {
    expect(defaultKeyStore("darwin")).toBeInstanceOf(KeychainStore);
    expect(defaultKeyStore("linux")).toBeInstanceOf(SecretServiceStore);
    expect(defaultKeyStore("freebsd")).toBeInstanceOf(SecretServiceStore);
  });
});
