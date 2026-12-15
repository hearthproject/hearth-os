import { useMemo, useState } from "react";
import { useLocation } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowRight,
  Boxes,
  CheckCircle2,
  Clock3,
  Download,
  Loader2,
  Play,
  PlugZap,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Square,
  Trash2
} from "lucide-react";
import type { PluginOperationV1 } from "@hearth/plugin-api";
import { api } from "../lib/api.ts";
import { PluginContribution, PluginSlot, usePluginUi } from "../lib/plugin-contributions.tsx";

type InstallKind = "npm" | "git" | "tarball" | "local";

function mutationId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `web-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function PluginsPage() {
  const queryClient = useQueryClient();
  const [installKind, setInstallKind] = useState<InstallKind>("npm");
  const [locator, setLocator] = useState("");
  const [version, setVersion] = useState("");
  const [selectedOperation, setSelectedOperation] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; message: string } | null>(null);

  const inspectQuery = useQuery({ queryKey: ["plugins", "inspect"], queryFn: api.pluginsInspect, refetchInterval: 30_000 });
  const generationQuery = useQuery({ queryKey: ["plugins", "generation"], queryFn: api.pluginsCurrentGeneration, refetchInterval: 30_000 });
  const triggersQuery = useQuery({ queryKey: ["plugins", "triggers"], queryFn: () => api.pluginTriggers(), refetchInterval: 15_000 });
  const runsQuery = useQuery({ queryKey: ["plugins", "workflow-runs"], queryFn: () => api.pluginWorkflowRuns(50), refetchInterval: 10_000 });
  const operationsQuery = useQuery({ queryKey: ["plugins", "operations"], queryFn: () => api.pluginOperations(100), refetchInterval: 10_000 });
  const uiContributions = usePluginUi();

  const inspect = inspectQuery.data;
  const generationId = inspect?.generationId ?? inspect?.generation.generationId ?? "";
  const generation = generationQuery.data;
  const currentEntries = generation && "entries" in generation ? generation.entries : [];
  const entryById = useMemo(() => new Map(currentEntries.map((entry) => [entry.pluginId, entry])), [currentEntries]);

  async function refresh() {
    await Promise.all(["plugins"].map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
  }

  const probeMutation = useMutation({
    mutationFn: (pluginId: string) => api.probePlugin(pluginId, { clientRequestId: mutationId(), expectedGenerationId: generationId }),
    onSuccess: (result) => setNotice({ tone: result.ok ? "ok" : "error", message: result.ok ? "真实 probe 已通过。" : "probe 未通过，请查看诊断。" }),
    onError: (error) => setNotice({ tone: "error", message: errorMessage(error) }),
    onSettled: refresh
  });

  const toggleMutation = useMutation({
    mutationFn: (pluginId: string) => {
      const enabled = entryById.get(pluginId)?.enabled ?? true;
      return api.setPluginEnabled(pluginId, !enabled, { clientRequestId: mutationId(), expectedGenerationId: generationId });
    },
    onSuccess: () => setNotice({ tone: "ok", message: "插件 generation 已更新。" }),
    onError: (error) => setNotice({ tone: "error", message: errorMessage(error) }),
    onSettled: refresh
  });

  const removeMutation = useMutation({
    mutationFn: (pluginId: string) => api.removePlugin(pluginId, { clientRequestId: mutationId(), expectedGenerationId: generationId }),
    onSuccess: () => setNotice({ tone: "ok", message: "插件已从当前 profile 移除。" }),
    onError: (error) => setNotice({ tone: "error", message: errorMessage(error) }),
    onSettled: refresh
  });

  const installMutation = useMutation({
    mutationFn: () => api.installPlugin({
      kind: installKind,
      locator: locator.trim(),
      ...(version.trim() ? { version: version.trim() } : {}),
      clientRequestId: mutationId(),
      expectedGenerationId: generationId
    }),
    onSuccess: () => {
      setLocator("");
      setVersion("");
      setNotice({ tone: "ok", message: "插件包已安装，并通过新的 generation 激活。" });
    },
    onError: (error) => setNotice({ tone: "error", message: errorMessage(error) }),
    onSettled: refresh
  });

  const triggerMutation = useMutation({
    mutationFn: ({ pluginId, triggerId }: { pluginId: string; triggerId: string }) => api.runPluginTrigger(pluginId, triggerId),
    onSuccess: (result) => setNotice({ tone: "ok", message: `工作流已排队：${result.run.id}` }),
    onError: (error) => setNotice({ tone: "error", message: errorMessage(error) }),
    onSettled: refresh
  });

  const cancelMutation = useMutation({
    mutationFn: api.cancelPluginWorkflowRun,
    onSuccess: () => setNotice({ tone: "ok", message: "工作流取消信号已发送。" }),
    onError: (error) => setNotice({ tone: "error", message: errorMessage(error) }),
    onSettled: refresh
  });

  const rollbackMutation = useMutation({
    mutationFn: (operationId: string) => api.rollbackPluginOperation(operationId, mutationId()),
    onSuccess: () => setNotice({ tone: "ok", message: "插件操作已回滚到记录的 generation。" }),
    onError: (error) => setNotice({ tone: "error", message: errorMessage(error) }),
    onSettled: refresh
  });

  const operation = operationsQuery.data?.operations.find((item) => item.operationId === selectedOperation) ?? null;

  return (
    <div className="page plugins-page">
      <header className="page-head plugins-page-head">
        <div>
          <span className="eyebrow">Hearth capability bus</span>
          <h1>插件中心</h1>
          <p className="page-meta">检查 generation、权限、真实 probe、自动化运行与回滚记录。</p>
        </div>
        <button className="ghost-button" type="button" onClick={() => void refresh()} disabled={inspectQuery.isFetching}>
          {inspectQuery.isFetching ? <Loader2 size={15} className="spin" /> : <RefreshCw size={15} />} 刷新
        </button>
      </header>

      {notice && (
        <div className={`plugins-notice ${notice.tone}`} role="status">
          {notice.tone === "ok" ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
          <span>{notice.message}</span>
        </div>
      )}

      <section className="plugins-hero">
        <div className="plugins-hero-mark"><Boxes size={28} /></div>
        <div className="plugins-hero-copy">
          <span className="plugins-status" data-status={inspect?.generation.activation ?? "rejected"}>
            {activationLabel(inspect?.generation.activation)}
          </span>
          <h2>{inspect?.generation.profileName || "尚未生成插件 profile"}</h2>
          <code>{generationId || "no generation"}</code>
        </div>
        <div className="plugins-generation-grid">
          <Metric label="入口" value={inspect?.generation.activeEntryCount ?? 0} suffix={`/${inspect?.generation.entryCount ?? 0}`} />
          <Metric label="Provider" value={inspect?.generation.providerCount ?? 0} />
          <Metric label="工具" value={inspect?.generation.toolCount ?? 0} />
          <Metric label="UI" value={inspect?.generation.uiCount ?? 0} />
          <Metric label="诊断" value={inspect?.generation.diagnosticCount ?? 0} />
        </div>
      </section>

      <section className="plugins-section">
        <div className="plugins-section-head">
          <div><h2>已装配插件</h2><p>运行任务继续固定其启动时的 generation。</p></div>
          <span>{inspect?.plugins.length ?? 0} 个</span>
        </div>
        <div className="plugins-grid">
          {inspectQuery.isLoading ? <LoadingCard /> : inspect?.plugins.map((plugin) => {
            const enabled = entryById.get(plugin.id)?.enabled ?? plugin.activation !== "rejected";
            return (
              <article className="plugin-card" key={plugin.id}>
                <div className="plugin-card-head">
                  <div className="plugin-card-identity">
                    <span className="plugin-card-icon"><PlugZap size={18} /></span>
                    <div><strong>{plugin.name}</strong><code>{plugin.id}@{plugin.version}</code></div>
                  </div>
                  <span className={`plugin-state ${plugin.activation}`}>{activationLabel(plugin.activation)}</span>
                </div>
                <p>{plugin.description || "未提供描述。"}</p>
                <dl className="plugin-facts">
                  <div><dt>类型</dt><dd>{plugin.type}</dd></div>
                  <div><dt>风险</dt><dd data-risk={plugin.riskLevel}>{plugin.riskLevel}</dd></div>
                  <div><dt>来源</dt><dd>{plugin.source.kind}</dd></div>
                  <div><dt>状态</dt><dd>{plugin.state}</dd></div>
                </dl>
                <div className="plugin-capabilities">{plugin.capabilities.slice(0, 8).map((item) => <span key={item}>{item}</span>)}</div>
                {plugin.diagnostics.length > 0 && (
                  <div className="plugin-card-diagnostics">
                    <ShieldAlert size={14} />
                    <span>{plugin.diagnostics[0]?.message}</span>
                  </div>
                )}
                <div className="plugin-card-actions">
                  <button className="ghost-button" type="button" onClick={() => probeMutation.mutate(plugin.id)} disabled={probeMutation.isPending}>
                    <Play size={13} /> Probe
                  </button>
                  <button className="ghost-button" type="button" onClick={() => toggleMutation.mutate(plugin.id)} disabled={toggleMutation.isPending}>
                    {enabled ? "禁用" : "启用"}
                  </button>
                  <button className="icon-button danger" type="button" title="移除插件" onClick={() => {
                    if (window.confirm(`从当前 profile 移除 ${plugin.name}？运行中的任务仍固定旧 generation。`)) removeMutation.mutate(plugin.id);
                  }} disabled={removeMutation.isPending}>
                    <Trash2 size={14} />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      <div className="plugins-two-column">
        <section className="plugins-section">
          <div className="plugins-section-head"><div><h2>安装 bundle</h2><p>安装先进入隔离 staging，完成后原子切换 profile。</p></div><Download size={18} /></div>
          <form className="plugins-install-form" onSubmit={(event) => { event.preventDefault(); if (locator.trim()) installMutation.mutate(); }}>
            <label><span>来源</span>
              <select value={installKind} onChange={(event) => setInstallKind(event.target.value as InstallKind)}>
                <option value="npm">npm</option><option value="git">Git</option><option value="tarball">Tarball</option><option value="local">本地目录</option>
              </select>
            </label>
            <label><span>定位符</span><input value={locator} onChange={(event) => setLocator(event.target.value)} placeholder="package name、Git URL、tarball 或绝对路径" /></label>
            <label><span>版本</span><input value={version} onChange={(event) => setVersion(event.target.value)} placeholder="可选" /></label>
            <button className="primary-button" type="submit" disabled={!locator.trim() || installMutation.isPending}>
              {installMutation.isPending ? <Loader2 size={15} className="spin" /> : <Download size={15} />} 安装并验证
            </button>
          </form>
          <p className="plugins-safety-note">第三方代码、构建脚本、网络、文件和密钥权限会进入插件专用审批。安装默认使用 <code>--ignore-scripts</code>。</p>
        </section>

        <section className="plugins-section">
          <div className="plugins-section-head"><div><h2>UI contributions</h2><p>全部由本地宿主 renderer 解释。</p></div><span>{uiContributions.length} 个</span></div>
          <div className="plugins-ui-slots">
            {uiContributions.length === 0 ? <p className="plugin-empty-copy">当前 generation 没有 UI contribution。</p> : uiContributions.map(({ pluginId, contribution }) => (
              <div key={`${pluginId}:${contribution.id}`}>
                <strong>{contribution.title}</strong><code>{contribution.slot}</code><small>{pluginId} · {contribution.renderer}</small>
              </div>
            ))}
          </div>
        </section>
      </div>

      <section className="plugins-section">
        <div className="plugins-section-head">
          <div><h2>能力模式</h2><p>模式本身是插件贡献：工具面、提示词面与是否允许自改都由模式声明。</p></div>
          <span>{(inspect?.modes ?? []).length} 个</span>
        </div>
        <div className="plugins-ui-slots">
          {(inspect?.modes ?? []).length === 0 ? <p className="plugin-empty-copy">当前 generation 没有模式贡献。</p> : (inspect?.modes ?? []).map((mode) => (
            <div key={mode.id}>
              <strong>{mode.displayName}</strong><code>{mode.id}</code>
              <small>{mode.pluginId} · {mode.selfModification ? "允许自改" : "只读能力面"} · 风险 {mode.riskLevel}</small>
              <span>{mode.description}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="plugins-section">
        <div className="plugins-section-head"><div><h2>触发器与工作流</h2><p>cron、事件、Webhook、文件变化和手动 trigger 都由内核持久化。</p></div><Clock3 size={18} /></div>
        <div className="plugins-table-wrap">
          <table className="plugins-table">
            <thead><tr><th>触发器</th><th>类型</th><th>状态</th><th>下次运行</th><th /></tr></thead>
            <tbody>
              {(triggersQuery.data?.triggers ?? []).map((trigger) => (
                <tr key={trigger.id}>
                  <td><strong>{trigger.pluginId}</strong><code>{trigger.triggerId}</code></td>
                  <td>{trigger.kind}</td>
                  <td><span className={`plugin-state ${trigger.enabled ? "active" : "rejected"}`}>{trigger.enabled ? "启用" : "停用"}</span></td>
                  <td>{trigger.nextRunAt ? new Date(trigger.nextRunAt).toLocaleString("zh-CN") : "—"}</td>
                  <td><button className="ghost-button" type="button" disabled={!trigger.enabled || triggerMutation.isPending} onClick={() => triggerMutation.mutate({ pluginId: trigger.pluginId, triggerId: trigger.triggerId })}><Play size={13} /> 运行</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          {(triggersQuery.data?.triggers.length ?? 0) === 0 && <p className="plugin-empty-copy">当前 generation 没有持久化触发器。</p>}
        </div>

        <div className="plugins-run-list">
          {(runsQuery.data?.runs ?? []).slice(0, 20).map((run) => (
            <article key={run.id} className="plugin-run">
              <span className={`plugin-run-state ${run.status}`}>{run.status}</span>
              <div><strong>{run.workflowId}</strong><code>{run.id}</code></div>
              <span>{run.startedAt ? new Date(run.startedAt).toLocaleString("zh-CN") : "排队中"}</span>
              {run.error && <small title={run.error}>{run.error}</small>}
              {(run.status === "running" || run.status === "queued") && (
                <button className="icon-button" type="button" title="取消工作流" onClick={() => cancelMutation.mutate(run.id)}><Square size={13} /></button>
              )}
            </article>
          ))}
        </div>
      </section>

      <section className="plugins-section">
        <div className="plugins-section-head"><div><h2>操作账本</h2><p>每个安装、应用与回滚都有持久记录。</p></div><span>{operationsQuery.data?.operations.length ?? 0} 条</span></div>
        <div className="plugins-operations-layout">
          <div className="plugins-operation-list">
            {(operationsQuery.data?.operations ?? []).map((item) => (
              <button key={item.operationId} type="button" className={`plugin-operation ${selectedOperation === item.operationId ? "selected" : ""}`} onClick={() => setSelectedOperation(item.operationId)}>
                <span className={`plugin-run-state ${item.application ?? item.phase}`}>{item.application ?? item.phase}</span>
                <span><strong>{item.originalRequest || item.stage}</strong><code>{item.operationId}</code></span>
                <ArrowRight size={14} />
              </button>
            ))}
            {(operationsQuery.data?.operations.length ?? 0) === 0 && <p className="plugin-empty-copy">暂无插件操作。</p>}
          </div>
          <OperationDetail operation={operation} onRollback={(id) => rollbackMutation.mutate(id)} busy={rollbackMutation.isPending} />
        </div>
      </section>

      <section className="plugins-section">
        <div className="plugins-section-head"><div><h2>诊断</h2><p>诊断项带稳定错误码与修复建议。</p></div><ShieldAlert size={18} /></div>
        <div className="plugins-diagnostics">
          {(inspect?.diagnostics.length ?? 0) === 0 ? <p className="plugin-empty-copy">当前 generation 没有诊断错误。</p> : inspect?.diagnostics.map((diagnostic, index) => (
            <article key={`${diagnostic.code}:${index}`} data-severity={diagnostic.severity}>
              <strong>{diagnostic.code}</strong><span>{diagnostic.message}</span>
              {diagnostic.nextStep && <small>下一步：{diagnostic.nextStep}</small>}
            </article>
          ))}
        </div>
        <PluginSlot slot="diagnostics.sections" className="plugins-diagnostic-contributions" />
      </section>
    </div>
  );
}

function Metric({ label, value, suffix = "" }: { label: string; value: number; suffix?: string }) {
  return <div><span>{label}</span><strong>{value}<small>{suffix}</small></strong></div>;
}

function LoadingCard() {
  return <div className="plugin-card plugin-card-loading"><Loader2 size={18} className="spin" /><span>正在读取 generation…</span></div>;
}

function OperationDetail({ operation, onRollback, busy }: { operation: PluginOperationV1 | null; onRollback: (id: string) => void; busy: boolean }) {
  if (!operation) return <div className="plugin-operation-detail plugin-empty-copy">选择一条操作查看差异、验证与回滚点。</div>;
  const canRollback = operation.phase === "settled" && operation.application === "applied" && !operation.rollback?.attempted;
  return (
    <div className="plugin-operation-detail">
      <div className="plugin-operation-title"><div><strong>{operation.stage}</strong><code>{operation.target.kind}:{operation.target.id}</code></div><span>{operation.application ?? operation.phase}</span></div>
      <p>{operation.error?.message ?? operation.originalRequest}</p>
      <dl>
        <div><dt>旧 generation</dt><dd><code>{operation.oldGenerationId ?? "—"}</code></dd></div>
        <div><dt>新 generation</dt><dd><code>{operation.newGenerationId ?? "—"}</code></dd></div>
        <div><dt>变更</dt><dd>{operation.changed.join("、") || "—"}</dd></div>
        <div><dt>验证</dt><dd>{operation.verification ? `${operation.verification.ok ? "通过" : "失败"} · ${operation.verification.checks.length} 项` : "—"}</dd></div>
      </dl>
      {operation.pendingBuilds.length > 0 && <p className="plugin-build-warning">待批准构建：{operation.pendingBuilds.join("、")}</p>}
      {canRollback && <button className="ghost-button" type="button" onClick={() => onRollback(operation.operationId)} disabled={busy}><RotateCcw size={14} /> 回滚此操作</button>}
      {operation.rollback && <p className="plugins-safety-note">{operation.rollback.message}</p>}
    </div>
  );
}

function activationLabel(value: string | undefined): string {
  return value === "active" ? "已激活" : value === "degraded" ? "降级运行" : value === "restart-required" ? "需要重启" : "已拒绝";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function PluginExtensionPage() {
  const { pathname } = useLocation();
  const entries = usePluginUi().filter(({ contribution }) => contribution.props.path === pathname);
  return (
    <div className="page plugins-page plugin-extension-page">
      <header className="page-head">
        <div>
          <span className="eyebrow">Plugin contribution</span>
          <h1>{entries[0]?.contribution.title ?? "插件页面"}</h1>
          <p className="page-meta">此页面完全由宿主解释声明式 UI contribution。</p>
        </div>
      </header>
      {entries.length === 0 ? (
        <section className="plugins-section plugin-empty-copy">没有找到与 {pathname} 对应的 UI contribution。</section>
      ) : entries.map(({ pluginId, contribution }) => (
        <PluginContribution key={`${pluginId}:${contribution.id}`} pluginId={pluginId} contribution={contribution} />
      ))}
    </div>
  );
}
