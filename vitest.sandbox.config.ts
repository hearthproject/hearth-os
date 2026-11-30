import { defineConfig } from "vitest/config";

// Dedicated config for the Windows native sandbox suite. Each case spawns a
// real ConPTY helper and takes 30-70s, so this file runs serially with a long
// timeout instead of sharing the main suite's worker watchdog.
export default defineConfig({
  esbuild: {
    jsx: "automatic"
  },
  test: {
    include: ["apps/server/src/windows-native-sandbox.test.ts"],
    environment: "node",
    testTimeout: 120_000,
    hookTimeout: 120_000,
    fileParallelism: false
  }
});
