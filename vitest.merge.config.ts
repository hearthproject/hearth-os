import { defineConfig } from "vitest/config";

// Dedicated config for the merge pipeline suite. Each case creates real git
// repositories, clones and commits on disk (5-16s per case on Windows), which
// can starve vitest's worker RPC watchdog when the file shares a run with 190
// other suites. The assertions are integration assertions, not unit noise, so
// they get their own serial invocation instead of a global error suppressor.
export default defineConfig({
  esbuild: {
    jsx: "automatic"
  },
  test: {
    include: ["apps/server/src/merge/merge.test.ts"],
    environment: "node",
    testTimeout: 120_000,
    hookTimeout: 120_000,
    fileParallelism: false
  }
});
