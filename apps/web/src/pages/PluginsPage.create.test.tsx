import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PluginsPage } from "./PluginsPage.tsx";

function json(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    headers: { get: () => "application/json" },
    json: async () => body
  } as unknown as Response;
}

const inspect = {
  generationId: "gen-1",
  generation: {
    generationId: "gen-1",
    profileName: "default",
    activation: "active",
    activeEntryCount: 0,
    entryCount: 0,
    toolCount: 0,
    diagnosticCount: 0
  },
  plugins: [],
  modes: [],
  diagnostics: [],
  runtime: { uiEntries: [] },
  services: [],
  contributions: {},
  uiSlots: [],
  events: []
};

const created: Array<Record<string, unknown>> = [];

function stubApi() {
  created.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/conversations" && init?.method === "POST") {
      created.push(JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>);
      return json({ id: "conv-created", title: "一句话创建能力", settings: { capabilityMode: "creation" } });
    }
    if (url === "/api/plugins/inspect") return json(inspect);
    if (url === "/api/plugins/generations/current") return json({ generation: null });
    if (url.startsWith("/api/plugins/operations")) return json({ operations: [], audit: [] });
    if (url.startsWith("/api/plugins/triggers")) return json({ triggers: [] });
    if (url.startsWith("/api/plugins/workflows/runs")) return json({ runs: [] });
    return json({});
  }));
}

function ChatProbe() {
  const location = useLocation();
  return <pre data-testid="chat-probe">{JSON.stringify(location.state)}</pre>;
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/plugins"]}>
        <Routes>
          <Route path="/plugins" element={<PluginsPage />} />
          <Route path="/" element={<ChatProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("one-sentence plugin creation entry", () => {
  it("opens a creation-mode conversation with the sentence prefilled", async () => {
    stubApi();
    renderPage();

    const input = await screen.findByLabelText("一句话描述要创建的能力");
    fireEvent.change(input, { target: { value: "加一个把对话整理成周报的工具" } });
    fireEvent.click(screen.getByRole("button", { name: /创建能力/ }));

    const probe = await screen.findByTestId("chat-probe");
    expect(JSON.parse(probe.textContent ?? "{}")).toEqual({
      conversationId: "conv-created",
      draft: "加一个把对话整理成周报的工具"
    });
    expect(created[0]).toMatchObject({ settings: { capabilityMode: "creation" } });
  });
});
