import { describe, expect, it } from "vitest";
import {
  capabilityLabel,
  groupPlugins,
  labelOf,
  operationRequestLabel,
  OPERATION_STAGE_LABEL,
  pluginGroup,
  PLUGIN_GROUP_LABEL,
  PLUGIN_RISK_LABEL,
  PLUGIN_TARGET_KIND_LABEL,
  PLUGIN_TYPE_LABEL,
  splitCapabilities,
  WORKFLOW_RUN_LABEL
} from "./plugin-display.ts";

describe("plugin display helpers", () => {
  it("groups built-in, executor, domain, mode and third-party plugins", () => {
    expect(pluginGroup("hearth.builtin-tools")).toBe("core");
    expect(pluginGroup("hearth.executor.native")).toBe("executor");
    expect(pluginGroup("hearth.domain.browser")).toBe("domain");
    expect(pluginGroup("hearth.mode.creation")).toBe("modes");
    expect(pluginGroup("acme.custom")).toBe("local");
  });

  it("renders mode plugins separately and keeps group order stable", () => {
    const groups = groupPlugins([
      { id: "acme.custom" },
      { id: "hearth.domain.memory" },
      { id: "hearth.mode.creation" },
      { id: "hearth.executor.codex" },
      { id: "hearth.builtin-tools" }
    ]);
    expect(groups.map((group) => group.id)).toEqual(["core", "executor", "domain", "local"]);
    expect(groups.map((group) => group.label)).toEqual(["基础能力", "执行器", "领域能力", "已安装插件"]);
    expect(groups.flatMap((group) => group.plugins.map((plugin) => plugin.id))).not.toContain("hearth.mode.creation");
  });

  it("translates enum values with Chinese labels", () => {
    expect(labelOf(PLUGIN_TYPE_LABEL, "host")).toBe("宿主插件");
    expect(labelOf(PLUGIN_RISK_LABEL, "critical")).toBe("关键");
    expect(labelOf(WORKFLOW_RUN_LABEL, "running")).toBe("运行中");
    expect(labelOf(WORKFLOW_RUN_LABEL, "unexpected")).toBe("unexpected");
    expect(labelOf(PLUGIN_GROUP_LABEL, undefined)).toBe("—");
    expect(labelOf(OPERATION_STAGE_LABEL, "package-install")).toBe("安装插件包");
    expect(labelOf(PLUGIN_TARGET_KIND_LABEL, "plugin")).toBe("插件");
  });

  it("limits the capability chips shown per card", () => {
    const { shown, hidden } = splitCapabilities(["a", "b", "c", "d"], 3);
    expect(shown).toEqual(["a", "b", "c"]);
    expect(hidden).toBe(1);
  });

  it("turns capability keys into readable labels", () => {
    expect(capabilityLabel("tool:read_file")).toBe("read_file");
    expect(capabilityLabel("prompt:hearth.prompt.native-system")).toBe("原生系统提示词");
    expect(capabilityLabel("executor:codex")).toBe("执行器 codex");
    expect(capabilityLabel("plain")).toBe("plain");
  });

  it("humanizes legacy operation descriptions", () => {
    expect(operationRequestLabel("Initialize Hearth plugin profile")).toBe("初始化插件 profile");
    expect(operationRequestLabel("install npm:acme")).toBe("安装插件：npm:acme");
    expect(operationRequestLabel("enable hearth.domain.mcp")).toBe("启用插件：hearth.domain.mcp");
    expect(operationRequestLabel(null)).toBe("插件操作");
    expect(operationRequestLabel("由 Agent 生成的中文计划")).toBe("由 Agent 生成的中文计划");
  });
});
