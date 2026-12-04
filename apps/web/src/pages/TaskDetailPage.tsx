import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, Loader2 } from "lucide-react";
import { ApiError, api } from "../lib/api.ts";
import { formatDate, isActive } from "../lib/format.ts";
import { executorLabel, TASK_STATUS_LABELS } from "../lib/labels.ts";
import { InlineRun } from "../components/InlineRun.tsx";

export function TaskDetailPage() {
  const { id = "" } = useParams();
  const taskQuery = useQuery({
    queryKey: ["task", id],
    queryFn: () => api.task(id),
    enabled: Boolean(id),
    refetchInterval: (query) => {
      const status = query.state.data?.task.status;
      return status && isActive(status) ? 5_000 : false;
    }
  });

  if (!id || (taskQuery.isError && taskQuery.error instanceof ApiError && taskQuery.error.status === 404)) {
    return (
      <div className="page task-detail-page">
        <Link className="back-link" to="/tasks"><ArrowLeft size={14} /> 全部任务</Link>
        <div className="task-empty">
          <h2>找不到这个任务</h2>
          <p>它可能已被删除，或者链接里的任务 ID 不完整。</p>
        </div>
      </div>
    );
  }

  if (taskQuery.isLoading || !taskQuery.data) {
    return (
      <div className="page task-detail-page">
        <Link className="back-link" to="/tasks"><ArrowLeft size={14} /> 全部任务</Link>
        <div className="task-empty">
          {taskQuery.isError ? <p>任务读取失败，请刷新后重试。</p> : <p><Loader2 size={15} className="spin" /> 正在打开任务…</p>}
        </div>
      </div>
    );
  }

  const task = taskQuery.data.task;
  const tone = task.status === "running" || task.status === "queued"
    ? "running"
    : task.status === "completed"
      ? "done"
      : task.status === "failed" || task.status === "recoverable"
        ? "problem"
        : "waiting";

  return (
    <div className="page task-detail-page">
      <Link className="back-link" to="/tasks"><ArrowLeft size={14} /> 全部任务</Link>
      <div className="task-detail-head">
        <div className="task-detail-title">
          <h1>{task.title}</h1>
          <div className="task-overview"><p>{task.goal}</p></div>
        </div>
        <span className={`phase-tag ${tone}`}>{TASK_STATUS_LABELS[task.status]}</span>
      </div>
      <p className="page-meta">
        {executorLabel(task.executorId)} · 创建于 {formatDate(task.createdAt)} · 更新于 {formatDate(task.updatedAt)}
      </p>
      <InlineRun task={task} defaultOpen />
    </div>
  );
}
