import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { api } from "../lib/api.ts";
import { MemoryPanel } from "./MemoryPanel.tsx";

const memory = {
  id: "mem-1",
  kind: "project",
  status: "active",
  content: "Hearth OS 十一月发布窗口定在 11 月 30 日。",
  subjectKey: "project.release",
  scope: "project:hearth-os",
  tags: ["release"],
  source: { type: "user", id: null, label: "用户输入", excerpt: null },
  allowRecall: true,
  version: 1,
  supersedesId: null,
  derivedFromId: null,
  validUntil: null,
  updatedAt: "2026-11-29T00:00:00.000Z",
  lastRecalledAt: null,
  recallCount: 2,
  tier: "episodic",
  originClass: "user",
  sourceKind: "manual",
  sourceRef: "chat-1",
  sessionId: null,
  trust: "high",
  taint: "clean",
  sensitivity: "normal",
  confidence: "high",
  importance: 3,
  retention: "1y",
  supersessionKey: "project.release",
  contentHash: "sha256:abc",
  createdAt: "2026-11-29T00:00:00.000Z",
  lastVerifiedAt: "2026-11-29T00:00:00.000Z",
  expiresAt: null
};

const snapshot = {
  settings: { autoCapture: "experience", maxItems: 12, maxChars: 8000, allowSensitive: false, updatedAt: "2026-11-29T00:00:00.000Z" },
  memories: [memory],
  conflicts: [{
    id: "conflict-1",
    subjectKey: "project.release",
    memoryIds: ["mem-1", "mem-2"],
    status: "pending",
    resolution: null,
    note: "发布日期出现两个版本",
    createdAt: "2026-11-29T00:00:00.000Z",
    resolvedAt: null
  }],
  recalls: [],
  forgets: [],
  consolidations: []
};

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryPanel />
    </QueryClientProvider>
  );
}

describe("MemoryPanel", () => {
  it("renders decayed memory provenance and open conflicts", async () => {
    vi.spyOn(api, "memory").mockResolvedValue(snapshot as never);
    vi.spyOn(api, "memoryStorage").mockResolvedValue({
      root: "C:\\Temp\\memory",
      storage: "files",
      migration: null,
      report: null,
      counts: { memories: 1, files: 1 }
    });
    renderPanel();
    await waitFor(() => expect(screen.getAllByText(/十一月发布窗口/).length).toBeGreaterThan(0));
    expect(screen.getByText("origin=user")).toBeInTheDocument();
    expect(screen.getByText("trust=high")).toBeInTheDocument();
    expect(screen.getByText(/发布日期出现两个版本/)).toBeInTheDocument();
    expect(screen.getByText("保留左")).toBeInTheDocument();
    expect(screen.getByText("新鲜度")).toBeInTheDocument();
  });
});
