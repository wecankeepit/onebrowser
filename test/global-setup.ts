/**
 * Card TF1: vitest's global setup. One parent folder per run inside the system's temporary folder, `TMPDIR` pointed at it before any worker starts (so `os.tmpdir()` in every test, and in the
 * children `scriptEnv` hands TMPDIR to, is inside it), what it left running ended and named, then removed whole at the end (test/strays.ts); a killed run's parent is swept at the next start once it is a day old (test/tmp-run.ts). Two runs at once
 * each have their own parent. The spawn guard (src/spawn-guard.ts) reads `tmpdir()` at each call, so a stand-in here is still "inside the temporary folder".
 */
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { newParent, removeWhole, sweepLeftovers } from "./tmp-run.ts";
import { reapStrays, report } from "./strays.ts";

export default function setup(): () => void {
  const base = realpathSync(tmpdir());
  sweepLeftovers(base);
  const parent = newParent(base);
  process.env["TMPDIR"] = parent;
  process.env["ONEBROWSER_TEST_TMP_PARENT"] = parent;
  return () => {
    // What the run left running (card TF1): ended by pid and named, before its folder goes. The run's exit code is unchanged.
    const ended = reapStrays({ parent, fixtures: fileURLToPath(new URL("./fixtures", import.meta.url)) });
    if (ended.length > 0) process.stderr.write(report(ended));
    removeWhole(parent);
  };
}
