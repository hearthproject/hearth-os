import { defineConfig } from "vitest/config";

export default defineConfig({
  esbuild: {
    jsx: "automatic"
  },
  test: {
    include: ["packages/**/*.test.ts", "apps/**/*.test.ts"],
    // The merge suite does real git clone/commit/merge work and can starve
    // vitest's one-minute worker RPC watchdog when it shares a run with the
    // other files. It has its own config and script, so the main suite stays
    // honest: no global error suppression, every failure counts.
    // Vendored packages under the Tauri resources tree carry their own
    // zod tests; they are build artifacts, not Hearth tests.
    exclude: [
      "apps/server/src/merge/merge.test.ts",
      "**/node_modules/**",
      "apps/desktop-tauri/src-tauri/**",
      ".hearth/**",
      "coverage/**"
    ],
    environment: "node",
    maxWorkers: 4,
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
