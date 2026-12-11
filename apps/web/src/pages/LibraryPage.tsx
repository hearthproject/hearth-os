import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  Brain,
  CheckSquare,
  ChevronRight,
  FileText,
  Folder,
  FolderKanban,
  FolderOpen,
  Library,
  Loader2,
  Plus,
  Plug,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Users,
  X
} from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import type { LibraryNode, LibrarySearchHit, LibraryTreeNode, McpServerView, SkillView } from "@hearth/core";
import { api } from "../lib/api.ts";
import { LibraryHandoffPanel } from "../components/LibraryHandoffPanel.tsx";
import { DossierPanel } from "../components/DossierPanel.tsx";
import { MemoryPanel } from "../components/MemoryPanel.tsx";
import { PluginSlot } from "../lib/plugin-contributions.tsx";

type LibraryView = "files" | "dossier" | "memory";

const VIEWS: Array<{ id: LibraryView; label: string; icon: typeof Library }> = [
  { id: "files", label: "资料", icon: Library },
  { id: "dossier", label: "档案", icon: FolderKanban },
  { id: "memory", label: "记忆", icon: Brain }
];

const VIEW_META: Record<LibraryView, string> = {
  files: "文件、技能和 MCP，都在一个地方。",
  dossier: "项目档案与你的工作方式，跟着项目一起走。",
  memory: "文件是唯一真源，数据库只做索引；常驻规则与按需经验都收在这里。"
};

function isLibraryView(value: string | null): value is LibraryView {
  return value === "files" || value === "dossier" || value === "memory";
}

const KIND_LABELS: Record<LibraryNode["kind"], string> = {
  root: "分类",
  memory: "记忆",
  task: "任务",
  source: "资料",
  artifact: "成果",
  file: "文件",
  folder: "文件夹",
  skill: "技能",
  mcp: "MCP",
  project: "项目"
};

export function LibraryPage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const requestedView = params.get("view");
  const view: LibraryView = isLibraryView(requestedView) ? requestedView : "files";
  const handoff = params.get("handoff") === "1";
  const [query, setQuery] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [trashOpen, setTrashOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  function selectView(next: LibraryView) {
    const nextParams = new URLSearchParams(params);
    nextParams.delete("handoff");
    if (next === "files") nextParams.delete("view");
    else nextParams.set("view", next);
    setParams(nextParams, { replace: true });
  }

  const statusQuery = useQuery({ queryKey: ["library-status"], queryFn: api.libraryStatus, refetchInterval: 30_000 });
  const treeQuery = useQuery({ queryKey: ["library-tree"], queryFn: () => api.libraryTree(2), enabled: view === "files" });
  const detailsQuery = useQuery({
    queryKey: ["library-node", selectedId],
    queryFn: () => api.libraryNode(selectedId!),
    enabled: view === "files" && Boolean(selectedId)
  });
  const trashQuery = useQuery({ queryKey: ["library-trash"], queryFn: api.libraryTrash, enabled: view === "files" && trashOpen });
  const details = detailsQuery.data;
  const selectedSkillId = details?.node.kind === "skill" && typeof details.node.metadata.skillId === "string"
    ? details.node.metadata.skillId
    : null;
  const skillQuery = useQuery({
    queryKey: ["skill", selectedSkillId],
    queryFn: () => api.skill(selectedSkillId!),
    enabled: Boolean(selectedSkillId)
  });
  const selectedMcpId = details?.node.kind === "mcp" && typeof details.node.metadata.mcpServerId === "string"
    ? details.node.metadata.mcpServerId
    : null;
  const mcpServersQuery = useQuery({
    queryKey: ["mcp-servers"],
    queryFn: api.mcpServers,
    enabled: Boolean(selectedMcpId)
  });
  const selectedMcp = selectedMcpId
    ? mcpServersQuery.data?.servers.find((server) => server.id === selectedMcpId) ?? null
    : null;

  const searchMutation = useMutation({
    mutationFn: (value: string) => api.librarySearch(value),
    onSuccess: (_result, value) => setSubmittedQuery(value)
  });

  const refreshMutation = useMutation({
    mutationFn: api.libraryReindex,
    onSuccess: () => invalidateLibrary(queryClient)
  });

  const deleteMutation = useMutation({
    mutationFn: (node: LibraryNode) => api.libraryDeleteNode(node.id),
    onSuccess: () => {
      setSelectedId(null);
      invalidateLibrary(queryClient);
    }
  });

  const addRootMutation = useMutation({
    mutationFn: api.libraryAddRoot,
    onSuccess: () => invalidateLibrary(queryClient)
  });

  const installSkillMutation = useMutation({
    mutationFn: api.installSkill,
    onSuccess: (result) => {
      setNotice(`已安装「${result.skill.name}」`);
      invalidateLibrary(queryClient);
      void queryClient.invalidateQueries({ queryKey: ["skills"] });
    }
  });

  const updateSkillMutation = useMutation({
    mutationFn: api.updateSkill,
    onSuccess: (result) => {
      setNotice(result.changed ? `已更新「${result.skill.name}」` : `「${result.skill.name}」已经是最新版本`);
      invalidateLibrary(queryClient);
      void queryClient.invalidateQueries({ queryKey: ["skills"] });
      void queryClient.invalidateQueries({ queryKey: ["skill", result.skill.id] });
    }
  });

  const deleteSkillMutation = useMutation({
    mutationFn: api.deleteSkill,
    onSuccess: (result) => {
      setSelectedId(null);
      setNotice(`已删除「${result.skill.name}」`);
      invalidateLibrary(queryClient);
      void queryClient.invalidateQueries({ queryKey: ["skills"] });
    }
  });

  const toggleMcpMutation = useMutation({
    mutationFn: (input: { id: string; enabled: boolean }) => api.updateMcpServer(input.id, { enabled: input.enabled }),
    onSuccess: (result) => {
      setNotice(result.server.enabled ? `已启用「${result.server.name}」` : `已停用「${result.server.name}」`);
      void queryClient.invalidateQueries({ queryKey: ["mcp-servers"] });
      invalidateLibrary(queryClient);
    }
  });

  const deleteMcpMutation = useMutation({
    mutationFn: api.deleteMcpServer,
    onSuccess: () => {
      setSelectedId(null);
      setNotice("已从资料库移除 MCP 服务器");
      void queryClient.invalidateQueries({ queryKey: ["mcp-servers"] });
      invalidateLibrary(queryClient);
    }
  });

  function submitSearch(event: FormEvent) {
    event.preventDefault();
    const clean = query.trim();
    if (!clean) {
      setSubmittedQuery("");
      searchMutation.reset();
      return;
    }
    searchMutation.mutate(clean);
  }

  function clearSearch() {
    setQuery("");
    setSubmittedQuery("");
    searchMutation.reset();
  }

  function addFolder() {
    const path = window.prompt("输入要加入资料库的文件夹路径：");
    if (path?.trim()) addRootMutation.mutate(path.trim());
  }

  function installSkill() {
    const source = window.prompt("粘贴 GitHub 技能地址，或输入本地文件夹路径：");
    const clean = source?.trim();
    if (!clean) return;
    if (window.confirm(`安装“${clean}”？\n\n安装后会复制到 Hearth 的技能目录，之后可在这里查看和手动更新。`)) {
      installSkillMutation.mutate(clean);
    }
  }

  function removeNode(node: LibraryNode) {
    if (node.kind === "skill" && typeof node.metadata.skillId === "string") {
      if (window.confirm("删除这个技能？Hearth 复制到本机的技能文件也会一起删除。")) {
        deleteSkillMutation.mutate(node.metadata.skillId);
      }
      return;
    }
    const message = node.kind === "memory"
      ? "移到回收站后，Hearth 将不再参考这条记忆。30 天内可以恢复，确定吗？"
      : "移到回收站？原文件不会被删除，30 天内可以恢复。";
    if (window.confirm(message)) deleteMutation.mutate(node);
  }

  const results = (searchMutation.data?.hits ?? []).filter((hit) => !isTaskNode(hit.node) && !isMemoryRoot(hit.node));
  const rootNodes = (treeQuery.data?.nodes ?? []).filter((node) => !isTaskNode(node) && !isMemoryRoot(node));
  const total = statusQuery.data?.itemCount ?? 0;

  return (
    <div className="page workbench-page library-page">
      <div className="page-head library-page-head">
        <div>
          <h1>{handoff ? "交接" : "资料库"}</h1>
          <p className="page-meta">
            {handoff ? "从记忆里生成接手摘要，存成交接包交给下一个人或账号。" : VIEW_META[view]}
          </p>
        </div>
        <div className="library-head-actions">
          {!handoff && view === "files" && <>
            <span className="library-total">{total > 0 ? `${total} 份资料` : "还没有资料"}</span>
            <button className="ghost-button" onClick={addFolder} disabled={addRootMutation.isPending}>
              {addRootMutation.isPending ? <Loader2 size={15} className="spin" /> : <Plus size={15} />} 添加文件夹
            </button>
            <button className="ghost-button" onClick={installSkill} disabled={installSkillMutation.isPending}>
              {installSkillMutation.isPending ? <Loader2 size={15} className="spin" /> : <Sparkles size={15} />} 安装技能
            </button>
            <button className="ghost-button" onClick={() => refreshMutation.mutate()} disabled={refreshMutation.isPending}>
              {refreshMutation.isPending ? <Loader2 size={15} className="spin" /> : <RefreshCw size={15} />} 刷新资料
            </button>
          </>}
          {!handoff && <button className="ghost-button" onClick={() => setParams(handoff ? {} : { handoff: "1" })}>
            {handoff ? <Library size={15} /> : <Users size={15} />} {handoff ? "返回资料库" : "交接"}
          </button>}
        </div>
      </div>

      {!handoff && (
        <div className="library-view-tabs" role="tablist" aria-label="资料库视图">
          {VIEWS.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={view === item.id}
                className={`library-view-tab${view === item.id ? " active" : ""}`}
                onClick={() => selectView(item.id)}
              >
                <Icon size={14} />
                {item.label}
              </button>
            );
          })}
        </div>
      )}

      <PluginSlot slot="library.views" className="library-plugin-views" context={{ view }} />
      {handoff ? <LibraryHandoffPanel
        onSaved={(nodeId) => {
          setParams({});
          setSelectedId(nodeId);
        }}
      /> : view === "dossier" ? (
        <div className="library-view-body"><DossierPanel /></div>
      ) : view === "memory" ? (
        <div className="library-view-body"><MemoryPanel /></div>
      ) : <>
      <form className="library-search" onSubmit={submitSearch}>
        <label>
          <Search size={17} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜文件、记忆、资料或技能"
          />
        </label>
        <button className="primary-button" type="submit" disabled={searchMutation.isPending}>
          {searchMutation.isPending ? <Loader2 size={15} className="spin" /> : <Search size={15} />} 搜索
        </button>
        {submittedQuery && <button className="ghost-button" type="button" onClick={clearSearch}><X size={15} /> 清除</button>}
      </form>

      {addRootMutation.isError && <p className="form-error">{addRootMutation.error.message}</p>}
      {deleteMutation.isError && <p className="form-error">{deleteMutation.error.message}</p>}
      {refreshMutation.isError && <p className="form-error">{refreshMutation.error.message}</p>}
      {installSkillMutation.isError && <p className="form-error">{installSkillMutation.error.message}</p>}
      {updateSkillMutation.isError && <p className="form-error">{updateSkillMutation.error.message}</p>}
      {deleteSkillMutation.isError && <p className="form-error">{deleteSkillMutation.error.message}</p>}
      {notice && (
        <div className="library-notice">
          <span>{notice}</span>
          <button className="icon-button" onClick={() => setNotice(null)} aria-label="关闭"><X size={13} /></button>
        </div>
      )}

      <div className="library-layout">
        <aside className="library-pane library-browser">
          <div className="library-pane-head">
            <div>
              <strong>{trashOpen ? "回收站" : submittedQuery ? "搜索结果" : "全部资料"}</strong>
              <span>{trashOpen ? "保留 30 天" : submittedQuery ? `${results?.length ?? 0} 条结果` : "按分类查看"}</span>
            </div>
            <button className={`icon-button${trashOpen ? " active" : ""}`} onClick={() => setTrashOpen((open) => !open)} title="回收站">
              <Archive size={16} />
            </button>
          </div>

          {trashOpen ? (
            <TrashList
              loading={trashQuery.isLoading}
              error={trashQuery.error}
              entries={trashQuery.data?.entries ?? []}
              onChanged={() => invalidateLibrary(queryClient)}
            />
          ) : submittedQuery ? (
            <SearchList
              query={submittedQuery}
              pending={searchMutation.isPending}
              error={searchMutation.error}
              hits={results}
              selectedId={selectedId}
              onSelect={(hit) => setSelectedId(hit.node.id)}
            />
          ) : treeQuery.isLoading ? (
            <p className="section-empty">正在打开资料库…</p>
          ) : treeQuery.isError ? (
            <p className="form-error">{treeQuery.error.message}</p>
          ) : rootNodes.length === 0 ? (
            <div className="library-empty-small"><FolderOpen size={22} /><span>点“添加文件夹”放入第一份资料。</span></div>
          ) : (
            <div className="library-tree">
              {rootNodes.map((node) => (
                <TreeNodeRow
                  key={node.id}
                  node={node}
                  depth={0}
                  selectedId={selectedId}
                  onSelect={setSelectedId}
                />
              ))}
            </div>
          )}
        </aside>

        <section className="library-pane library-preview">
          {detailsQuery.isLoading ? (
            <div className="library-centered"><Loader2 size={20} className="spin" /><span>正在打开…</span></div>
          ) : detailsQuery.isError ? (
            <p className="form-error">{detailsQuery.error.message}</p>
          ) : !details ? (
            <div className="library-centered">
              <Library size={34} />
              <strong>从左边选一份资料</strong>
              <span>可以直接看内容，也可以按关键词搜索。</span>
            </div>
          ) : (
            <NodePreview
              node={details.node}
              content={details.document?.content ?? null}
              children={details.children}
              deleting={deleteMutation.isPending || deleteSkillMutation.isPending || deleteMcpMutation.isPending}
              skill={skillQuery.data?.skill ?? null}
              skillLoading={skillQuery.isLoading}
              updatingSkill={updateSkillMutation.isPending}
              mcp={selectedMcp}
              mcpLoading={mcpServersQuery.isLoading}
              onSelect={setSelectedId}
              onDelete={() => removeNode(details.node)}
              onUpdateSkill={(skillId) => updateSkillMutation.mutate(skillId)}
              onUseSkill={(skillId) => navigate(`/chat?skill=${encodeURIComponent(skillId)}`)}
              onToggleMcp={(id, enabled) => toggleMcpMutation.mutate({ id, enabled })}
              onDeleteMcp={(id) => deleteMcpMutation.mutate(id)}
              onUseMcp={(id) => navigate(`/chat?mcp=${encodeURIComponent(id)}`)}
            />
          )}
        </section>
      </div>
      </>}
    </div>
  );
}

function TreeNodeRow({
  node,
  depth,
  selectedId,
  onSelect
}: {
  node: LibraryTreeNode;
  depth: number;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const childrenQuery = useQuery({
    queryKey: ["library-tree", node.id],
    queryFn: () => api.libraryTree(2, node.id),
    enabled: open && !node.children && node.childCount > 0
  });
  const children = node.children?.map((child) => child as LibraryTreeNode) ?? childrenQuery.data?.nodes ?? [];
  const expandable = node.childCount > 0 || children.length > 0;
  const Icon = iconFor(node.kind);

  return (
    <div className="library-tree-group">
      <button
        className={`library-tree-row${selectedId === node.id ? " selected" : ""}`}
        style={{ paddingLeft: 8 + depth * 14 }}
        onClick={() => {
          onSelect(node.id);
          if (expandable) setOpen((value) => !value);
        }}
      >
        {expandable ? <ChevronRight size={14} className={`library-chevron${open ? " open" : ""}`} /> : <span className="library-chevron-space" />}
        <Icon size={16} />
        <span className="library-tree-title">{node.title}</span>
        {node.childCount > 0 && <span className="library-tree-count">{node.childCount}</span>}
      </button>
      {open && childrenQuery.isLoading && <p className="library-tree-loading">正在打开…</p>}
      {open && children.map((child) => (
        <TreeNodeRow key={child.id} node={child} depth={depth + 1} selectedId={selectedId} onSelect={onSelect} />
      ))}
    </div>
  );
}

function SearchList({
  query,
  pending,
  error,
  hits,
  selectedId,
  onSelect
}: {
  query: string;
  pending: boolean;
  error: Error | null;
  hits: LibrarySearchHit[] | null;
  selectedId: string | null;
  onSelect: (hit: LibrarySearchHit) => void;
}) {
  if (pending) return <div className="library-centered small"><Loader2 size={18} className="spin" /><span>正在搜索“{query}”…</span></div>;
  if (error) return <p className="form-error">{error.message}</p>;
  if (!hits || hits.length === 0) return <div className="library-empty-small"><Search size={22} /><span>没有找到，换个说法试试。</span></div>;
  return (
    <div className="library-search-results">
      {hits.map((hit) => (
        <button
          key={hit.node.id}
          className={`library-result${selectedId === hit.node.id ? " selected" : ""}`}
          onClick={() => onSelect(hit)}
        >
          <span className="library-result-kind">{KIND_LABELS[hit.node.kind]}</span>
          <strong>{hit.node.title}</strong>
          <span>{hit.snippet}</span>
        </button>
      ))}
    </div>
  );
}

function TrashList({
  loading,
  error,
  entries,
  onChanged
}: {
  loading: boolean;
  error: Error | null;
  entries: Awaited<ReturnType<typeof api.libraryTrash>>["entries"];
  onChanged: () => void;
}) {
  const restore = useMutation({
    mutationFn: api.libraryRestoreTrash,
    onSuccess: onChanged
  });
  const purge = useMutation({
    mutationFn: api.libraryPurgeTrash,
    onSuccess: onChanged
  });

  if (loading) return <p className="section-empty">正在打开回收站…</p>;
  if (error) return <p className="form-error">{error.message}</p>;
  if (entries.length === 0) return <div className="library-empty-small"><Archive size={22} /><span>回收站是空的。</span></div>;
  return (
    <div className="library-trash-list">
      {entries.map((entry) => (
        <div className="library-trash-row" key={entry.id}>
          <div>
            <strong>{entry.title}</strong>
            <span>{new Date(entry.deletedAt).toLocaleDateString("zh-CN")} 删除</span>
          </div>
          <div className="library-trash-actions">
            <button className="icon-button" title="恢复" onClick={() => restore.mutate(entry.id)} disabled={restore.isPending}>
              <RotateCcw size={15} />
            </button>
            <button className="icon-button danger" title="永久删除" onClick={() => {
              if (window.confirm("永久删除后无法恢复，确定吗？")) purge.mutate(entry.id);
            }} disabled={purge.isPending}>
              <Trash2 size={15} />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

function isTaskNode(node: LibraryNode): boolean {
  return node.kind === "task" || node.refId === "task" || node.metadata.rootKind === "task";
}

/** 记忆已经独立成资料库里的视图，不在文件树里再放一个入口。 */
function isMemoryRoot(node: LibraryNode | LibraryTreeNode): boolean {
  return node.ref === "hearth://root/memory" || node.metadata.rootKind === "memory";
}

function NodePreview({
  node,
  content,
  children,
  deleting,
  skill,
  skillLoading,
  updatingSkill,
  mcp,
  mcpLoading,
  onSelect,
  onDelete,
  onUpdateSkill,
  onUseSkill,
  onToggleMcp,
  onDeleteMcp,
  onUseMcp
}: {
  node: LibraryNode;
  content: string | null;
  children: LibraryNode[];
  deleting: boolean;
  skill: SkillView | null;
  skillLoading: boolean;
  updatingSkill: boolean;
  mcp: McpServerView | null;
  mcpLoading: boolean;
  onSelect: (id: string) => void;
  onDelete: () => void;
  onUpdateSkill: (id: string) => void;
  onUseSkill: (id: string) => void;
  onToggleMcp: (id: string, enabled: boolean) => void;
  onDeleteMcp: (id: string) => void;
  onUseMcp: (id: string) => void;
}) {
  const Icon = iconFor(node.kind);
  const summaryQuery = useQuery({
    queryKey: ["library-summary", node.id],
    queryFn: () => api.librarySummarizeNode(node.id),
    enabled: node.kind === "root" || node.kind === "folder",
    staleTime: 60_000
  });
  return (
    <div className="library-document">
      <div className="library-document-head">
        <div className="library-document-title">
          <span className="library-document-icon"><Icon size={18} /></span>
          <div>
            <span>{KIND_LABELS[node.kind]}</span>
            <h2>{node.title}</h2>
          </div>
        </div>
        <div className="library-document-actions">
          <span className="library-path">{node.path}</span>
          {node.kind !== "root" && (
            <button className="ghost-button danger" onClick={onDelete} disabled={deleting}>
              {deleting ? <Loader2 size={15} className="spin" /> : <Trash2 size={15} />} 移入回收站
            </button>
          )}
        </div>
      </div>

      {children.length > 0 && (
        <div className="library-child-grid">
          {children.map((child) => (
            <button key={child.id} className="library-child-card" onClick={() => onSelect(child.id)}>
              {iconElement(child.kind)}
              <span>{child.title}</span>
            </button>
          ))}
        </div>
      )}

      {(node.kind === "root" || node.kind === "folder") && (
        <section className="library-summary">
          <strong>摘要</strong>
          {summaryQuery.isLoading ? (
            <span>正在整理…</span>
          ) : summaryQuery.isError ? (
            <span>暂时无法生成摘要。</span>
          ) : (
            <p>{summaryQuery.data?.summary.content}</p>
          )}
        </section>
      )}

      {node.kind === "skill" && (
        <SkillDetails
          skill={skill}
          loading={skillLoading}
          updating={updatingSkill}
          onUpdate={onUpdateSkill}
          onUse={onUseSkill}
        />
      )}

      {node.kind === "mcp" && (
        <McpDetails
          server={mcp}
          loading={mcpLoading}
          onToggle={onToggleMcp}
          onDelete={onDeleteMcp}
          onUse={onUseMcp}
        />
      )}

      {content ? (
        <article className="library-document-body">{content}</article>
      ) : children.length === 0 ? (
        <div className="library-centered small"><FileText size={24} /><span>这份资料暂时没有可预览的文字。</span></div>
      ) : null}
    </div>
  );
}

function SkillDetails({
  skill,
  loading,
  updating,
  onUpdate,
  onUse
}: {
  skill: SkillView | null;
  loading: boolean;
  updating: boolean;
  onUpdate: (id: string) => void;
  onUse: (id: string) => void;
}) {
  if (loading) return <div className="library-skill-card"><Loader2 size={16} className="spin" /><span>正在打开技能…</span></div>;
  if (!skill) return <div className="library-skill-card"><span>这个技能暂时无法打开。</span></div>;
  return (
    <section className="library-skill-card">
      <div>
        <strong>{skill.name}</strong>
        <span>{skill.descriptionZh ?? skill.manifest.description}</span>
      </div>
      <dl className="library-skill-meta">
        <div><dt>版本</dt><dd>{skill.version}</dd></div>
        <div><dt>更新时间</dt><dd>{new Date(skill.updatedAt).toLocaleDateString("zh-CN")}</dd></div>
        <div><dt>位置</dt><dd>{skill.path}</dd></div>
      </dl>
      <div className="library-skill-actions">
        <button className="primary-button" onClick={() => onUse(skill.id)}><Sparkles size={15} /> 在对话中使用</button>
        <button className="ghost-button" onClick={() => onUpdate(skill.id)} disabled={updating}>
          {updating ? <Loader2 size={15} className="spin" /> : <RefreshCw size={15} />} 手动更新
        </button>
      </div>
    </section>
  );
}

function McpDetails({
  server,
  loading,
  onToggle,
  onDelete,
  onUse
}: {
  server: McpServerView | null;
  loading: boolean;
  onToggle: (id: string, enabled: boolean) => void;
  onDelete: (id: string) => void;
  onUse: (id: string) => void;
}) {
  if (loading) return <div className="library-skill-card"><Loader2 size={16} className="spin" /><span>正在打开 MCP 服务器…</span></div>;
  if (!server) return <div className="library-skill-card"><span>这个 MCP 服务器暂时无法打开。</span></div>;
  return (
    <section className="library-skill-card">
      <div>
        <strong>{server.name}</strong>
        <span>{server.tools.length > 0 ? `${server.tools.length} 个工具 · ${server.status}` : `尚未发现工具 · ${server.status}`}</span>
      </div>
      <dl className="library-skill-meta">
        <div><dt>连接方式</dt><dd>{server.transport === "streamable-http" ? "HTTP" : "本地进程"}</dd></div>
        <div><dt>状态</dt><dd>{server.enabled ? "已启用" : "已停用"}{server.error ? ` · ${server.error}` : ""}</dd></div>
        <div><dt>工具</dt><dd>{server.tools.map((tool) => tool.name).join("、") || "—"}</dd></div>
      </dl>
      <div className="library-skill-actions">
        <button className="primary-button" onClick={() => onUse(server.id)} disabled={!server.enabled || server.status !== "ready"}>
          <Plug size={15} /> 在对话中使用
        </button>
        <button className="ghost-button" onClick={() => onToggle(server.id, !server.enabled)}>
          {server.enabled ? "停用" : "启用"}
        </button>
        <button
          className="ghost-button danger"
          onClick={() => {
            if (window.confirm(`从资料库移除 MCP 服务器“${server.name}”？`)) onDelete(server.id);
          }}
        >
          <Trash2 size={15} /> 移除
        </button>
      </div>
    </section>
  );
}

function iconElement(kind: LibraryNode["kind"]): ReactNode {
  const Icon = iconFor(kind);
  return <Icon size={17} />;
}

function iconFor(kind: LibraryNode["kind"]) {
  return ({
    root: FolderOpen,
    memory: Brain,
    task: CheckSquare,
    source: Library,
    artifact: FileText,
    file: FileText,
    folder: Folder,
    skill: Sparkles,
    mcp: Plug,
    project: FolderKanban
  } as const)[kind];
}

function invalidateLibrary(queryClient: ReturnType<typeof useQueryClient>): void {
  void queryClient.invalidateQueries({ queryKey: ["library-status"] });
  void queryClient.invalidateQueries({ queryKey: ["library-tree"] });
  void queryClient.invalidateQueries({ queryKey: ["library-trash"] });
  void queryClient.invalidateQueries({ queryKey: ["library-node"] });
  void queryClient.invalidateQueries({ queryKey: ["memory"] });
}
