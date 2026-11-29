import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Activity, ChevronDown, ChevronRight, RefreshCw, TriangleAlert } from "lucide-react";
import { api } from "../lib/api.ts";
import type { TraceNodeView } from "../lib/types.ts";

function percent(value: number): string {
  return `${value.toFixed(1)}%`;
}

function ms(value: number): string {
  return value >= 1000 ? `${(value / 1000).toFixed(2)}s` : `${Math.round(value)}ms`;
}

function TraceRow({ node, depth = 0 }: { node: TraceNodeView; depth?: number }) {
  const [open, setOpen] = useState(depth < 2);
  return (
    <div className="obs-trace-node" style={{ marginLeft: `${Math.min(20, depth * 14)}px` }}>
      <button type="button" className="obs-trace-head" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
        {node.children.length > 0
          ? open ? <ChevronDown size={11} /> : <ChevronRight size={11} />
          : <span className="obs-trace-dot" />}
        <span className={`obs-trace-name ${node.status}`}>{node.name}</span>
        <span className="obs-trace-duration">{ms(node.durationMs)}</span>
        {node.status === "error" && <TriangleAlert size={11} className="obs-error" />}
      </button>
      {open && (
        <>
          {Object.keys(node.attributes).length > 0 && (
            <div className="obs-trace-attrs">
              {Object.entries(node.attributes).map(([key, value]) => (
                <span key={key}>{key}={String(value)}</span>
              ))}
            </div>
          )}
          {node.children.map((child) => <TraceRow key={child.spanId} node={child} depth={depth + 1} />)}
        </>
      )}
    </div>
  );
}

export function ObservabilityPage() {
  const [limit, setLimit] = useState(20);
  const summary = useQuery({ queryKey: ["observability-summary"], queryFn: api.observabilitySummary, refetchInterval: 15_000 });
  const traces = useQuery({
    queryKey: ["observability-traces", limit],
    queryFn: () => api.observabilityTraces({ limit }),
    refetchInterval: 15_000
  });

  const data = summary.data;
  const metrics = data?.metrics;

  return (
    <main className="obs-page">
      <header className="obs-header">
        <div>
          <h1><Activity size={18} /> 可观测性</h1>
          <p>任务、运行、回合、模型与工具的 span；延迟、token、成本与 worker 队列。</p>
        </div>
        <button
          type="button"
          className="obs-refresh"
          onClick={() => { void summary.refetch(); void traces.refetch(); }}
          disabled={summary.isFetching || traces.isFetching}
        >
          <RefreshCw size={13} className={summary.isFetching || traces.isFetching ? "spin" : ""} /> 刷新
        </button>
      </header>

      {summary.isError && <p className="obs-error-box">加载观测数据失败：{(summary.error as Error).message}</p>}
      {!data && !summary.isError && <p className="obs-empty">正在读取观测数据…</p>}

      {data && (
        <>
          <section className="obs-cards">
            <div className="obs-card"><span>Traces</span><strong>{data.summary.traces}</strong><small>{data.summary.spans} spans</small></div>
            <div className="obs-card"><span>错误率</span><strong>{percent(data.summary.errorRate)}</strong><small>{data.summary.errorSpans} 个错误 span</small></div>
            <div className="obs-card"><span>P50 / P95</span><strong>{ms(data.summary.p50DurationMs)} / {ms(data.summary.p95DurationMs)}</strong><small>span 延迟</small></div>
            <div className="obs-card"><span>Model P50 / P95</span><strong>{ms(metrics?.modelP50Ms ?? 0)} / {ms(metrics?.modelP95Ms ?? 0)}</strong><small>{metrics?.samples ?? 0} 个样本</small></div>
            <div className="obs-card"><span>Tokens</span><strong>{metrics?.tokens ?? 0}</strong><small>${(metrics?.costUsd ?? 0).toFixed(4)}</small></div>
            <div className="obs-card"><span>Worker</span><strong>{data.workers.activeWorkers}/{data.workers.workers}</strong><small>队列 {data.workers.queued} · 租约 {data.workers.leases}</small></div>
          </section>

          {(metrics?.schedulerFailures ?? 0) > 0 && (
            <p className="obs-warning">调度失败累计 {metrics?.schedulerFailures} 次；查看 trace 中的 error span。</p>
          )}

          <section className="obs-section">
            <div className="obs-section-head">
              <h2>最近 trace</h2>
              <select value={limit} onChange={(event) => setLimit(Number(event.target.value))} aria-label="trace 数量">
                <option value={20}>20 条</option>
                <option value={50}>50 条</option>
                <option value={100}>100 条</option>
              </select>
            </div>
            {traces.isError && <p className="obs-error-box">读取 trace 失败：{(traces.error as Error).message}</p>}
            {!traces.isLoading && traces.data?.traces.length === 0 && (
              <p className="obs-empty">还没有 trace。运行一次任务后，task/run/turn/model/tool span 会出现在这里。</p>
            )}
            <div className="obs-traces">
              {traces.data?.traces.map((trace) => <TraceRow key={trace.traceId} node={trace} />)}
            </div>
            {traces.data && traces.data.total > traces.data.traces.length && (
              <p className="obs-more">仅显示最近 {traces.data.traces.length} / {traces.data.total} 条 trace。</p>
            )}
          </section>

          <section className="obs-section">
            <h2>租户配额</h2>
            <ul className="obs-tenant-list">
              {data.tenants.map((tenant) => (
                <li key={tenant.id}>
                  <strong>{tenant.name}</strong>
                  <span>{tenant.quota.maxConcurrency} 并发 · {tenant.quota.maxTokensPerDay} tokens/天 · ${tenant.quota.maxUsdPerDay}/天</span>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </main>
  );
}
