// Benchmark report builder. It consumes a suite report produced by
// `run-suite.ts` (or a synthetic fixture report) and emits JSON, Markdown and
// CSV. It never invents a score: missing data becomes `null` and the
// provenance label is copied from the source report.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type FailureCategory = "none" | "agent_error" | "timeout" | "test_failure" | "budget_exceeded" | "infra";

export interface BenchmarkTaskResult {
  id: string;
  passed: boolean;
  durationMs: number;
  attempts?: number;
  failureCategory?: FailureCategory;
  usage?: { costUsd?: number; inputTokens?: number; outputTokens?: number; [key: string]: unknown };
  error?: string;
}

export interface BenchmarkTrial {
  id: string;
  attempt: number;
  passed: boolean;
}

export interface BenchmarkReport {
  schemaVersion: "hearth-benchmark-report/1";
  generatedAt: string;
  provenance: string;
  model: string | null;
  benchmark: string | null;
  summary: {
    total: number;
    passed: number;
    failed: number;
    passRate: number | null;
    wilson95: { lower: number; upper: number } | null;
    p50DurationMs: number | null;
    p95DurationMs: number | null;
    costUsd: number;
    passAtK: { k: number; value: number } | null;
  };
  failureCounts: Record<string, number>;
  tasks: BenchmarkTaskResult[];
}

export function wilson95(passed: number, total: number): { lower: number; upper: number } | null {
  if (total <= 0) return null;
  const p = passed / total;
  const z = 1.96;
  const denominator = 1 + (z * z) / total;
  const center = (p + (z * z) / (2 * total)) / denominator;
  const half = (z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total))) / denominator;
  return { lower: Math.max(0, center - half), upper: Math.min(1, center + half) };
}

export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[index] ?? null;
}

/** Unbiased pass@k estimator: 1 - C(n-c,k)/C(n,k). */
export function passAtK(total: number, passed: number, k: number): number | null {
  if (total <= 0 || k <= 0 || passed < 0 || passed > total) return null;
  if (k > total) return null;
  if (total - passed < k) return 1;
  if (passed === 0) return 0;
  let complement = 1;
  for (let index = 0; index < k; index++) {
    complement *= (total - passed - index) / (total - index);
  }
  return 1 - complement;
}

export function buildBenchmarkReport(input: {
  source: Record<string, unknown>;
  trials?: BenchmarkTrial[];
  k?: number;
  generatedAt?: string;
}): BenchmarkReport {
  const source = input.source;
  const tasks = Array.isArray(source.results)
    ? (source.results as BenchmarkTaskResult[])
    : Array.isArray(source.tasks)
      ? (source.tasks as BenchmarkTaskResult[])
      : [];
  const passed = tasks.filter((task) => task.passed).length;
  const total = tasks.length;
  const durations = tasks.map((task) => task.durationMs).filter((value): value is number => Number.isFinite(value));
  const failureCounts: Record<string, number> = {};
  let costUsd = 0;
  for (const task of tasks) {
    const category = task.failureCategory ?? (task.passed ? "none" : "agent_error");
    if (category !== "none") failureCounts[category] = (failureCounts[category] ?? 0) + 1;
    costUsd += Number(task.usage?.costUsd ?? 0);
  }
  const k = Math.max(1, Math.round(input.k ?? 1));
  const trialCount = input.trials?.length ?? 0;
  const trialPassed = input.trials?.filter((trial) => trial.passed).length ?? 0;
  return {
    schemaVersion: "hearth-benchmark-report/1",
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    provenance: String(source.provenance ?? "unknown"),
    model: typeof source.model === "string" ? source.model : null,
    benchmark: typeof source.benchmark === "string" ? source.benchmark : typeof source.suite === "string" ? source.suite : null,
    summary: {
      total,
      passed,
      failed: total - passed,
      passRate: total ? passed / total : null,
      wilson95: wilson95(passed, total),
      p50DurationMs: percentile(durations, 0.5),
      p95DurationMs: percentile(durations, 0.95),
      costUsd,
      passAtK: trialCount > 0 ? { k, value: passAtK(trialCount, trialPassed, k) ?? 0 } : null
    },
    failureCounts,
    tasks
  };
}

export function renderMarkdown(report: BenchmarkReport): string {
  const summary = report.summary;
  const passRate = summary.passRate === null ? "n/a" : `${(summary.passRate * 100).toFixed(1)}%`;
  const wilson = summary.wilson95
    ? `${(summary.wilson95.lower * 100).toFixed(1)}% – ${(summary.wilson95.upper * 100).toFixed(1)}%`
    : "n/a";
  const lines = [
    "# Benchmark report",
    "",
    `- Provenance: \`${report.provenance}\``,
    `- Benchmark: ${report.benchmark ?? "n/a"}`,
    `- Model: ${report.model ?? "n/a"}`,
    `- Generated: ${report.generatedAt}`,
    "",
    "## Summary",
    "",
    "| Metric | Value |",
    "|---|---|",
    `| Total | ${summary.total} |`,
    `| Passed / failed | ${summary.passed} / ${summary.failed} |`,
    `| Pass rate | ${passRate} |`,
    `| Wilson 95% | ${wilson} |`,
    `| p50 / p95 | ${summary.p50DurationMs ?? "n/a"} ms / ${summary.p95DurationMs ?? "n/a"} ms |`,
    `| Cost | $${summary.costUsd.toFixed(4)} |`,
    `| pass@${summary.passAtK?.k ?? "k"} | ${summary.passAtK ? (summary.passAtK.value * 100).toFixed(1) + "%" : "n/a"} |`,
    "",
    "## Tasks",
    "",
    "| Task | Passed | Duration | Attempts | Failure |",
    "|---|---|---|---|---|",
    ...report.tasks.map(
      (task) =>
        `| ${task.id} | ${task.passed ? "yes" : "no"} | ${task.durationMs} ms | ${task.attempts ?? 1} | ${task.failureCategory ?? "none"} |`
    ),
    "",
    "## Failures",
    "",
    ...(Object.keys(report.failureCounts).length
      ? Object.entries(report.failureCounts).map(([category, count]) => `- ${category}: ${count}`)
      : ["- none"]),
    "",
    report.provenance === "synthetic_fixture"
      ? "> Synthetic fixture: this exercises the harness only. It is not a model score."
      : "> Provenance is copied from the source report; do not present it as a real score unless provenance is `real_model`."
  ];
  return `${lines.join("\n")}\n`;
}

export function renderCsv(report: BenchmarkReport): string {
  const header = "id,passed,durationMs,attempts,failureCategory,costUsd";
  const rows = report.tasks.map((task) =>
    [csvCell(task.id), task.passed ? "true" : "false", String(task.durationMs), String(task.attempts ?? 1), task.failureCategory ?? "none", String(Number(task.usage?.costUsd ?? 0))].join(",")
  );
  return `${[header, ...rows].join("\n")}\n`;
}

function csvCell(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function arg(name: string, fallback: string): string;
function arg(name: string, fallback?: string): string | undefined;
function arg(name: string, fallback?: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] ?? fallback : fallback;
}

function main(): void {
  const input = resolve(arg("input", "public-benchmark.json")!);
  const source = JSON.parse(readFileSync(input, "utf8")) as Record<string, unknown>;
  const report = buildBenchmarkReport({ source, k: Number(arg("k", "1")) });
  const jsonOut = resolve(arg("json-out", input.replace(/\.json$/, ".report.json"))!);
  mkdirSync(dirname(jsonOut), { recursive: true });
  writeFileSync(jsonOut, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  const markdownOut = arg("markdown");
  if (markdownOut) {
    mkdirSync(dirname(resolve(markdownOut)), { recursive: true });
    writeFileSync(resolve(markdownOut), renderMarkdown(report), "utf8");
  }
  const csvOut = arg("csv");
  if (csvOut) {
    mkdirSync(dirname(resolve(csvOut)), { recursive: true });
    writeFileSync(resolve(csvOut), renderCsv(report), "utf8");
  }
  console.log(JSON.stringify({ report: jsonOut, passed: report.summary.passed, total: report.summary.total }, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main();
}
