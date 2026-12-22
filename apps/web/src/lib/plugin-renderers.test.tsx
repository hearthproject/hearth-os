import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UiContributionV1 } from "@hearth/plugin-api";
import { PluginContribution } from "./plugin-contributions.tsx";

function contribution(overrides: Partial<UiContributionV1>): UiContributionV1 {
  return {
    id: "renderer-test",
    slot: "shell.page.main",
    priority: 10,
    title: "Maintainer",
    icon: "workflow",
    visibleWhen: null,
    renderer: "empty-state",
    component: null,
    props: {},
    actions: [],
    permission: null,
    ...overrides
  };
}

function renderContribution(value: UiContributionV1) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter initialEntries={["/plugins/first-party.plugin"]}>
      <QueryClientProvider client={client}>
        <PluginContribution pluginId="first-party.plugin" contribution={value} />
      </QueryClientProvider>
    </MemoryRouter>
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("controlled plugin renderers", () => {
  it("rejects a form source and submit path owned by another plugin", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderContribution(
      contribution({
        renderer: "form",
        props: {
          source: "/api/ext/other.plugin/form",
          submit: "/api/ext/other.plugin/tasks",
          fields: [{ id: "title", type: "text", label: "标题" }]
        }
      })
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("只能访问当前插件自己的 Route");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("loads a same-plugin form source and submits the supported values as JSON", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (init?.method === "POST")
        return new Response(JSON.stringify({ taskId: "CUSTOM-1" }), {
          status: 200,
          headers: { "content-type": "application/json" }
        });
      expect(path).toBe("/api/ext/first-party.plugin/form");
      return new Response(
        JSON.stringify({
          fields: [
            {
              id: "projectId",
              type: "select",
              label: "项目",
              required: true,
              options: [{ value: "hearth-os", label: "Hearth OS" }]
            },
            { id: "notes", type: "textarea", label: "说明" },
            { id: "dryRun", type: "checkbox", label: "只预览" }
          ],
          values: { projectId: "hearth-os", notes: "reproduce CI", dryRun: true }
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    renderContribution(
      contribution({
        renderer: "form",
        props: {
          source: "/api/ext/first-party.plugin/form",
          submit: "/api/ext/first-party.plugin/tasks",
          submitLabel: "创建任务"
        }
      })
    );

    expect(await screen.findByRole("option", { name: "Hearth OS" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "创建任务" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const [path, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(path).toBe("/api/ext/first-party.plugin/tasks");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ projectId: "hearth-os", notes: "reproduce CI", dryRun: true });
    expect(await screen.findByText("已提交。")).toBeInTheDocument();
  });

  it("keeps a form on its own plugin page after a cross-plugin success path", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST")
        return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
      return new Response(
        JSON.stringify({ fields: [{ id: "title", type: "text", label: "标题" }], values: { title: "Repair" } }),
        {
          status: 200,
          headers: { "content-type": "application/json" }
        }
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    renderContribution(
      contribution({
        renderer: "form",
        props: {
          source: "/api/ext/first-party.plugin/form",
          submit: "/api/ext/first-party.plugin/tasks",
          successPath: "/plugins/other.plugin"
        }
      })
    );
    fireEvent.click(await screen.findByRole("button", { name: "提交" }));
    expect(await screen.findByText("已提交。")).toBeInTheDocument();
  });

  it("rejects cross-plugin contribution actions before fetch", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const alert = vi.spyOn(window, "alert").mockImplementation(() => undefined);
    renderContribution(
      contribution({
        actions: [
          { id: "bad", label: "越权动作", method: "POST", path: "/api/ext/other.plugin/action", confirmText: null }
        ]
      })
    );
    fireEvent.click(screen.getByRole("button", { name: "越权动作" }));
    await waitFor(() => expect(alert).toHaveBeenCalledWith("插件动作只能访问当前插件自己的 Route"));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("loads a remote table with GET and stops polling while the page is hidden", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            rows: [{ id: "M-001", title: "Reproduce CI", status: "running" }]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
    );
    vi.stubGlobal("fetch", fetchMock);
    const view = renderContribution(
      contribution({
        renderer: "remote-table",
        props: {
          source: "/api/ext/first-party.plugin/tasks",
          refreshMs: 1000,
          columns: [
            { key: "title", label: "任务" },
            { key: "status", label: "状态" }
          ]
        }
      })
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText("Reproduce CI")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1]).toMatchObject({ method: "GET" });

    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    view.unmount();
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  });

  it("rejects a remote table source owned by another plugin", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderContribution(
      contribution({
        renderer: "remote-table",
        props: { source: "/api/ext/other.plugin/tasks" }
      })
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("只能读取当前插件自己的 Route");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
