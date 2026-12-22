import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import {
  Clock3,
  History,
  Loader2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  X
} from "lucide-react";
import { api } from "../lib/api.ts";
import { requestChat } from "../lib/chat-selection.ts";
import { formatDate } from "../lib/format.ts";
import { executorLabel } from "../lib/labels.ts";
import { PluginSlot } from "../lib/plugin-contributions.tsx";
import type {
  ApprovalMode,
  ExecutorId,
  ScheduleRecord,
  ScheduleRunStatus
} from "../lib/types.ts";

interface ScheduleDraft {
  id?: string;
  name: string;
  prompt: string;
  executorId: ExecutorId;
  approvalMode: ApprovalMode;
  enabled: boolean;
}

const EMPTY_DRAFT: ScheduleDraft = {
  name: "",
  prompt: "",
  executorId: "native",
  approvalMode: "workspace",
  enabled: true
};

export function SchedulesPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const schedulesQuery = useQuery({ queryKey: ["schedules"], queryFn: api.schedules, refetchInterval: 15_000 });
  const executorsQuery = useQuery({ queryKey: ["executors"], queryFn: api.executors, refetchInterval: 30_000 });
  const [draft, setDraft] = useState<ScheduleDraft | null>(null);
  const [historyId, setHistoryId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const schedules = schedulesQuery.data?.schedules ?? [];
  // 只让用户选择真实可运行的执行器，未验证 / 未安装的不出现在创建入口。
  const readyExecutors = (executorsQuery.data?.executors ?? []).filter((executor) => executor.health.canRun);

  function openConversation(conversationId: string) {
    requestChat(conversationId);
    navigate("/");
  }

  function startCreate() {
    setDraft({ ...EMPTY_DRAFT, executorId: readyExecutors[0]?.id ?? "native" });
    setNotice(readyExecutors.length === 0 ? { tone: "error", text: "当前没有可用执行器，请先到设置 → 执行器完成安装和测试。" } : null);
  }

  function startEdit(schedule: ScheduleRecord) {
    setDraft({
      id: schedule.id,
      name: schedule.name,
      prompt: schedule.prompt,
      executorId: schedule.executorId,
      approvalMode: schedule.approvalMode,
      enabled: schedule.enabled
    });
    setNotice(null);
  }

  function updateDraft<K extends keyof ScheduleDraft>(key: K, value: ScheduleDraft[K]) {
    setDraft((current) => current ? { ...current, [key]: value } : current);
  }

  async function save() {
    if (!draft) return;
    if (!draft.name.trim() || !draft.prompt.trim()) {
      setNotice({ tone: "error", text: "请填写名称和运行描述。" });
      return;
    }
    setBusy("save");
    setNotice(null);
    try {
      const input = {
        name: draft.name.trim(),
        prompt: draft.prompt.trim(),
        executorId: draft.executorId,
        approvalMode: draft.approvalMode,
        enabled: draft.enabled
      };
      if (draft.id) await api.updateSchedule(draft.id, input);
      else await api.createSchedule(input);
      setDraft(null);
      setNotice({ tone: "ok", text: draft.id ? "定时任务已更新。" : "定时任务已创建，会按描述里的时间触发。" });
      await refreshSchedules();
    } catch (error) {
      setNotice({ tone: "error", text: errorMessage(error) });
    } finally {
      setBusy(null);
    }
  }

  async function toggle(schedule: ScheduleRecord) {
    setBusy(`toggle:${schedule.id}`);
    setNotice(null);
    try {
      await api.updateSchedule(schedule.id, { enabled: !schedule.enabled });
      await refreshSchedules();
    } catch (error) {
      setNotice({ tone: "error", text: errorMessage(error) });
    } finally {
      setBusy(null);
    }
  }

  async function runNow(schedule: ScheduleRecord) {
    setBusy(`run:${schedule.id}`);
    setNotice(null);
    try {
      await api.runSchedule(schedule.id);
      setNotice({ tone: "ok", text: `已触发「${schedule.name}」，运行已经进入排队。` });
      setHistoryId(schedule.id);
      await refreshSchedules();
    } catch (error) {
      setNotice({ tone: "error", text: errorMessage(error) });
    } finally {
      setBusy(null);
    }
  }

  async function remove(schedule: ScheduleRecord) {
    if (!window.confirm(`删除定时任务「${schedule.name}」？专属对话和历史运行会保留。`)) return;
    setBusy(`delete:${schedule.id}`);
    setNotice(null);
    try {
      await api.deleteSchedule(schedule.id);
      if (historyId === schedule.id) setHistoryId(null);
      if (draft?.id === schedule.id) setDraft(null);
      setNotice({ tone: "ok", text: "定时任务已删除，专属对话和历史任务已保留。" });
      await refreshSchedules();
    } catch (error) {
      setNotice({ tone: "error", text: errorMessage(error) });
    } finally {
      setBusy(null);
    }
  }

  async function refreshSchedules() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["schedules"] }),
      queryClient.invalidateQueries({ queryKey: ["scheduleRuns"] }),
      queryClient.invalidateQueries({ queryKey: ["conversations"] })
    ]);
  }

  return (
    <div className="page workbench-page schedules-page">
      <div className="page-head">
        <div>
          <h1>定时任务</h1>
          <p className="page-meta">写下要做什么、什么时候触发；到点会自动进入专属对话执行，进度、结果和失败原因都能回看。</p>
        </div>
        <div className="page-actions">
          <button className="icon-button" aria-label="刷新定时任务" title="刷新定时任务" onClick={() => void schedulesQuery.refetch()} disabled={schedulesQuery.isFetching}>
            <RefreshCw size={15} className={schedulesQuery.isFetching ? "spin" : ""} />
          </button>
          <button className="primary-button" onClick={startCreate}><Plus size={15} /> 新建计划</button>
        </div>
      </div>

      {notice && <div className={`notice ${notice.tone === "error" ? "error" : "ok"}`}>{notice.text}</div>}

      {draft && (
        <section className="panel schedule-editor">
          <div className="panel-head">
            <h2>{draft.id ? "编辑定时任务" : "新建定时任务"}</h2>
            <button className="icon-button" onClick={() => setDraft(null)} title="关闭"><X size={16} /></button>
          </div>
          <div className="schedule-form">
            <PluginSlot slot="schedule.trigger.forms" className="schedule-plugin-trigger-forms" context={{ mode: draft.id ? "edit" : "create" }} />
            <label>
              <span>名称</span>
              <input value={draft.name} onChange={(event) => updateDraft("name", event.target.value)} placeholder="例如：每日行业简报" />
            </label>
            <label>
              <span>执行器</span>
              <select value={draft.executorId} onChange={(event) => updateDraft("executorId", event.target.value as ExecutorId)}>
                {readyExecutors.map((executor) => (
                  <option key={executor.id} value={executor.id}>{executorLabel(executor.id)}</option>
                ))}
                {!readyExecutors.some((executor) => executor.id === draft.executorId) && (
                  <option value={draft.executorId} disabled>{executorLabel(draft.executorId)}（当前不可用）</option>
                )}
              </select>
              {readyExecutors.length === 0 && (
                <small className="field-hint">没有可用执行器，请先到设置 → 执行器完成安装和测试。</small>
              )}
            </label>
            <label className="span-2">
              <span>运行描述</span>
              <textarea
                rows={5}
                value={draft.prompt}
                onChange={(event) => updateDraft("prompt", event.target.value)}
                placeholder="描述要做什么、什么时候触发。例如：每天 09:00、12:30、18:00 汇总行业动态并输出简报。"
              />
              <small className="field-hint">把要做的内容和触发时间写在一起；一天有多个固定时间点时依次列出即可。</small>
            </label>
            <label className="check-row span-2">
              <input type="checkbox" checked={draft.enabled} onChange={(event) => updateDraft("enabled", event.target.checked)} />
              <span>保存后立即启用</span>
            </label>
            <div className="schedule-form-actions span-2">
              <button className="primary-button" onClick={() => void save()} disabled={busy !== null}>
                {busy === "save" ? <Loader2 className="spin" size={15} /> : <Save size={15} />} 保存
              </button>
              <button className="ghost-button" onClick={() => setDraft(null)} disabled={busy !== null}>取消</button>
            </div>
          </div>
        </section>
      )}

      {schedulesQuery.isLoading ? (
        <div className="empty-panel"><Loader2 className="spin" /> 正在读取定时任务</div>
      ) : schedules.length === 0 && !draft ? (
        <p className="section-empty">还没有定时任务。</p>
      ) : (
        <div className="schedule-list">
          {schedules.map((schedule) => (
            <section className="panel schedule-card" key={schedule.id}>
              <div className="schedule-card-head">
                <div className="schedule-title">
                  <span className={`schedule-state-dot ${schedule.enabled ? "online" : "paused"}`} />
                  <div>
                    <h2>{schedule.name}</h2>
                    <p>{schedule.prompt}</p>
                  </div>
                </div>
                <span className={`status-chip ${schedule.enabled ? "ok" : "warn"}`}>{schedule.enabled ? "已启用" : "已暂停"}</span>
              </div>

              <div className="schedule-tags">
                <span>{executorLabel(schedule.executorId)}</span>
              </div>

              <div className="schedule-meta">
                <span><Clock3 size={13} /> 下次：{schedule.enabled ? formatDate(schedule.nextRunAt) : "暂停中"}</span>
                <span><History size={13} /> 上次：{formatDate(schedule.lastRunAt)}</span>
                <ScheduleRunBadge status={schedule.lastStatus} />
                {schedule.lastTaskId && (
                  <button type="button" className="link-button" onClick={() => openConversation(schedule.conversationId)}>
                    查看对话
                  </button>
                )}
              </div>

              <div className="schedule-actions">
                <button className="ghost-button" onClick={() => startEdit(schedule)}>编辑</button>
                <button className="ghost-button" onClick={() => void toggle(schedule)} disabled={busy !== null}>
                  {schedule.enabled ? <Pause size={14} /> : <Play size={14} />}
                  {schedule.enabled ? "暂停" : "恢复"}
                </button>
                <button className="ghost-button" onClick={() => void runNow(schedule)} disabled={busy !== null}>
                  {busy === `run:${schedule.id}` ? <Loader2 size={14} className="spin" /> : <Play size={14} />} 立即运行
                </button>
                <button className="ghost-button" onClick={() => setHistoryId(historyId === schedule.id ? null : schedule.id)}>
                  <History size={14} /> {historyId === schedule.id ? "收起历史" : "历史"}
                </button>
                <button className="ghost-button danger" onClick={() => void remove(schedule)} disabled={busy !== null}>
                  <Trash2 size={14} /> 删除
                </button>
              </div>

              {historyId === schedule.id && <ScheduleHistory schedule={schedule} onOpenConversation={openConversation} />}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

function ScheduleHistory({ schedule, onOpenConversation }: { schedule: ScheduleRecord; onOpenConversation: (conversationId: string) => void }) {
  const runsQuery = useQuery({
    queryKey: ["scheduleRuns", schedule.id],
    queryFn: () => api.scheduleRuns(schedule.id),
    refetchInterval: 10_000
  });
  const runs = runsQuery.data?.runs ?? [];
  return (
    <div className="schedule-history">
      <div className="schedule-history-head">
        <strong>最近运行</strong>
        <span>最近 {runs.length} 次</span>
      </div>
      {runsQuery.isLoading ? (
        <p className="muted"><Loader2 size={13} className="spin" /> 正在读取运行历史</p>
      ) : runs.length === 0 ? (
        <p className="muted">还没有运行记录。</p>
      ) : (
        <ol>
          {runs.slice(0, 20).map((run) => (
            <li key={run.id}>
              <ScheduleRunBadge status={run.status} />
              <span className="schedule-run-time">{formatDate(run.scheduledFor)}</span>
              <span className="schedule-run-detail">{run.error ?? (run.taskId ? "已进入对话执行" : "未创建运行")}</span>
              {run.taskId && <button type="button" className="link-button" onClick={() => onOpenConversation(schedule.conversationId)}>打开对话</button>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function ScheduleRunBadge({ status }: { status: ScheduleRunStatus | null }) {
  if (!status) return <span className="schedule-run-badge idle">未运行</span>;
  return <span className={`schedule-run-badge ${status}`}>{runStatusLabel(status)}</span>;
}

function runStatusLabel(status: ScheduleRunStatus): string {
  if (status === "queued") return "排队中";
  if (status === "running") return "执行中";
  if (status === "completed") return "已完成";
  if (status === "failed") return "失败";
  if (status === "skipped") return "已跳过";
  return "已取消";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "操作失败，请稍后重试";
}
