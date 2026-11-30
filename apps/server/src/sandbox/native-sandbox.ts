import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { TaskPermissions, TaskProgressDetail } from "@hearth/core";
import {
  commonAncestor,
  isFilesystemRoot,
  pathWithin,
  resolveSandboxPolicy,
  SandboxUnavailableError,
  type SandboxProvider,
  type SandboxRuntime
} from "@hearth/agent-runtime";
import { HEARTH_ROOT } from "../config.ts";
import { WindowsNativeSandboxProvider } from "../windows-native-sandbox.ts";
import { DockerSandboxProvider } from "../sandbox/docker-sandbox.ts";
import { egressProxyForHosts } from "../sandbox/egress-proxy.ts";
import type { PreparedWorkspace } from "../workspace.ts";

export type NativeSandboxOptions = {
  prepared: PreparedWorkspace;
  task: { id: string };
  onProgress?: (progress: { kind: string; message: string; detail?: TaskProgressDetail }) => void;
};
let defaultWindowsSandbox: WindowsNativeSandboxProvider | null = null;
let defaultDockerSandbox: DockerSandboxProvider | null = null;
let warnedSandboxOff = false;

function nativeSandboxRoot(prepared: PreparedWorkspace): string {
  const common = commonAncestor(prepared.root, prepared.outDir);
  if (!common || isFilesystemRoot(common)) return prepared.root;
  return pathWithin(HEARTH_ROOT, common) ? common : prepared.root;
}

/**
 * Resolve the native sandbox independently of tool approvals. `approvalMode=full`
 * never reaches this function; it only controls whether tools need authorization.
 */
export async function prepareNativeSandbox(options: NativeSandboxOptions, permissions: TaskPermissions): Promise<SandboxRuntime | undefined> {
  const flag = process.env.HEARTH_NATIVE_SANDBOX?.trim() || "enforce";
  if (flag !== "enforce" && flag !== "off" && flag !== "danger-full-access") {
    throw new SandboxUnavailableError(`未知 HEARTH_NATIVE_SANDBOX 值：${flag}`);
  }
  const needsShell = permissions.tools.some((tool) => tool === "shell" || tool === "run_tests" || tool === "diagnostics");
  if (!needsShell) return undefined;
  if (flag !== "enforce") {
    if (process.env.HEARTH_ALLOW_UNSANDBOXED !== "1") {
      throw new SandboxUnavailableError(
        "拒绝在无沙箱模式运行：必须同时设置 HEARTH_ALLOW_UNSANDBOXED=1 并接受完全权限风险"
      );
    }
    permissions.sandboxMode = "danger-full-access";
    permissions.fullAccess = true;
    permissions.approvalMode = "full";
    appendSandboxAudit(options.prepared, options.task.id, {
      type: "sandbox.unavailable",
      backend: "none",
      mode: "danger-full-access",
      reason: `HEARTH_NATIVE_SANDBOX=${flag}`
    });
    if (!warnedSandboxOff) {
      warnedSandboxOff = true;
      console.warn(`[hearth] native sandbox disabled by HEARTH_NATIVE_SANDBOX=${flag}`);
    }
    options.onProgress?.({
      kind: "sandbox",
      message: `沙箱未启用（HEARTH_NATIVE_SANDBOX=${flag}），shell 将运行在完全权限下`,
      detail: { executorId: "native", eventType: "sandbox.unavailable", status: "danger-full-access" }
    });
    return undefined;
  }
  if (process.platform !== "win32" && process.platform !== "linux") {
    appendSandboxAudit(options.prepared, options.task.id, {
      type: "sandbox.unavailable",
      backend: "none",
      mode: "enforce",
      reason: "platform"
    });
    throw new SandboxUnavailableError(
      "当前平台没有内核级 native sandbox；请显式设置 HEARTH_NATIVE_SANDBOX=off 与 HEARTH_ALLOW_UNSANDBOXED=1 降级"
    );
  }
  const selection = resolveSandboxPolicy({
    permissions,
    workspaceRoot: nativeSandboxRoot(options.prepared),
    outDir: options.prepared.outDir,
    sessionId: options.task.id
  });
  if (!selection.policy) {
    appendSandboxAudit(options.prepared, options.task.id, { type: "sandbox.unavailable", backend: "none", mode: "policy", reason: "no-policy" });
    return undefined;
  }
  if (selection.policy.networkMode === "allowlist" && selection.policy.networkHosts.length > 0) {
    const proxy = await egressProxyForHosts(selection.policy.networkHosts);
    selection.policy = {
      ...selection.policy,
      env: {
        ...selection.policy.env,
        HTTPS_PROXY: proxy.url,
        HTTP_PROXY: proxy.url,
        ALL_PROXY: proxy.url,
        NO_PROXY: ""
      }
    };
  }
  if (
    selection.policy.networkHosts.length > 0
    && selection.policy.networkMode === "allowlist"
    && !selection.policy.env.HTTPS_PROXY
    && !selection.policy.env.HTTP_PROXY
  ) {
    appendSandboxAudit(options.prepared, options.task.id, {
      type: "sandbox.unavailable",
      backend: process.platform === "win32" ? "windows-native" : "docker",
      mode: selection.mode,
      reason: "net-allowlist-no-proxy"
    });
    throw new SandboxUnavailableError(
      "networkMode=allowlist 需要 egress proxy；当前没有注入 HTTP(S)_PROXY，拒绝以 open 网络启动"
    );
  }
  permissions.sandboxMode = selection.mode;
  let provider: SandboxProvider;
  if (process.platform === "win32") {
    defaultWindowsSandbox ??= new WindowsNativeSandboxProvider();
    provider = defaultWindowsSandbox;
  } else {
    defaultDockerSandbox ??= new DockerSandboxProvider();
    provider = defaultDockerSandbox;
  }
  try {
    await provider.probe?.();
  } catch (error) {
    appendSandboxAudit(options.prepared, options.task.id, {
      type: "sandbox.unavailable",
      backend: provider.id,
      mode: selection.mode,
      reason: error instanceof Error ? error.message : String(error)
    });
    throw error;
  }
  const runtime: SandboxRuntime = { provider, policy: selection.policy };
  const networkOpen = selection.policy.networkMode === "open";
  const networkEnforcement = networkOpen
    ? "none"
    : selection.policy.networkMode === "allowlist"
      ? "proxy-partial"
      : "full";
  const sandboxWarnings = networkOpen
    ? [...selection.warnings, "networkMode=open：允许任意出网，networkHosts 白名单不会逐域执行"]
    : selection.warnings;
  appendSandboxAudit(options.prepared, options.task.id, {
    type: networkOpen ? "sandbox.network.open" : "sandbox.selected",
    backend: provider.id,
    mode: selection.policy.mode,
    enforcement: "full",
    networkEnforcement,
    networkMode: selection.policy.networkMode,
    workspaceRoot: selection.policy.workspaceRoot,
    tempRoot: selection.policy.tempRoot,
    warnings: sandboxWarnings
  });
  options.onProgress?.({
    kind: "sandbox",
    message: networkOpen
      ? `${provider.id} 沙箱已启用（${selection.mode}；网络 open，无域名白名单）`
      : `${provider.id} 沙箱已启用（${selection.mode}；文件/进程隔离，网络 ${selection.policy.networkMode}）`,
    detail: {
      executorId: "native",
      eventType: networkOpen ? "sandbox.network.open" : "sandbox.selected",
      status: "full",
      sandbox: {
        backend: provider.id,
        mode: selection.policy.mode,
        enforcement: "full",
        networkEnforcement,
        networkMode: selection.policy.networkMode
      }
    }
  });
  return runtime;
}

export function appendSandboxAudit(prepared: PreparedWorkspace, taskId: string, payload: Record<string, unknown>): void {
  try {
    const dir = join(prepared.outDir, ".hearth", "sandbox");
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, "audit.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), taskId, ...payload })}\n`, "utf8");
  } catch {
    // Audit must not block execution; the same decision is surfaced as progress.
  }
}
