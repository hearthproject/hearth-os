import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  RefreshCw,
  TriangleAlert
} from "lucide-react";
import { api } from "../lib/api.ts";
import { PluginSlot } from "../lib/plugin-contributions.tsx";
import { formatNumber, relativeTime } from "../lib/format.ts";
import type { ObservabilitySummaryView, TraceNodeView } from "../lib/types.ts";

type TraceFilter = "all" | "error" | "slow";

const SLOW_TRACE_MS = 5_000;
const FILTERS: Array<{ id: TraceFilter; label: string }> = [
  { id: "all", label: "全部" },
  { id: "error", label: "只看出错" },
  { id: "slow", label: "只看慢的" }
];

const SPAN_LABELS: Record<string, string> = {
  task: "任务",
  run: "运行",
  turn: "回合",
  model: "模型调用",
  tool: "工具调用",
  queue: "排队",
  compaction: "上下文压缩",
  approval: "审批",
  provider: "模型服务"
};

const ATTRIBUTE_LABELS: Record<string, string> = {
  "hearth.task_id": "任务",
  "hearth.run_id": "运行",
  "hearth.turn": "回合",
  "hearth.tool": "工具",
  "hearth.model": "模型",
  "hearth.executor": "执行器",
  "hearth.status": "状态"
};

function latency(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms >= 1_000) return `${(ms / 1_000).toFixed(2)} 秒`;
  return `${Math.round(ms)} 毫秒`;
}

function rate(value: number): string {
  return `${value.toFixed(1)}%`;
}

function spanLabel(name: string): string {
  const base = name.split(":")[0] ?? name;
  return SPAN_LABELS[base] ?? base;
}

function attributeLabel(key: string): string {
  return ATTRIBUTE_LABELS[key] ?? key;
}

function traceHasError(node: TraceNodeView): boolean {
  return node.status === "error" || node.children.some(traceHasError);
}

function countSpans(node: TraceNodeView): number {
  return 1 + node.children.reduce((total, child) => total + countSpans(child), 0);
}

interface StatusView {
  tone: "ok" | "warn" | "notice";
  title: string;
  detail: string;
}

function statusFor(data: ObservabilitySummaryView): StatusView {
  const { summary, metrics } = data;
  if (summary.traces === 0) {
    return {
      tone: "notice",
      title: "还没有运行数据",
      detail: "跑一次任务后，这里会显示每一步的耗时和错误。"
    };
  }
  if (summary.errorSpans > 0) {
    return {
      tone: "warn",
      title: `有 ${summary.errorSpans} 个错误`,
      detail: `错误率 ${rate(summary.errorRate)}，展开下方出错记录可以看到具体在哪一步失败。`
    };
  }
  if (metrics.schedulerFailures > 0) {
    return {
      tone: "warn",
      title: "调度出现过失败",
      detail: `累计 ${metrics.schedulerFailures} 次，通常是任务入队或执行器不可用，展开记录可以定位。`
    };
  }
  if (summary.p95DurationMs >= SLOW_TRACE_MS) {
    return {
      tone: "notice",
      title: "运行偏慢",
      detail: `P95 耗时 ${latency(summary.p95DurationMs)}，先看下面的耗时分布，再决定要不要优化。`
    };
  }
  return { tone: "ok", title: "运行正常", detail: "最近没有错误，延迟也在正常范围。" };
}

function StatusIcon({ tone }: { tone: StatusView["tone"] }) {
  if (tone === "warn") return <AlertTriangle size={18} />;
  if (tone === "notice") return <Activity size={18} />;
  return <CheckCircle2 size={18} />;
}

function TraceRow({ node, depth = 0 }: { node: TraceNodeView; depth?: number }) {
  const [open, setOpen] = useState(depth < 2);
  const label = spanLabel(node.name);
  const showRawName = label !== node.name;

  return (
    <div className="diag-trace-node" style={{ marginLeft: `${Math.min(18, depth * 14)}px` }}>
      <button
        type="button"
        className="diag-trace-row"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        {node.children.length > 0
          ? open ? <ChevronDown size={11} /> : <ChevronRight size={11} />
          : <span className="diag-trace-dot" />}
        <span className={`diag-trace-label ${node.status}`}>{label}</span>
        {showRawName && <span className="diag-trace-raw">{node.name}</span>}
        {node.status === "error" && <span className="diag-chip error">失败</span>}
        <span className="diag-trace-duration">{latency(node.durationMs)}</span>
      </button>
      {open && (
        <>
          {Object.keys(node.attributes).length > 0 && (
            <div className="diag-attrs">
              {Object.entries(node.attributes).map(([key, value]) => (
                <span key={key}>{attributeLabel(key)}={String(value)}</span>
              ))}
            </div>
          )}
          {node.children.map((child) => <TraceRow key={child.spanId} node={child} depth={depth + 1} />)}
        </>
      )}
    </div>
  );
}

function SlowBreakdown({ metrics }: { metrics: ObservabilitySummaryView["metrics"] }) {
  const rows = [
    { id: "model", label: "模型调用", p50: metrics.modelP50Ms, p95: metrics.modelP95Ms },
    { id: "tool", label: "工具调用", p50: metrics.toolP50Ms, p95: metrics.toolP95Ms }
  ];
  const max = Math.max(metrics.modelP95Ms, metrics.toolP95Ms, 1);
  const hint = metrics.samples === 0
    ? "还没有模型调用样本，跑一次任务后再看。"
    : metrics.modelP95Ms >= metrics.toolP95Ms * 2
      ? "模型调用是主要耗时，工具不是瓶颈。"
      : metrics.toolP95Ms >= metrics.modelP95Ms * 2
        ? "工具调用是主要耗时，模型不是瓶颈。"
        : "模型和工具耗时接近。";

  return (
    <section className="diag-section">
      <div className="diag-section-head">
        <div>
          <h3>慢在哪</h3>
          <p>按 P95 对比模型调用和工具调用。</p>
        </div>
      </div>
      <div className="diag-slow-rows">
        {rows.map((row) => (
          <div key={row.id} className="diag-slow-row">
            <span>{row.label}</span>
            <div className="diag-bar" aria-hidden="true">
              <span className="diag-bar-fill" style={{ width: `${Math.max(2, Math.round((row.p95 / max) * 100))}%` }} />
            </div>
            <span className="diag-slow-value">P50 {latency(row.p50)} · P95 {latency(row.p95)}</span>
          </div>
        ))}
      </div>
      <p className="diag-hint">{hint}</p>
    </section>
  );
}

export function DiagnosticsPanel() {
  const [limit, setLimit] = useState(20);
  const [filter, setFilter] = useState<TraceFilter>("all");
  const summary = useQuery({
    queryKey: ["observability-summary"],
    queryFn: api.observabilitySummary,
    refetchInterval: 15_000
  });
  const traces = useQuery({
    queryKey: ["observability-traces", limit],
    queryFn: () => api.observabilityTraces({ limit }),
    refetchInterval: 15_000
  });

  const data = summary.data;
  const traceList = traces.data?.traces;
  const visibleTraces = useMemo(() => {
    const list = traceList ?? [];
    if (filter === "error") return list.filter(traceHasError);
    if (filter === "slow") return list.filter((trace) => trace.durationMs >= SLOW_TRACE_MS);
    return list;
  }, [traceList, filter]);

  const status = data ? statusFor(data) : null;

  return (
    <div className="diag-panel">
      <header className="diag-head">
        <div className="settings-section-head">
          <h2>诊断</h2>
          <p>看清楚每一次运行的时间花在哪、有没有出错。</p>
        </div>
        <button
          type="button"
          className="diag-refresh"
          onClick={() => { void summary.refetch(); void traces.refetch(); }}
          disabled={summary.isFetching || traces.isFetching}
        >
          <RefreshCw size={14} className={summary.isFetching || traces.isFetching ? "spin" : ""} /> 刷新
        </button>
      </header>

      {summary.isError && (
        <p className="diag-error">读不到运行数据：{(summary.error as Error).message}</p>
      )}
      {!data && !summary.isError && summary.isPending && <p className="diag-empty">正在读取运行数据…</p>}

      {data && status && (
        <>
          <section className={`diag-status ${status.tone}`} role="status">
            <StatusIcon tone={status.tone} />
            <div>
              <strong>{status.title}</strong>
              <p>{status.detail}</p>
            </div>
          </section>

          {data.metrics.schedulerFailures > 0 && (
            <p className="diag-note">调度失败累计 {data.metrics.schedulerFailures} 次，展开下方出错记录可以定位。</p>
          )}

          <section className="diag-metrics" aria-label="关键指标">
            <div className="diag-metric">
              <span>错误率</span>
              <strong>{rate(data.summary.errorRate)}</strong>
              <small>{data.summary.errorSpans} 个错误 / {data.summary.spans} 步</small>
            </div>
            <div className="diag-metric">
              <span>整体 P95</span>
              <strong>{latency(data.summary.p95DurationMs)}</strong>
              <small>P50 {latency(data.summary.p50DurationMs)}</small>
            </div>
            <div className="diag-metric">
              <span>模型 P95</span>
              <strong>{latency(data.metrics.modelP95Ms)}</strong>
              <small>{data.metrics.samples} 个样本</small>
            </div>
            <div className="diag-metric">
              <span>Token 与成本</span>
              <strong>{formatNumber(data.metrics.tokens)}</strong>
              <small>{data.metrics.costUsd > 0 ? `$${data.metrics.costUsd.toFixed(4)}` : "未配置价格，未计价"}</small>
            </div>
          </section>

          <SlowBreakdown metrics={data.metrics} />

          <section className="diag-section">
            <div className="diag-section-head">
              <div>
                <h3>最近运行</h3>
                <p>点开一条记录，可以看到每一步的耗时。</p>
              </div>
              <select value={limit} onChange={(event) => setLimit(Number(event.target.value))} aria-label="显示条数">
                <option value={20}>20 条</option>
                <option value={50}>50 条</option>
                <option value={100}>100 条</option>
              </select>
            </div>

            <div className="diag-filters" role="group" aria-label="运行筛选">
              {FILTERS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`diag-filter${filter === item.id ? " active" : ""}`}
                  onClick={() => setFilter(item.id)}
                  aria-pressed={filter === item.id}
                >
                  {item.label}
                </button>
              ))}
              <span className="diag-filter-count">{visibleTraces.length} 条</span>
            </div>

            {traces.isError && (
              <p className="diag-error">读取运行记录失败：{(traces.error as Error).message}</p>
            )}
            {!traces.isLoading && visibleTraces.length === 0 && (
              <p className="diag-empty">
                {(traceList?.length ?? 0) === 0
                  ? "还没有运行记录。跑一次任务后，这里会显示每一步的耗时和错误。"
                  : "没有符合筛选条件的运行。"}
              </p>
            )}
            <div className="diag-trace-list">
              {visibleTraces.map((trace) => (
                <details key={trace.traceId} className="diag-run">
                  <summary>
                    <span className={`diag-dot ${trace.status}`} />
                    <strong>{spanLabel(trace.name)}</strong>
                    <span className="diag-run-time">{relativeTime(trace.startTime)}</span>
                    <span className="diag-run-spans">{countSpans(trace)} 步</span>
                    {traceHasError(trace) && <span className="diag-chip error">有错误</span>}
                    <span className="diag-run-duration">{latency(trace.durationMs)}</span>
                  </summary>
                  <div className="diag-trace-tree">
                    <TraceRow node={trace} />
                  </div>
                </details>
              ))}
            </div>
            {traces.data && traces.data.total > (traceList?.length ?? 0) && (
              <p className="diag-hint">仅显示最近 {traceList?.length ?? 0} / {traces.data.total} 条运行。</p>
            )}
          </section>

          <section className="diag-section">
            <div className="diag-section-head">
              <div>
                <h3>运行环境</h3>
                <p>Worker 队列和租户配额。</p>
              </div>
            </div>
            <div className="diag-env-row">
              <span>Worker</span>
              <strong>{data.workers.activeWorkers}/{data.workers.workers}</strong>
              <small>活动 · 队列 {data.workers.queued} · 租约 {data.workers.leases}</small>
            </div>
            {data.workers.deadLetters > 0 && (
              <p className="diag-note">死信队列有 {data.workers.deadLetters} 个任务，建议先处理再继续跑。</p>
            )}
            <ul className="diag-tenant-list">
              {data.tenants.map((tenant) => (
                <li key={tenant.id}>
                  <strong>{tenant.name}</strong>
                  <span>{tenant.quota.maxConcurrency} 并发 · {formatNumber(tenant.quota.maxTokensPerDay)} tokens/天 · ${tenant.quota.maxUsdPerDay}/天</span>
                </li>
              ))}
            </ul>
            <p className="diag-hint">本机单机模式通常没有注册 Worker，0/0 属于正常状态。</p>
          </section>

          <PluginSlot slot="diagnostics.sections" className="diagnostics-plugin-sections" />
          <p className="diag-footnote">这些数据保存在当前进程内，重启 Hearth 后会清空。</p>
        </>
      )}
    </div>
  );
}
