/** Setup looks at the free disk before it unpacks or copies (card w3-room). `df` here is a stand-in, and nothing is installed or started. */
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SETUP = join(import.meta.dirname, "..", "scripts", "setup.sh");
let root: string;

const stand = (name: string, body: string) => {
  writeFileSync(join(root, "bin", name), `#!/bin/bash\n${body}\n`);
  chmodSync(join(root, "bin", name), 0o755);
};
/** `df` that shows this much free, in KiB, on a disk whose name holds a space. */
const free = (kib: number) => stand("df", `printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\\nmap of two words 999 999 ${kib} 50%% /a b\\n'`);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "onebrowser-room-"));
  mkdirSync(join(root, "bin"));
  mkdirSync(join(root, "home"));
  // Never reached; here so that no run can reach the real ones.
  stand("lsof", "exit 1");
  stand("systemctl", "exit 1");
  stand("launchctl", "exit 1");
  // An archive that unpacks to 3 MB and is no onebrowser, so that a run that gets past the look ends there.
  mkdirSync(join(root, "pack", "thing"), { recursive: true });
  writeFileSync(join(root, "pack", "thing", "zeros"), Buffer.alloc(3 * 1024 * 1024));
  execFileSync("tar", ["-czf", join(root, "thing.tar.gz"), "-C", join(root, "pack"), "thing"]);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const setup = () =>
  spawnSync("/bin/bash", [SETUP, "--archive", join(root, "thing.tar.gz"), "--unchecked", "--home", join(root, "home"), "--no-service", "--no-open", "--other-accounts-ok"], {
    encoding: "utf8",
    env: { PATH: `${join(root, "bin")}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: join(root, "home") },
    timeout: 30_000,
  });

describe.skipIf(process.platform === "win32")("setup on a nearly full disk", () => {
  it("says how much is needed and how much is free, and unpacks nothing", () => {
    free(150_000);
    const run = setup();
    expect(run.status).toBe(1);
    // 200 MB to spare and the 3 MB archive, an eighth more for how it lies on disk.
    expect(run.stderr).toMatch(/not enough free disk: this needs about 20[34] MB where the program goes \(.*\/app\), and 153 MB are free\. Nothing was installed or changed/);
    expect(readdirSync(join(root, "home"))).toEqual([]);
  });

  it("goes on where there is room, and where the system says nothing", () => {
    for (const df of [() => free(1_000_000), () => stand("df", "exit 1")]) {
      df();
      const run = setup();
      expect(run.stderr).not.toContain("not enough free disk");
      expect(run.stderr).toContain("this is not an unpacked onebrowser download");
    }
    expect(existsSync(join(root, "thing.tar.gz"))).toBe(true);
  });

  it("says that programs can't start from there, where they can't, and not that it is no download", () => {
    free(1_000_000);
    // A disk mounted "noexec" shows its programs as files that can't be run, and so does one without that mark.
    writeFileSync(join(root, "pack", "thing", "RELEASE.json"), "{}");
    mkdirSync(join(root, "pack", "thing", "runtime", "bin"), { recursive: true });
    writeFileSync(join(root, "pack", "thing", "runtime", "bin", "node"), "", { mode: 0o644 });
    execFileSync("tar", ["-czf", join(root, "thing.tar.gz"), "-C", join(root, "pack"), "thing"]);
    const run = setup();
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/doesn't let programs start from .*"noexec".* Unpack the download into your home folder and run the setup\.sh in it\./);
    expect(run.stderr).not.toContain("not an unpacked");
  });
});
