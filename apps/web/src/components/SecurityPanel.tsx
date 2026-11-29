import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Shield, ShieldAlert } from "lucide-react";
import { api } from "../lib/api.ts";
import type { TaskSecurityView } from "../lib/types.ts";

const PROFILE_LABELS: Record<TaskSecurityView["profile"]["id"], string> = {
  "read-only": "只读",
  workspace: "工作区",
  trusted: "受信网络",
  danger: "完全权限"
};

const NETWORK_LABELS: Record<TaskSecurityView["profile"]["networkMode"], string> = {
  deny: "断网",
  allowlist: "域名白名单",
  open: "任意出网"
};

export function SecurityPanel({ taskId, initialOpen = false }: { taskId: string; initialOpen?: boolean }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(initialOpen);
  const [target, setTarget] = useState<"workspace" | "trusted" | "danger">("trusted");
  const [reason, setReason] = useState("");
  const [hosts, setHosts] = useState("");
  const [consent, setConsent] = useState(false);

  const securityQuery = useQuery({
    queryKey: ["task-security", taskId],
    queryFn: () => api.taskSecurity(taskId),
    staleTime: 5_000
  });
  const security = securityQuery.data;

  const elevate = useMutation({
    mutationFn: () => {
      if (!security) throw new Error("安全视图尚未加载");
      const networkHosts = hosts.split(/[\s,]+/).map((host) => host.trim()).filter(Boolean);
      return api.elevateTask(taskId, {
        profile: target,
        confirmation: taskId,
        reason: reason.trim() || undefined,
        acknowledgeDanger: target === "danger",
        networkHosts: networkHosts.length > 0 ? networkHosts : undefined
      });
    },
    onSuccess: () => {
      setConsent(false);
      setReason("");
      setHosts("");
      void queryClient.invalidateQueries({ queryKey: ["task-security", taskId] });
      void queryClient.invalidateQueries({ queryKey: ["task", taskId] });
    }
  });

  if (!security) {
    return null;
  }

  const profile = security.profile;
  const dangerous = profile.id === "danger";
  const candidates = security.elevation.candidates.filter(
    (candidate): candidate is "workspace" | "trusted" | "danger" => candidate !== "read-only"
  );
  const canSubmit = consent
    && !elevate.isPending
    && security.elevation.allowed
    && (target !== "danger" || profile.id === "trusted")
    && (target !== "trusted" || hosts.trim().length > 0)
    && candidates.includes(target);

  return (
    <section className={`task-security${dangerous ? " task-security-danger" : ""}`}>
      <button
        type="button"
        className="task-security-head"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        {dangerous ? <ShieldAlert size={14} /> : <Shield size={14} />}
        <span>执行权限</span>
        <span className={`task-security-badge task-security-badge-${profile.id}`}>{PROFILE_LABELS[profile.id]}</span>
        <span className="task-security-meta">
          {profile.sandboxMode} · 网络 {NETWORK_LABELS[profile.networkMode]} · 审批 {profile.approvalMode}
        </span>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>

      {open && (
        <div className="task-security-body">
          <p className="task-security-description">{profile.description}</p>
          <dl className="task-security-grid">
            <div><dt>沙箱</dt><dd>{profile.sandboxMode}</dd></div>
            <div><dt>网络</dt><dd>{NETWORK_LABELS[profile.networkMode]}</dd></div>
            <div><dt>审批</dt><dd>{profile.approvalMode}</dd></div>
            <div><dt>工作区写入</dt><dd>{security.capabilities.canWriteWorkspace ? "允许" : "禁止"}</dd></div>
            <div><dt>Shell</dt><dd>{security.capabilities.shell ? "可用" : "不可用"}</dd></div>
            <div><dt>域名</dt><dd>{profile.networkHosts.length > 0 ? profile.networkHosts.join(", ") : "无"}</dd></div>
          </dl>

          {security.audit.length > 0 && (
            <div className="task-security-audit">
              <h4>沙箱与提权审计</h4>
              <ul>
                {security.audit.slice(-5).reverse().map((entry) => (
                  <li key={entry.seq}>
                    <code>{entry.type}</code>
                    <span>{entry.createdAt}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {security.elevation.allowed && candidates.length > 0 ? (
            <div className="task-security-elevate">
              <h4>提升任务权限</h4>
              <p className="task-security-note">
                提升会在下一次运行时生效，并写入不可变的审计事件。danger 会关闭沙箱与审批，只应在你完全信任的命令上使用。
              </p>
              <div className="task-security-controls">
                <select value={target} onChange={(event) => setTarget(event.target.value as typeof target)}>
                  {candidates.map((candidate) => (
                    <option key={candidate} value={candidate}>
                      {PROFILE_LABELS[candidate]}
                    </option>
                  ))}
                </select>
                <input
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  placeholder="提权原因（可选，写入审计）"
                  maxLength={500}
                />
                <input
                  value={hosts}
                  onChange={(event) => setHosts(event.target.value)}
                  placeholder="trusted 白名单域名，逗号分隔"
                  maxLength={500}
                />
              </div>
              <label className="task-security-consent">
                <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} />
                我确认这会把任务提升到{PROFILE_LABELS[target]}，并理解沙箱与审批会相应放宽。
              </label>
              {target === "danger" && profile.id !== "trusted" && (
                <p className="task-security-warning">danger 只能从 trusted 再提升一级，请先提升到 trusted 并核对一次运行。</p>
              )}
              {elevate.isError && <p className="task-security-error">{(elevate.error as Error).message}</p>}
              <button type="button" className="task-security-submit" disabled={!canSubmit} onClick={() => elevate.mutate()}>
                {elevate.isPending ? "提升中…" : "确认提升"}
              </button>
            </div>
          ) : (
            <p className="task-security-note">
              {security.elevation.blockedReason ?? "当前已是最高权限档位。"}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
