/**
 * Card N3 (commit 3): the systemd user unit, its renderer and the install and uninstall scripts. On the Mac, with `uname`,
 * `systemctl`, `systemd-analyze` and `pgrep` shims that log what they were asked. What this cannot prove: that systemd accepts the unit
 * (`systemd-analyze --user verify` on Linux), real lingering, a real boot. The Linux worker's first-run checklist has each.
 */
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { baseConfig, yaml } from "./helpers.ts";
import { scriptEnv } from "./script-env.ts";
import { UnitRenderError, defaultUnitPath, renderUnit } from "../src/systemd/unit.ts";

const INSTALL = resolve("scripts/install-systemd.sh");
const UNINSTALL = resolve("scripts/uninstall-systemd.sh");
const RENDER = resolve("scripts/render-unit.mjs");
const RESTART = resolve("scripts/safe-restart.sh");
const NODE = "/opt/n/bin/node";

const base = { node: NODE, repo: "/srv/onebrowser", home: "/home/op", dataDir: "/data/onebrowser" };

/** The unit as systemd reads it: section, then key = value lines, a repeated Environment kept in order. */
function parse(unit: string): Record<string, Record<string, string[]>> {
  const out: Record<string, Record<string, string[]>> = {};
  let section = "";
  for (const line of unit.split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    const head = /^\[(\w+)\]$/.exec(line);
    if (head) {
      section = head[1]!;
      out[section] = {};
      continue;
    }
    const eq = line.indexOf("=");
    const key = line.slice(0, eq);
    (out[section]![key] ??= []).push(line.slice(eq + 1));
  }
  return out;
}

describe("renderUnit (card N3)", () => {
  it("keeps its swap under systemd-oomd's 5% and asks to be taken last, with no limit on memory (23 December 2026)", () => {
    const service = parse(renderUnit(base))["Service"]!;
    expect(service["MemorySwapMax"]).toEqual(["320M"]);
    expect(service["ManagedOOMPreference"]).toEqual(["avoid"]);
    expect(Object.keys(service).filter((key) => /^Memory(Max|High)$/.test(key))).toEqual([]);
  });

  it("renders the snapshot form: node on run/current's main.ts, restart always after ten seconds, the data directory written out", () => {
    const unit = parse(renderUnit(base));
    expect(unit["Service"]!["ExecStart"]).toEqual([`"${NODE}" "/data/onebrowser/run/current/src/main.ts"`]);
    expect(unit["Service"]!["WorkingDirectory"]).toEqual(["/data/onebrowser/run/current"]);
    expect(unit["Service"]!["Restart"]).toEqual(["always"]);
    expect(unit["Service"]!["RestartSec"]).toEqual(["10"]);
    expect(unit["Service"]!["Environment"]).toEqual([
      `"PATH=/opt/n/bin:/home/op/.local/bin:/usr/local/bin:/usr/bin:/bin"`,
      `"HOME=/home/op"`,
      `"ONEBROWSER_REPO=/srv/onebrowser"`,
      `"ONEBROWSER_DATA_DIR=/data/onebrowser"`,
    ]);
    expect(unit["Unit"]!["RequiresMountsFor"]).toEqual(["/data/onebrowser"]);
    expect(unit["Install"]!["WantedBy"]).toEqual(["default.target"]);
  });

  it("renders the repository form, and the cache and log directories when given", () => {
    const unit = parse(renderUnit({ ...base, runFrom: "repo", cacheDir: "/c", logDir: "/l" }));
    expect(unit["Service"]!["ExecStart"]).toEqual([`"${NODE}" "/srv/onebrowser/src/main.ts"`]);
    expect(unit["Service"]!["Environment"]!.slice(-3)).toEqual([`"ONEBROWSER_DATA_DIR=/data/onebrowser"`, `"ONEBROWSER_CACHE_DIR=/c"`, `"ONEBROWSER_LOG_DIR=/l"`]);
  });

  it("carries a path with a space, quoted", () => {
    const unit = renderUnit({ ...base, dataDir: "/data/one browser" });
    expect(unit).toContain(`ExecStart="${NODE}" "/data/one browser/run/current/src/main.ts"`);
    expect(unit).toContain(`Environment="ONEBROWSER_DATA_DIR=/data/one browser"`);
  });

  it("refuses, by name, a value a unit cannot carry, a relative path, and a missing node", () => {
    for (const bad of ['/a"b', "/a\\b", "/a%b", "/a$b", "/a\nb"]) expect(() => renderUnit({ ...base, repo: bad })).toThrow(UnitRenderError);
    expect(() => renderUnit({ ...base, dataDir: "relative" })).toThrow(/dataDir must be an absolute path/);
    expect(() => renderUnit({ ...base, node: "" })).toThrow(/no value for node/);
    expect(() => renderUnit(base, "ExecStart={{NOPE}}")).toThrow(/asks for \{\{NOPE\}\}/);
  });

  it("builds its PATH from node's folder, the account's ~/.local/bin and the system's, once each", () => {
    expect(defaultUnitPath("/usr/bin/node", "/home/op")).toBe("/usr/bin:/home/op/.local/bin:/usr/local/bin:/bin");
  });

  it("scripts/render-unit.mjs prints the same unit, and the data directory is always written", () => {
    const data = mkdtempSync(join(tmpdir(), "n3-data-"));
    const out = execFileSync("node", [RENDER, NODE], { env: scriptEnv({ ONEBROWSER_DATA_DIR: data, ONEBROWSER_LOG_DIR: "" }) }).toString();
    expect(out).toContain(`Environment="ONEBROWSER_DATA_DIR=${data}"`);
    expect(out).toContain(`ExecStart="${NODE}" "${data}/run/current/src/main.ts"`);
    expect(out).not.toContain("ONEBROWSER_LOG_DIR");
    rmSync(data, { recursive: true, force: true });
  });
});

/** A `role: programs` config the daemon itself accepts (card N2), as the installer now reads it. */
export function programsConfig(mutate: (doc: any) => void = () => {}): string {
  const doc: any = baseConfig();
  delete doc.profiles;
  doc.role = "programs";
  doc.node = "box2";
  doc.programs = { enabled: true, surfaces: { codex: {} } };
  doc.seats = { bridge: { project_id: "bloomwinnow", api_key: "AIzaXXXX-not-a-real-key-0123456789", storage_bucket: "bloomwinnow.appspot.com" } };
  mutate(doc);
  return yaml(doc);
}

/** The whole daemon's config for a second node (card L3b): no role, the anon profile only. */
export function fullConfig(mutate: (doc: any) => void = () => {}): string {
  const doc: any = baseConfig();
  doc.node = "box2";
  doc.daemon.bind = "127.0.0.1";
  doc.profiles = [{ id: "anon", class: "anon", cdp_port: 7710 }];
  doc.programs = { enabled: true, surfaces: { codex: {} } };
  doc.seats = { bridge: { project_id: "bloomwinnow", api_key: "AIzaXXXX-not-a-real-key-0123456789", storage_bucket: "bloomwinnow.appspot.com", take_requests: false }, scheduled_readings: false };
  mutate(doc);
  return yaml(doc);
}

describe("the install and uninstall scripts, with systemd shimmed (card N3)", () => {
  let root: string;
  let shims: string;
  let log: string;
  let home: string;
  const logged = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);

  function shim(name: string, body: string): void {
    writeFileSync(join(shims, name), `#!/bin/bash\necho "${name} $*" >> "$SHIM_LOG"\n${body}\n`);
    chmodSync(join(shims, name), 0o755);
  }

  function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
    // An allow-list (card L0a, test/script-env.ts); the Linux branch is named wherever a script branches on it.
    return scriptEnv({ ONEBROWSER_OS: "Linux", SHIM_LOG: log, HOME: home, ONEBROWSER_DATA_DIR: join(root, "data"), ...extra }, { path: `${shims}:${process.env["PATH"]}` });
  }

  const run = (script: string, args: string[] = [], extra: Record<string, string> = {}) => {
    try {
      return { status: 0, out: execFileSync("bash", [script, ...args], { env: env(extra), stdio: ["ignore", "pipe", "pipe"] }).toString() };
    } catch (error) {
      const e = error as { status: number; stdout: Buffer; stderr: Buffer };
      return { status: e.status, out: `${e.stdout}${e.stderr}` };
    }
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "n3-install-"));
    shims = join(root, "shims");
    home = join(root, "home");
    log = join(root, "shim.log");
    mkdirSync(shims);
    mkdirSync(join(home, ".config/onebrowser"), { recursive: true });
    writeFileSync(join(home, ".config/onebrowser/profiles.yaml"), programsConfig());
    shim("uname", "echo Linux");
    shim("pgrep", "exit 1");
    // Card L0b: the script asks `ss` whether the port is taken; the real one would look at the real machine's real port 7700. SHIM_LISTEN says it is.
    shim("ss", `[ -n "\${SHIM_LISTEN:-}" ] && echo "LISTEN 0 511 127.0.0.1:7700 0.0.0.0:*"; exit 0`);
    // The real one refuses a file whose name is not a unit name ("Failed to prepare filename ...: Invalid argument") and says
    // so; the first stub accepted any path, which is how a mktemp name got through. SHIM_ANALYZE_FAIL makes it reject the unit.
    shim(
      "systemd-analyze",
      `for last; do :; done
case "$last" in *.service) ;; *) echo "Failed to prepare filename $last: Invalid argument" >&2; exit 1 ;; esac
[ -f "$last" ] || { echo "$last: No such file" >&2; exit 1; }
if [ -n "\${SHIM_ANALYZE_FAIL:-}" ]; then echo "$last: Unknown key name 'Bogus' in section 'Service', ignoring." >&2; exit 1; fi
exit 0`,
    );
    shim("systemctl", `case "$*" in "--user is-active --quiet onebrowser.service") exit "\${SHIM_ACTIVE:-3}" ;; "--user is-enabled --quiet onebrowser.service") exit "\${SHIM_ACTIVE:-3}" ;; *) exit 0 ;; esac`);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("renders, verifies, installs, reloads and enables; names the linger step as the owner's", () => {
    const r = run(INSTALL, ["--repo-form"]);
    expect(r.status).toBe(0);
    const unitFile = join(home, ".config/systemd/user/onebrowser.service");
    expect(parse(readFileSync(unitFile, "utf8"))["Service"]!["Environment"]).toContain(`"ONEBROWSER_DATA_DIR=${join(root, "data")}"`);
    const calls = logged();
    expect(calls.findIndex((l) => l.startsWith("systemd-analyze --user verify "))).toBeGreaterThan(-1);
    expect(calls.indexOf("systemctl --user daemon-reload")).toBeLessThan(calls.indexOf("systemctl --user enable --now onebrowser.service"));
    expect(r.out).toContain("loginctl enable-linger");
    expect(r.out).toContain("the owner's");
  });

  it("verifies a file named onebrowser.service in a directory of its own, and removes that directory", () => {
    // The test's temporary folder is the script's whole allowed world in test mode (card L0b), so it is the test's own root; the unit's directory is looked for in it.
    const scratch = root;
    const r = run(INSTALL, ["--repo-form"], { TMPDIR: scratch });
    expect(r.status).toBe(0);
    const verify = logged().find((l) => l.startsWith("systemd-analyze --user verify "))!;
    expect(verify).toMatch(/^systemd-analyze --user verify \S+\/onebrowser-unit\.[A-Za-z0-9]+\/onebrowser\.service$/);
    expect(readdirSync(scratch).filter((name) => name.startsWith("onebrowser-unit."))).toEqual([]);
  });

  it("when verify fails: prints systemd-analyze's own words, says verify failed (not a template bug), installs nothing, leaves no temp directory", () => {
    // The test's temporary folder is the script's whole allowed world in test mode (card L0b), so it is the test's own root; the unit's directory is looked for in it.
    const scratch = root;
    const r = run(INSTALL, ["--repo-form"], { TMPDIR: scratch, SHIM_ANALYZE_FAIL: "1" });
    expect(r.status).toBe(1);
    expect(r.out).toContain("Unknown key name 'Bogus'");
    expect(r.out).toContain("systemd-analyze verify failed");
    expect(r.out).not.toContain("bug in the template");
    expect(existsSync(join(home, ".config/systemd/user/onebrowser.service"))).toBe(false);
    expect(logged().filter((l) => l.includes("daemon-reload") || l.includes("enable --now"))).toEqual([]);
    expect(readdirSync(scratch).filter((name) => name.startsWith("onebrowser-unit."))).toEqual([]);
  });

  it("refuses an active unit, a missing config and macOS, and installs nothing", () => {
    const config = join(home, ".config/onebrowser/profiles.yaml");
    const active = run(INSTALL, ["--repo-form"], { SHIM_ACTIVE: "0" });
    expect(active.status).toBe(1);
    expect(active.out).toContain("already active");
    rmSync(config);
    // Card NU1: a missing config is written on a new computer; one that was paired has lost its file, and is refused.
    const paired = join(home, ".config/onebrowser/bridge-auth.json");
    writeFileSync(paired, "{}");
    expect(run(INSTALL, ["--repo-form"]).out).toContain("no config at");
    expect(existsSync(config)).toBe(false);
    shim("uname", "echo Darwin");
    expect(run(INSTALL, ["--repo-form"]).out).toContain("on macOS use scripts/install.sh");
    expect(existsSync(join(home, ".config/systemd/user/onebrowser.service"))).toBe(false);
    expect(logged().filter((l) => l.includes("enable --now"))).toEqual([]);
  });

  describe("which node it installs (card L3b)", () => {
    const config = () => join(home, ".config/onebrowser/profiles.yaml");
    const unit = () => join(home, ".config/systemd/user/onebrowser.service");

    it("a program-only node: no display lines, as before", () => {
      expect(run(INSTALL, ["--repo-form"]).status).toBe(0);
      const text = readFileSync(unit(), "utf8");
      expect(text).toContain("Description=onebrowser daemon (program-only node)");
      expect(text).not.toMatch(/EnvironmentFile|ExecStartPre|DISPLAY/);
    });

    it("the whole daemon on a second node: installed, with the user manager's display handed to Chrome and nothing but a description changed", () => {
      writeFileSync(config(), fullConfig());
      const r = run(INSTALL, ["--repo-form"]);
      expect(r.status, r.out).toBe(0);
      const text = readFileSync(unit(), "utf8");
      expect(text).toContain("Description=onebrowser daemon (whole daemon)");
      expect(text).toContain("EnvironmentFile=-%t/onebrowser-display.env");
      expect(text).toMatch(/^ExecStartPre=\/bin\/sh -c 'systemctl --user show-environment \| grep -E "\^\(WAYLAND_DISPLAY\|DISPLAY\|XAUTHORITY\)=" > "%t\/onebrowser-display.env" \|\| : > "%t\/onebrowser-display.env"'$/m);
      // Card DH1: the wait for the desktop's display comes after that line, never instead of it, and can't keep the daemon from starting ("-").
      const pre = text.split("\n").filter((l) => l.startsWith("ExecStartPre="));
      expect(pre).toHaveLength(2);
      expect(pre[1]).toMatch(/^ExecStartPre=-\/bin\/sh "[^"]+\/scripts\/wait-display\.sh" "%t\/onebrowser-display\.env" 60$/);
      expect(existsSync(/"([^"]+)"/.exec(pre[1]!)![1]!)).toBe(true);
      expect(text).toMatch(/^TimeoutStartSec=120$/m);
      // The reader scripts/safe-restart.sh relies on is untouched.
      expect(parse(text)["Service"]!["Environment"]).toContain(`"ONEBROWSER_DATA_DIR=${join(root, "data")}"`);
      expect(logged().findIndex((l) => l.startsWith("systemd-analyze --user verify "))).toBeGreaterThan(-1);
    });

    // A limit of its own: this one starts the install script nine times (3.3 s on a calm linuxbox, over 5 s, the default limit, under another project's load).
    it("refuses, by section, what is the mini's alone on a node that is not the mini, and installs nothing", { timeout: 20_000 }, () => {
      const cases: [string, (doc: any) => void, string][] = [
        ["the private Google account (a profile named gsearch)", (d) => { d.profiles.push({ id: "gsearch", class: "subs", cdp_port: 7711, login: "google", google_product: "search", domains: ["www.google.com"], grant_sessions: false }); d.defaults.google_search_profile = "gsearch"; }, "profiles[1] (gsearch): the separate Google search account may be signed in on a second node only under a hold"],
        ["a gemini profile", (d) => d.profiles.push({ id: "gemini", class: "subs", cdp_port: 7712, login: "google", google_product: "gemini", domains: ["gemini.google.com"] }), "profiles[1] (gemini): this Google profile stays on the mini"],
        ["a keepalive", (d) => d.profiles.push({ id: "nytimes", class: "subs", cdp_port: 7711, domains: ["nytimes.com"], keepalive: { every: "3d", url: "https://www.nytimes.com/account" } }), "profiles[1] (nytimes).keepalive: a keepalive is a singleton"],
        ["bmoretgif", (d) => (d.bmoretgif = { site: { origin: "https://example.test" }, sources: [] }), "bmoretgif: the Friday runs"],
        ["front_page", (d) => (d.front_page = { enabled: false, hour: 5, api_key: "env:GEMINI_API_KEY", sources: [{ id: "a", label: "A", profile: "anon", url: "https://example.test/" }] }), "front_page: the front page and its mirror"],
        ["payments", (d) => (d.payments = {}), "payments: the proofs"],
        ["a client queue", (d) => (d.consumers = { googlong: { enabled: false, project_id: "p", credentials: "file:/x", collection: "c/d/e" } }), "consumers: a client queue listened to from two nodes would each pace the same identity"],
        ["the daily reading of the web seats", (d) => delete d.seats.scheduled_readings, "seats.scheduled_readings: the daily reading of the web chat sites is the mini's"],
        ["take_requests", (d) => (d.seats.bridge.take_requests = true), "seats.bridge.take_requests is true"],
      ];
      for (const [label, change, words] of cases) {
        writeFileSync(config(), fullConfig(change));
        const r = run(INSTALL, ["--repo-form"]);
        expect(r.status, label).toBe(1);
        expect(r.out, label).toContain(words);
        expect(existsSync(unit()), label).toBe(false);
      }
      expect(logged().filter((l) => l.includes("enable --now"))).toEqual([]);
    });

    it("a program-only node taking requests is refused too, and a config the daemon itself rejects is said in the daemon's words", () => {
      writeFileSync(config(), programsConfig((d) => (d.seats.bridge.take_requests = true)));
      expect(run(INSTALL, ["--repo-form"]).out).toContain("seats.bridge.take_requests is true");
      writeFileSync(config(), "node: box2\n");
      const r = run(INSTALL, ["--repo-form"]);
      expect(r.status).toBe(1);
      expect(r.out).toContain("cannot be installed on this node, by section");
    });
  });

  it("refuses when something listens on the port, and never asks the real `ss` (card L0b)", () => {
    const r = run(INSTALL, ["--repo-form"], { SHIM_LISTEN: "1" });
    expect(r.status).toBe(1);
    expect(r.out).toContain("something is already listening on port 7700");
    expect(logged().filter((l) => l.startsWith("ss "))).toEqual(["ss -ltn sport = :7700"]);
    expect(existsSync(join(home, ".config/systemd/user/onebrowser.service"))).toBe(false);
  });

  describe("test mode: a test never reaches the real user systemd manager, a unit directory or a data directory (card L0b)", () => {
    it("refuses a unit directory outside the temporary folder, for the install and the uninstall, before any systemctl call", () => {
      for (const script of [INSTALL, UNINSTALL]) {
        const r = run(script, script === INSTALL ? ["--repo-form"] : [], { XDG_CONFIG_HOME: "/var/empty/not-a-test-dir" });
        expect(r.status).toBe(70);
        expect(r.out).toContain("the unit directory /var/empty/not-a-test-dir/systemd/user is not inside the temporary folder");
      }
      expect(logged()).toEqual([]);
    });

    it("refuses a data directory outside the temporary folder", () => {
      const r = run(INSTALL, ["--repo-form"], { ONEBROWSER_DATA_DIR: "/var/empty/not-a-test-data" });
      expect(r.status).toBe(70);
      expect(r.out).toContain("the data directory /var/empty/not-a-test-data is not inside the temporary folder");
      expect(logged()).toEqual([]);
    });

    it("refuses a systemctl that is not a stand-in inside the temporary folder: a real one on PATH, for both scripts", () => {
      // A `systemctl` of its own, outside TMPDIR, in front of the stand-in: it must never run.
      const real = mkdtempSync(join("/var/tmp", "n3-real-systemctl-"));
      try {
        writeFileSync(join(real, "systemctl"), `#!/bin/bash\necho REAL-RAN >> "${join(real, "ran")}"\nexit 0\n`);
        chmodSync(join(real, "systemctl"), 0o755);
        for (const script of [INSTALL, UNINSTALL]) {
          const r = run(script, script === INSTALL ? ["--repo-form"] : [], { PATH: `${real}:${shims}:/usr/bin:/bin` });
          expect(r.status).toBe(70);
          expect(r.out).toMatch(/systemctl on PATH is .*n3-real-systemctl-.*not a stand-in inside the temporary folder/);
        }
        expect(existsSync(join(real, "ran"))).toBe(false);
      } finally {
        rmSync(real, { recursive: true, force: true });
      }
    });
  });

  it("stops no unit and says so when none was enabled, and leaves the data alone", () => {
    const first = run(UNINSTALL);
    expect(first.status).toBe(0);
    expect(first.out).toContain("was not enabled or active");
    run(INSTALL, ["--repo-form"]);
    const second = run(UNINSTALL, [], { SHIM_ACTIVE: "0" });
    expect(second.out).toContain("stopped and disabled");
    expect(logged()).toContain("systemctl --user disable --now onebrowser.service");
    expect(existsSync(join(home, ".config/systemd/user/onebrowser.service"))).toBe(false);
  });

  describe("the writer and the reader together: safe-restart.sh on a unit renderUnit wrote", () => {
    let server: Server;
    let port: number;
    let build = "";
    beforeAll(async () => {
      server = createServer((request, response) => {
        response.setHeader("content-type", "application/json");
        response.end(request.url === "/api/health" ? JSON.stringify({ ok: true, build }) : '{"safe":true,"busy":[],"idle":[]}');
      });
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      port = (server.address() as AddressInfo).port;
    });
    afterAll(() => new Promise((done) => server.close(done)));

    it("finds the snapshot form and the data directory, with a space in it, from the rendered unit", async () => {
      const tree = join(root, "tree");
      mkdirSync(tree);
      const git = (...a: string[]) => execFileSync("git", ["-C", tree, "-c", "user.name=t", "-c", "user.email=t@example.test", ...a], { env: env() }).toString().trim();
      git("init", "-q");
      writeFileSync(join(tree, "m.ts"), "export {};\n");
      git("add", ".");
      git("commit", "-q", "-m", "one");
      build = git("rev-parse", "--short=7", "HEAD");
      const data = join(root, "data dir");
      const unit = join(root, "rendered.service");
      writeFileSync(unit, renderUnit({ node: NODE, repo: tree, home, dataDir: data }));
      mkdirSync(join(home, ".config/onebrowser"), { recursive: true });
      writeFileSync(join(home, ".config/onebrowser/token"), "t\n");
      // GNU spellings through to the real tools on a Linux host; turned into BSD ones on a Mac (card L0b).
      const linuxHost = process.platform === "linux";
      for (const [name, body] of [
        ["stat", linuxHost ? `exec /usr/bin/stat "$@"` : `shift 2; exec /usr/bin/stat -f '%m %N' "$@"`],
        ["mv", linuxHost ? `exec /bin/mv "$@"` : `case "$1" in -T) shift; exec /bin/mv -h "$@" ;; *) exec /bin/mv "$@" ;; esac`],
      ] as const)
        shim(name, body);
      const out = await new Promise<{ status: number | null; out: string }>((done) => {
        const child = spawn("bash", [RESTART, "5"], { env: env({ ONEBROWSER_OS: "Linux", ONEBROWSER_PORT: String(port), ONEBROWSER_TREE: tree, ONEBROWSER_AGENT_UNIT: unit, ONEBROWSER_CONFIRM_TRIES: "1", ONEBROWSER_DATA_DIR: "" }) });
        let text = "";
        child.stdout.on("data", (c) => (text += c));
        child.stderr.on("data", (c) => (text += c));
        child.on("close", (status) => done({ status, out: text }));
      });
      expect(out.status).toBe(0);
      expect(readFileSync(join(data, "run", "current", "BUILD"), "utf8").startsWith(build)).toBe(true);
      expect(logged()).toContain("systemctl --user restart onebrowser.service");
    });
  });
});
