import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { api } from "../lib/api.ts";
import type { ObservabilitySummaryView } from "../lib/types.ts";
import { DiagnosticsPanel } from "./DiagnosticsPanel.tsx";

const summary: ObservabilitySummaryView = {
  summary: {
    spans: 8,
    traces: 2,
    errorSpans: 1,
    errorRate: 12.5,
    p50DurationMs: 20,
    p95DurationMs: 80,
    recent: []
  },
  metrics: {
    modelP50Ms: 120,
    modelP95Ms: 900,
    toolP50Ms: 10,
    toolP95Ms: 40,
    tokens: 1234,
    costUsd: 0.0123,
    schedulerFailures: 1,
    samples: 9
  },
  workers: { workers: 2, activeWorkers: 1, queued: 3, leased: 1, completed: 10, deadLetters: 0, leases: 1 },
  tenants: [{ id: "local", name: "Local owner", quota: { maxConcurrency: 2, maxTokensPerDay: 1000000, maxUsdPerDay: 10 } }]
};

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <DiagnosticsPanel />
    </QueryClientProvider>
  );
}

describe("DiagnosticsPanel", () => {
  it("summarizes errors, latency, tokens, cost and the empty run state", async () => {
    vi.spyOn(api, "observabilitySummary").mockResolvedValue(summary);
    vi.spyOn(api, "observabilityTraces").mockResolvedValue({ traces: [], total: 0 });
    renderPanel();
    await waitFor(() => expect(screen.getByText("12.5%")).toBeInTheDocument());
    expect(screen.getByText("有 1 个错误")).toBeInTheDocument();
    expect(screen.getByText("1,234")).toBeInTheDocument();
    expect(screen.getByText("$0.0123")).toBeInTheDocument();
    expect(screen.getByText("1/2")).toBeInTheDocument();
    expect(screen.getByText(/还没有运行记录/)).toBeInTheDocument();
    expect(screen.getByText(/调度失败累计 1 次/)).toBeInTheDocument();
  });

  it("renders a readable trace tree with translated span names", async () => {
    vi.spyOn(api, "observabilitySummary").mockResolvedValue(summary);
    vi.spyOn(api, "observabilityTraces").mockResolvedValue({
      total: 1,
      traces: [{
        traceId: "trace-1",
        spanId: "root",
        parentSpanId: null,
        name: "task",
        startTime: "2026-11-29T00:00:00.000Z",
        durationMs: 40,
        status: "ok",
        attributes: { "hearth.task_id": "t1" },
        children: [{
          traceId: "trace-1",
          spanId: "child",
          parentSpanId: "root",
          name: "tool",
          startTime: "2026-11-29T00:00:00.000Z",
          durationMs: 5,
          status: "error",
          attributes: { "hearth.tool": "shell" },
          children: []
        }]
      }]
    });
    renderPanel();
    await waitFor(() => expect(screen.getAllByText("任务").length).toBeGreaterThan(0));
    expect(screen.getAllByText("工具调用").length).toBeGreaterThan(0);
    expect(screen.getByText("失败")).toBeInTheDocument();
    expect(screen.getByText("任务=t1")).toBeInTheDocument();
    expect(screen.getByText("工具=shell")).toBeInTheDocument();
  });
});
