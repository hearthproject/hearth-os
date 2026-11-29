import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { api } from "../lib/api.ts";
import type { TaskSecurityView } from "../lib/types.ts";
import { SecurityPanel } from "./SecurityPanel.tsx";

const view: TaskSecurityView = {
  taskId: "task-1",
  status: "queued",
  profile: {
    id: "workspace",
    description: "可读写工作区，外部副作用与网络需要审批",
    rank: 1,
    approvalMode: "workspace",
    sandboxMode: "workspace-write",
    networkMode: "deny",
    networkHosts: [],
    fullAccess: false
  },
  capabilities: {
    canWriteWorkspace: true,
    shell: true,
    network: "deny",
    requiresApprovalForSideEffects: true
  },
  elevation: {
    allowed: true,
    blockedReason: null,
    candidates: ["trusted", "danger"]
  },
  audit: [
    { seq: 1, type: "sandbox.selected", payload: { backend: "windows-native" }, createdAt: "2026-11-29T09:00:00.000Z" }
  ]
};

function renderPanel(initialOpen = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <SecurityPanel taskId="task-1" initialOpen={initialOpen} />
    </QueryClientProvider>
  );
}

describe("SecurityPanel", () => {
  it("renders the effective profile and opens the elevation controls", async () => {
    vi.spyOn(api, "taskSecurity").mockResolvedValue(view);
    renderPanel();
    expect(await screen.findByText("工作区")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /执行权限/ }));
    expect(await screen.findByText("提升任务权限")).toBeInTheDocument();
    expect(screen.getByText("sandbox.selected")).toBeInTheDocument();
  });

  it("requires consent before submitting an elevation", async () => {
    vi.spyOn(api, "taskSecurity").mockResolvedValue(view);
    const elevate = vi.spyOn(api, "elevateTask").mockResolvedValue({ ...view, elevationEvent: {} as never });
    renderPanel(true);
    await screen.findByText("工作区");
    expect(await screen.findByText("提升任务权限")).toBeInTheDocument();
    const submit = screen.getByRole("button", { name: "确认提升" });
    expect(submit).toBeDisabled();
    const hosts = screen.getByPlaceholderText(/trusted 白名单域名/);
    fireEvent.change(hosts, { target: { value: "registry.npmjs.org" } });
    fireEvent.click(screen.getByRole("checkbox"));
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    await waitFor(() => expect(elevate).toHaveBeenCalled());
  });
});
