import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

describe("soak harness", () => {
  it("runs a synthetic session wave and writes a report", () => {
    const root = mkdtempSync(join(tmpdir(), "hearth-soak-"));
    const reportPath = join(root, "soak.json");
    const run = spawnSync(process.execPath, ["--import", "tsx", "scripts/soak-100.ts", reportPath], {
      cwd: process.cwd(),
      env: { ...process.env, HEARTH_SOAK_SESSIONS: "20", HEARTH_SOAK_WORKERS: "2", HEARTH_SOAK_CONCURRENCY: "3" },
      encoding: "utf8",
      timeout: 60_000
    });
    expect(run.status, run.stderr).toBe(0);
    const report = JSON.parse(readFileSync(reportPath, "utf8"));
    expect(report.scenario.sessions).toBe(20);
    expect(report.result).toMatchObject({ completed: 20, deadLetters: 0, leased: 0 });
    expect(report.result.queueP50Ms).toBeGreaterThanOrEqual(0);
    rmSync(root, { recursive: true, force: true });
  });
});
