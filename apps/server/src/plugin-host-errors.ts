import type { PluginDiagnosticV1 } from "@hearth/plugin-api";

/**
 * Host-level failures that callers (routes, tools, tests) branch on.
 *
 * Kept in their own module so the generation mount/probe modules can raise the
 * same errors without importing the host class at runtime.
 */
export class PluginHostError extends Error {
  constructor(readonly code: string, message: string, readonly details: Record<string, unknown> = {}) {
    super(message);
    this.name = "PluginHostError";
  }
}

export class StaleGenerationError extends PluginHostError {
  constructor(readonly expected: string, readonly actual: string | null) {
    super("STALE_GENERATION", "插件计划基于过期 generation", { expected, actual });
  }
}

export class BuildApprovalRequiredError extends PluginHostError {
  constructor(readonly pendingBuilds: string[]) {
    super("BUILD_NOT_APPROVED", "插件构建脚本需要显式批准", { pendingBuilds });
  }
}

export class PlanValidationError extends PluginHostError {
  constructor(readonly diagnostics: PluginDiagnosticV1[]) {
    super("INVALID_PLAN", diagnostics.find((item) => item.severity === "error" || item.severity === "fatal")?.message ?? "插件计划校验失败", { diagnostics });
  }
}
