import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import type { UiContributionV1 } from "@hearth/plugin-api";
import { PluginContribution } from "./plugin-contributions.tsx";
import { pluginSettingsTabs } from "../pages/SettingsPage.tsx";

function contribution(overrides: Partial<UiContributionV1> = {}): UiContributionV1 {
  return {
    id: "health",
    slot: "diagnostics.sections",
    priority: 10,
    title: "运行健康",
    icon: "activity",
    visibleWhen: null,
    renderer: "trusted-local-component",
    component: "status-summary",
    props: { title: "Host", message: "一切正常", tone: "ok" },
    actions: [],
    permission: null,
    ...overrides
  };
}

function renderContribution(value: UiContributionV1) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <PluginContribution pluginId="first-party.plugin" contribution={value} />
      </QueryClientProvider>
    </MemoryRouter>
  );
}

describe("plugin UI contributions", () => {
  it("renders a trusted first-party component through the host map", () => {
    renderContribution(contribution());
    expect(screen.getByText("Host")).toBeInTheDocument();
    expect(screen.getByText("一切正常")).toBeInTheDocument();
    expect(screen.queryByText(/"title": "Host"/)).toBeNull();
  });

  it("rejects a component outside the trusted local whitelist", () => {
    renderContribution(contribution({ component: "remote-script-panel" }));
    expect(screen.getByRole("alert")).toHaveTextContent("不在宿主白名单");
  });

  it("only renders links that stay inside the local application", () => {
    const { rerender } = renderContribution(contribution({
      component: "quick-link",
      props: { label: "打开设置", path: "/settings?tab=executors" }
    }));
    expect(screen.getByRole("link", { name: /打开设置/ })).toHaveAttribute("href", "/settings?tab=executors");

    rerender(
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient()}>
          <PluginContribution
            pluginId="first-party.plugin"
            contribution={contribution({ component: "quick-link", props: { label: "外部", path: "https://example.com" } })}
          />
        </QueryClientProvider>
      </MemoryRouter>
    );
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText(/缺少有效的站内路径/)).toBeInTheDocument();
  });

  it("maps plugin settings tabs while preserving static tabs", () => {
    const tabs = pluginSettingsTabs([
      { pluginId: "plugin.health", contribution: contribution({ id: "health-tab", slot: "settings.tabs", props: { tab: "health", label: "健康" } }) },
      { pluginId: "plugin.duplicate", contribution: contribution({ id: "duplicate", slot: "settings.tabs", props: { tab: "health", label: "重复健康" } }) }
    ]);
    expect(tabs).toHaveLength(1);
    expect(tabs[0]).toMatchObject({ id: "plugin:health", label: "健康", pluginId: "plugin.health" });
  });
});
