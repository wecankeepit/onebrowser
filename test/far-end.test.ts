/**
 * Who holds the other end of a connection (docs/apart.md, O1). What this file starts: listeners on free loopback ports in this process, the API among
 * them with an empty store in memory and a made-up token and login, and on Linux this system's own /proc/net/tcp. Everything about other accounts is
 * made up: stand-ins for the programs' output, /proc and the count.
 */
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect, createServer as createRaw, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { accountCounter, answers, COUNT_AGAIN_MS, COUNT_STANDS_MS, heldByTheSystem, run, sayUncountedTo, sharedCaller, type FarEndDeps } from "../src/api/far-end.ts";
import { identify, verifyIdentity } from "../src/api/identity.ts";
import { buildApp, closeServer, listenOn } from "../src/api/server.ts";
import { ConfigStore } from "../src/config/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

/** One connection: the server's end, and the client's to close. */
const open: Socket[] = [];
const raw = createRaw();
let port = 0;
beforeAll(async () => {
  await new Promise<void>((done) => raw.listen(0, "127.0.0.1", done));
  port = (raw.address() as { port: number }).port;
});
afterAll(() => {
  for (const socket of open) socket.destroy();
  raw.close();
});
async function connection(): Promise<{ ours: Socket; theirs: Socket }> {
  const taken = new Promise<Socket>((done) => raw.once("connection", done));
  const theirs = connect(port, "127.0.0.1");
  const ours = await taken;
  open.push(ours, theirs);
  return { ours, theirs };
}

/** /proc's row for one end: addresses as written there, the state, the owner and the file behind it. */
const hex = (n: number): string => n.toString(16).toUpperCase().padStart(4, "0");
const row = (from: number, to: number, uid: number, { state = "01", inode = 77, address = "0100007F" } = {}): string =>
  `   1: ${address}:${hex(from)} ${address}:${hex(to)} ${state} 00000000:00000000 00:00000000 00000000 ${String(uid).padStart(5)}        0 ${inode} 1 0000 20 4 30 10 -1`;
const shared = async (): Promise<boolean> => true;
const alone = async (): Promise<boolean> => false;
const proc = (tcp: string[], passwd = "root:x:0:0::/root:/bin/bash\n"): FarEndDeps => ({
  others: shared,
  platform: "linux",
  uid: 1000,
  read: async (file) => (file === "/proc/net/tcp" ? ["  sl  local_address rem_address   st", ...tcp].join("\n") : file === "/etc/passwd" ? passwd : ""),
});

describe("on a Linux computer that has other accounts", () => {
  const says = async (rows: (ours: number, theirs: number) => string[], passwd?: string) => {
    const c = await connection();
    return heldByTheSystem(c.ours, proc(rows(c.ours.localPort!, c.ours.remotePort!), passwd));
  };

  it("believes root's end and Tailscale's own, and nobody else's", async () => {
    expect(await says((o, t) => [row(t, o, 0), row(o, t, 1000)])).toBe(true);
    expect(await says((o, t) => [row(t, o, 998)], "tailscale:x:998:998::/var/lib/tailscale:/usr/sbin/nologin\n")).toBe(true);
    expect(await says((o, t) => [row(t, o, 1000)])).toBe(false); // our own account
    expect(await says((o, t) => [row(t, o, 1001)])).toBe(false); // another person's
    expect(await says((o, t) => [row(t, o, 33)], "www-data:x:33:33::/var/www:/usr/sbin/nologin\n")).toBe(false);
  });

  it("does not take a closed connection's 0 for root: it must be open, with a file behind it, and between loopback addresses", async () => {
    for (const state of ["04", "05", "06", "08", "09"]) expect(await says((o, t) => [row(t, o, 0, { state })]), state).toBe(false);
    expect(await says((o, t) => [row(t, o, 0, { inode: 0 })])).toBe(false);
    expect(await says((o, t) => [row(t, o, 0, { address: "0200A8C0" })])).toBe(false);
    expect(await says((o, t) => [row(o, t, 0)])).toBe(false); // our own row only
    expect(await says(() => [])).toBe(false);
  });
});

describe("on a computer that is one person's", () => {
  it.each(["linux", "darwin", "win32"] as const)("believes the header as it comes, and looks at nothing (%s)", async (platform) => {
    let looks = 0;
    const deps: FarEndDeps = { platform, others: alone, read: async () => (looks++, ""), run: async () => (looks++, "") };
    expect(await heldByTheSystem((await connection()).ours, deps)).toBe(true);
    expect(looks).toBe(0);
  });
});

it.each(["darwin", "win32"] as const)("believes no header on a shared computer that can't say who holds the other end (%s)", async (platform) => {
  expect(await heldByTheSystem((await connection()).ours, { platform, others: shared })).toBe(false);
});

it("looks once for each connection", async () => {
  const c = await connection();
  let looks = 0;
  const deps: FarEndDeps = { platform: "linux", others: shared, read: async () => (looks++, "") };
  await heldByTheSystem(c.ours, deps);
  const first = looks;
  await heldByTheSystem(c.ours, deps);
  expect(looks).toBe(first);
});

describe("counting the other accounts", () => {
  const ALONE = "_www 70\nnobody -2\nroot 0\nanna 501\n";
  const OWN_PATH = "SearchPath: /Local/Default\n";
  const mac = (over: { accounts?: () => string; guest?: string | null; now?: () => number; path?: () => string } = {}): FarEndDeps => ({
    platform: "darwin",
    uid: 501,
    ...(over.now ? { now: over.now } : {}),
    run: async (file, args) => {
      if (args[0] === "/Search") return over.path?.() ?? OWN_PATH;
      if (file.endsWith("dscl")) return over.accounts?.() ?? ALONE;
      if (over.guest === null) throw Object.assign(new Error("no such key"), { code: 1 });
      return `${over.guest ?? "0"}\n`;
    },
  });

  it("on a Mac takes the people's accounts and the guest's, not the system's", async () => {
    expect(await accountCounter(mac())()).toBe(false);
    expect(await accountCounter(mac({ guest: null }))()).toBe(false);
    expect(await accountCounter(mac({ accounts: () => `${ALONE}ben 502\n` }))()).toBe(true);
    expect(await accountCounter(mac({ guest: "1" }))()).toBe(true);
  });

  it("takes a Mac that looks accounts up in a directory for shared, whatever it lists, and one whose search path it can't read", async () => {
    for (const path of ["SearchPath: /Local/Default\n", "SearchPath:\n /Local/Default\n /BSD/local\n"]) expect(await accountCounter(mac({ path: () => path }))(), path).toBe(false);
    for (const path of ["SearchPath: /Local/Default /LDAPv3/ldap.example.com\n", "SearchPath:\n /Local/Default\n /Active Directory/EXAMPLE/All Domains\n", "No such key: SearchPath\n", "SearchPath:\n", ""])
      expect(await accountCounter(mac({ path: () => path }))(), path).toBe(true);
    const unread = () => {
      throw Object.assign(new Error("dscl"), { code: 70 });
    };
    expect(await accountCounter(mac({ path: unread }))()).toBe(true);
  });

  it("on Linux takes only an account a person signs in to", async () => {
    const linux = (passwd: string, nsswitch = "passwd: files systemd\ngroup: files sss\n"): FarEndDeps => ({ platform: "linux", uid: 1000, run: async () => passwd, read: async () => nsswitch });
    const system = "root:x:0:0::/root:/bin/bash\nnobody:x:65534:65534::/:/usr/bin/nologin\nbuilder:x:1200:1200::/:/usr/bin/nologin\nanna:x:1000:1000::/home/anna:/bin/zsh\n";
    expect(await accountCounter(linux(system))()).toBe(false);
    expect(await accountCounter(linux(`${system}ben:x:1001:1001::/home/ben:/bin/bash\n`))()).toBe(true);
    // A directory's accounts are numbered far above the rest.
    expect(await accountCounter(linux(`${system}ben:*:1234401105:1234400513::/home/ben:/bin/bash\n`))()).toBe(true);
  });

  const failing = (code: string) => async (): Promise<never> => {
    throw Object.assign(new Error(code), { code });
  };
  /** What a look at /etc/sssd finds, and whether sssd answers. */
  const SSSD = {
    conf: { there: async () => {}, list: failing("ENOENT") },
    dropIn: { there: failing("ENOENT"), list: async () => ["site.conf"] },
    closed: { there: failing("EACCES"), list: failing("EACCES"), answers: async () => false },
    unreadRunning: { there: failing("ENOENT"), list: failing("EACCES"), answers: async (socket: string) => socket === "/var/lib/sss/pipes/nss" },
    unreadIdle: { there: failing("ENOENT"), list: failing("EACCES"), answers: async () => false },
    none: { there: failing("ENOENT"), list: failing("ENOENT") },
    empty: { there: failing("ENOENT"), list: async (): Promise<string[]> => [] },
  };

  it("on Linux takes a computer with a directory for accounts to be shared, whatever it lists", async () => {
    const linux = (nsswitch: string, sssd: Pick<FarEndDeps, "there" | "list" | "answers"> = SSSD.conf): FarEndDeps => ({ platform: "linux", uid: 1000, run: async () => "anna:x:1000:1000::/home/anna:/bin/zsh\n", read: async () => nsswitch, ...sssd });
    // `sss` with no settings for sssd is what Ubuntu's desktop comes with: no directory.
    for (const [what, sssd, shared] of [["a settings file", SSSD.conf, true], ["a file in conf.d", SSSD.dropIn, true], ["a folder it can't look in", SSSD.closed, true], ["a conf.d it can't list, sssd answering", SSSD.unreadRunning, true], ["a conf.d it can't list, nothing answering", SSSD.unreadIdle, false], ["nothing", SSSD.none, false], ["an empty conf.d", SSSD.empty, false]] as const)
      expect(await accountCounter(linux("passwd: files sss\n", sssd))(), what).toBe(shared);
    expect(await accountCounter(linux("passwd: files sss ldap\n", SSSD.none))()).toBe(true);
    for (const line of ["passwd: files sss", "passwd:files ldap", "passwd: compat winbind", "  passwd:\tfiles [NOTFOUND=return] nis # site"])
      expect(await accountCounter(linux(`# a comment\n${line}\n`))(), line).toBe(true);
    for (const line of ["passwd: files systemd", "passwd: compat", "passwd: files [NOTFOUND=return] db # was: sss", "#passwd: sss", "shadow: sss", ""])
      expect(await accountCounter(linux(`${line}\n`))(), line).toBe(false);
  });

  it.skipIf(process.platform !== "darwin" && process.platform !== "linux")("a socket file left behind answers nobody", async () => {
    // Short: a socket's path is bounded at about a hundred bytes.
    const folder = mkdtempSync("/tmp/ob-sock-");
    const path = join(folder, "nss");
    const listener = spawn(process.execPath, ["-e", `require("node:net").createServer().listen(${JSON.stringify(path)}, () => process.stdout.write("up"))`], { stdio: ["ignore", "pipe", "ignore"] });
    try {
      await new Promise((up) => listener.stdout!.once("data", up));
      expect(await answers(path)).toBe(true);
      const gone = new Promise((done) => listener.once("exit", done));
      listener.kill("SIGKILL");
      await gone;
      expect([existsSync(path), await answers(path), await answers(join(folder, "none"))]).toEqual([true, false, false]);
    } finally {
      listener.kill("SIGKILL");
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("counts once an hour, answers from the last count meanwhile, and keeps it an hour where later ones fail, and then takes the computer to be shared", async () => {
    let at = 0;
    let counts = 0;
    let list: string | null = `${ALONE}ben 502\n`;
    const others = accountCounter(mac({ now: () => at, accounts: () => (counts++, list ?? "") }));
    expect([await others(), await others()]).toEqual([true, true]);
    at += COUNT_STANDS_MS - 1;
    expect([await others(), counts]).toEqual([true, 1]);
    list = ALONE;
    at += 1;
    expect(await others()).toBe(true); // the old answer, while the new one is made
    await new Promise((done) => setImmediate(done));
    expect([await others(), counts]).toEqual([false, 2]);
    list = null;
    at += COUNT_STANDS_MS;
    await others();
    await new Promise((done) => setImmediate(done));
    expect([await others(), counts]).toEqual([false, 3]);
    // Counted again within a minute, not after an hour, and the last count stands for an hour from the first failure.
    at += COUNT_AGAIN_MS;
    expect(await others()).toBe(false);
    await new Promise((done) => setImmediate(done));
    expect(counts).toBe(4);
    at += COUNT_STANDS_MS - COUNT_AGAIN_MS - 1;
    expect(await others()).toBe(false);
    await new Promise((done) => setImmediate(done));
    at += 1;
    expect([await others(), counts]).toEqual([true, 5]);
    list = ALONE;
    at += COUNT_AGAIN_MS;
    expect([await others(), counts]).toEqual([false, 6]);
    // A count that works and finds somebody applies at once, and a failure after it starts the hour again.
    list = null;
    at += COUNT_STANDS_MS;
    await others();
    await new Promise((done) => setImmediate(done));
    list = `${ALONE}ben 502\n`;
    at += COUNT_AGAIN_MS;
    await others();
    await new Promise((done) => setImmediate(done));
    expect(await others()).toBe(true);
  });

  it("where it can't count, takes the computer to be shared and says so once; it tries again within a minute", async () => {
    const said: string[] = [];
    sayUncountedTo((line) => said.push(line));
    let at = 0;
    let list = "";
    const others = accountCounter(mac({ now: () => at, accounts: () => list }));
    expect(await others()).toBe(true);
    at += COUNT_AGAIN_MS;
    expect(await others()).toBe(true);
    list = ALONE;
    at += COUNT_AGAIN_MS;
    expect(await others()).toBe(false);
    expect(said).toEqual([expect.stringContaining("couldn't be counted")]);
    sayUncountedTo(() => {});
  });

  it("can't count where Windows doesn't say, or on a system it doesn't know: shared, so neither the typed header nor the computer's own address counts", async () => {
    const run = () => Promise.reject(new Error("no answer"));
    for (const platform of ["win32", "freebsd"] as const) expect(await accountCounter({ platform, run })(), platform).toBe(true);
    const windows: FarEndDeps = { platform: "win32", others: accountCounter({ platform: "win32", run }), addresses: () => ["127.0.0.1", "100.64.0.5"] };
    expect(await heldByTheSystem((await connection()).ours, windows)).toBe(false);
    expect(await sharedCaller(["100.64.0.5"], windows)).toBe(true);
  });

  it("takes a part of the count that fails for no count: the guest's on a Mac, the list of directories on Linux", async () => {
    const guest = (failure: object) =>
      accountCounter({ platform: "darwin", uid: 501, run: async (file, args) => (args[0] === "/Search" ? OWN_PATH : file.endsWith("dscl") ? ALONE : Promise.reject(Object.assign(new Error("defaults"), failure))) })();
    expect(await guest({ code: 1 })).toBe(false); // no such key: there is no guest
    expect(await guest({ code: null, killed: true })).toBe(true);
    const nsswitch = (code: string) => accountCounter({ platform: "linux", uid: 1000, run: async () => "anna:x:1000:1000::/home/anna:/bin/zsh\n", read: failing(code) })();
    expect(await nsswitch("ENOENT")).toBe(false);
    expect(await nsswitch("EACCES")).toBe(true);
  });
});

/** Tailscale names the computer's owner for whatever dials its own tailnet address or name, whichever account runs it. */
describe("a caller that is this computer itself", () => {
  const OWN = "100.64.0.5";
  const here = (others: () => Promise<boolean>): FarEndDeps => ({ platform: "darwin", others, addresses: () => ["127.0.0.1", OWN, "fd7a:115c:a1e0::5"] });

  it("is nobody where other accounts exist, and another device never is", async () => {
    for (const caller of [OWN, `::ffff:${OWN}`, " fd7a:115c:a1e0::5"]) expect(await sharedCaller([caller], here(shared)), caller).toBe(true);
    expect(await sharedCaller(["100.64.0.9", OWN], here(shared))).toBe(true);
    expect(await sharedCaller(["100.64.0.9"], here(shared))).toBe(false);
    expect(await sharedCaller([OWN], here(alone))).toBe(false);
  });

  it("is refused by both doors where it is shared: the address dialled directly, and serve passing it on", async () => {
    const LOGIN = "person@example.com";
    const whois = async () => ({ machine: "here", user: LOGIN });
    const direct = (ip: string, others = shared) => identify({ ip, method: "GET", headers: { host: "100.64.0.5:7700" } }, whois, null, here(others));
    const served = (from: string, others = shared) => identify({ ip: "127.0.0.1", method: "GET", headers: { host: "here.example.ts.net", "tailscale-user-login": LOGIN, "x-forwarded-for": from } }, whois, null, here(others));
    expect([await direct(OWN), await served(OWN), await served(`100.64.0.9, ${OWN}`)]).toEqual([null, null, null]);
    expect([(await direct("100.64.0.9"))?.how, (await served("100.64.0.9"))?.how]).toEqual(["tailnet peer address", "tailscale serve header"]);
    expect([(await direct(OWN, alone))?.how, (await served(OWN, alone))?.how]).toEqual(["tailnet peer address", "tailscale serve header"]);
  });
});

/** The attack itself, over a real connection and this system's own answer: a program of this account typing serve's two headers. */
describe.skipIf(process.platform !== "darwin" && process.platform !== "linux")("two typed headers over a real connection", () => {
  const LOGIN = "person@example.com";
  const headers = { "tailscale-user-login": LOGIN, "x-forwarded-for": "100.64.0.1" };
  const server = createServer(async (request, response) => {
    const asked = { headers: request.headers, ip: request.socket.remoteAddress ?? "", method: request.method ?? "GET", raw: { socket: request.socket } };
    const how = async (others: () => Promise<boolean>) => (await verifyIdentity(asked, LOGIN, undefined, null, { others }))?.how ?? null;
    response.end(JSON.stringify([await how(shared), await how(alone)]));
  });
  let at = "";
  beforeAll(async () => {
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    at = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  it("are refused where the computer is shared, and taken where it is one person's", async () => {
    const answer = await fetch(at, { method: "POST", headers }).then((r) => r.json());
    expect(answer).toEqual([null, "tailscale serve header"]);
  });
});

describe.each([
  ["a shared computer", true, 401],
  ["one person's computer", false, 200],
])("the daemon's own server on %s, asked by a program that types serve's headers", (_what, others, status) => {
  const dir = mkdtempSync(join(tmpdir(), "far-end-"));
  const store = new Store(":memory:");
  let app: ReturnType<typeof buildApp>;
  let servers: Awaited<ReturnType<typeof listenOn>> = [];
  let at = "";
  beforeAll(async () => {
    writeFileSync(join(dir, "profiles.yaml"), configYaml((doc: any) => void (doc.daemon.ui_identity = { tailscale_user: "person@example.com" })));
    const configStore = new ConfigStore(join(dir, "profiles.yaml"));
    await configStore.load();
    const registry = new Registry({ config: configStore.current.config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    app = buildApp({ logger: pino({ level: "silent" }), configStore, registry, token: "MADEUP-token", version: "0.1.0", build: "test", startedAt: new Date(), whois: async () => null, farEnd: { others: async () => others } });
    servers = await listenOn(app, ["127.0.0.1"], 0);
    at = `http://127.0.0.1:${(servers[0]!.address() as { port: number }).port}/api/status`;
  });
  afterAll(async () => {
    for (const server of servers) server.closeAllConnections();
    await Promise.all(servers.map(closeServer));
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("answers them as the computer's sharing allows, says why where it refuses, and always takes the token", async () => {
    const typed = { "tailscale-user-login": "person@example.com", "x-forwarded-for": "100.64.0.1" };
    expect((await fetch(at, { headers: typed })).status).toBe(status);
    expect((await fetch(at, { headers: { ...typed, authorization: "Bearer MADEUP-token" } })).status).toBe(200);
    const said = others ? [expect.stringContaining("not known to be Tailscale's own")] : [];
    expect(store.recentEvents(20).filter((event) => event.type === "auth.refused").map((event) => event.msg)).toEqual(said);
  });
});

describe("a program that takes no end", () => {
  /** A stand-in that is never gone by itself: no signal reaches it. Nothing is started. */
  const unending = () => {
    const child = Object.assign(new EventEmitter(), { pid: 4321, exitCode: null as number | null, signalCode: null, kill: () => true, unref: () => undefined, stdin: null, stdout: null, stderr: null });
    return { child, exec: (() => child) as unknown as NonNullable<Parameters<typeof run>[3]> };
  };

  it("is waited for no longer, and says when it has really ended", async () => {
    vi.useFakeTimers();
    try {
      const { child, exec } = unending();
      const failed = run("/usr/sbin/lsof", [], 3_000, exec).then(() => null, (error: { ended?: Promise<void> }) => error);
      await vi.advanceTimersByTimeAsync(10_000);
      const error = await failed;
      expect(error?.ended).toBeInstanceOf(Promise);
      let over = false;
      void error!.ended!.then(() => (over = true));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(over).toBe(false);
      child.emit("exit", null, "SIGKILL");
      await error!.ended;
    } finally {
      vi.useRealTimers();
    }
  });
});
