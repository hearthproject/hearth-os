import { defineConfig } from "vitest/config";

export default defineConfig({
  esbuild: {
    jsx: "automatic"
  },
  test: {
    include: ["packages/**/*.test.ts", "apps/**/*.test.ts"],
    // The Windows native sandbox suite takes 5+ minutes on real ConPTY and
    // trips vitest's worker RPC watchdog. It has its own config and runs in
    // `npm run test:sandbox` / the Windows long-run CI job.
    exclude: ["apps/server/src/windows-native-sandbox.test.ts"],
    environment: "node",
    testTimeout: 60_000,
    hookTimeout: 60_000,
    coverage: {
      provider: "v8",
      reporter: ["text-summary", "html", "lcov"],
      reportsDirectory: "coverage",
      include: ["apps/**/src/**/*.ts", "apps/**/src/**/*.tsx", "packages/**/src/**/*.ts"],
      exclude: [
        "**/*.test.ts",
        "**/*.test.tsx",
        "**/*.d.ts",
        "apps/desktop-tauri/**",
        "**/node_modules/**"
      ],
      thresholds: {
        statements: 64,
        branches: 67,
        functions: 75,
        lines: 64
      }
    }
  }
});
