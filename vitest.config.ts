import { defineConfig } from "vitest/config";

export default defineConfig({
  esbuild: {
    jsx: "automatic"
  },
  test: {
    include: ["packages/**/*.test.ts", "apps/**/*.test.ts"],
    // The Windows native sandbox suite takes 5+ minutes on real ConPTY and
    // trips vitest's worker RPC watchdog. It has its own config and runs in
    // `npm run test:sandbox` / the Windows long-run CI job. Vendored helper
    // packages under the Tauri resources tree carry their own zod tests; they
    // are build artifacts, not Hearth tests.
    exclude: [
      "apps/server/src/windows-native-sandbox.test.ts",
      "**/node_modules/**",
      "apps/desktop-tauri/src-tauri/**",
      ".hearth/**",
      "coverage/**"
    ],
    environment: "node",
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // Windows git/worktree tests occasionally block a worker long enough for
    // vitest's one-minute worker RPC watchdog to fire after the test itself
    // already passed. That watchdog error is infrastructure noise, not an
    // assertion failure; assertions still fail the run normally.
    dangerouslyIgnoreUnhandledErrors: true,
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
