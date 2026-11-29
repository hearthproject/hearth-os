import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, GitMerge, Loader2, ShieldCheck, TriangleAlert } from "lucide-react";
import { ApiError, api } from "../lib/api.ts";
import type { MergeReceiptView } from "../lib/types.ts";

const STATUS_LABELS: Record<MergeReceiptView["status"], string> = {
  merged: "已合并",
  conflict: "冲突已回退",
  acceptance_failed: "验收失败",
  dirty_worktree: "成员工作树未提交",
  dirty_target: "目标工作区有改动",
  nothing_to_merge: "没有改动",
  failed: "合并失败"
};

export function MergePanel({ taskId, active }: { taskId: string; active: boolean }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [commands, setCommands] = useState("");
  const [receipt, setReceipt] = useState<MergeReceiptView | null>(null);

  const preview = useQuery({
    queryKey: ["merge-preview", taskId],
    queryFn: () => api.taskMergePreview(taskId),
    retry: false,
    enabled: !active,
    staleTime: 5_000
  });

  const merge = useMutation({
    mutationFn: () => api.taskMerge(taskId, {
      acceptance: commands.split("\n").map((line) => line.trim()).filter(Boolean),
      strategy: "merge"
    }),
    onSuccess: (result) => {
      setReceipt(result);
      void queryClient.invalidateQueries({ queryKey: ["merge-preview", taskId] });
      void queryClient.invalidateQueries({ queryKey: ["task", taskId] });
    }
  });

  if (active) return null;
  if (preview.isLoading && !preview.data) return null;
  if (preview.error instanceof ApiError && (preview.error.status === 404 || preview.error.status === 409)) return null;
  const data = preview.data;
  if (!data) return null;
  if (!receipt && data.files.length === 0) return null;

  return (
    <section className="merge-panel">
      <button type="button" className="merge-panel-head" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <GitMerge size={13} />
        <strong>成员合并</strong>
        <span className="merge-panel-meta">{data.worktree.branch} · {data.diffStat || "无改动"}</span>
        {receipt && (
          <span className={`merge-status ${receipt.status}`}>
            {receipt.status === "merged" ? <ShieldCheck size={11} /> : <TriangleAlert size={11} />}
            {STATUS_LABELS[receipt.status]}
          </span>
        )}
      </button>
      {open && (
        <div className="merge-panel-body">
          <p className="merge-panel-note">
            目标分支 <code>{data.worktree.baseBranch}</code>，基线 <code>{data.worktree.baseSha.slice(0, 10)}</code>。
            合并前会在成员工作树运行验收命令；冲突会自动回退，不留下半合并状态。
          </p>
          <ul className="merge-files">
            {data.files.map((file) => (
              <li key={`${file.status}-${file.path}`}>
                <span className={`merge-file-status ${file.status.slice(0, 1).toLowerCase()}`}>{file.status}</span>
                <code>{file.path}</code>
              </li>
            ))}
          </ul>
          <label className="merge-acceptance">
            验收命令（每行一条，可选）
            <textarea
              value={commands}
              onChange={(event) => setCommands(event.target.value)}
              rows={2}
              placeholder="npm test"
              spellCheck={false}
            />
          </label>
          <div className="merge-actions">
            <button
              type="button"
              className="merge-button"
              disabled={merge.isPending || data.files.length === 0}
              onClick={() => merge.mutate()}
            >
              {merge.isPending ? <Loader2 size={12} className="spin" /> : <GitMerge size={12} />}
              验收并合并
            </button>
            {receipt?.mergeCommit && <code className="merge-commit">{receipt.mergeCommit.slice(0, 10)}</code>}
          </div>
          {merge.isError && <p className="merge-panel-error">{(merge.error as Error).message}</p>}
          {receipt && (
            <div className="merge-receipt">
              <p>{receipt.message}</p>
              {receipt.acceptance.length > 0 && (
                <ul>
                  {receipt.acceptance.map((item) => (
                    <li key={item.command} className={item.ok ? "ok" : "fail"}>
                      <code>{item.command}</code> · exit {item.exitCode ?? "?"} · {item.durationMs}ms
                    </li>
                  ))}
                </ul>
              )}
              {receipt.conflictedFiles.length > 0 && (
                <p className="merge-conflicts">冲突文件：{receipt.conflictedFiles.join("、")}；已回退到合并前提交。</p>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
