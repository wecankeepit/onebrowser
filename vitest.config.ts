import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Card TF1: one parent folder of the temporary folder per run, removed whole at the end (test/global-setup.ts).
    globalSetup: ["test/global-setup.ts"],
    // Card SG2: no connection to anything but loopback in any test file (test/network-guard.ts).
    setupFiles: ["test/network-guard.ts"],
    environment: "node",
    // Card OS1: the clocks a config does not name follow the computer's zone; the suite's expected days are one zone's.
    env: { TZ: "America/New_York" },
    /**
     * Two test files at a time, not one per core, M21.
     *
     * Every `*.e2e.test.ts` file launches a real Chrome, and Chrome is eight or
     * nine processes and several hundred MB RSS. Vitest's default is a worker
     * per core, which on this machine meant eleven Chromes racing each other on
     * 16 GB with swap already nearly full. The result was a suite that passed
     * file by file and failed as a whole, with a different set of timeouts each
     * run — which is worse than a suite that fails, because it teaches you to
     * re-run rather than to look.
     *
     * The unit files do not need this and lose a little wall-clock to it. That
     * is the cheaper half of the trade: a check whose result means something.
     *
     * If this machine ever has memory to spare, raise it. The number is here
     * because of the hardware, not because of the tests.
     */
    maxWorkers: 2,
    minWorkers: 1,
  },
});
