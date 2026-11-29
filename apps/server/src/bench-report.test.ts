import { describe, expect, it } from "vitest";
import { buildBenchmarkReport, passAtK, renderCsv, renderMarkdown, wilson95 } from "../../../scripts/bench/report.ts";

describe("benchmark report", () => {
  it("computes pass rate, Wilson interval and percentiles from task rows", () => {
    const report = buildBenchmarkReport({
      generatedAt: "2026-11-29T00:00:00.000Z",
      source: {
        provenance: "synthetic_fixture",
        model: "scripted:terminal-mini",
        results: [
          { id: "a", passed: true, durationMs: 100, attempts: 1 },
          { id: "b", passed: true, durationMs: 300, attempts: 2 },
          { id: "c", passed: false, durationMs: 200, failureCategory: "test_failure" }
        ]
      }
    });
    expect(report.summary.total).toBe(3);
    expect(report.summary.passed).toBe(2);
    expect(report.summary.passRate).toBeCloseTo(2 / 3, 6);
    expect(report.summary.p50DurationMs).toBe(200);
    expect(report.summary.p95DurationMs).toBe(300);
    expect(report.summary.wilson95?.lower).toBeGreaterThan(0);
    expect(report.summary.wilson95?.upper).toBeLessThanOrEqual(1);
    expect(report.failureCounts).toEqual({ test_failure: 1 });
  });

  it("matches a hand-computed Wilson interval", () => {
    const interval = wilson95(7, 10)!;
    expect(interval.lower).toBeCloseTo(0.3968, 3);
    expect(interval.upper).toBeCloseTo(0.8922, 3);
  });

  it("computes the unbiased pass@k estimator", () => {
    expect(passAtK(10, 3, 1)).toBeCloseTo(0.3, 6);
    expect(passAtK(10, 10, 3)).toBe(1);
    expect(passAtK(10, 0, 3)).toBe(0);
    expect(passAtK(2, 1, 3)).toBeNull();
  });

  it("renders a provenance warning and stable CSV columns", () => {
    const report = buildBenchmarkReport({
      source: {
        provenance: "synthetic_fixture",
        results: [{ id: 'a,"b', passed: false, durationMs: 10, failureCategory: "timeout" }]
      }
    });
    const markdown = renderMarkdown(report);
    expect(markdown).toContain("Synthetic fixture");
    expect(markdown).toContain("Provenance");
    const csv = renderCsv(report);
    expect(csv.split("\n")[0]).toBe("id,passed,durationMs,attempts,failureCategory,costUsd");
    expect(csv).toContain('"a,""b"');
  });
});
