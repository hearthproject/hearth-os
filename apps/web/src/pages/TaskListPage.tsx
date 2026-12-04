import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { ChevronRight, FileText, Loader2, RefreshCw } from "lucide-react";
import { api } from "../lib/api.ts";
import { formatDuration, isActive, needsAttention, relativeTime } from "../lib/format.ts";
import { executorLabel, TASK_STATUS_LABELS } from "../lib/labels.ts";
import type { TaskListItem } from "../lib/types.ts";

type Filter = "all" | "active" | "attention" | "done" | "archived";

const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: "all", label: "全部" },
  { id: "active", label: "进行中" },
  { id: "attention", label: "需要处理" },
  { id: "done", label: "已完成" },
  { id: "archived", label: "已归档" }
];

export function TaskListPage() {
  const navigate = useNavigate();
  const [filter, setFilter] = useState<Filter>("all");
  const tasksQuery = useQuery({ queryKey: ["tasks"], queryFn: api.tasks, refetchInterval: 5_000 });
  const tasks = tasksQuery.data?.tasks ?? [];

  const ordered = useMemo(
    () => [...tasks].sort((a, b) => Number(Boolean(b.pinnedAt)) - Number(Boolean(a.pinnedAt))),
    [tasks]
  );
  const visible = ordered.filter((task) => matchesFilter(task, filter));

  return (
    <div className="page tasks-page">
      <div className="page-head tasks-head">
        <div>
          <h1>任务</h1>
          <p className="page-meta">所有执行过的任务都在这里；点任意一行查看过程、交付物与审批。</p>
        </div>
        <button
          className="icon-button tasks-refresh"
          onClick={() => void tasksQuery.refetch()}
          disabled={tasksQuery.isFetching}
          aria-label="刷新任务"
          title="刷新任务"
        >
          <RefreshCw size={15} className={tasksQuery.isFetching ? "spin" : ""} />
        </button>
      </div>

      <div className="filter-row task-filters">
        {FILTERS.map((item) => (
          <button
            key={item.id}
            className={`filter-tab ${filter === item.id ? "active" : ""}`}
            onClick={() => setFilter(item.id)}
            aria-pressed={filter === item.id}
          >
            {item.label}
            <span className="filter-count">{tasks.filter((task) => matchesFilter(task, item.id)).length}</span>
          </button>
        ))}
      </div>

      {tasksQuery.isLoading ? (
        <div className="task-empty"><Loader2 size={16} className="spin" /> 正在读取任务…</div>
      ) : tasks.length === 0 ? (
        <div className="task-empty">
          <p>还没有任务。从<Link to="/">聊天</Link>开始第一个任务。</p>
        </div>
      ) : visible.length === 0 ? (
        <div className="task-empty">
          <h2>{filter === "archived" ? "还没有归档任务" : "这个筛选下没有任务"}</h2>
        </div>
      ) : (
        <div className="task-table-wrap">
          <table className="task-table">
            <thead>
              <tr>
                <th>任务</th>
                <th>状态</th>
                <th>执行器</th>
                <th>更新时间</th>
                <th>结果</th>
                <th className="task-row-actions-head" aria-label="打开" />
              </tr>
            </thead>
            <tbody>
              {visible.map((task) => (
                <tr
                  key={task.id}
                  className={task.pinnedAt ? "pinned" : ""}
                  tabIndex={0}
                  onClick={() => navigate(`/tasks/${task.id}`)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") navigate(`/tasks/${task.id}`);
                  }}
                >
                  <td>
                    <div className="task-title-line">
                      <strong>{task.title}</strong>
                      {task.archivedAt && <span className="task-archive-badge">已归档</span>}
                    </div>
                    <p className="task-goal">{task.goal}</p>
                  </td>
                  <td>
                    <span className={`phase-tag ${phaseTone(task.status)}`}>{TASK_STATUS_LABELS[task.status]}</span>
                  </td>
                  <td><span className="executor-tag">{executorLabel(task.executorId)}</span></td>
                  <td className="task-time">{relativeTime(task.updatedAt)}</td>
                  <td className="result-column"><ResultCell task={task} /></td>
                  <td className="task-row-actions">
                    <ChevronRight size={14} aria-hidden="true" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function ResultCell({ task }: { task: TaskListItem }) {
  const summary = task.resultSummary?.replace(/\s+/g, " ").trim();
  const deliverables = task.summary.deliverables;
  if (summary) {
    return (
      <div className="result-cell">
        <p>{summary.length > 120 ? `${summary.slice(0, 120)}…` : summary}</p>
        {deliverables.length > 0 && <span className="deliverable-count">{deliverables.length} 个交付物</span>}
      </div>
    );
  }
  if (deliverables.length > 0) {
    return (
      <div className="result-cell">
        <p><FileText size={11} /> {deliverables[0]!.name}</p>
        {deliverables.length > 1 && <span className="deliverable-count">另有 {deliverables.length - 1} 个</span>}
      </div>
    );
  }
  if (task.summary.lastDurationMs !== null) {
    return <div className="result-cell"><span className="muted">耗时 {formatDuration(task.summary.lastDurationMs)}</span></div>;
  }
  return <span className="muted">—</span>;
}

function matchesFilter(task: TaskListItem, filter: Filter): boolean {
  if (filter === "archived") return Boolean(task.archivedAt);
  if (task.archivedAt) return false;
  if (filter === "active") return isActive(task.status);
  if (filter === "attention") return needsAttention(task.status);
  if (filter === "done") return task.status === "completed" || task.status === "cancelled";
  return true;
}

function phaseTone(status: TaskListItem["status"]): string {
  if (status === "running" || status === "queued") return "running";
  if (needsAttention(status)) return "problem";
  if (status === "completed") return "done";
  return "waiting";
}
