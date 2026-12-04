import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { api } from "../lib/api.ts";
import { TaskListPage } from "./TaskListPage.tsx";

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/tasks"]}>
        <TaskListPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe("TaskListPage", () => {
  it("lists tasks with their status and goal", async () => {
    vi.spyOn(api, "tasks").mockResolvedValue({
      tasks: [{
        id: "task-1",
        title: "整理发布清单",
        goal: "从仓库里收集所有待发布项",
        status: "running",
        executorId: "native",
        updatedAt: "2026-12-04T00:00:00.000Z",
        pinnedAt: null,
        archivedAt: null,
        resultSummary: null,
        summary: {
          runs: 1,
          lastDurationMs: 12_000,
          lastUsage: null,
          artifacts: 0,
          phase: "executing",
          deliverables: [],
          effects: { total: 0, uncertain: 0 },
          approvalId: null
        }
      }]
    } as never);
    renderPage();
    await waitFor(() => expect(screen.getByText("整理发布清单")).toBeInTheDocument());
    expect(screen.getByText("从仓库里收集所有待发布项")).toBeInTheDocument();
    expect(screen.getByText("正在做")).toBeInTheDocument();
  });
});
