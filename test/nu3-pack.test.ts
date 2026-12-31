/**
 * Card NU3: one download for a bare Mac. What may be in it, and that setup installs, updates, goes back and removes.
 *
 * What this file starts: git, tar and the setup script, in temporary folders. The "daemon" it starts is a ten-line stand-in that answers /api/health on a
 * free loopback port; no real daemon, no launch agent (`--no-service`), no page opened, no browser, nothing downloaded.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
// @ts-expect-error a plain script, no types
import { allowed, builtFor, committedAllowed, filesNaming, foreignLibraries, installLine, listedWords, pack, PAGE_ONLY, storeOf, violations, withoutOwnLinks, withoutPageOnly, writeRelease } from "../scripts/pack.mjs";

const work = mkdtempSync(join(tmpdir(), "nu3-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

function put(root: string, path: string, text: string | Buffer, mode?: number): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
  if (mode) chmodSync(join(root, path), mode);
}

describe("what may be in a download", () => {
  const OPERATORS = [".env", "onebrowser-plan.md", "onebrowser-manifesto.md", "AGENTS.md", "README.md", "docs/new-users.md", "config/profiles.example.yaml", "hosting/index.html", "test/a.test.ts", "scripts/install.sh", "scripts/safe-restart.sh", "launchd/com.example.onebrowser.plist", "src/.env", "src/notes.md", "src/a.pem", "src/store.sqlite", "firestore.rules", ".firebaserc"];

  it("takes the program's files from a commit and none of the owner's", () => {
    for (const path of ["package.json", "pnpm-lock.yaml", "src/main.ts", "src/ui/app.js", "scripts/ocr", "scripts/setup.sh", "scripts/first-config.mjs", "scripts/open-page.mjs", "scripts/start-stop.mjs", "scripts/ocr-setup-linux.sh", "scripts/ocr-linux-pins.txt", "scripts/wait-display.sh", "systemd/onebrowser.service"]) expect(committedAllowed(path), path).toBe(true);
    for (const path of OPERATORS) expect(committedAllowed(path), path).toBe(false);
  });

  it("lists what a finished download may hold and calls everything else a violation", () => {
    for (const path of ["RELEASE.json", "setup.sh", "runtime/bin/node", "runtime/LICENSE", "app/BUILD", "app/src/main.ts", "app/node_modules/ws/README.md", "app/tools/focus/focus"]) expect(allowed(path), path).toBe(true);
    for (const path of [...OPERATORS, ...OPERATORS.map((p) => `app/${p}`), "app/node_modules/x/.env", "app/tools/focus/focus.swift", "app/tools/other/other", "runtime/bin/npm", "notes.txt"]) expect(allowed(path), path).toBe(false);
  });

  it("names a link and a stray file in a folder, and a file that holds a given word", () => {
    const root = join(work, "stray");
    put(root, "app/src/a.ts", "const at = '/Users/somebody/x';\n");
    put(root, "app/.env", "A=1\n");
    symlinkSync("/etc/hosts", join(root, "app/src/link.ts"));
    expect(violations(root).sort()).toEqual(["app/.env", "app/src/link.ts"]);
    rmSync(join(root, "app/src/link.ts"));
    expect(filesNaming(root, ["/Users/somebody"])).toEqual(["app/src/a.ts"]);
    expect(filesNaming(root, ["", undefined])).toEqual([]);
  });

  it("knows what a program was built for, and which libraries a bare Mac lacks", () => {
    const mac = Buffer.alloc(32);
    mac.writeUInt32LE(0xfeedfacf, 0);
    mac.writeUInt32LE(0x0100000c, 4);
    put(work, "heads/mac", mac);
    put(work, "heads/text", "#!/bin/sh\n");
    expect(builtFor(join(work, "heads/mac"))).toEqual({ os: "darwin", arch: "arm64" });
    expect(builtFor(join(work, "heads/text"))).toBeNull();
    expect(foreignLibraries("node:\n\t/usr/lib/libz.1.dylib (compatibility version 1)\n\t/opt/homebrew/lib/libuv.1.dylib (compatibility version 1)\n\t@rpath/libnode.1.dylib (x)\n\t/System/Library/F (x)\n")).toEqual(["/opt/homebrew/lib/libuv.1.dylib", "@rpath/libnode.1.dylib"]);
  });

  it("reads the store the repository's packages came from, and none where it cannot", () => {
    put(work, "store/node_modules/.modules.yaml", '{\n  "storeDir": "/somewhere/store/v10",\n}\n');
    expect(storeOf(join(work, "store"))).toBe("/somewhere/store");
    expect(storeOf(join(work, "no-such"))).toBeUndefined();
  });
});

describe("what only the building of the shared page needs", () => {
  const root = join(import.meta.dirname, "..");

  it("is left out of a download, and nothing that stays may need it", () => {
    const modules = join(work, "page-only/node_modules");
    for (const name of ["@firebase/app", "@firebase/util", "idb", "plain"]) put(modules, `${name}/package.json`, JSON.stringify({ name, optionalDependencies: { idb: "1" } }));
    withoutPageOnly(modules);
    expect([readdirSync(modules).sort(), readdirSync(join(modules, "@firebase"))]).toEqual([["@firebase", "plain"], ["util"]]);
    put(modules, "plain/package.json", JSON.stringify({ name: "plain", dependencies: { idb: "1" } }));
    expect(() => withoutPageOnly(modules)).toThrow(/plain needs idb/);
  });

  it("is all that Firebase's browser packages and the bundler would add to what a person installs", () => {
    const asked = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    for (const name of ["@firebase/app", "@firebase/auth", "@firebase/firestore", "esbuild"]) {
      expect(asked.devDependencies[name], name).toMatch(/^\d+\.\d+\.\d+$/);
      expect(asked.dependencies, name).not.toHaveProperty([name]);
    }
    const lock = parse(readFileSync(join(root, "pnpm-lock.yaml"), "utf8"));
    /** Every package an install for use brings, by name; `without` is not followed. */
    const brought = (without?: string): Set<string> => {
      const seen = new Set<string>();
      const follow = (name: string, version: string): void => {
        const key = `${name}@${version}`;
        if (name === without || seen.has(key)) return;
        seen.add(key);
        const { dependencies, optionalDependencies } = lock.snapshots[key] ?? {};
        for (const [next, at] of Object.entries({ ...dependencies, ...optionalDependencies })) follow(next, at as string);
      };
      for (const [name, { version }] of Object.entries<{ version: string }>(lock.importers["."].dependencies)) follow(name, version);
      return new Set([...seen].map((key) => key.slice(0, key.indexOf("@", 1))));
    };
    const all = brought();
    expect(all.size).toBeGreaterThan(100);
    expect([...all].filter((name) => !brought("@firebase/app").has(name)).sort()).toEqual(PAGE_ONLY);
    for (const name of ["@firebase/auth", "@firebase/firestore", "@firebase/webchannel-wrapper", "re2js", "esbuild"]) expect(all.has(name), name).toBe(false);
  });
});

const git = (repo: string, ...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.email=t@example.test", "-c", "user.name=t", "-c", "core.hooksPath=/dev/null", ...args], { encoding: "utf8" });

describe("pack", () => {
  const repo = join(work, "repo");
  for (const [path, text] of [["package.json", '{"name":"onebrowser","version":"1.2.3"}\n'], ["pnpm-lock.yaml", "lockfileVersion: '9.0'\n"], ["src/main.ts", "export {};\n"], [".env", "MADEUP=1\n"], ["onebrowser-plan.md", "plan\n"], ["hosting/index.html", "front\n"], ["config/profiles.example.yaml", "x\n"]] as const) put(repo, path, text);
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q");
  git(repo, "add", "-f", ".");
  git(repo, "commit", "-q", "-m", "fixture");
  put(repo, "src/uncommitted.ts", "// never in a download\n");
  const elf = Buffer.alloc(64);
  elf.writeUInt32BE(0x7f454c46, 0);
  elf.writeUInt16LE(183, 18);
  put(work, "node-linux/bin/node", elf, 0o755);
  put(work, "node-linux/LICENSE", "MIT\n");
  const install = (app: string) => put(app, "node_modules/dep/index.js", "module.exports = 1;\n");
  const options = { repo, out: join(work, "out"), node: join(work, "node-linux/bin/node"), os: "linux", arch: "arm64", nodeVersion: "v24.1.0", install };

  it("makes a folder and an archive holding the commit's allowed files, a Node, and a checksum of each", () => {
    const made = pack(options);
    const commit = git(repo, "rev-parse", "HEAD").trim();
    const release = JSON.parse(readFileSync(join(made.folder, "RELEASE.json"), "utf8"));
    expect(release).toMatchObject({ product: "onebrowser", version: "1.2.3", commit, os: "linux", arch: "arm64", node: { version: "v24.1.0", portable: true } });
    expect(Object.keys(release.files).sort()).toEqual(["app/BUILD", "app/node_modules/dep/index.js", "app/package.json", "app/pnpm-lock.yaml", "app/src/main.ts", "runtime/LICENSE", "runtime/bin/node"]);
    const listed = execFileSync("tar", ["-tzf", made.archive], { encoding: "utf8" }).split("\n").filter((l) => l && !l.endsWith("/"));
    expect(listed.length).toBe(8);
    expect(listed.some((l) => /\.env|plan|hosting|config|uncommitted/.test(l))).toBe(false);
    const sum = readFileSync(`${made.archive}.sha256`, "utf8");
    expect(sum).toMatch(/^[0-9a-f]{64} {2}onebrowser-1\.2\.3-[0-9a-f]{12}-linux-arm64\.tar\.gz\n$/);
  });

  it("fails on a file that is not allowed, on the packing machine's own folders, and on a Node for another system or too old", () => {
    expect(() => pack({ ...options, install: (app: string) => { install(app); put(app, "private.txt", "x"); } })).toThrow(/not allowed in a download: app\/private\.txt/);
    expect(() => pack({ ...options, install: (app: string) => put(app, "node_modules/dep/index.js", `// ${repo}\n`) })).toThrow(/this machine's folders or account/);
    expect(() => pack({ ...options, arch: "x64" })).toThrow(/is not a Node for linux x64/);
    expect(() => pack({ ...options, nodeVersion: "v22.0.0" })).toThrow(/too old/);
  });

  it("ends on a listed name in our own files, unless the build is said to be a trial, which RELEASE.json then says", () => {
    // An invented name, given as an extra word: the list itself is not part of every copy of the code.
    const named = { ...options, words: ["quillfeather"], out: join(work, "named"), install: (app: string) => { install(app); put(app, "src/note.ts", "// by A. QUILLFEATHER\n"); } };
    expect(() => pack(named)).toThrow(/1 files hold a name from docs\/pack-words\.txt or --word: app\/src\/note\.ts\. For a trial that is not for publishing: --allow-names/);
    expect(existsSync(join(work, "named")) ? readdirSync(join(work, "named")) : []).toEqual([]);
    const trial = pack({ ...named, allowNames: true });
    expect(trial.named).toEqual(["app/src/note.ts"]);
    expect(JSON.parse(readFileSync(join(trial.folder, "RELEASE.json"), "utf8")).publish).toBe(false);
    // Another's package may say anything; a clean build says nothing about publishing.
    const clean = pack({ ...options, words: ["quillfeather"], out: join(work, "clean"), install: (app: string) => { install(app); put(app, "node_modules/dep/index.js", "// Quillfeather\n"); } });
    expect(JSON.parse(readFileSync(join(clean.folder, "RELEASE.json"), "utf8"))).not.toHaveProperty("publish");
    // The list beside the code is read without being asked for.
    for (const word of listedWords()) {
      expect(() => pack({ ...options, out: join(work, "listed"), install: (app: string) => { install(app); put(app, "src/note.ts", `// ${word.toUpperCase()}\n`); } }), "a listed name").toThrow(/hold a name/);
    }
  });
});

describe("publishing bmoreTGIF from a download", () => {
  it("carries what the publishing reads, without the owner's project or group", () => {
    for (const path of ["firebase.json", "scripts/build-tgif.mjs", "hosting/tgif/index.html", "hosting/tgif/tgif.js"]) expect(committedAllowed(path), path).toBe(true);
    for (const path of [".firebaserc", "hosting/index.html", "hosting/bmoretgif.html", "scripts/build-hosting.mjs"]) expect(committedAllowed(path), path).toBe(false);
    const app = join(work, "publishing");
    for (const page of ["hosting/tgif/index.html", "hosting/tgif/issue.html"]) put(app, page, readFileSync(page));
    withoutOwnLinks(app);
    // A line that holds a group's address goes; one that waits for the address from settings stays as it is.
    for (const page of ["hosting/tgif/index.html", "hosting/tgif/issue.html"]) {
      const before = readFileSync(page, "utf8");
      const text = readFileSync(join(app, page), "utf8");
      expect(text, page).not.toContain("groups.google.com/g/");
      expect(text.split("\n")).toHaveLength(before.split("\n").length - (before.includes("groups.google.com/g/") ? 1 : 0));
    }
    // The line that waits for the address from settings holds none, and stays.
    const waiting = '<p class="join" id="join-line" hidden><a class="button" id="join">get it Fridays by e-mail</a></p>\n';
    put(app, "hosting/tgif/index.html", waiting);
    withoutOwnLinks(app);
    expect(readFileSync(join(app, "hosting/tgif/index.html"), "utf8")).toBe(waiting);
    put(app, "hosting/tgif/index.html", '<a href="https://groups.google.com/g/another">join</a>\n');
    expect(() => withoutOwnLinks(app)).toThrow(/still holds a group's address/);
  });
});

describe("the line for Terminal", () => {
  const os = process.platform === "linux" ? "linux" : "darwin";
  const name = "onebrowser-1.0.0-aaaaaaaaaaaa";
  // The line's folders are made in the test's own, also on Linux, where the line names /var/tmp.
  const mktempIn = (root: string) => put(root, "bin/mktemp", `#!/bin/bash\nexec /usr/bin/mktemp -d ${JSON.stringify(join(root, "line.XXXXXX"))}\n`, 0o755);

  it("unpacks and runs only what matches the sum written in it", () => {
    const root = join(work, "line");
    put(root, `from/${name}/setup.sh`, `#!/bin/bash\necho ran >>${JSON.stringify(join(root, "ran.txt"))}\n`, 0o755);
    execFileSync("tar", ["-czf", join(root, "from", `${name}.tar.gz`), "-C", join(root, "from"), name]);
    mktempIn(root);
    // A stand-in for curl: the last argument's file, from the folder above.
    put(root, "bin/curl", `#!/bin/bash\ncp ${JSON.stringify(join(root, "from"))}/"$(basename "\${!#}")" .\n`, 0o755);
    const run = (sum: string) => execFileSync("/bin/bash", ["-c", installLine({ base: "https://example.org/get", name, sum, os })], { stdio: "pipe", env: { PATH: `${join(root, "bin")}:/usr/bin:/bin`, HOME: root, TMPDIR: root } });

    expect(() => run("0".repeat(64))).toThrow();
    expect(existsSync(join(root, "ran.txt"))).toBe(false);
    run(createHash("sha256").update(readFileSync(join(root, "from", `${name}.tar.gz`))).digest("hex"));
    expect(readFileSync(join(root, "ran.txt"), "utf8")).toBe("ran\n");
  });

  it("fetches nothing where the disk has less free than the install needs, and says both figures", () => {
    const root = join(work, "line-room");
    mktempIn(root);
    put(root, "bin/curl", `#!/bin/bash\necho fetched >>${JSON.stringify(join(root, "fetched.txt"))}\nexit 1\n`, 0o755);
    const df = (kib: number) => put(root, "bin/df", `#!/bin/bash\nprintf 'Filesystem 1024-blocks Used Available Capacity Mounted on\\n/dev/x 1 1 ${kib} 50%% /\\n'\n`, 0o755);
    const line = installLine({ base: "https://example.org/get", name, sum: "1".repeat(64), os, needMb: 900 });
    const run = (shell: string) => spawnSync(shell, ["-c", line], { encoding: "utf8", env: { PATH: `${join(root, "bin")}:/usr/bin:/bin`, HOME: root, TMPDIR: root } });
    // A Mac's Terminal runs zsh, a Linux's usually bash.
    for (const shell of ["/bin/bash", ...(existsSync("/bin/zsh") ? ["/bin/zsh"] : [])]) {
      df(100_000);
      const short = run(shell);
      expect([short.status !== 0, short.stderr], shell).toEqual([true, "onebrowser needs about 900 MB of free disk to install, and this computer has 102 MB\n"]);
      expect(existsSync(join(root, "fetched.txt")), shell).toBe(false);
      df(10_000_000);
      expect(run(shell).status, shell).not.toBe(0);
      expect(readFileSync(join(root, "fetched.txt"), "utf8"), shell).toBe("fetched\n");
      rmSync(join(root, "fetched.txt"));
    }
  });

  it("on Linux works on disk where the temporary folder is memory with too little room, and there where the disk's folder can't be written to", () => {
    const root = join(work, "line-memory");
    // Stand-ins: `/var/tmp` is the folder `disk`, the temporary folder is `memory`, and `df` says how much is free where it is asked.
    put(root, "bin/mktemp", `#!/bin/bash\ncase "$2" in /var/tmp/*) at=${JSON.stringify(join(root, "disk"))} ;; *) at=${JSON.stringify(join(root, "memory"))} ;; esac\nexec /usr/bin/mktemp -d "$at/x.XXXXXX"\n`, 0o755);
    put(root, "bin/df", `#!/bin/bash\ncase "$PWD" in */disk/*) free=10000000 ;; *) free="$MEMORY_FREE" ;; esac\nprintf 'Filesystem 1024-blocks Used Available Capacity Mounted on\\nx 1 1 %s 50%% /\\n' "$free"\n`, 0o755);
    put(root, "bin/curl", `#!/bin/bash\npwd >>${JSON.stringify(join(root, "fetched.txt"))}\nexit 1\n`, 0o755);
    mkdirSync(join(root, "memory"));
    const line = installLine({ base: "https://example.org/get", name, sum: "1".repeat(64), os: "linux", needMb: 900 });
    const run = (shell: string, memoryFree: number) =>
      spawnSync(shell, ["-c", line], { encoding: "utf8", env: { PATH: `${join(root, "bin")}:/usr/bin:/bin`, HOME: root, MEMORY_FREE: String(memoryFree) } });
    const fetchedIn = () => (existsSync(join(root, "fetched.txt")) ? readFileSync(join(root, "fetched.txt"), "utf8").trim().split("/").at(-2) : null);
    for (const shell of ["/bin/bash", ...(existsSync("/bin/zsh") ? ["/bin/zsh"] : [])]) {
      mkdirSync(join(root, "disk"));
      const ran = run(shell, 100_000);
      expect([ran.stderr.replace(/disk\/x\.\w+/, "disk/…"), fetchedIn()], shell).toEqual([`What was downloaded is still in ${join(root, "disk/…")}\n`, "disk"]);
      expect(readdirSync(join(root, "memory")), shell).toEqual([]);
      rmSync(join(root, "disk"), { recursive: true });
      rmSync(join(root, "fetched.txt"));
      expect([run(shell, 10_000_000).stderr.includes("free disk"), fetchedIn()], shell).toEqual([false, "memory"]);
      for (const left of readdirSync(join(root, "memory"))) rmSync(join(root, "memory", left), { recursive: true });
      rmSync(join(root, "fetched.txt"));
      expect([run(shell, 100_000).stderr, fetchedIn()], shell).toEqual(["onebrowser needs about 900 MB of free disk to install, and this computer has 102 MB\n", null]);
      expect(readdirSync(join(root, "memory")), shell).toEqual([]);
    }
  });

  it("removes the folder it made after a good setup and no other, and leaves the person where they were; after a failure the folder stays and is named", () => {
    const root = join(work, "line folder's");
    put(root, `from/${name}/setup.sh`, '#!/bin/bash\n[ -z "$TAKES_AWAY" ] || rmdir "$TAKES_AWAY"\nexit "$SETUP_ENDS"\n', 0o755);
    execFileSync("tar", ["-czf", join(root, "from.tar.gz"), "-C", join(root, "from"), name]);
    put(root, "bin/curl", `#!/bin/bash\n[ -z "$NO_NET" ] || exit 6\ncp ${JSON.stringify(join(root, "from.tar.gz"))} ${name}.tar.gz\n`, 0o755);
    put(root, "bin/mktemp", `#!/bin/bash\nexec /usr/bin/mktemp -d ${JSON.stringify(join(root, "made here", "x.XXXXXX"))}\n`, 0o755);
    put(root, "made here/theirs/kept.txt", "theirs");
    mkdirSync(join(root, "was here"));
    const good = createHash("sha256").update(readFileSync(join(root, "from.tar.gz"))).digest("hex");
    for (const system of ["linux", "darwin"]) {
      const run = (shell: string, over: { sum?: string; env?: Record<string, string> } = {}) => {
        const line = installLine({ base: "https://example.org/get", name, sum: over.sum ?? good, os: system, needMb: 1 });
        // Each system's line runs on the other too: older Macs have no sha256sum, and some Linuxes have no shasum in these folders (Arch keeps it with Perl's own).
        const has = (tool: string) => ["/usr/bin", "/bin", "/sbin"].some((folder) => existsSync(join(folder, tool)));
        const tools = system === "linux" ? (has("sha256sum") ? "" : 'sha256sum() { shasum -a 256 "$@"; }; ') : has("shasum") ? "" : 'shasum() { shift 2; sha256sum "$@"; }; ';
        return spawnSync(shell, ["-c", `${tools}${line}; echo "$? $(basename "$PWD")"`], { cwd: join(root, "was here"), encoding: "utf8", env: { PATH: `${join(root, "bin")}:/usr/bin:/bin:/sbin`, HOME: root, SETUP_ENDS: "0", ...over.env } });
      };
      const left = () => readdirSync(join(root, "made here")).filter((entry) => entry !== "theirs");
      for (const shell of ["/bin/bash", ...(existsSync("/bin/zsh") ? ["/bin/zsh"] : [])]) {
        const ok = run(shell);
        expect([ok.stdout.trim().split("\n").at(-1), ok.stderr, left()], `${system} ${shell}`).toEqual(["0 was here", "", []]);
        // Also where the person's own folder is gone by then.
        const gone = run(shell, { env: { TAKES_AWAY: join(root, "was here") } });
        expect([gone.stdout.trim().split("\n").at(-1), gone.stderr.includes("still in"), left()], `${system} ${shell}, their folder gone`).toEqual(["0 was here", false, []]);
        mkdirSync(join(root, "was here"));
        const failures: Record<string, { sum?: string; env?: Record<string, string> }> = { setup: { env: { SETUP_ENDS: "3" } }, sum: { sum: "1".repeat(64) }, net: { env: { NO_NET: "1" } } };
        for (const [why, over] of Object.entries(failures)) {
          const failed = run(shell, over);
          const [folder, ...more] = left();
          expect(more, why).toEqual([]);
          expect(failed.stdout.trim().split("\n").at(-1), `${system} ${shell} ${why}`).toBe("1 was here");
          expect(failed.stderr, `${system} ${shell} ${why}`).toContain(`What was downloaded is still in ${join(root, "made here", folder!)}\n`);
          rmSync(join(root, "made here", folder!), { recursive: true });
        }
      }
    }
    expect(readFileSync(join(root, "made here/theirs/kept.txt"), "utf8")).toBe("theirs");
  });

  it("takes a plain https address only, and holds a place where none is given", () => {
    const sum = "1".repeat(64);
    expect(installLine({ base: "https://example.org/get/", name, sum, os: "darwin" })).toContain(`curl -fsSLO https://example.org/get/${name}.tar.gz && echo "${sum}  ${name}.tar.gz" | shasum -a 256 -c - && tar -xzf`);
    expect(installLine({ base: undefined, name, sum, os: "linux" })).toContain(`<the download's address>/${name}.tar.gz`);
    for (const base of ["http://example.org", "https://example.org/$(id)", "https://example.org/a b"]) expect(() => installLine({ base, name, sum, os: "darwin" }), base).toThrow(/plain https/);
  });
});

describe.runIf(process.platform === "darwin")("setup on a Mac, without a launch agent", () => {
  const root = join(work, "mac");
  // No real lsof, which can wait on a slow drive for minutes: one that shows no listener, so that the port is tried.
  put(root, "nolsof/lsof", "#!/bin/bash\nexit 1\n", 0o755);
  const SYSTEM = `${join(root, "nolsof")}:/usr/bin:/bin:/usr/sbin:/sbin`;
  const home = join(root, "home");
  const prefix = join(home, "Library", "Application Support", "onebrowser", "app");
  const uid = () => new Promise<number>((done) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address() as { port: number }; s.close(() => done(port)); }); });
  let port = 0;

  /** A download whose daemon is a stand-in: it answers health with the BUILD it was made with, or exits at once when `broken`. */
  function download(commit: string, broken = false): string {
    const dir = join(root, `dl-${commit.slice(0, 4)}${broken ? "-broken" : ""}`);
    const main = broken
      ? "process.exit(1);\n"
      : [
          'import { createServer } from "node:http";',
          'import { readFileSync } from "node:fs";',
          'const build = readFileSync(new URL("../BUILD", import.meta.url), "utf8").slice(0, 7);',
          'createServer((q, a) => {',
          '  if (q.url !== "/api/sign-in/code") return void a.end(JSON.stringify({ ok: true, build }));',
          '  const token = readFileSync(`${process.env.HOME}/.config/onebrowser/token`, "utf8").trim();',
          '  a.statusCode = q.method === "POST" && q.headers.authorization === `Bearer ${token}` ? 201 : 401;',
          '  a.end(JSON.stringify({ code: "stand-in_code" }));',
          '}).listen(Number(process.env.NU3_PORT), "127.0.0.1");',
          '',
        ].join("\n");
    put(dir, "app/BUILD", `${commit}\n`);
    put(dir, "app/src/main.ts", main);
    // The stand-in for scripts/first-config.mjs: the same first line of the port, written only where there is no file.
    put(dir, "app/scripts/first-config.mjs", 'import { mkdirSync, writeFileSync } from "node:fs";\nimport { dirname } from "node:path";\nmkdirSync(dirname(process.argv[2]), { recursive: true });\nwriteFileSync(process.argv[2], "daemon:\\n  port: 7700\\n", { flag: "wx" });\n');
    put(dir, "app/package.json", '{"type":"module"}\n');
    put(dir, "runtime/bin/node", `#!/bin/bash\nexec -a "$0" ${JSON.stringify(process.execPath)} "$@"\n`, 0o755);
    put(dir, "setup.sh", readFileSync(new URL("../scripts/setup.sh", import.meta.url)), 0o755);
    writeRelease(dir, { product: "onebrowser", version: "1.0.0", commit, os: process.platform, arch: process.arch });
    return dir;
  }
  const setup = (dir: string, ...args: string[]) =>
    execFileSync("/bin/bash", [join(dir, "setup.sh"), ...args, "--home", home, "--port", String(port), "--no-service", "--no-open", "--wait", "8"], { encoding: "utf8", env: { PATH: SYSTEM, HOME: home, NU3_PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"] });
  const health = () => execFileSync("/usr/bin/curl", ["-s", "--max-time", "2", `http://127.0.0.1:${port}/api/health`], { encoding: "utf8" });
  const A = "a".repeat(40);
  const B = "b".repeat(40);
  const C = "c".repeat(40);

  it("installs, updates beside the old one, goes back when the new one does not answer, and removes the program only", async () => {
    port = await uid();
    expect(setup(download(A))).toMatch(/onebrowser 1\.0\.0-aaaaaaaaaaaa answers on port/);
    expect(health()).toContain('"build":"aaaaaaa"');
    // No settings file was there: the first one is written, with the port asked for.
    expect(readFileSync(join(home, ".config/onebrowser/profiles.yaml"), "utf8")).toBe(`daemon:\n  port: ${port}\n`);
    expect(setup(download(B))).toMatch(/1\.0\.0-bbbbbbbbbbbb answers/);
    expect(health()).toContain('"build":"bbbbbbb"');
    expect(readlinkSync(join(prefix, "current"))).toBe("versions/1.0.0-bbbbbbbbbbbb");
    expect(existsSync(join(prefix, "versions", "1.0.0-aaaaaaaaaaaa"))).toBe(true);

    let said = "";
    try {
      setup(download(C, true));
    } catch (error) {
      said = String((error as { stderr: string }).stderr);
    }
    expect(said).toMatch(/did not answer; 1\.0\.0-bbbbbbbbbbbb is running again/);
    expect(health()).toContain('"build":"bbbbbbb"');
    expect(readlinkSync(join(prefix, "current"))).toBe("versions/1.0.0-bbbbbbbbbbbb");

    put(home, "Library/Application Support/onebrowser/onebrowser.sqlite", "his data\n");
    expect(setup(download(B), "uninstall", "--remove-data")).toMatch(/Your data is kept/);
    expect(existsSync(join(prefix, "versions"))).toBe(false);
    // No terminal to type the sentence at: the data stays.
    expect(readFileSync(join(home, "Library/Application Support/onebrowser/onebrowser.sqlite"), "utf8")).toBe("his data\n");
    expect(() => health()).toThrow();
  }, 90_000);

  it("opens the page signed in, the address on standard input only, and says how to paste the key where no code is given", async () => {
    port = await uid();
    rmSync(join(home, ".config"), { recursive: true, force: true });
    put(home, ".config/onebrowser/token", "MADEUP-token-for-setup\n", 0o600);
    // Stand-ins for the two programs that would open a browser on this machine: each only writes down what it was given.
    const seen = join(root, "opened.txt");
    put(root, "fakebin/open", `#!/bin/bash\nprintf 'open %s\\n' "$*" >>${JSON.stringify(seen)}\n`, 0o755);
    put(root, "fakebin/osa", `#!/bin/bash\nprintf 'args=%s stdin=' "$#" >>${JSON.stringify(seen)}\ncat >>${JSON.stringify(seen)}\n`, 0o755);
    const run = (opener: string) =>
      execFileSync("/bin/bash", [join(download(A), "setup.sh"), "--home", home, "--port", String(port), "--no-service", "--wait", "8"], { encoding: "utf8", env: { PATH: `${join(root, "fakebin")}:${SYSTEM}`, HOME: home, NU3_PORT: String(port), ONEBROWSER_SETUP_OPENER: opener } });

    const said = run(join(root, "fakebin/osa"));
    expect(said).toContain("The page is open in your browser.");
    expect(said).not.toMatch(/MADEUP|stand-in_code/);
    expect(readFileSync(seen, "utf8")).toBe(`args=0 stdin=open location "http://127.0.0.1:${port}/ui/chrome.html#code=stand-in_code"\n`);

    // The first time it was the guide for Chrome; from now on it is the page itself.
    rmSync(seen);
    const refused = run("/usr/bin/false");
    expect(refused).toContain("It is the one line in this file");
    expect(refused).not.toContain("MADEUP");
    expect(readFileSync(seen, "utf8")).toBe(`open http://127.0.0.1:${port}/ui/\n`);
    // Removing works from the copy that was installed, after the download is gone: the line the README gives.
    expect(setup(join(prefix, "current"), "uninstall")).toContain("removed the program");
    expect(existsSync(prefix)).toBe(false);
  }, 60_000);

  it("leaves macOS's download mark alone and starts nothing that carries it, saying why and what to do instead", async () => {
    port = await uid();
    rmSync(join(home, ".config"), { recursive: true, force: true });
    rmSync(prefix, { recursive: true, force: true });
    // Stand-ins only: no real mark is set, so nothing here can raise an alert. It answers for what it is asked about, and writes down how.
    const asked = join(root, "asked.txt");
    put(root, "markbin/xattr", `#!/bin/bash\necho "$1" >>${JSON.stringify(asked)}\necho "$2: com.apple.quarantine"\n`, 0o755);
    const ran = join(root, "ran.txt");
    const dir = download(A);
    put(dir, "runtime/bin/node", `#!/bin/bash\necho node >>${JSON.stringify(ran)}\nexec -a "$0" ${JSON.stringify(process.execPath)} "$@"\n`, 0o755);
    writeRelease(dir, { product: "onebrowser", version: "1.0.0", commit: A, os: process.platform, arch: process.arch });
    const archiveFile = join(root, "marked.tar.gz");
    writeFileSync(archiveFile, "not even an archive: it is not opened");
    for (const more of [[], ["--archive", archiveFile]]) {
      let said = "";
      try {
        execFileSync("/bin/bash", [join(dir, "setup.sh"), ...more, "--home", home, "--port", String(port), "--no-service", "--no-open"], { stdio: "pipe", env: { PATH: `${join(root, "markbin")}:${SYSTEM}`, HOME: home } });
      } catch (error) {
        said = String((error as { stderr: Buffer }).stderr);
      }
      expect(said).toBe("onebrowser setup: macOS marks what a browser downloads, so that it can check it before it runs, and this download carries that mark. Nothing was started: install with the line for Terminal from the page you got this from, or from the source with git clone.\n");
    }
    expect(existsSync(ran)).toBe(false);
    expect(existsSync(prefix)).toBe(false);
    expect(existsSync(join(home, ".config"))).toBe(false);
    expect(readFileSync(asked, "utf8")).toBe("-r\n-r\n");
  }, 60_000);

  it("asks once before installing on a computer with other accounts, counts them and keeps no name", async () => {
    port = await uid();
    rmSync(join(home, ".config"), { recursive: true, force: true });
    rmSync(prefix, { recursive: true, force: true });
    const data = join(home, "Library/Application Support/onebrowser");
    rmSync(join(data, ".other-accounts-accepted"), { force: true });
    // A stand-in for the list of accounts: this one and one other person's, beside the system's own.
    const own = `[ "$1" != /Search ] || { echo 'SearchPath: /Local/Default'; exit 0; }`;
    put(root, "twobin/dscl", `#!/bin/bash\n${own}\nprintf 'root 0\\n_www 70\\nme %s\\nbenjamin 777\\n' "$(id -u)"\n`, 0o755);
    const run = (answer: string | null, ...more: string[]) =>
      execFileSync("/bin/bash", [join(download(A), "setup.sh"), ...more, "--home", home, "--port", String(port), "--no-service", "--no-open", "--wait", "8"], { encoding: "utf8", stdio: "pipe", input: answer ?? "", env: { PATH: `${join(root, "twobin")}:${SYSTEM}`, HOME: home, NU3_PORT: String(port) } });
    for (const answer of [null, "no\n", "y\n"]) expect(() => run(answer), String(answer)).toThrow(/nothing was installed/);
    expect(existsSync(prefix)).toBe(false);
    expect(existsSync(join(home, ".config"))).toBe(false);
    const said = run("yes\n");
    expect(said).toContain("Use a computer only you have an account on.");
    expect(said).toContain("This computer has other accounts (1).");
    expect(said).not.toContain("benjamin");
    expect(readFileSync(join(data, ".other-accounts-accepted"), "utf8")).toBe("");
    // An update is not asked again.
    expect(run(null)).not.toContain("other accounts");
    rmSync(join(data, ".other-accounts-accepted"));
    expect(run(null, "--other-accounts-ok")).toContain("answers");
    setup(join(prefix, "current"), "uninstall");
    // No list, or an empty one, is no count: others may have an account.
    rmSync(join(data, ".other-accounts-accepted"), { force: true });
    // Nor is a search path that can't be read; a directory in it is said for what it is.
    const directory = `[ "$1" != /Search ] || { echo 'SearchPath: /Local/Default /LDAPv3/ldap.example.com'; exit 0; }\necho "me $(id -u)"`;
    for (const [list, why] of [[`${own}\nexit 1`, "accounts couldn't be counted"], [`${own}\nexit 0`, "accounts couldn't be counted"], [`echo "me $(id -u)"`, "accounts couldn't be counted"], [directory, "takes accounts from a directory"]] as const) {
      put(root, "twobin/dscl", `#!/bin/bash\n${list}\n`, 0o755);
      let said = "";
      try {
        run(null);
      } catch (error) {
        said = String((error as { stdout: string }).stdout);
      }
      expect(said, list).toContain(why);
      expect(existsSync(prefix), list).toBe(false);
    }
  }, 90_000);

  it("refuses a damaged download and a port another program holds, changing nothing", async () => {
    port = await uid();
    rmSync(join(home, ".config"), { recursive: true, force: true });
    rmSync(prefix, { recursive: true, force: true });
    const damaged = download("d".repeat(40));
    writeFileSync(join(damaged, "app/src/main.ts"), "process.exit(0);\n");
    expect(() => setup(damaged)).toThrow(/could not be verified/);
    const other = createServer().listen(port, "127.0.0.1");
    await new Promise((done) => other.once("listening", done));
    try {
      expect(() => setup(download("e".repeat(40)))).toThrow(/another program already listens/);
      // Another person's program on the same computer is not shown to lsof: a stand-in that shows nothing, and the port still tells.
      put(root, "blindbin/lsof", "#!/bin/bash\nexit 1\n", 0o755);
      expect(() => execFileSync("/bin/bash", [join(download("f".repeat(40)), "setup.sh"), "--home", home, "--port", String(port), "--no-service", "--no-open", "--wait", "8"], { stdio: "pipe", env: { PATH: `${join(root, "blindbin")}:/usr/bin:/bin`, HOME: home, NU3_PORT: String(port) } })).toThrow(/another program already listens/);
    } finally {
      other.close();
    }
    // Not even an empty folder is left behind.
    expect(existsSync(prefix)).toBe(false);
    expect(existsSync(join(home, ".config"))).toBe(false);
  }, 60_000);
});

describe("the packer started through a link", () => {
  it("does its work, rather than ending well with nothing packed", () => {
    const dir = mkdtempSync(join(tmpdir(), "ob-pack-link-"));
    try {
      symlinkSync(join(import.meta.dirname, ".."), join(dir, "link"));
      const { status, stderr } = spawnSync(process.execPath, [join(dir, "link", "scripts", "pack.mjs"), "--no-such-word"], { encoding: "utf8" });
      expect([status, stderr]).toEqual([1, "pack: unknown argument: --no-such-word\n"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
