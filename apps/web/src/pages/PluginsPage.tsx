import { useMemo, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowRight,
  Boxes,
  CheckCircle2,
  ChevronDown,
  Clock3,
  Download,
  Loader2,
  Play,
  PlugZap,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Square,
  Sparkles,
  Trash2
} from "lucide-react";
import type { PluginOperationV1 } from "@hearth/plugin-api";
import { api, type PluginUiEntry } from "../lib/api.ts";
import { PluginContribution, PluginSlot, usePluginUi } from "../lib/plugin-contributions.tsx";
import {
  capabilityLabel,
  DIAGNOSTIC_SEVERITY_LABEL,
  groupPlugins,
  labelOf,
  operationRequestLabel,
  OPERATION_APPLICATION_LABEL,
  OPERATION_PHASE_LABEL,
  OPERATION_STAGE_LABEL,
  PLUGIN_ACTIVATION_LABEL,
  PLUGIN_RISK_LABEL,
  PLUGIN_SOURCE_LABEL,
  PLUGIN_TARGET_KIND_LABEL,
  PLUGIN_TYPE_LABEL,
  splitCapabilities,
  TRIGGER_KIND_LABEL,
  WORKFLOW_RUN_LABEL
} from "../lib/plugin-display.ts";

type InstallKind = "npm" | "git" | "tarball" | "local";

function mutationId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `web-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function PluginsPage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [installKind, setInstallKind] = useState<InstallKind>("npm");
  const [locator, setLocator] = useState("");
  const [version, setVersion] = useState("");
  const [createGoal, setCreateGoal] = useState("");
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
  const pluginGroups = useMemo(() => groupPlugins(inspect?.plugins ?? []), [inspect?.plugins]);
  const modes = inspect?.modes ?? [];
  const pluginNameById = useMemo(
    () => new Map((inspect?.plugins ?? []).map((plugin) => [plugin.id, plugin.name])),
    [inspect?.plugins]
  );
  const pluginName = (pluginId: string) => pluginNameById.get(pluginId) ?? pluginId;

  async function refresh() {
    await Promise.all(["plugins"].map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
  }

  const probeMutation = useMutation({
    mutationFn: (pluginId: string) => api.probePlugin(pluginId, { clientRequestId: mutationId(), expectedGenerationId: generationId }),
    onSuccess: (result) => setNotice({ tone: result.ok ? "ok" : "error", message: result.ok ? "真实探测已通过。" : "探测未通过，请查看诊断。" }),
    onError: (error) => setNotice({ tone: "error", message: errorMessage(error) }),
    onSettled: refresh
  });

  const toggleMutation = useMutation({
    mutationFn: (pluginId: string) => {
      const enabled = entryById.get(pluginId)?.enabled ?? true;
      return api.setPluginEnabled(pluginId, !enabled, { clientRequestId: mutationId(), expectedGenerationId: generationId });
    },
    onSuccess: () => setNotice({ tone: "ok", message: "插件状态已更新，新任务使用新的 generation。" }),
    onError: (error) => setNotice({ tone: "error", message: errorMessage(error) }),
    onSettled: refresh
  });

  const removeMutation = useMutation({
    mutationFn: (pluginId: string) => api.removePlugin(pluginId, { clientRequestId: mutationId(), expectedGenerationId: generationId }),
    onSuccess: () => setNotice({ tone: "ok", message: "插件已移除。" }),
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
      setNotice({ tone: "ok", message: "插件已安装并完成激活检查。" });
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
    onSuccess: () => setNotice({ tone: "ok", message: "已请求取消工作流。" }),
    onError: (error) => setNotice({ tone: "error", message: errorMessage(error) }),
    onSettled: refresh
  });

  const rollbackMutation = useMutation({
    mutationFn: (operationId: string) => api.rollbackPluginOperation(operationId, mutationId()),
    onSuccess: () => setNotice({ tone: "ok", message: "已回滚到该操作记录的 generation。" }),
    onError: (error) => setNotice({ tone: "error", message: errorMessage(error) }),
    onSettled: refresh
  });

  const createMutation = useMutation({
    mutationFn: async (goal: string) => {
      const conversation = await api.createConversation("一句话创建能力", { capabilityMode: "creation" });
      return { conversation, goal };
    },
    onSuccess: ({ conversation, goal }) => navigate("/", { state: { conversationId: conversation.id, draft: goal } }),
    onError: (error) => setNotice({ tone: "error", message: errorMessage(error) })
  });

  const operation = operationsQuery.data?.operations.find((item) => item.operationId === selectedOperation) ?? null;

  return (
    <div className="page plugins-page">
      <header className="page-head plugins-page-head">
        <div>
          <h1>插件中心</h1>
          <p className="page-meta">能力由固定 generation 提供；新任务使用最新 generation，运行中的任务保持启动时的那一份。</p>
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
            {labelOf(PLUGIN_ACTIVATION_LABEL, inspect?.generation.activation, "尚未激活")}
          </span>
          <h2>{inspect?.generation.profileName || "尚未生成插件 profile"}</h2>
          <code>{generationId ? `generation ${generationId}` : "还没有 generation"}</code>
        </div>
        <div className="plugins-generation-grid">
          <Metric label="已装配插件" value={inspect?.generation.activeEntryCount ?? 0} suffix={`/${inspect?.generation.entryCount ?? 0}`} />
          <Metric label="工具" value={inspect?.generation.toolCount ?? 0} />
          <Metric label="能力模式" value={modes.length} />
          <Metric label="诊断" value={inspect?.generation.diagnosticCount ?? 0} />
        </div>
      </section>

      <section className="plugins-section">
        <div className="plugins-section-head">
          <div><h2>能力模式</h2><p>会话里切换；标准模式只读能力面，创造模式允许改造 Hearth 自身。</p></div>
          <span>{modes.length} 个</span>
        </div>
        <div className="plugin-mode-grid">
          {modes.length === 0 ? <p className="plugin-empty-copy">当前 generation 没有模式贡献。</p> : modes.map((mode) => (
            <article className="plugin-mode-card" key={mode.id}>
              <div className="plugin-mode-head">
                <strong>{mode.displayName}</strong>
                <span className={`plugin-state ${mode.selfModification ? "active" : "rejected"}`}>
                  {mode.selfModification ? "允许自改" : "只读"}
                </span>
              </div>
              <p>{mode.description}</p>
              <small>{mode.pluginId} · 风险 {labelOf(PLUGIN_RISK_LABEL, mode.riskLevel)}</small>
            </article>
          ))}
        </div>
      </section>

      <section className="plugins-section">
        <div className="plugins-section-head">
          <div>
            <h2>一句话创建能力</h2>
            <p>直接开一个创造模式会话：描述你要的工具、卡片或定时任务，Agent 生成插件、应用并真实探测；失败会自动回滚。</p>
          </div>
          <Sparkles size={18} />
        </div>
        <form
          className="plugins-create-form"
          onSubmit={(event) => {
            event.preventDefault();
            const goal = createGoal.trim();
            if (goal) createMutation.mutate(goal);
          }}
        >
          <input
            aria-label="一句话描述要创建的能力"
            value={createGoal}
            onChange={(event) => setCreateGoal(event.target.value)}
            placeholder="例如：加一个把当前对话整理成周报的工具"
          />
          <button className="primary-button" type="submit" disabled={!createGoal.trim() || createMutation.isPending}>
            {createMutation.isPending ? <Loader2 size={15} className="spin" /> : <Sparkles size={15} />} 创建能力
          </button>
        </form>
        <p className="plugins-safety-note">
          创建过程使用当前模型与 native 执行器；生成代码与其构建随创建调用一并审批，第三方包的构建脚本仍需单独批准。
        </p>
      </section>

      {inspectQuery.isLoading ? (
        <section className="plugins-section"><LoadingCard /></section>
      ) : pluginGroups.map((group) => (
        <section className="plugins-section" key={group.id}>
          <div className="plugins-section-head">
            <div><h2>{group.label}</h2><p>{group.hint}</p></div>
            <span>{group.plugins.length} 个</span>
          </div>
          <div className="plugins-grid">
            {group.plugins.map((plugin) => {
              const entry = entryById.get(plugin.id);
              const enabled = entry?.enabled ?? plugin.activation !== "rejected";
              const capabilities = splitCapabilities(plugin.capabilities, 6);
              return (
                <article className="plugin-card plugin-card-compact" key={plugin.id}>
                  <div className="plugin-card-head">
                    <div className="plugin-card-identity">
                      <span className="plugin-card-icon"><PlugZap size={18} /></span>
                      <div><strong>{plugin.name}</strong><small>{plugin.version} · {labelOf(PLUGIN_TYPE_LABEL, plugin.type)}</small></div>
                    </div>
                    <span className={`plugin-state ${enabled ? "active" : "rejected"}`}>{enabled ? "启用" : "停用"}</span>
                  </div>
                  <p className="plugin-summary">{plugin.description || "未提供说明。"}</p>
                  {capabilities.shown.length > 0 && (
                    <div className="plugin-capabilities">
                      {capabilities.shown.map((item) => <span key={item}>{capabilityLabel(item)}</span>)}
                      {capabilities.hidden > 0 && <span>+{capabilities.hidden}</span>}
                    </div>
                  )}
                  <div className="plugin-card-meta">
                    <span>来源 {labelOf(PLUGIN_SOURCE_LABEL, plugin.source.kind)}</span>
                    <span>状态 {labelOf(PLUGIN_ACTIVATION_LABEL, plugin.activation)}</span>
                  </div>
                  {plugin.diagnostics.length > 0 && (
                    <div className="plugin-card-diagnostics">
                      <ShieldAlert size={14} />
                      <span>{plugin.diagnostics[0]?.message}</span>
                    </div>
                  )}
                  <details className="plugin-card-details">
                    <summary><ChevronDown size={12} /> 详情与更多操作</summary>
                    <code>{plugin.id}@{plugin.version}</code>
                    {plugin.capabilities.length > 0 && (
                      <div className="plugin-capabilities plugin-capabilities-full">
                        {plugin.capabilities.map((item) => <span key={item}>{capabilityLabel(item)}</span>)}
                      </div>
                    )}
                    <div className="plugin-card-meta">
                      <span>类型 {labelOf(PLUGIN_TYPE_LABEL, plugin.type)}</span>
                      <span data-risk={plugin.riskLevel}>风险 {labelOf(PLUGIN_RISK_LABEL, plugin.riskLevel)}</span>
                      <span>能力 {plugin.capabilities.length} 项</span>
                    </div>
                    <div className="plugin-card-actions">
                      <button className="ghost-button" type="button" onClick={() => probeMutation.mutate(plugin.id)} disabled={probeMutation.isPending}>
                        <Play size={13} /> 探测
                      </button>
                      <button className="ghost-button" type="button" onClick={() => toggleMutation.mutate(plugin.id)} disabled={toggleMutation.isPending}>
                        {enabled ? "停用" : "启用"}
                      </button>
                      <button className="icon-button danger" type="button" title="移除插件" onClick={() => {
                        if (window.confirm(`移除 ${plugin.name}？运行中的任务仍使用旧 generation。`)) removeMutation.mutate(plugin.id);
                      }} disabled={removeMutation.isPending}>
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </details>
                </article>
              );
            })}
          </div>
        </section>
      ))}

      <section className="plugins-section">
        <div className="plugins-section-head"><div><h2>自动化</h2><p>插件声明的定时、事件、Webhook 与文件变化触发；工作流由内核持久化。</p></div><Clock3 size={18} /></div>
        <div className="plugins-table-wrap">
          <table className="plugins-table">
            <thead><tr><th>触发器</th><th>类型</th><th>状态</th><th>下次运行</th><th /></tr></thead>
            <tbody>
              {(triggersQuery.data?.triggers ?? []).map((trigger) => (
                <tr key={trigger.id}>
                  <td><strong>{pluginName(trigger.pluginId)}</strong><code>{trigger.triggerId}</code></td>
                  <td>{labelOf(TRIGGER_KIND_LABEL, trigger.kind)}</td>
                  <td><span className={`plugin-state ${trigger.enabled ? "active" : "rejected"}`}>{trigger.enabled ? "启用" : "停用"}</span></td>
                  <td>{trigger.nextRunAt ? new Date(trigger.nextRunAt).toLocaleString("zh-CN") : "—"}</td>
                  <td><button className="ghost-button" type="button" disabled={!trigger.enabled || triggerMutation.isPending} onClick={() => triggerMutation.mutate({ pluginId: trigger.pluginId, triggerId: trigger.triggerId })}><Play size={13} /> 运行</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          {(triggersQuery.data?.triggers.length ?? 0) === 0 && <p className="plugin-empty-copy">还没有插件声明触发器。</p>}
        </div>

        <div className="plugins-run-list">
          {(runsQuery.data?.runs ?? []).slice(0, 20).map((run) => (
            <article key={run.id} className="plugin-run">
              <span className={`plugin-run-state ${run.status}`}>{labelOf(WORKFLOW_RUN_LABEL, run.status)}</span>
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
        <div className="plugins-section-head"><div><h2>操作记录</h2><p>安装、应用与回滚都留记录；回滚会恢复旧 generation 与插件包快照。</p></div><span>{operationsQuery.data?.operations.length ?? 0} 条</span></div>
        <div className="plugins-operations-layout">
          <div className="plugins-operation-list">
            {(operationsQuery.data?.operations ?? []).map((item) => (
              <button key={item.operationId} type="button" className={`plugin-operation ${selectedOperation === item.operationId ? "selected" : ""}`} onClick={() => setSelectedOperation(item.operationId)}>
                <span className={`plugin-run-state ${item.application ?? item.phase}`}>
                  {item.application ? labelOf(OPERATION_APPLICATION_LABEL, item.application) : labelOf(OPERATION_PHASE_LABEL, item.phase)}
                </span>
                <span><strong>{operationRequestLabel(item.originalRequest || labelOf(OPERATION_STAGE_LABEL, item.stage))}</strong><code>{item.operationId}</code></span>
                <ArrowRight size={14} />
              </button>
            ))}
            {(operationsQuery.data?.operations.length ?? 0) === 0 && <p className="plugin-empty-copy">还没有插件操作。</p>}
          </div>
          <OperationDetail operation={operation} pluginName={pluginName} onRollback={(id) => rollbackMutation.mutate(id)} busy={rollbackMutation.isPending} />
        </div>
      </section>

      <section className="plugins-section">
        <div className="plugins-section-head"><div><h2>诊断</h2><p>出现问题时先看这里：每条诊断带稳定错误码、原因与下一步。</p></div><ShieldAlert size={18} /></div>
        <div className="plugins-diagnostics">
          {(inspect?.diagnostics.length ?? 0) === 0 ? <p className="plugin-empty-copy">当前 generation 没有诊断问题。</p> : inspect?.diagnostics.map((diagnostic, index) => (
            <article key={`${diagnostic.code}:${index}`} data-severity={diagnostic.severity}>
              <strong>{labelOf(DIAGNOSTIC_SEVERITY_LABEL, diagnostic.severity)} · {diagnostic.code}</strong>
              <span>{diagnostic.message}</span>
              {diagnostic.nextStep && <small>下一步：{diagnostic.nextStep}</small>}
            </article>
          ))}
        </div>
        <PluginSlot slot="diagnostics.sections" className="plugins-diagnostic-contributions" />
      </section>

      <div className="plugins-two-column">
        <section className="plugins-section">
          <div className="plugins-section-head"><div><h2>安装插件</h2><p>先进入隔离 staging，验证通过后原子切换 generation。</p></div><Download size={18} /></div>
          <form className="plugins-install-form" onSubmit={(event) => { event.preventDefault(); if (locator.trim()) installMutation.mutate(); }}>
            <label><span>来源</span>
              <select value={installKind} onChange={(event) => setInstallKind(event.target.value as InstallKind)}>
                <option value="npm">npm 包</option><option value="git">Git 仓库</option><option value="tarball">压缩包</option><option value="local">本地目录</option>
              </select>
            </label>
            <label><span>地址</span><input value={locator} onChange={(event) => setLocator(event.target.value)} placeholder="包名、Git 地址、压缩包或本地绝对路径" /></label>
            <label><span>版本</span><input value={version} onChange={(event) => setVersion(event.target.value)} placeholder="可选，默认最新" /></label>
            <button className="primary-button" type="submit" disabled={!locator.trim() || installMutation.isPending}>
              {installMutation.isPending ? <Loader2 size={15} className="spin" /> : <Download size={15} />} 安装并检查
            </button>
          </form>
          <p className="plugins-safety-note">第三方代码、构建脚本、网络、文件与密钥权限会进入插件专用审批；安装默认跳过包脚本。</p>
        </section>

        <section className="plugins-section">
          <div className="plugins-section-head"><div><h2>界面扩展</h2><p>插件在宿主固定槽位里添加的按钮、卡片与面板。</p></div><span>{uiContributions.length} 个</span></div>
          <div className="plugins-ui-slots">
            {uiContributions.length === 0 ? <p className="plugin-empty-copy">当前没有界面扩展。</p> : uiContributions.map(({ pluginId, contribution }) => (
              <div key={`${pluginId}:${contribution.id}`}>
                <strong>{contribution.title}</strong><code>{contribution.slot}</code><small>{pluginId}</small>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}

function Metric({ label, value, suffix = "" }: { label: string; value: number; suffix?: string }) {
  return <div><span>{label}</span><strong>{value}<small>{suffix}</small></strong></div>;
}

function LoadingCard() {
  return <div className="plugin-card plugin-card-loading"><Loader2 size={18} className="spin" /><span>正在读取 generation…</span></div>;
}

function OperationDetail({ operation, pluginName, onRollback, busy }: {
  operation: PluginOperationV1 | null;
  pluginName: (pluginId: string) => string;
  onRollback: (id: string) => void;
  busy: boolean;
}) {
  if (!operation) return <div className="plugin-operation-detail plugin-empty-copy">选择一条操作，查看变更、验证结果与回滚点。</div>;
  const canRollback = operation.phase === "settled" && operation.application === "applied" && !operation.rollback?.attempted;
  return (
    <div className="plugin-operation-detail">
      <div className="plugin-operation-title">
        <div>
          <strong>{labelOf(OPERATION_STAGE_LABEL, operation.stage)}</strong>
          <code>{labelOf(PLUGIN_TARGET_KIND_LABEL, operation.target.kind)} · {operation.target.kind === "plugin" ? pluginName(operation.target.id) : operation.target.id}</code>
        </div>
        <span>{operation.application ? labelOf(OPERATION_APPLICATION_LABEL, operation.application) : labelOf(OPERATION_PHASE_LABEL, operation.phase)}</span>
      </div>
      <p>{operation.error?.message ?? operationRequestLabel(operation.originalRequest)}</p>
      <dl>
        <div><dt>旧 generation</dt><dd><code>{operation.oldGenerationId ?? "—"}</code></dd></div>
        <div><dt>新 generation</dt><dd><code>{operation.newGenerationId ?? "—"}</code></dd></div>
        <div><dt>变更</dt><dd>{operation.changed.join("、") || "—"}</dd></div>
        <div><dt>验证</dt><dd>{operation.verification ? `${operation.verification.ok ? "通过" : "失败"} · ${operation.verification.checks.length} 项` : "—"}</dd></div>
      </dl>
      {operation.pendingBuilds.length > 0 && <p className="plugin-build-warning">待批准构建：{operation.pendingBuilds.join("、")}</p>}
      {canRollback && <button className="ghost-button" type="button" onClick={() => onRollback(operation.operationId)} disabled={busy}><RotateCcw size={14} /> 回滚到这次操作前</button>}
      {operation.rollback && <p className="plugins-safety-note">{operation.rollback.message}</p>}
    </div>
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function PluginExtensionPage() {
  const { pathname } = useLocation();
  const { pluginId } = useParams<{ pluginId?: string }>();
  const pageEntries = usePluginUi(pluginId ? "shell.page.main" : undefined);
  const entries = selectPluginPageEntries(pageEntries, pluginId, pathname);
  return (
    <div className="page plugins-page plugin-extension-page">
      <header className="page-head">
        <div>
          <h1>{entries[0]?.contribution.title ?? "插件页面"}</h1>
          <p className="page-meta">此页面由插件的界面贡献提供，渲染规则仍由宿主解释。</p>
        </div>
      </header>
      {entries.length === 0 ? (
        <section className="plugins-section plugin-empty-copy">没有找到与 {pluginId ?? pathname} 对应的原生页面贡献。</section>
      ) : entries.map((entry) => (
        <PluginContribution key={`${entry.pluginId}:${entry.contribution.id}`} pluginId={entry.pluginId} contribution={entry.contribution} />
      ))}
    </div>
  );
}

export function selectPluginPageEntries(
  entries: PluginUiEntry[],
  pluginId: string | undefined,
  pathname: string
): PluginUiEntry[] {
  if (pluginId) return entries.filter((entry) => entry.pluginId === pluginId);
  return entries.filter(({ contribution }) => contribution.props.path === pathname);
}
