/**
 * The soak suite: long-running investigations that answer a question rather
 * than guard a behaviour. They are not part of `pnpm check` because they take
 * minutes and because a soak that fails is a finding, not a broken build.
 */
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.soak.ts"],
    environment: "node",
    testTimeout: 30 * 60_000,
    hookTimeout: 2 * 60_000,
  },
});
