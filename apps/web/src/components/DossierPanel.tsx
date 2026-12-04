import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, FolderOpen, Loader2, RefreshCw, RotateCcw, Save } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../lib/api.ts";
import { relativeTime } from "../lib/format.ts";
import type { DossierSectionsView, WorkstyleView } from "../lib/types.ts";

const SECTION_LABELS: Array<[keyof DossierSectionsView, string]> = [
  ["overview", "概览"],
  ["stack", "技术栈"],
  ["commands", "命令"],
  ["conventions", "约定"],
  ["decisions", "最近决策与结果"],
  ["pitfalls", "坑与失败"],
  ["evidence", "证据入口"]
];

const GLOBAL_SCOPE = "__global__";

export function DossierPanel() {
  const [tab, setTab] = useState<"dossier" | "workstyle">("dossier");

  return (
    <section className="dossier-panel">
      <div className="dossier-tabs" role="tablist" aria-label="档案视图">
        <button type="button" className={tab === "dossier" ? "active" : ""} onClick={() => setTab("dossier")}>项目档案</button>
        <button type="button" className={tab === "workstyle" ? "active" : ""} onClick={() => setTab("workstyle")}>我的工作方式</button>
      </div>
      {tab === "dossier" ? <ProjectDossier /> : <WorkstyleEditor />}
    </section>
  );
}

function ProjectDossier() {
  const projects = useQuery({ queryKey: ["projects"], queryFn: api.projects });
  const [projectId, setProjectId] = useState("");
  const selected = projectId || projects.data?.projects[0]?.id || "";
  const dossier = useQuery({
    queryKey: ["dossier", selected],
    queryFn: () => api.projectDossier(selected),
    enabled: Boolean(selected)
  });
  const queryClient = useQueryClient();
  const compile = useMutation({
    mutationFn: () => api.compileProjectDossier(selected),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["dossier", selected] })
  });

  useEffect(() => {
    if (!projectId && projects.data?.projects[0]) setProjectId(projects.data.projects[0].id);
  }, [projectId, projects.data]);

  return (
    <div className="dossier-body">
      {(projects.data?.projects.length ?? 0) > 0 && (
        <div className="dossier-toolbar">
          <label>
            <FolderOpen size={15} />
            <select value={selected} onChange={(event) => setProjectId(event.target.value)} disabled={!projects.data?.projects.length}>
              {(projects.data?.projects ?? []).map((project) => (
                <option key={project.id} value={project.id}>{project.name}</option>
              ))}
            </select>
          </label>
          {selected && (
            <button type="button" className="button" onClick={() => compile.mutate()} disabled={compile.isPending}>
              {compile.isPending ? <Loader2 className="spin" size={15} /> : <RefreshCw size={15} />} 重新编译
            </button>
          )}
        </div>
      )}      {!projects.data?.projects.length && <p className="empty-state">还没有注册项目。在左侧边栏点击“新建项目”，添加一个本地文件夹。</p>}
      {compile.error && <p className="form-error">{compile.error.message}</p>}
      {dossier.data?.dossier ? (
        <>
          <FilePathRow
            path={dossier.data.dossier.filePath ?? dossier.data.dossier.projectPath}
            label={dossier.data.dossier.filePath ? "档案文件" : "项目路径"}
          />
          <p className="dossier-meta">档案更新于 {relativeTime(dossier.data.dossier.generatedAt)}</p>
          <div className="dossier-sections">
            {SECTION_LABELS.map(([key, label]) => {
              const items = (dossier.data!.dossier!.sections[key] ?? [])
                .map((item) => item.replace(/^- /, ""))
                .filter((item) => item && !item.startsWith("任务："));
              return (
                <section className="dossier-section" key={key}>
                  <h3>{label}</h3>
                  {items.length > 0
                    ? <ul>{items.map((item, index) => <li key={`${key}-${index}`}>{item}</li>)}</ul>
                    : <p className="form-hint">（暂无）</p>}
                </section>
              );
            })}
          </div>
        </>
      ) : selected && !dossier.isLoading ? (
        <div className="dossier-empty">
          <p>这个项目还没有档案。点“重新编译”会读取项目结构、约定文件和历史结果，并把档案写入 <code>&lt;项目&gt;/.hearth/PROJECT.md</code>。</p>
          <button type="button" className="button primary" onClick={() => compile.mutate()}>生成档案</button>
        </div>
      ) : dossier.isLoading ? (
        <p className="form-hint"><Loader2 className="spin" size={15} /> 正在读取档案…</p>
      ) : projects.data?.projects.length ? (
        <div className="dossier-empty">
          <p>先选择一个项目，档案会跟着项目走。</p>
        </div>
      ) : null}
    </div>
  );
}

function WorkstyleEditor() {
  const projects = useQuery({ queryKey: ["projects"], queryFn: api.projects });
  const [scope, setScope] = useState<string>(GLOBAL_SCOPE);
  const [draft, setDraft] = useState("");
  const queryClient = useQueryClient();
  const selectedProject = projects.data?.projects.find((project) => project.id === scope) ?? null;
  const query = useQuery({
    queryKey: ["workstyle", scope],
    queryFn: () => scope === GLOBAL_SCOPE ? api.workstyle() : api.projectWorkstyle(scope),
    enabled: scope === GLOBAL_SCOPE || Boolean(scope)
  });
  const profile: WorkstyleView | undefined = query.data?.workstyle;

  useEffect(() => {
    if (profile) setDraft(profile.content);
  }, [profile]);

  const save = useMutation({
    mutationFn: () => scope === GLOBAL_SCOPE ? api.updateWorkstyle(draft) : api.updateProjectWorkstyle(scope, draft),
    onSuccess: (data) => {
      setDraft(data.workstyle.content);
      void queryClient.invalidateQueries({ queryKey: ["workstyle", scope] });
    }
  });
  const reset = useMutation({
    mutationFn: () => scope === GLOBAL_SCOPE ? api.resetWorkstyle() : api.resetProjectWorkstyle(scope),
    onSuccess: (data) => {
      setDraft(data.workstyle.content);
      void queryClient.invalidateQueries({ queryKey: ["workstyle", scope] });
    }
  });

  const projectFile = selectedProject ? `${selectedProject.path.replace(/[\\/]+$/, "")}/.hearth/WORKSTYLE.md` : null;
  const displayPath = scope === GLOBAL_SCOPE ? profile?.filePath : projectFile ?? profile?.filePath ?? null;

  return (
    <div className="dossier-body">
      <div className="dossier-toolbar">
        <label>
          <FolderOpen size={15} />
          <select value={scope} onChange={(event) => setScope(event.target.value)}>
            <option value={GLOBAL_SCOPE}>全局默认（所有项目）</option>
            {(projects.data?.projects ?? []).map((project) => (
              <option key={project.id} value={project.id}>{project.name}</option>
            ))}
          </select>
        </label>
      </div>
      {displayPath && <FilePathRow path={displayPath} label="工作方式文件" />}
      <p className="dossier-meta">
        {scope === GLOBAL_SCOPE
          ? "这里的偏好会作为所有项目的 coding 工作方式提示；项目目录下的 .hearth/WORKSTYLE.md 会覆盖它。"
          : profile?.source === "project"
            ? "当前使用本项目的独立工作方式；删除该文件即可恢复继承全局设置。"
            : "当前继承全局工作方式；保存后会写入本项目的 .hearth/WORKSTYLE.md，只影响这个项目。"}
      </p>
      <textarea
        className="dossier-editor"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        spellCheck={false}
        rows={22}
      />
      <div className="settings-actions">
        <button type="button" className="button primary" onClick={() => save.mutate()} disabled={save.isPending || !draft.trim()}>
          {save.isPending ? <Loader2 className="spin" size={15} /> : <Save size={15} />} 保存
        </button>
        <button type="button" className="button" onClick={() => reset.mutate()} disabled={reset.isPending}>
          {reset.isPending ? <Loader2 className="spin" size={15} /> : <RotateCcw size={15} />} {scope === GLOBAL_SCOPE ? "恢复默认" : "恢复继承"}
        </button>
      </div>
      {save.error && <p className="form-error">{save.error.message}</p>}
      {reset.error && <p className="form-error">{reset.error.message}</p>}
      {scope !== GLOBAL_SCOPE && !profile?.filePath && projectFile && (
        <p className="form-hint">保存后会写入 {projectFile}。</p>
      )}
      {scope === GLOBAL_SCOPE && profile?.isDefault && <p className="form-hint">当前是默认内容；保存后会写入本机数据目录。</p>}
    </div>
  );
}

function FilePathRow({ path, label }: { path: string; label: string }) {
  const [copied, setCopied] = useState<"idle" | "ok" | "error">("idle");

  async function copy() {
    try {
      await navigator.clipboard.writeText(path);
      setCopied("ok");
    } catch {
      setCopied("error");
    }
    window.setTimeout(() => setCopied("idle"), 1_800);
  }

  return (
    <p className="dossier-file-row">
      <span>{label}：<code>{path}</code></span>
      <button type="button" className="ghost-button compact" onClick={() => void copy()}>
        {copied === "ok" ? <Check size={13} /> : <Copy size={13} />}
        {copied === "ok" ? "已复制" : copied === "error" ? "复制失败" : "复制路径"}
      </button>
    </p>
  );
}
