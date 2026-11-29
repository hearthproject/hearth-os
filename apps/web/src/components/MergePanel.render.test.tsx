import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { api } from "../lib/api.ts";
import { MergePanel } from "./MergePanel.tsx";

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MergePanel taskId="task-1" active={false} />
    </QueryClientProvider>
  );
}

describe("MergePanel", () => {
  it("shows the branch diff and a conflict receipt", async () => {
    vi.spyOn(api, "taskMergePreview").mockResolvedValue({
      head: "abc123",
      diffStat: "1 file changed",
      worktree: {
        taskId: "task-1",
        projectId: "p1",
        path: "D:/tmp/wt",
        branch: "hearth/task-1",
        baseBranch: "main",
        baseSha: "base1234567",
        createdAt: "2026-11-29T00:00:00.000Z",
        updatedAt: "2026-11-29T00:00:00.000Z",
        available: true,
        dirty: false,
        error: null
      },
      files: [{ status: "M", path: "shared.txt" }]
    });
    vi.spyOn(api, "taskMerge").mockResolvedValue({
      id: "receipt-1",
      branch: "hearth/task-1",
      baseSha: "base1234567",
      targetBranch: "main",
      status: "conflict",
      diffStat: "1 file changed",
      files: [{ status: "M", path: "shared.txt" }],
      acceptance: [{ command: "npm test", ok: true, exitCode: 0, stdout: "", stderr: "", durationMs: 12 }],
      conflictedFiles: ["shared.txt"],
      mergeCommit: null,
      rolledBack: false,
      message: "合并冲突已回退（1 个文件）",
      createdAt: "2026-11-29T00:00:00.000Z",
      receiptPath: "D:/receipts/receipt-1.json"
    });
    renderPanel();
    await waitFor(() => expect(screen.getByText("成员合并")).toBeInTheDocument());
    fireEvent.click(screen.getByText("成员合并"));
    expect(screen.getByText("shared.txt")).toBeInTheDocument();
    fireEvent.click(screen.getByText("验收并合并"));
    await waitFor(() => expect(screen.getByText("冲突已回退")).toBeInTheDocument());
    expect(screen.getByText(/冲突文件：shared.txt/)).toBeInTheDocument();
  });
});
