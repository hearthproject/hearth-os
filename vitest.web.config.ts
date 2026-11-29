import { defineConfig } from "vitest/config";

export default defineConfig({
  esbuild: {
    jsx: "automatic"
  },
  test: {
    include: ["apps/web/src/**/*.test.tsx"],
    environment: "jsdom",
    setupFiles: ["./apps/web/src/test-setup.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000
  }
});
