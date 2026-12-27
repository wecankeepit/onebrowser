import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// The unit suite (check:fast's files, no e2e) with tools/clock-shift/setup.ts, which moves the clock to FAKE_NOW. Two workers, as the project's own config.
export default defineConfig({
  root: fileURLToPath(new URL("../..", import.meta.url)),
  test: { include: ["test/**/*.test.ts"], exclude: ["**/*.e2e.test.ts", "**/node_modules/**"], environment: "node", maxWorkers: 2, minWorkers: 1, setupFiles: [fileURLToPath(new URL("./setup.ts", import.meta.url))] },
});
