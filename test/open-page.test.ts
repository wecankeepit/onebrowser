/** The line a start prints: it opens the page signed in, and gives the key only to a daemon of this account. */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerSignInRoutes, SignInCodes } from "../src/api/sign-in.ts";
import { firstConfigText } from "../src/config/first.ts";
import { openPage, oursFromProc, portIn } from "../scripts/open-page.mjs";

const TOKEN = "the-key-that-stays-in-its-file";
let dir: string;
let app: FastifyInstance;
let port: number;
let codes: SignInCodes;
let asked: number;
let health: unknown;
let healthAskedWith: (string | undefined)[];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "onebrowser-open-"));
  codes = new SignInCodes();
  asked = 0;
  health = { ok: true, version: "0.1.0", build: "abcdef0", dependencies: "match", uptime_s: 3 };
  healthAskedWith = [];
  app = Fastify();
  app.addHook("onRequest", async () => void (asked += 1));
  app.get("/api/health", async (request) => (healthAskedWith.push(request.headers.authorization), health));
  registerSignInRoutes(app, { token: TOKEN, codes, record: () => undefined });
  await app.listen({ host: "127.0.0.1", port: 0 });
  port = (app.server.address() as { port: number }).port;
  writeFileSync(join(dir, "token"), `${TOKEN}\n`);
  writeFileSync(join(dir, "profiles.yaml"), firstConfigText("new-mac").replace(/^( +port:) \d+/m, `$1 ${port}`));
  writeFileSync(join(dir, "opener"), `#!/bin/sh\nprintf '%s' "$*" > '${join(dir, "arguments")}'\ncat > '${join(dir, "opened")}'\nif [ -n "$1" ]; then cp "$1" '${join(dir, "page")}'; fi\n`);
  chmodSync(join(dir, "opener"), 0o755);
  // No real lsof, which answers when the machine gets to it: one that says at once that this account listens, and writes down what it was asked.
  writeFileSync(join(dir, "lsof"), `#!/bin/sh\nprintf '%s' "$*" > '${join(dir, "asked-of-lsof")}'\necho 4242\n`, { mode: 0o755 });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

const run = async (over: Record<string, unknown> = {}) => {
  const said: string[] = [];
  const code = await openPage({ configFile: join(dir, "profiles.yaml"), tokenFile: join(dir, "token"), env: { ONEBROWSER_SETUP_OPENER: join(dir, "opener") }, platform: "darwin", lsof: join(dir, "lsof"), say: (line: string) => said.push(line), ...over });
  return { code, said: said.join("\n") };
};

describe.skipIf(process.platform === "win32")("opening the page signed in", () => {
  it("sends nothing on Windows, where it can't tell who holds the port, and says where the key is", async () => {
    const { code, said } = await run({ platform: "win32" });
    expect(code).toBe(1);
    expect(said).toContain(join(dir, "token"));
  });

  it("takes the first settings' port only where the daemon starts on them: the usual file isn't written, and the computer has had none", () => {
    // The port alone: a daemon of this computer's own may be on it, so nothing is asked there.
    const usual = { usual: join(dir, "not-written.yaml"), bridgeFile: join(dir, "bridge"), profileRoot: join(dir, "profiles") };
    expect(portIn(usual.usual, usual)).toBe(7700);
    expect(portIn(join(dir, "profiles.yaml"), usual)).toBe(port);
    expect(() => portIn(join(dir, "another.yaml"), usual)).toThrow("There is no settings file at ");
    mkdirSync(join(dir, "profiles", "a-paper"), { recursive: true });
    expect(() => portIn(usual.usual, usual)).toThrow(/isn't a new computer .*put the old one back/);
    rmSync(join(dir, "profiles"), { recursive: true });
    writeFileSync(join(dir, "bridge"), "");
    expect(() => portIn(usual.usual, usual)).toThrow(/has been paired/);
    writeFileSync(join(dir, "profiles.yaml"), "daemon: [");
    expect(() => portIn(join(dir, "profiles.yaml"))).toThrow("has a mistake in it");
  });

  it("asks nobody where a named settings file isn't there", async () => {
    // Every request is stood in for, so that not even a fault here can reach a daemon of this computer's own.
    const requests: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => (requests.push(url), Promise.reject(new Error("not in a test"))));
    const { code, said } = await run({ configFile: join(dir, "named.yaml") });
    expect([code, requests, existsSync(join(dir, "asked-of-lsof"))]).toEqual([1, [], false]);
    expect(said).toBe(`There is no settings file at ${join(dir, "named.yaml")}. So it isn't known where onebrowser answers, and the key was sent nowhere.`);
  });

  it("asks without the key first, and sends it to nothing that doesn't look like onebrowser", async () => {
    for (const other of [{ ok: true }, { status: "up" }, "hello", null]) {
      health = other;
      asked = 0;
      const { code, said } = await run();
      expect([code, asked], JSON.stringify(other)).toEqual([1, 1]);
      expect(said).toContain("doesn't look like onebrowser");
    }
    expect(healthAskedWith).toEqual([undefined, undefined, undefined, undefined]);
    expect(existsSync(join(dir, "opened"))).toBe(false);
  });

  it("says that it hasn't been started where there is no key, without asking anything", async () => {
    const { code, said } = await run({ configFile: join(dir, "not-written.yaml"), tokenFile: join(dir, "no-token") });
    expect([code, said]).toEqual([1, "onebrowser has not been started under this account yet: start it, then run this again."]);
    expect(asked).toBe(0);
  });

  it("hands the opener an address with a code that works once, and says neither the code nor the key", async () => {
    const { code, said } = await run();
    expect(code).toBe(0);
    const opened = readFileSync(join(dir, "opened"), "utf8");
    const once = /#code=([A-Za-z0-9_-]+)"/.exec(opened)![1]!;
    expect(opened).toBe(`open location "http://127.0.0.1:${port}/ui/#code=${once}"\n`);
    expect(opened + said).not.toContain(TOKEN);
    expect(said).not.toContain(once);
    // Nothing on the command line, which other accounts can read.
    expect(readFileSync(join(dir, "arguments"), "utf8")).toBe("");
    expect(codes.redeem(once)).toBe(true);
    expect(codes.redeem(once)).toBe(false);
    // Asked for this account's listener on that port and address, and nothing else; a Linux reads /proc instead.
    if (process.platform !== "linux") expect(readFileSync(join(dir, "asked-of-lsof"), "utf8")).toBe(`-nP -a -u ${process.getuid!()} -iTCP@127.0.0.1:${port} -sTCP:LISTEN -t`);
  });

  it("on Linux gives the opener a file only its owner reads", async () => {
    const { code } = await run({ platform: "linux", keepMs: 500, env: { ONEBROWSER_SETUP_OPENER: join(dir, "opener"), DISPLAY: ":0", HOME: dir } });
    expect(code).toBe(0);
    expect(readFileSync(join(dir, "page"), "utf8")).toContain(`location.replace("http://127.0.0.1:${port}/ui/#code=`);
    expect(readFileSync(join(dir, "arguments"), "utf8")).toBe(join(dir, "onebrowser-sign-in.html"));
    // It goes once its code could no longer be used, before the program ends.
    expect(existsSync(join(dir, "onebrowser-sign-in.html"))).toBe(false);
  });

  it("takes an opener that goes on running for one that opened the browser, and leaves it running", async () => {
    // xdg-open is the browser's own parent where there is no whole desktop environment, and ends when the browser is closed.
    writeFileSync(join(dir, "opener"), `#!/bin/sh\necho $$ > '${join(dir, "pid")}'\nexec sleep 30\n`);
    const { code, said } = await run({ platform: "linux", keepMs: 100, openerMs: 700, env: { ONEBROWSER_SETUP_OPENER: join(dir, "opener"), DISPLAY: ":0", HOME: dir } });
    expect([code, said.includes("open in your browser")]).toEqual([0, true]);
    expect(existsSync(join(dir, "onebrowser-sign-in.html"))).toBe(false);
    const pid = Number(readFileSync(join(dir, "pid"), "utf8"));
    expect(() => process.kill(pid, 0)).not.toThrow();
    process.kill(pid);
    // One that fails has opened nothing.
    const failed = await run({ platform: "linux", env: { ONEBROWSER_SETUP_OPENER: "/usr/bin/false", DISPLAY: ":0", HOME: dir } });
    expect([failed.code, existsSync(join(dir, "onebrowser-sign-in.html"))]).toEqual([1, false]);
  });

  it("sends the key nowhere when nothing of this account listens", async () => {
    await app.close();
    // `lsof` finds nothing and says so by its exit.
    writeFileSync(join(dir, "lsof"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const { code, said } = await run();
    expect(code).toBe(1);
    expect(said).toContain("not running under this account");
    expect(asked).toBe(0);
    expect(existsSync(join(dir, "opened"))).toBe(false);
  });

  it("says where the key is when no browser can be opened, and not the key", async () => {
    const { code, said } = await run({ env: { ONEBROWSER_SETUP_OPENER: "/usr/bin/false" } });
    expect(code).toBe(1);
    expect(said).toContain(join(dir, "token"));
    expect(said).not.toContain(TOKEN);
  });
});

describe("whose socket answers on Linux", () => {
  const line = (address: string, uid: number, state = "0A") => `   0: ${address} 00000000:0000 ${state} 00000000:00000000 00:00000000 00000000 ${String(uid).padStart(5)}        0 1 1`;
  const table = (...rows: string[]) => ["  sl  local_address rem_address st tx rx tr tm retrnsmt uid", ...rows].join("\n");

  it("is this account's only when every socket that would answer is", () => {
    expect(oursFromProc(table(line("0100007F:1E14", 1000)), 7700, 1000)).toBe(true);
    expect(oursFromProc(table(line("0100007F:1E14", 1001)), 7700, 1000)).toBe(false);
    expect(oursFromProc(table(line("00000000:1E14", 1000)), 7700, 1000)).toBe(true);
    // One bound to the address itself wins over one bound to every address.
    expect(oursFromProc(table(line("00000000:1E14", 1000), line("0100007F:1E14", 1001)), 7700, 1000)).toBe(false);
    expect(oursFromProc(table(line("0100007F:1E14", 1000, "01")), 7700, 1000)).toBe(false);
    expect(oursFromProc(table(), 7700, 1000)).toBe(false);
  });
});
