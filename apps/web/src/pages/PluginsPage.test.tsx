import { describe, expect, it } from "vitest";
import type { PluginUiEntry } from "../lib/api.ts";
import { selectPluginPageEntries } from "./PluginsPage.tsx";

function entry(pluginId: string, id: string, props: Record<string, string>): PluginUiEntry {
  return {
    pluginId,
    contribution: {
      id,
      slot: "shell.page.main",
      priority: 1,
      title: id,
      icon: null,
      visibleWhen: null,
      renderer: "empty-state",
      component: null,
      props,
      actions: [],
      permission: null
    }
  };
}

describe("native plugin page selection", () => {
  it("selects only shell.page.main contributions from the plugin in the route", () => {
    const entries = selectPluginPageEntries([
      entry("hearth.maintainer", "maintainer-page", { path: "/plugins/hearth.maintainer" }),
      entry("other.plugin", "other-page", { path: "/plugins/other.plugin" })
    ], "hearth.maintainer", "/plugins/hearth.maintainer");
    expect(entries.map((item) => item.contribution.id)).toEqual(["maintainer-page"]);
  });

  it("keeps the legacy ext path lookup when no plugin route parameter exists", () => {
    const entries = selectPluginPageEntries([
      entry("hearth.maintainer", "maintainer-page", { path: "/ext/hearth/maintainer" }),
      entry("hearth.maintainer", "other-page", { path: "/ext/other" })
    ], undefined, "/ext/hearth/maintainer");
    expect(entries.map((item) => item.contribution.id)).toEqual(["maintainer-page"]);
  });
});
